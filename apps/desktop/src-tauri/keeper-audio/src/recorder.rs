//! A meeting's recording: the capture's frames, cut into chunks that go to
//! the outbox, and 250 ms PCM frames for the live transcript.
//!
//! [`ChunkSink`] is the [`FrameSink`]: on the mixer thread it feeds the
//! [`Chunker`], keeps each finished chunk on disk as
//! `<meetingId>/<first_seq + index>.webm`, and tells [`RecorderEvents`]; it
//! also frames the same samples as PCM16LE for the live socket and keeps the
//! input level. [`Recorder`] pairs it with a [`Capture`].

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use crate::capture::{Capture, CaptureOptions, CaptureReport, FrameSink, MixedCapture};
use crate::encoder::Chunker;
use crate::mix::level;
use crate::outbox::{is_meeting_id, Outbox, PendingChunk};
use crate::{float_to_i16, AudioError, PCM_FRAME_SAMPLES};

/// What a recording tells the app (on the mixer thread).
pub trait RecorderEvents: Send + Sync + 'static {
    /// A chunk is on disk, waiting for upload.
    fn chunk(&self, chunk: &PendingChunk);
    /// 250 ms of the mix as PCM16LE (the live transcript's frame).
    fn pcm(&self, frame: &[u8]);
    /// Something went wrong that the recording survives (a chunk not kept).
    fn error(&self, message: &str);
}

/// The input level, shared with whoever asks for it.
#[derive(Clone, Default)]
pub struct Level(Arc<AtomicU32>);

impl Level {
    pub fn get(&self) -> f32 {
        f32::from_bits(self.0.load(Ordering::Relaxed))
    }
    fn set(&self, v: f32) {
        self.0.store(v.to_bits(), Ordering::Relaxed);
    }
}

/// The recording's [`FrameSink`].
pub struct ChunkSink<E: RecorderEvents> {
    meeting_id: String,
    first_seq: u32,
    chunker: Chunker,
    outbox: Arc<Outbox>,
    events: Arc<E>,
    pcm: Vec<f32>,
    level: Level,
}

impl<E: RecorderEvents> ChunkSink<E> {
    pub fn new(meeting_id: &str, first_seq: u32, outbox: Arc<Outbox>, events: Arc<E>, level: Level) -> Self {
        Self::with_chunker(meeting_id, first_seq, Chunker::new(), outbox, events, level)
    }

    pub fn with_chunker(
        meeting_id: &str,
        first_seq: u32,
        chunker: Chunker,
        outbox: Arc<Outbox>,
        events: Arc<E>,
        level: Level,
    ) -> Self {
        ChunkSink {
            meeting_id: meeting_id.to_string(),
            first_seq,
            chunker,
            outbox,
            events,
            pcm: Vec::with_capacity(PCM_FRAME_SAMPLES),
            level,
        }
    }

    fn keep(&self, chunk: crate::encoder::EncodedChunk) {
        let seq = self.first_seq.saturating_add(chunk.index);
        match self.outbox.put(&self.meeting_id, seq, chunk.duration_ms, &chunk.bytes) {
            Ok(pending) => self.events.chunk(&pending),
            Err(e) => self.events.error(&format!("chunk {seq} was not kept: {e}")),
        }
    }

    fn send_pcm(&mut self) {
        let mut bytes = Vec::with_capacity(self.pcm.len() * 2);
        for &x in &self.pcm {
            bytes.extend_from_slice(&float_to_i16(x).to_le_bytes());
        }
        self.pcm.clear();
        self.events.pcm(&bytes);
    }
}

impl<E: RecorderEvents> FrameSink for ChunkSink<E> {
    fn frames(&mut self, samples: &[f32]) {
        self.level.set(level(samples));
        match self.chunker.push(samples) {
            Ok(done) => {
                for chunk in done {
                    self.keep(chunk);
                }
            }
            Err(e) => self.events.error(&format!("encoding: {e}")),
        }
        let mut rest = samples;
        while !rest.is_empty() {
            let take = (PCM_FRAME_SAMPLES - self.pcm.len()).min(rest.len());
            self.pcm.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
            if self.pcm.len() == PCM_FRAME_SAMPLES {
                self.send_pcm();
            }
        }
    }

    fn end(&mut self) {
        match self.chunker.finish() {
            Ok(Some(chunk)) => self.keep(chunk),
            Ok(None) => {}
            Err(e) => self.events.error(&format!("encoding the last chunk: {e}")),
        }
        if !self.pcm.is_empty() {
            self.send_pcm();
        }
        self.level.set(0.0);
    }
}

/// One meeting being recorded.
pub struct Recorder {
    meeting_id: String,
    capture: Box<dyn Capture>,
    report: CaptureReport,
    level: Level,
}

impl Recorder {
    /// Start recording `meeting_id` on this platform's sources; chunks are
    /// numbered from `first_seq`.
    pub fn start<E: RecorderEvents>(
        meeting_id: &str,
        first_seq: u32,
        opts: CaptureOptions,
        outbox: Arc<Outbox>,
        events: Arc<E>,
    ) -> Result<Recorder, AudioError> {
        Self::start_with(Box::new(MixedCapture::new()), meeting_id, first_seq, opts, outbox, events)
    }

