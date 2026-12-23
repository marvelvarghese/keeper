//! On-device transcription (keeper-meetings KG-12, design §8): the plumbing
//! between the recorder and a speech-to-text engine, with no engine in it.
//!
//! ```text
//!  ChunkSink (mixer thread)                    TranscribeWorker (its own thread)
//!    chunk + its 16 kHz samples ─▶ Outbox        one job at a time, in order:
//!    (`pending`, PCM on disk)                      read the PCM from the outbox
//!    submit(meeting, seq) ───────────────────▶     load the engine once (SttProvider)
//!                                                  transcribe, tidy the segments
//!                                                  Outbox::finish_transcript
//!                                                  ─▶ TranscriptEvents::segments  (audio://device-segment)
//!                                                  ─▶ TranscriptEvents::chunk     (audio://chunk)
//! ```
//!
//! Capture never waits on it: the sink only writes the chunk and sends a job.
//! A chunk the engine cannot do (no model, an error) is finished `failed`
//! and announced, so the page uploads its audio as before. The engine itself
//! (whisper.cpp through whisper-rs) lives in the `keeper-whisper` crate,
//! behind [`SpeechToText`] and [`SttProvider`], so this crate and its tests
//! build without it.

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use serde::{Deserialize, Serialize};

use crate::activity::Activity;
use crate::outbox::{Outbox, PendingChunk};

/// The server's limit per chunk (segment seqs are `chunk seq × 1000 + index`).
pub const MAX_SEGMENTS_PER_CHUNK: usize = 1000;

/// The server's limit on a segment's text, in characters.
pub const MAX_SEGMENT_TEXT: usize = 2000;

/// One segment as the device heard it: milliseconds from the start of its chunk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSegment {
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

/// Where a chunk is with the device's transcription.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptState {
    /// Not transcribed on the device: the audio is uploaded.
    #[default]
    Off,
    /// Waiting for the worker; not offered to the page yet.
    Pending,
    /// Transcribed: the segments are sent instead of the audio.
    Done,
    /// The device could not: the audio is uploaded.
    Failed,
}

/// A speech-to-text engine, loaded.
pub trait SpeechToText: Send {
    /// 16 kHz mono samples to segments relative to their start. `language`
    /// is an ISO 639-1 code, or `None` to detect it.
    fn transcribe(&mut self, pcm: &[f32], language: Option<&str>) -> Result<Vec<DeviceSegment>, String>;

    /// KY-4: get ready for a dictation, while it is being said.
    fn warm(&mut self) -> Result<(), String> {
        Ok(())
    }

    /// KY-4: one dictation as text, soon. `terms` are names and words to spell
    /// as they are given, where the engine can be told.
    fn dictate(&mut self, pcm: &[f32], language: Option<&str>, _terms: &[String]) -> Result<Spoken, String> {
        let segments = self.transcribe(pcm, language)?;
        Ok(Spoken { text: spoken_text(segments.iter().map(|s| s.text.as_str())), language: language.map(String::from) })
    }
}

/// What a dictation said (KY-4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spoken {
    pub text: String,
    /// The language it was in, when the engine says.
    pub language: Option<String>,
}

/// The speech of these segments, without what an engine says is none.
pub fn spoken_text<'a>(segments: impl Iterator<Item = &'a str>) -> String {
    segments.map(str::trim).filter(|t| !is_non_speech(t)).collect::<Vec<_>>().join(" ")
}

/// Loads an engine when the worker first needs one.
pub trait SttProvider: Send + Sync + 'static {
    fn load(&self) -> Result<Box<dyn SpeechToText>, String>;
}

/// One chunk's device transcript, as the page is told it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkTranscript {
    pub meeting_id: String,
    pub seq: u32,
    /// Where the chunk starts on this device's clock of the meeting.
    pub offset_ms: u64,
    pub duration_ms: u32,
    pub segments: Vec<DeviceSegment>,
    /// KV-2: which source was loud when; absent for one source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<Vec<Activity>>,
}

/// What the worker tells the app (on its thread).
pub trait TranscriptEvents: Send + Sync + 'static {
    /// A chunk's segments, to show while recording (offline too).
    fn segments(&self, transcript: &ChunkTranscript);
    /// A chunk is finished (`done` or `failed`) and on disk for the page.
    fn chunk(&self, chunk: &PendingChunk);
    fn error(&self, message: &str);
}

/// The meeting's language (BCP 47) as whisper's code: its primary subtag,
/// lowercased, when it is two or three letters; otherwise detect.
pub fn whisper_language(bcp47: Option<&str>) -> Option<String> {
    let primary = bcp47?.split(|c| c == '-' || c == '_').next()?.trim().to_ascii_lowercase();
    if (2..=3).contains(&primary.len()) && primary.bytes().all(|b| b.is_ascii_lowercase()) {
        Some(primary)
    } else {
        None
    }
}

