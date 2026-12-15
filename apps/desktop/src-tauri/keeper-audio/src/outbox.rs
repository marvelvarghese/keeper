//! The disk outbox: chunks wait here until the page has uploaded them.
//!
//! ```text
//! <app data>/audio/
//!   <meetingId>/              mtg_<32 hex>, checked before it becomes a path
//!     <seq>.webm              one whole chunk file
//!     index.json              {"version":1,"chunks":[{seq,durationMs,contentType,bytes,createdAtMs}]}
//! ```
//!
//! A chunk is written to `<seq>.webm.tmp` and renamed, then the index is
//! rewritten the same way, so a crash leaves either the old index or the new
//! one, never half of either. A file the index does not name (a crash between
//! the two renames) is not offered for upload; it is removed with the
//! meeting's directory or by the sign-out wipe. An index entry whose file is
//! gone is dropped.
//!
//! The page acknowledges a chunk once its upload has succeeded
//! (`audio_chunk_done`), which deletes the file; a meeting's directory goes
//! with its last chunk. Sign-out wipes the whole `audio/` directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::{AudioError, CHUNK_CONTENT_TYPE, CHUNK_EXTENSION};

const INDEX: &str = "index.json";

/// A chunk on disk, as the page sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingChunk {
    pub meeting_id: String,
    pub seq: u32,
    pub duration_ms: u32,
    pub content_type: String,
    pub bytes: u64,
    pub created_at_ms: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexEntry {
    seq: u32,
    duration_ms: u32,
    content_type: String,
    bytes: u64,
    created_at_ms: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Index {
    version: u32,
    chunks: Vec<IndexEntry>,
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
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("")
    ));
    fs::write(&tmp, bytes)?;
    // Replaces an existing file on every platform (MoveFileExW with
    // MOVEFILE_REPLACE_EXISTING on Windows).
    fs::rename(&tmp, path)?;
    Ok(())
}

/// The outbox under one root directory (`<app data>/audio`).
pub struct Outbox {
    root: PathBuf,
    // One writer at a time: the recorder's thread and the page's commands
    // both rewrite indexes.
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

    /// Keep a finished chunk. Replaces one already kept under the same seq.
    pub fn put(&self, meeting_id: &str, seq: u32, duration_ms: u32, bytes: &[u8]) -> Result<PendingChunk, AudioError> {
        check(meeting_id)?;
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let dir = self.meeting_dir(meeting_id);
        fs::create_dir_all(&dir)?;
        write_atomic(&self.chunk_path(meeting_id, seq), bytes)?;
        let mut index = Self::read_index(&dir);
        index.version = 1;
        index.chunks.retain(|c| c.seq != seq);
        let entry = IndexEntry {
            seq,
            duration_ms,
            content_type: CHUNK_CONTENT_TYPE.to_string(),
            bytes: bytes.len() as u64,
            created_at_ms: now_ms(),
        };
        let pending = PendingChunk {
            meeting_id: meeting_id.to_string(),
            seq,
            duration_ms,
            content_type: entry.content_type.clone(),
            bytes: entry.bytes,
            created_at_ms: entry.created_at_ms,
        };
        index.chunks.push(entry);
        index.chunks.sort_by_key(|c| c.seq);
        Self::write_index(&dir, &index)?;
        Ok(pending)
    }

    /// Every chunk waiting, by meeting and then seq.
    pub fn pending(&self) -> Result<Vec<PendingChunk>, AudioError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::new();
        let entries = match fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
            Err(e) => return Err(e.into()),
        };
        let mut meetings: Vec<String> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .filter_map(|e| e.file_name().to_str().map(str::to_string))
            .filter(|name| is_meeting_id(name))
            .collect();
        meetings.sort();
        for meeting_id in meetings {
            let dir = self.meeting_dir(&meeting_id);
            for c in Self::read_index(&dir).chunks {
                if self.chunk_path(&meeting_id, c.seq).is_file() {
                    out.push(PendingChunk {
                        meeting_id: meeting_id.clone(),
                        seq: c.seq,
                        duration_ms: c.duration_ms,
                        content_type: c.content_type,
                        bytes: c.bytes,
                        created_at_ms: c.created_at_ms,
                    });
                }
            }
        }
        Ok(out)
    }

    /// A kept chunk's bytes.
    pub fn read(&self, meeting_id: &str, seq: u32) -> Result<Vec<u8>, AudioError> {
        check(meeting_id)?;
        Ok(fs::read(self.chunk_path(meeting_id, seq))?)
    }

    /// The page has uploaded the chunk: let it go. False when it was not kept.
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
}