    /// The same, on another capture (the tests' fakes).
    pub fn start_with<E: RecorderEvents>(
        mut capture: Box<dyn Capture>,
        meeting_id: &str,
        first_seq: u32,
        opts: CaptureOptions,
        outbox: Arc<Outbox>,
        events: Arc<E>,
    ) -> Result<Recorder, AudioError> {
        if !is_meeting_id(meeting_id) {
            return Err(AudioError::BadKey(format!("not a meeting id: {meeting_id:?}")));
        }
        let level = Level::default();
        let sink = ChunkSink::new(meeting_id, first_seq, outbox, events, level.clone());
        let report = capture.start(opts, Box::new(sink))?;
        Ok(Recorder { meeting_id: meeting_id.to_string(), capture, report, level })
    }

    pub fn meeting_id(&self) -> &str {
        &self.meeting_id
    }

    pub fn report(&self) -> &CaptureReport {
        &self.report
    }

    pub fn level(&self) -> f32 {
        self.level.get()
    }

    /// Stop; returns once the last chunk is on disk and its event sent.
    pub fn stop(mut self) {
        self.capture.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::SystemAudioUnavailable;
    use std::sync::Mutex;

    const MTG: &str = "mtg_0123456789abcdef0123456789abcdef";

    #[derive(Default)]
    struct Seen {
        chunks: Mutex<Vec<PendingChunk>>,
        pcm: Mutex<Vec<usize>>,
        errors: Mutex<Vec<String>>,
    }

    impl RecorderEvents for Seen {
        fn chunk(&self, chunk: &PendingChunk) {
            self.chunks.lock().unwrap().push(chunk.clone());
        }
        fn pcm(&self, frame: &[u8]) {
            self.pcm.lock().unwrap().push(frame.len());
        }
        fn error(&self, message: &str) {
            self.errors.lock().unwrap().push(message.to_string());
        }
    }

    #[test]
    fn chunks_are_kept_under_their_seq_and_announced() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let mut sink = ChunkSink::with_chunker(
            MTG,
            5,
            Chunker::with_chunk_samples(8_000),
            outbox.clone(),
            seen.clone(),
            Level::default(),
        );
        // 1.3 s of a quiet tone, in mixer-sized blocks.
        let audio: Vec<f32> = (0..20_800).map(|i| (i as f32 * 0.05).sin() * 0.2).collect();
        for block in audio.chunks(320 * 3 + 17) {
            sink.frames(block);
        }
        sink.end();

        let chunks = seen.chunks.lock().unwrap().clone();
        let seqs: Vec<u32> = chunks.iter().map(|c| c.seq).collect();
        assert_eq!(seqs, vec![5, 6, 7]);
        let durations: Vec<u32> = chunks.iter().map(|c| c.duration_ms).collect();
        assert_eq!(durations, vec![500, 500, 300]);
        assert!(seen.errors.lock().unwrap().is_empty());
        assert_eq!(outbox.pending().unwrap().len(), 3);
        let file = outbox.read(MTG, 7).unwrap();
        assert_eq!(&file[..4], &[0x1A, 0x45, 0xDF, 0xA3]);

        // PCM: 250 ms frames (8000 bytes), the last one partial.
        let pcm = seen.pcm.lock().unwrap().clone();
        assert_eq!(pcm.len(), 6);
        assert!(pcm[..5].iter().all(|&n| n == 8_000));
        assert_eq!(pcm[5], 800 * 2);
    }

    /// A capture that hands a fixed recording to the sink on stop.
    struct Canned {
        samples: Vec<f32>,
        sink: Option<Box<dyn FrameSink>>,
    }

    impl Capture for Canned {
        fn start(&mut self, opts: CaptureOptions, sink: Box<dyn FrameSink>) -> Result<CaptureReport, AudioError> {
            self.sink = Some(sink);
            Ok(CaptureReport {
                mic: opts.mic,
                system: false,
                mic_error: None,
                system_unavailable: Some(SystemAudioUnavailable::new(
                    crate::capture::UnavailableReason::Unsupported,
                    "canned",
                )),
            })
        }
        fn stop(&mut self) {
            if let Some(mut sink) = self.sink.take() {
                sink.frames(&self.samples);
                sink.end();
            }
        }
    }

    #[test]
    fn stop_returns_after_the_last_chunk_is_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let capture = Box::new(Canned { samples: vec![0.1; 16_000 * 2], sink: None });
        let recorder = Recorder::start_with(
            capture,
            MTG,
            0,
            CaptureOptions { mic: true, system: true },
            outbox.clone(),
            seen.clone(),
        )
        .unwrap();
        assert_eq!(recorder.meeting_id(), MTG);
        assert!(recorder.report().system_unavailable.is_some());
        recorder.stop();
        let p = outbox.pending().unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].duration_ms, 2_000);
        assert_eq!(seen.chunks.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_bad_meeting_id_does_not_start() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let capture = Box::new(Canned { samples: vec![], sink: None });
        let started = Recorder::start_with(
            capture,
            "../../etc",
            0,
            CaptureOptions { mic: true, system: false },
            outbox,
            Arc::new(Seen::default()),
        );
        assert!(matches!(started, Err(AudioError::BadKey(_))));
    }
}
