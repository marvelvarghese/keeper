//! The disk outbox: chunks wait here until the page has uploaded them.
//!
//! ```text
//! <app data>/audio/
//!   <meetingId>/              mtg_<32 hex>, checked before it becomes a path
//!     <seq>.webm              one whole chunk file
//!     <seq>.pcm               KG-12: its 16 kHz PCM16LE, only while it waits
//!                             to be transcribed on the device
//!     <seq>.transcript.json   KG-12: the device's segments, once transcribed
//!     index.json              {"version":1,"chunks":[{seq,durationMs,offsetMs,
//!                              contentType,bytes,createdAtMs,transcript,language}]}
//! ```
//!
//! A chunk is written to `<seq>.webm.tmp` and renamed, then the index is
//! rewritten the same way, so a crash leaves either the old index or the new
//! one, never half of either. A file the index does not name (a crash between
//! the two renames) is not offered for upload; it is removed with the
//! meeting's directory or by the sign-out wipe. An index entry whose file is
//! gone is dropped.
//!
//! KG-12, on-device transcription. A chunk recorded with transcription on is
//! kept with its PCM and `transcript: "pending"`; it is not offered to the
//! page until the transcription worker has finished it (`finish_transcript`):
//! `done` (its segments beside it, the PCM deleted) or `failed` (the PCM
//! deleted; the page uploads the audio as before). A chunk recorded without
//! it is `off`. An app that quit with chunks pending finds them again
//! (`pending_transcriptions`) and transcribes them from their PCM.
//!
//! The page acknowledges a chunk once it is safe elsewhere — its audio
//! uploaded, or its device transcript sent or queued (`audio_chunk_done`) —
//! which deletes its files; a meeting's directory goes with its last chunk.
//! Sign-out wipes the whole `audio/` directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::activity::Activity;
use crate::transcribe::{DeviceSegment, TranscriptState};
use crate::{float_to_i16, AudioError, CHUNK_CONTENT_TYPE, CHUNK_EXTENSION};

const INDEX: &str = "index.json";
const PCM_EXTENSION: &str = "pcm";
const TRANSCRIPT_EXTENSION: &str = "transcript.json";

/// A chunk on disk, as the page sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingChunk {
    pub meeting_id: String,
    pub seq: u32,
    pub duration_ms: u32,
    /// KG-12: where the chunk starts on this device's clock of the meeting
    /// (the chunks before it in the recording, from the offset the page gave
    /// at start). For showing device segments; the server keeps its own.
    #[serde(default)]
    pub offset_ms: u64,
    pub content_type: String,
    pub bytes: u64,
    pub created_at_ms: u64,
    /// KG-12: `off`, `pending`, `done` or `failed`.
    #[serde(default)]
    pub transcript: TranscriptState,
    /// KG-12: the device's segments (relative to the chunk) when `done`.
    #[serde(default)]
    pub segments: Option<Vec<DeviceSegment>>,
    /// KV-2: which source was loud when, for a recording of the microphone
    /// and the call; `None` for one source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<Vec<Activity>>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexEntry {
    seq: u32,
    duration_ms: u32,
    #[serde(default)]
    offset_ms: u64,
    content_type: String,
    bytes: u64,
    created_at_ms: u64,
    #[serde(default)]
    transcript: TranscriptState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    activity: Option<Vec<Activity>>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Index {
    version: u32,
    chunks: Vec<IndexEntry>,
}

/// A chunk to keep.
#[derive(Debug, Clone, Copy, Default)]
pub struct NewChunk<'a> {
    pub duration_ms: u32,
    pub offset_ms: u64,
    pub bytes: &'a [u8],
    /// KG-12: its samples, to transcribe on the device. `None`: not transcribed.
    pub pcm: Option<&'a [f32]>,
    /// KG-12: the meeting's language (BCP 47), or `None` to detect it.
    pub language: Option<&'a str>,
    /// KV-2: see [`PendingChunk::activity`].
    pub activity: Option<&'a [Activity]>,
}

/// What the transcription worker needs of a pending chunk.
#[derive(Debug, Clone, PartialEq)]
pub struct TranscriptionInput {
    pub pcm: Vec<f32>,
    pub duration_ms: u32,
    pub offset_ms: u64,
    pub language: Option<String>,
}