/// What an engine says is not speech: `[BLANK_AUDIO]`, `(music)`, `*sighs*`…
fn is_non_speech(text: &str) -> bool {
    let t = text.trim();
    t.is_empty()
        || (t.starts_with('[') && t.ends_with(']'))
        || (t.starts_with('(') && t.ends_with(')'))
        || (t.starts_with('*') && t.ends_with('*'))
}

/// An engine's segments made fit to send: no non-speech or empty text, times
/// held inside the chunk and in order, text trimmed and capped, at most
/// [`MAX_SEGMENTS_PER_CHUNK`].
pub fn tidy_segments(raw: Vec<DeviceSegment>, duration_ms: u32) -> Vec<DeviceSegment> {
    raw.into_iter()
        .filter(|s| !is_non_speech(&s.text))
        .map(|s| {
            let start_ms = s.start_ms.min(duration_ms);
            let end_ms = s.end_ms.clamp(start_ms, duration_ms);
            let text: String = s.text.trim().chars().take(MAX_SEGMENT_TEXT).collect();
            DeviceSegment { start_ms, end_ms, text }
        })
        .take(MAX_SEGMENTS_PER_CHUNK)
        .collect()
}

/// Where each chunk of a recording starts: the page's offset for the first,
/// then the durations of the chunks before it.
#[derive(Debug, Clone, Copy, Default)]
pub struct ChunkClock {
    next_ms: u64,
}

impl ChunkClock {
    pub fn starting_at(offset_ms: u64) -> Self {
        ChunkClock { next_ms: offset_ms }
    }

    /// The offset of a chunk of `duration_ms`; the clock moves past it.
    pub fn take(&mut self, duration_ms: u32) -> u64 {
        let at = self.next_ms;
        self.next_ms = self.next_ms.saturating_add(u64::from(duration_ms));
        at
    }
}

/// One job: a pending chunk of the outbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    pub meeting_id: String,
    pub seq: u32,
}

enum Msg {
    Job(Job),
    /// Drop the loaded engine (the model was removed).
    Unload,
}

/// The engine as the worker holds it.
pub struct Engine {
    provider: Arc<dyn SttProvider>,
    loaded: Option<Box<dyn SpeechToText>>,
}

impl Engine {
    pub fn new(provider: Arc<dyn SttProvider>) -> Self {
        Engine { provider, loaded: None }
    }

    pub fn unload(&mut self) {
        self.loaded = None;
    }

    fn get(&mut self) -> Result<&mut Box<dyn SpeechToText>, String> {
        if self.loaded.is_none() {
            self.loaded = Some(self.provider.load()?);
        }
        Ok(self.loaded.as_mut().expect("just loaded"))
    }
}

/// Transcribe one pending chunk and finish it in the outbox; tell `events`.
/// A chunk no longer pending (sent, wiped) is skipped. Returns the chunk as
/// finished, if it was.
pub fn run_job(outbox: &Outbox, engine: &mut Engine, events: &dyn TranscriptEvents, job: &Job) -> Option<PendingChunk> {
    let input = match outbox.transcription_input(&job.meeting_id, job.seq) {
        Ok(Some(input)) => input,
        Ok(None) => return None,
        Err(e) => {
            events.error(&format!("transcribing chunk {}: {e}", job.seq));
            return None;
        }
    };
    let language = whisper_language(input.language.as_deref());
    let result = engine
        .get()
        .and_then(|stt| stt.transcribe(&input.pcm, language.as_deref()))
        .map(|raw| tidy_segments(raw, input.duration_ms));
    let finished = match &result {
        Ok(segments) => outbox.finish_transcript(&job.meeting_id, job.seq, Ok(segments)),
        Err(message) => {
            events.error(&format!("chunk {} not transcribed on the device: {message}", job.seq));
            outbox.finish_transcript(&job.meeting_id, job.seq, Err(()))
        }
    };
    match finished {
        Ok(Some(chunk)) => {
            if let Ok(segments) = result {
                events.segments(&ChunkTranscript {
                    meeting_id: job.meeting_id.clone(),
                    seq: job.seq,
                    offset_ms: input.offset_ms,
                    duration_ms: input.duration_ms,
                    segments,
                    activity: chunk.activity.clone(),
                });
            }
            events.chunk(&chunk);
            Some(chunk)
        }
        Ok(None) => None,
        Err(e) => {
            events.error(&format!("keeping chunk {}'s transcript: {e}", job.seq));
            None
        }
    }
}

/// The worker thread: one job at a time, in the order sent.
pub struct TranscribeWorker {
    tx: Mutex<Option<Sender<Msg>>>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl TranscribeWorker {
    pub fn start(outbox: Arc<Outbox>, provider: Arc<dyn SttProvider>, events: Arc<dyn TranscriptEvents>) -> Self {
        let (tx, rx) = mpsc::channel::<Msg>();
        let thread = std::thread::Builder::new()
            .name("keeper-transcribe".into())
            .spawn(move || Self::run(rx, &outbox, provider, events.as_ref()))
            .ok();
        TranscribeWorker { tx: Mutex::new(thread.as_ref().map(|_| tx)), thread: Mutex::new(thread) }
    }

    fn run(rx: Receiver<Msg>, outbox: &Outbox, provider: Arc<dyn SttProvider>, events: &dyn TranscriptEvents) {
        let mut engine = Engine::new(provider);
        for msg in rx {
            match msg {
                Msg::Job(job) => {
                    run_job(outbox, &mut engine, events, &job);
                }
                Msg::Unload => engine.unload(),
            }
        }
    }

    /// Queue a chunk; false when the worker is not running.
    pub fn submit(&self, job: Job) -> bool {
        let tx = self.tx.lock().unwrap_or_else(|e| e.into_inner());
        tx.as_ref().is_some_and(|tx| tx.send(Msg::Job(job)).is_ok())
    }

    /// Let go of the engine (and its model's memory) until the next job.
    pub fn unload(&self) {
        let tx = self.tx.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = tx.as_ref() {
            let _ = tx.send(Msg::Unload);
        }
    }

    /// Finish the jobs already queued, then stop.
    pub fn shutdown(&self) {
        self.tx.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(thread) = self.thread.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = thread.join();
        }
    }

    /// Queue every chunk an earlier run left pending (an app that quit mid-way).
    pub fn resume(&self, outbox: &Outbox) -> usize {
        match outbox.pending_transcriptions() {
            Ok(list) => list
                .into_iter()
                .filter(|(meeting_id, seq)| self.submit(Job { meeting_id: meeting_id.clone(), seq: *seq }))
                .count(),
            Err(_) => 0,
        }
    }
}