/// `mtg_` and 32 lowercase hex: the only names that become directories.
pub fn is_meeting_id(id: &str) -> bool {
    id.len() == 36
        && id.starts_with("mtg_")
        && id[4..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn check(meeting_id: &str) -> Result<(), AudioError> {
    if is_meeting_id(meeting_id) {
        Ok(())
    } else {
        Err(AudioError::BadKey(format!("not a meeting id: {meeting_id:?}")))
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), AudioError> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, bytes)?;
    // Replaces an existing file on every platform (MoveFileExW with
    // MOVEFILE_REPLACE_EXISTING on Windows).
    fs::rename(&tmp, path)?;
    Ok(())
}

fn remove_if_present(path: &Path) -> Result<(), AudioError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// Samples as PCM16LE (the browser's `floatToInt16`).
pub fn encode_pcm(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for &x in samples {
        out.extend_from_slice(&float_to_i16(x).to_le_bytes());
    }
    out
}

/// PCM16LE back to samples (−1…1).
pub fn decode_pcm(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).collect()
}

/// The outbox under one root directory (`<app data>/audio`).
pub struct Outbox {
    root: PathBuf,
    // One writer at a time: the recorder's thread, the transcription worker
    // and the page's commands all rewrite indexes.
    lock: Mutex<()>,
}

impl Outbox {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Outbox { root: root.into(), lock: Mutex::new(()) }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn meeting_dir(&self, meeting_id: &str) -> PathBuf {
        self.root.join(meeting_id)
    }

    fn chunk_path(&self, meeting_id: &str, seq: u32) -> PathBuf {
        self.meeting_dir(meeting_id).join(format!("{seq}.{CHUNK_EXTENSION}"))
    }

    fn pcm_path(&self, meeting_id: &str, seq: u32) -> PathBuf {
        self.meeting_dir(meeting_id).join(format!("{seq}.{PCM_EXTENSION}"))
    }

    fn transcript_path(&self, meeting_id: &str, seq: u32) -> PathBuf {
        self.meeting_dir(meeting_id).join(format!("{seq}.{TRANSCRIPT_EXTENSION}"))
    }

    fn read_index(dir: &Path) -> Index {
        fs::read(dir.join(INDEX))
            .ok()
            .and_then(|b| serde_json::from_slice::<Index>(&b).ok())
            .unwrap_or_default()
    }

    fn write_index(dir: &Path, index: &Index) -> Result<(), AudioError> {
        let bytes = serde_json::to_vec(index).map_err(|e| AudioError::Io(std::io::Error::other(e)))?;
        write_atomic(&dir.join(INDEX), &bytes)
    }