impl Drop for TranscribeWorker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::outbox::NewChunk;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const MTG: &str = "mtg_0123456789abcdef0123456789abcdef";

    fn seg(start_ms: u32, end_ms: u32, text: &str) -> DeviceSegment {
        DeviceSegment { start_ms, end_ms, text: text.to_string() }
    }

    /// Says how many samples it heard, and the language it was asked for.
    struct Echo;
    impl SpeechToText for Echo {
        fn transcribe(&mut self, pcm: &[f32], language: Option<&str>) -> Result<Vec<DeviceSegment>, String> {
            Ok(vec![
                seg(0, 500, &format!(" {} samples ", pcm.len())),
                seg(500, 700, "[BLANK_AUDIO]"),
                seg(600, 99_999, language.unwrap_or("auto")),
            ])
        }
    }

    struct Provider {
        loads: AtomicUsize,
        fail: bool,
    }
    impl SttProvider for Provider {
        fn load(&self) -> Result<Box<dyn SpeechToText>, String> {
            self.loads.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                Err("no model".into())
            } else {
                Ok(Box::new(Echo))
            }
        }
    }

    #[derive(Default)]
    struct Seen {
        transcripts: Mutex<Vec<ChunkTranscript>>,
        chunks: Mutex<Vec<PendingChunk>>,
        errors: Mutex<Vec<String>>,
    }
    impl TranscriptEvents for Seen {
        fn segments(&self, t: &ChunkTranscript) {
            self.transcripts.lock().unwrap().push(t.clone());
        }
        fn chunk(&self, c: &PendingChunk) {
            self.chunks.lock().unwrap().push(c.clone());
        }
        fn error(&self, m: &str) {
            self.errors.lock().unwrap().push(m.to_string());
        }
    }

    fn keep(outbox: &Outbox, seq: u32, offset_ms: u64, language: Option<&str>) {
        outbox
            .put_chunk(
                MTG,
                seq,
                NewChunk { duration_ms: 1_000, offset_ms, bytes: b"webm", pcm: Some(&[0.1; 1_600]), language, activity: None },
            )
            .unwrap();
    }

    #[test]
    fn languages_become_whisper_codes() {
        assert_eq!(whisper_language(Some("en-US")).as_deref(), Some("en"));
        assert_eq!(whisper_language(Some("DE")).as_deref(), Some("de"));
        assert_eq!(whisper_language(Some("pt_BR")).as_deref(), Some("pt"));
        assert_eq!(whisper_language(Some("yue")).as_deref(), Some("yue"));
        assert_eq!(whisper_language(Some("")), None);
        assert_eq!(whisper_language(Some("english")), None);
        assert_eq!(whisper_language(None), None);
    }

    #[test]
    fn segments_are_tidied_into_the_chunk() {
        let out = tidy_segments(
            vec![
                seg(0, 300, "  hello "),
                seg(300, 200, "backwards"),
                seg(900, 1_400, "past the end"),
                seg(1_200, 1_300, "after the end"),
                seg(10, 20, "(music)"),
                seg(10, 20, "   "),
                seg(10, 20, "*coughs*"),
            ],
            1_000,
        );
        assert_eq!(
            out,
            vec![
                seg(0, 300, "hello"),
                seg(300, 300, "backwards"),
                seg(900, 1_000, "past the end"),
                seg(1_000, 1_000, "after the end"),
            ]
        );
        let many: Vec<DeviceSegment> = (0..1_500).map(|i| seg(i, i, "x")).collect();
        assert_eq!(tidy_segments(many, 30_000).len(), MAX_SEGMENTS_PER_CHUNK);
        let long = tidy_segments(vec![seg(0, 1, &"é".repeat(3_000))], 10);
        assert_eq!(long[0].text.chars().count(), MAX_SEGMENT_TEXT);
    }

    #[test]
    fn the_clock_adds_up_the_chunks_before() {
        let mut clock = ChunkClock::starting_at(90_000);
        assert_eq!(clock.take(30_000), 90_000);
        assert_eq!(clock.take(30_000), 120_000);
        assert_eq!(clock.take(12_345), 150_000);
        assert_eq!(clock.take(1), 162_345);
    }

    #[test]
    fn a_job_transcribes_finishes_and_announces_the_chunk() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Outbox::new(dir.path().join("audio"));
        keep(&outbox, 4, 120_000, Some("fr-CA"));
        let provider = Arc::new(Provider { loads: AtomicUsize::new(0), fail: false });
        let mut engine = Engine::new(provider.clone());
        let seen = Seen::default();
        let job = Job { meeting_id: MTG.into(), seq: 4 };

        let chunk = run_job(&outbox, &mut engine, &seen, &job).unwrap();
        assert_eq!(chunk.transcript, TranscriptState::Done);
        let expected = vec![seg(0, 500, "1600 samples"), seg(600, 1_000, "fr")];
        assert_eq!(chunk.segments.as_deref(), Some(&expected[..]));
        assert_eq!(
            seen.transcripts.lock().unwrap().clone(),
            vec![ChunkTranscript {
                meeting_id: MTG.into(),
                seq: 4,
                offset_ms: 120_000,
                duration_ms: 1_000,
                segments: expected.clone(),
                activity: None,
            }]
        );
        assert_eq!(seen.chunks.lock().unwrap().len(), 1);

        // The engine is loaded once; a job already done is skipped.
        keep(&outbox, 5, 121_000, None);
        run_job(&outbox, &mut engine, &seen, &Job { meeting_id: MTG.into(), seq: 5 }).unwrap();
        assert!(run_job(&outbox, &mut engine, &seen, &job).is_none());
        assert_eq!(provider.loads.load(Ordering::SeqCst), 1);
        assert_eq!(seen.chunks.lock().unwrap().len(), 2);
        let auto = seen.transcripts.lock().unwrap()[1].segments[1].text.clone();
        assert_eq!(auto, "auto");
    }

    #[test]
    fn without_an_engine_the_chunk_fails_and_its_audio_is_offered() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Outbox::new(dir.path().join("audio"));
        keep(&outbox, 0, 0, None);
        let mut engine = Engine::new(Arc::new(Provider { loads: AtomicUsize::new(0), fail: true }));
        let seen = Seen::default();
        let chunk = run_job(&outbox, &mut engine, &seen, &Job { meeting_id: MTG.into(), seq: 0 }).unwrap();
        assert_eq!(chunk.transcript, TranscriptState::Failed);
        assert!(seen.transcripts.lock().unwrap().is_empty());
        assert_eq!(seen.chunks.lock().unwrap().len(), 1);
        assert_eq!(seen.errors.lock().unwrap().len(), 1);
        assert_eq!(outbox.read(MTG, 0).unwrap(), b"webm");
    }

    #[test]
    fn the_worker_thread_runs_jobs_in_order_and_resumes_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        keep(&outbox, 0, 0, None);
        keep(&outbox, 1, 1_000, None);
        let seen = Arc::new(Seen::default());
        let worker = TranscribeWorker::start(
            outbox.clone(),
            Arc::new(Provider { loads: AtomicUsize::new(0), fail: false }),
            seen.clone(),
        );
        assert_eq!(worker.resume(&outbox), 2);
        worker.unload();
        worker.shutdown();
        let seqs: Vec<u32> = seen.chunks.lock().unwrap().iter().map(|c| c.seq).collect();
        assert_eq!(seqs, vec![0, 1]);
        assert!(outbox.pending_transcriptions().unwrap().is_empty());
        assert!(!worker.submit(Job { meeting_id: MTG.into(), seq: 0 }), "stopped");
    }
}