    fn read_segments(&self, meeting_id: &str, seq: u32) -> Option<Vec<DeviceSegment>> {
        fs::read(self.transcript_path(meeting_id, seq))
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<DeviceSegment>>(&b).ok())
    }

    /// The page's view of an entry: a `done` whose segments cannot be read,
    /// or a `pending` whose PCM is gone, is `failed` (the audio goes up).
    fn view(&self, meeting_id: &str, c: &IndexEntry) -> PendingChunk {
        let mut transcript = c.transcript;
        let mut segments = None;
        match transcript {
            TranscriptState::Done => match self.read_segments(meeting_id, c.seq) {
                Some(s) => segments = Some(s),
                None => transcript = TranscriptState::Failed,
            },
            TranscriptState::Pending if !self.pcm_path(meeting_id, c.seq).is_file() => {
                transcript = TranscriptState::Failed;
            }
            _ => {}
        }
        PendingChunk {
            meeting_id: meeting_id.to_string(),
            seq: c.seq,
            duration_ms: c.duration_ms,
            offset_ms: c.offset_ms,
            content_type: c.content_type.clone(),
            bytes: c.bytes,
            created_at_ms: c.created_at_ms,
            transcript,
            segments,
            activity: c.activity.clone(),
        }
    }

    /// Keep a finished chunk (not transcribed on the device). Replaces one
    /// already kept under the same seq.
    pub fn put(&self, meeting_id: &str, seq: u32, duration_ms: u32, bytes: &[u8]) -> Result<PendingChunk, AudioError> {
        self.put_chunk(meeting_id, seq, NewChunk { duration_ms, bytes, ..NewChunk::default() })
    }

    /// Keep a finished chunk; with `pcm`, also its samples, `pending` until
    /// the worker has transcribed it.
    pub fn put_chunk(&self, meeting_id: &str, seq: u32, chunk: NewChunk<'_>) -> Result<PendingChunk, AudioError> {
        check(meeting_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let dir = self.meeting_dir(meeting_id);
        fs::create_dir_all(&dir)?;
        write_atomic(&self.chunk_path(meeting_id, seq), chunk.bytes)?;
        // A replaced chunk's old transcript does not belong to the new audio.
        remove_if_present(&self.transcript_path(meeting_id, seq))?;
        let transcript = match chunk.pcm {
            Some(samples) => {
                write_atomic(&self.pcm_path(meeting_id, seq), &encode_pcm(samples))?;
                TranscriptState::Pending
            }
            None => {
                remove_if_present(&self.pcm_path(meeting_id, seq))?;
                TranscriptState::Off
            }
        };
        let mut index = Self::read_index(&dir);
        index.version = 1;
        index.chunks.retain(|c| c.seq != seq);
        let entry = IndexEntry {
            seq,
            duration_ms: chunk.duration_ms,
            offset_ms: chunk.offset_ms,
            content_type: CHUNK_CONTENT_TYPE.to_string(),
            bytes: chunk.bytes.len() as u64,
            created_at_ms: now_ms(),
            transcript,
            language: chunk.language.map(str::to_string),
            activity: chunk.activity.map(<[Activity]>::to_vec),
        };
        let pending = self.view(meeting_id, &entry);
        index.chunks.push(entry);
        index.chunks.sort_by_key(|c| c.seq);
        Self::write_index(&dir, &index)?;
        Ok(pending)
    }

    /// Every chunk on disk, by meeting and then seq, `pending` ones included
    /// (the page leaves those alone until they are finished).
    pub fn pending(&self) -> Result<Vec<PendingChunk>, AudioError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::new();
        for meeting_id in self.meetings()? {
            let dir = self.meeting_dir(&meeting_id);
            for c in Self::read_index(&dir).chunks {
                if self.chunk_path(&meeting_id, c.seq).is_file() {
                    out.push(self.view(&meeting_id, &c));
                }
            }
        }
        Ok(out)
    }

    fn meetings(&self) -> Result<Vec<String>, AudioError> {
        let entries = match fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let mut meetings: Vec<String> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .filter_map(|e| e.file_name().to_str().map(str::to_string))
            .filter(|name| is_meeting_id(name))
            .collect();
        meetings.sort();
        Ok(meetings)
    }

    /// KG-12: the chunks still waiting for the device's transcription (with
    /// their PCM on disk), oldest meeting and seq first: what an app that quit
    /// mid-way picks up again.
    pub fn pending_transcriptions(&self) -> Result<Vec<(String, u32)>, AudioError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::new();
        for meeting_id in self.meetings()? {
            let dir = self.meeting_dir(&meeting_id);
            for c in Self::read_index(&dir).chunks {
                if c.transcript == TranscriptState::Pending
                    && self.chunk_path(&meeting_id, c.seq).is_file()
                    && self.pcm_path(&meeting_id, c.seq).is_file()
                {
                    out.push((meeting_id.clone(), c.seq));
                }
            }
        }
        Ok(out)
    }

    /// KG-12: a pending chunk's samples and what to transcribe them with;
    /// `None` when it is not pending any more (sent, wiped, finished).
    pub fn transcription_input(&self, meeting_id: &str, seq: u32) -> Result<Option<TranscriptionInput>, AudioError> {
        check(meeting_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let dir = self.meeting_dir(meeting_id);
        let index = Self::read_index(&dir);
        let Some(entry) = index.chunks.iter().find(|c| c.seq == seq && c.transcript == TranscriptState::Pending) else {
            return Ok(None);
        };
        let bytes = match fs::read(self.pcm_path(meeting_id, seq)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        Ok(Some(TranscriptionInput {
            pcm: decode_pcm(&bytes),
            duration_ms: entry.duration_ms,
            offset_ms: entry.offset_ms,
            language: entry.language.clone(),
        }))
    }

    /// KG-12: the worker is done with a pending chunk: its segments (`Ok`,
    /// kept beside it) or a failure (`Err`; the page will upload the audio).
    /// The PCM goes either way. `None` when the chunk is no longer on disk or
    /// no longer pending.
    pub fn finish_transcript(
        &self,
        meeting_id: &str,
        seq: u32,
        result: Result<&[DeviceSegment], ()>,
    ) -> Result<Option<PendingChunk>, AudioError> {
        check(meeting_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let dir = self.meeting_dir(meeting_id);
        let mut index = Self::read_index(&dir);
        let pos = index
            .chunks
            .iter()
            .position(|c| c.seq == seq && c.transcript == TranscriptState::Pending);
        let Some(pos) = pos else { return Ok(None) };
        if !self.chunk_path(meeting_id, seq).is_file() {
            return Ok(None);
        }
        let state = match result {
            Ok(segments) => {
                let bytes = serde_json::to_vec(segments).map_err(|e| AudioError::Io(std::io::Error::other(e)))?;
                write_atomic(&self.transcript_path(meeting_id, seq), &bytes)?;
                TranscriptState::Done
            }
            Err(()) => TranscriptState::Failed,
        };
        index.chunks[pos].transcript = state;
        index.version = 1;
        Self::write_index(&dir, &index)?;
        remove_if_present(&self.pcm_path(meeting_id, seq))?;
        Ok(Some(self.view(meeting_id, &index.chunks[pos])))
    }

    /// A kept chunk's bytes.
    pub fn read(&self, meeting_id: &str, seq: u32) -> Result<Vec<u8>, AudioError> {
        check(meeting_id)?;
        Ok(fs::read(self.chunk_path(meeting_id, seq))?)
    }

    /// The chunk is safe elsewhere: let it go, with its PCM and transcript.
    /// False when it was not kept.
    pub fn done(&self, meeting_id: &str, seq: u32) -> Result<bool, AudioError> {
        check(meeting_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let dir = self.meeting_dir(meeting_id);
        let path = self.chunk_path(meeting_id, seq);
        let existed = match fs::remove_file(&path) {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.into()),
        };
        remove_if_present(&self.pcm_path(meeting_id, seq))?;
        remove_if_present(&self.transcript_path(meeting_id, seq))?;
        let mut index = Self::read_index(&dir);
        let before = index.chunks.len();
        index.chunks.retain(|c| c.seq != seq);
        if index.chunks.is_empty() {
            // The meeting's last chunk: the directory goes, with any orphan.
            if dir.exists() {
                fs::remove_dir_all(&dir)?;
            }
        } else if index.chunks.len() != before {
            index.version = 1;
            Self::write_index(&dir, &index)?;
        }
        Ok(existed)
    }

    /// Sign-out: delete every chunk of every meeting.
    pub fn wipe(&self) -> Result<(), AudioError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        match fs::remove_dir_all(&self.root) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MTG: &str = "mtg_0123456789abcdef0123456789abcdef";
    const MTG2: &str = "mtg_ffffffffffffffffffffffffffffffff";

    fn outbox() -> (tempfile::TempDir, Outbox) {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Outbox::new(dir.path().join("audio"));
        (dir, outbox)
    }

    fn seg(start_ms: u32, end_ms: u32, text: &str) -> DeviceSegment {
        DeviceSegment { start_ms, end_ms, text: text.to_string() }
    }

    #[test]
    fn only_meeting_ids_become_paths() {
        assert!(is_meeting_id(MTG));
        for bad in [
            "",
            "mtg_",
            "../etc",
            "mtg_0123456789ABCDEF0123456789ABCDEF",
            "mtg_0123456789abcdef0123456789abcde",
            "mtg_0123456789abcdef0123456789abcdef0",
            "mtg_0123456789abcdef0123456789abcd/.",
            "pg_0123456789abcdef0123456789abcdef0",
        ] {
            assert!(!is_meeting_id(bad), "{bad:?}");
        }
        let (_d, o) = outbox();
        assert!(matches!(o.put("../x", 0, 1, b"x"), Err(AudioError::BadKey(_))));
        assert!(matches!(o.read("../x", 0), Err(AudioError::BadKey(_))));
        assert!(matches!(o.done("..", 0), Err(AudioError::BadKey(_))));
        assert!(matches!(o.transcription_input("..", 0), Err(AudioError::BadKey(_))));
        assert!(matches!(o.finish_transcript("..", 0, Err(())), Err(AudioError::BadKey(_))));
    }

    #[test]
    fn chunks_wait_on_disk_until_done() {
        let (_d, o) = outbox();
        assert!(o.pending().unwrap().is_empty());
        o.put(MTG, 1, 30_000, b"one").unwrap();
        o.put(MTG, 0, 30_000, b"zero").unwrap();
        o.put(MTG2, 0, 12_345, b"other").unwrap();
        let p = o.pending().unwrap();
        let keys: Vec<(String, u32)> = p.iter().map(|c| (c.meeting_id.clone(), c.seq)).collect();
        assert_eq!(keys, vec![(MTG.to_string(), 0), (MTG.to_string(), 1), (MTG2.to_string(), 0)]);
        assert_eq!(p[2].duration_ms, 12_345);
        assert_eq!(p[2].bytes, 5);
        assert_eq!(p[2].content_type, "audio/webm");
        assert_eq!(p[2].transcript, TranscriptState::Off);
        assert_eq!(p[2].segments, None);
        assert!(o.root().join(MTG).join("0.webm").is_file());
        assert!(o.root().join(MTG).join("index.json").is_file());

        assert_eq!(o.read(MTG, 1).unwrap(), b"one");
        assert!(o.done(MTG, 1).unwrap());
        assert!(!o.done(MTG, 1).unwrap(), "twice is harmless");
        assert!(o.read(MTG, 1).is_err());
        assert_eq!(o.pending().unwrap().len(), 2);

        // The meeting's last chunk takes its directory with it.
        assert!(o.done(MTG, 0).unwrap());
        assert!(!o.root().join(MTG).exists());
        assert_eq!(o.pending().unwrap().len(), 1);
    }

    #[test]
    fn a_seq_kept_twice_is_replaced() {
        let (_d, o) = outbox();
        o.put(MTG, 3, 1_000, b"first").unwrap();
        o.put(MTG, 3, 2_000, b"second!").unwrap();
        let p = o.pending().unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].duration_ms, 2_000);
        assert_eq!(o.read(MTG, 3).unwrap(), b"second!");
    }

    #[test]
    fn a_new_outbox_on_the_same_directory_sees_the_chunks() {
        // An app that quit (or crashed) with chunks waiting offers them again.
        let (d, o) = outbox();
        o.put(MTG, 7, 30_000, b"kept").unwrap();
        drop(o);
        let again = Outbox::new(d.path().join("audio"));
        let p = again.pending().unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].seq, 7);
    }

    #[test]
    fn an_index_entry_without_its_file_is_not_offered() {
        let (_d, o) = outbox();
        o.put(MTG, 0, 30_000, b"a").unwrap();
        o.put(MTG, 1, 30_000, b"b").unwrap();
        fs::remove_file(o.root().join(MTG).join("0.webm")).unwrap();
        let p = o.pending().unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].seq, 1);
    }

    #[test]
    fn an_index_from_before_kg12_still_reads() {
        let (_d, o) = outbox();
        let dir = o.root().join(MTG);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("0.webm"), b"x").unwrap();
        fs::write(
            dir.join("index.json"),
            br#"{"version":1,"chunks":[{"seq":0,"durationMs":30000,"contentType":"audio/webm","bytes":1,"createdAtMs":5}]}"#,
        )
        .unwrap();
        let p = o.pending().unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].transcript, TranscriptState::Off);
        assert_eq!(p[0].offset_ms, 0);
    }

    #[test]
    fn wipe_deletes_everything() {
        let (_d, o) = outbox();
        o.put(MTG, 0, 30_000, b"a").unwrap();
        o.put(MTG2, 0, 30_000, b"b").unwrap();
        o.wipe().unwrap();
        assert!(!o.root().exists());
        assert!(o.pending().unwrap().is_empty());
        o.wipe().unwrap();
        // Recording after a wipe works.
        o.put(MTG, 0, 30_000, b"c").unwrap();
        assert_eq!(o.pending().unwrap().len(), 1);
    }

    // ── KG-12 ──

    fn put_pending(o: &Outbox, seq: u32, offset_ms: u64, pcm: &[f32]) -> PendingChunk {
        o.put_chunk(
            MTG,
            seq,
            NewChunk { duration_ms: 1_000, offset_ms, bytes: b"webm", pcm: Some(pcm), language: Some("de"), activity: None },
        )
        .unwrap()
    }

    #[test]
    fn pcm_round_trips_as_pcm16() {
        let samples = [0.0f32, 0.5, -0.5, 1.0, -1.0];
        let back = decode_pcm(&encode_pcm(&samples));
        for (a, b) in samples.iter().zip(back.iter()) {
            assert!((a - b).abs() < 1.0 / 16_000.0, "{a} vs {b}");
        }
        assert_eq!(encode_pcm(&samples).len(), 10);
    }

    #[test]
    fn a_chunk_to_transcribe_waits_with_its_pcm_then_carries_its_segments() {
        let (_d, o) = outbox();
        let kept = put_pending(&o, 2, 60_000, &[0.25; 160]);
        assert_eq!(kept.transcript, TranscriptState::Pending);
        assert_eq!(kept.offset_ms, 60_000);
        assert!(o.root().join(MTG).join("2.pcm").is_file());
        assert_eq!(o.pending_transcriptions().unwrap(), vec![(MTG.to_string(), 2)]);

        let input = o.transcription_input(MTG, 2).unwrap().unwrap();
        assert_eq!(input.pcm.len(), 160);
        assert!((input.pcm[0] - 0.25).abs() < 1e-3);
        assert_eq!(input.duration_ms, 1_000);
        assert_eq!(input.offset_ms, 60_000);
        assert_eq!(input.language.as_deref(), Some("de"));

        let segments = vec![seg(0, 400, "Hallo"), seg(400, 900, "zusammen")];
        let finished = o.finish_transcript(MTG, 2, Ok(&segments)).unwrap().unwrap();
        assert_eq!(finished.transcript, TranscriptState::Done);
        assert_eq!(finished.segments.as_deref(), Some(&segments[..]));
        assert!(!o.root().join(MTG).join("2.pcm").exists(), "the PCM goes once transcribed");
        assert!(o.root().join(MTG).join("2.transcript.json").is_file());
        assert!(o.pending_transcriptions().unwrap().is_empty());
        assert!(o.transcription_input(MTG, 2).unwrap().is_none());
        // Finishing twice does nothing.
        assert!(o.finish_transcript(MTG, 2, Err(())).unwrap().is_none());

        // The page sees it with its segments, also from a new outbox (a restart).
        let again = Outbox::new(o.root().to_path_buf());
        let p = again.pending().unwrap();
        assert_eq!(p[0].transcript, TranscriptState::Done);
        assert_eq!(p[0].segments.as_deref(), Some(&segments[..]));

        // Done: every file of the chunk goes.
        assert!(o.done(MTG, 2).unwrap());
        assert!(!o.root().join(MTG).exists());
    }

    #[test]
    fn a_failed_transcription_leaves_the_audio_for_upload() {
        let (_d, o) = outbox();
        put_pending(&o, 0, 0, &[0.1; 16]);
        let failed = o.finish_transcript(MTG, 0, Err(())).unwrap().unwrap();
        assert_eq!(failed.transcript, TranscriptState::Failed);
        assert_eq!(failed.segments, None);
        assert!(!o.root().join(MTG).join("0.pcm").exists());
        assert_eq!(o.read(MTG, 0).unwrap(), b"webm");
        assert_eq!(o.pending().unwrap()[0].transcript, TranscriptState::Failed);
    }

    #[test]
    fn pending_without_its_pcm_or_done_without_its_segments_reads_as_failed() {
        let (_d, o) = outbox();
        put_pending(&o, 0, 0, &[0.1; 16]);
        put_pending(&o, 1, 1_000, &[0.1; 16]);
        o.finish_transcript(MTG, 1, Ok(&[seg(0, 1, "x")])).unwrap();
        fs::remove_file(o.root().join(MTG).join("0.pcm")).unwrap();
        fs::remove_file(o.root().join(MTG).join("1.transcript.json")).unwrap();
        let states: Vec<TranscriptState> = o.pending().unwrap().iter().map(|c| c.transcript).collect();
        assert_eq!(states, vec![TranscriptState::Failed, TranscriptState::Failed]);
        assert!(o.pending_transcriptions().unwrap().is_empty());
    }

    #[test]
    fn a_chunk_acknowledged_before_its_transcription_finished_is_left_alone() {
        let (_d, o) = outbox();
        put_pending(&o, 0, 0, &[0.1; 16]);
        assert!(o.done(MTG, 0).unwrap());
        assert!(o.transcription_input(MTG, 0).unwrap().is_none());
        assert!(o.finish_transcript(MTG, 0, Ok(&[seg(0, 1, "late")])).unwrap().is_none());
        assert!(!o.root().join(MTG).exists());
    }

    #[test]
    fn a_replaced_chunk_drops_its_old_transcript() {
        let (_d, o) = outbox();
        put_pending(&o, 0, 0, &[0.1; 16]);
        o.finish_transcript(MTG, 0, Ok(&[seg(0, 1, "old")])).unwrap();
        o.put(MTG, 0, 2_000, b"new").unwrap();
        let p = o.pending().unwrap();
        assert_eq!(p[0].transcript, TranscriptState::Off);
        assert!(!o.root().join(MTG).join("0.transcript.json").exists());
    }
}
