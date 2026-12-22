//! A meeting's recording: the capture's frames, cut into chunks that go to
//! the outbox, and 250 ms PCM frames for the live transcript.
//!
//! [`ChunkSink`] is the [`FrameSink`]: on the mixer thread it feeds the
//! [`Chunker`], keeps each finished chunk on disk as
//! `<meetingId>/<first_seq + index>.webm`, and tells [`RecorderEvents`]; it
//! also frames the same samples as PCM16LE for the live socket and keeps the
//! input level. [`Recorder`] pairs it with a [`Capture`].
//!
//! KG-12: with a [`TranscribeTap`], the sink also holds each chunk's samples
//! (cut at the same sample count as the encoder), keeps them beside the
//! chunk and queues the chunk on the transcription worker; such a chunk is
//! announced by the worker once transcribed, not here. Every chunk's offset
//! on the meeting's clock (the tap's first offset, then the durations of the
//! chunks before it) is kept with it.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use crate::activity::{ActivityMeter, AudioSource};
use crate::capture::{Capture, CaptureOptions, CaptureReport, FrameSink, MixedCapture};
use crate::encoder::{Chunker, EncodedChunk};
use crate::mix::level;
use crate::outbox::{is_meeting_id, NewChunk, Outbox, PendingChunk};
use crate::transcribe::{ChunkClock, Job, TranscribeWorker};
use crate::{float_to_i16, AudioError, PCM_FRAME_SAMPLES};

/// What a recording tells the app (on the mixer thread).
pub trait RecorderEvents: Send + Sync + 'static {
    /// A chunk is on disk, waiting for upload.
    fn chunk(&self, chunk: &PendingChunk);
    /// 250 ms of the mix as PCM16LE (the live transcript's frame). KV-2:
    /// `source` is `None` for a recording of one source, else the source that
    /// was active for most of the frame, if one was.
    fn pcm(&self, frame: &[u8], source: Option<Option<AudioSource>>);
    /// Something went wrong that the recording survives (a chunk not kept).
    fn error(&self, message: &str);
}

/// KG-12: transcribe this recording's chunks on the device.
#[derive(Clone)]
pub struct TranscribeTap {
    pub worker: Arc<TranscribeWorker>,
    /// The meeting's language (BCP 47), or `None` to detect it.
    pub language: Option<String>,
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
    /// KG-12: where the next chunk starts on the meeting's clock.
    clock: ChunkClock,
    /// KG-12: the transcription tap, and the samples not yet in a kept chunk.
    transcribe: Option<TranscribeTap>,
    held: Vec<f32>,
    /// KV-2: set once both sources are being recorded.
    activity: Option<ActivityMeter>,
    /// Samples in the chunks kept so far, and in the PCM frames sent so far.
    chunked: u64,
    framed: u64,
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
            clock: ChunkClock::default(),
            transcribe: None,
            held: Vec::new(),
            activity: None,
            chunked: 0,
            framed: 0,
        }
    }

    /// KG-12: chunks start at `offset_ms` on the meeting's clock; with a tap,
    /// each is transcribed on the device.
    pub fn transcribing(mut self, offset_ms: u64, tap: Option<TranscribeTap>) -> Self {
        self.clock = ChunkClock::starting_at(offset_ms);
        self.transcribe = tap;
        self
    }

    fn keep(&mut self, chunk: EncodedChunk) {
        let seq = self.first_seq.saturating_add(chunk.index);
        let offset_ms = self.clock.take(chunk.duration_ms);
        // This chunk's samples: the first `chunk.samples` held.
        let samples: Option<Vec<f32>> = self.transcribe.as_ref().map(|_| {
            let n = chunk.samples.min(self.held.len());
            self.held.drain(..n).collect()
        });
        let language = self.transcribe.as_ref().and_then(|t| t.language.clone());
        let (from, to) = (self.chunked, self.chunked + chunk.samples as u64);
        self.chunked = to;
        let activity = self.activity.as_mut().map(|meter| meter.take(from, to));
        let new = NewChunk {
            duration_ms: chunk.duration_ms,
            offset_ms,
            bytes: &chunk.bytes,
            pcm: samples.as_deref(),
            language: language.as_deref(),
            activity: activity.as_deref(),
        };
        match self.outbox.put_chunk(&self.meeting_id, seq, new) {
            Ok(pending) => {
                let queued = self.transcribe.as_ref().is_some_and(|tap| {
                    tap.worker.submit(Job { meeting_id: self.meeting_id.clone(), seq })
                });
                if queued {
                    // The worker announces it once transcribed.
                    return;
                }
                if self.transcribe.is_some() {
                    // No worker after all: the audio goes up as before.
                    match self.outbox.finish_transcript(&self.meeting_id, seq, Err(())) {
                        Ok(Some(failed)) => self.events.chunk(&failed),
                        _ => self.events.chunk(&pending),
                    }
                    return;
                }
                self.events.chunk(&pending);
            }
            Err(e) => self.events.error(&format!("chunk {seq} was not kept: {e}")),
        }
    }

    fn send_pcm(&mut self) {
        let mut bytes = Vec::with_capacity(self.pcm.len() * 2);
        for &x in &self.pcm {
            bytes.extend_from_slice(&float_to_i16(x).to_le_bytes());
        }
        let (from, to) = (self.framed, self.framed + self.pcm.len() as u64);
        self.framed = to;
        self.pcm.clear();
        self.events.pcm(&bytes, self.activity.as_ref().map(|meter| meter.source_of(from, to)));
    }
}

impl<E: RecorderEvents> FrameSink for ChunkSink<E> {
    fn sources(&mut self, mic: &[f32], call: &[f32]) {
        self.activity.get_or_insert_with(ActivityMeter::default).push(mic, call);
    }

    fn frames(&mut self, samples: &[f32]) {
        self.level.set(level(samples));
        if self.transcribe.is_some() {
            self.held.extend_from_slice(samples);
        }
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
        if let Some(meter) = self.activity.as_mut() {
            meter.finish();
        }
        match self.chunker.finish() {
            Ok(Some(chunk)) => self.keep(chunk),
            Ok(None) => {}
            Err(e) => self.events.error(&format!("encoding the last chunk: {e}")),
        }
        self.held.clear();
        if !self.pcm.is_empty() {
            self.send_pcm();
        }
        self.level.set(0.0);
    }
}

/// How a recording runs beyond its sources (KG-12).
#[derive(Clone, Default)]
pub struct RecordingOptions {
    /// Where the first chunk starts on the meeting's clock (the page's word).
    pub offset_ms: u64,
    /// Transcribe each chunk on the device.
    pub transcribe: Option<TranscribeTap>,
}

/// One meeting being recorded.
pub struct Recorder {
    meeting_id: String,
    capture: Box<dyn Capture>,
    report: CaptureReport,
    level: Level,
    transcribing: bool,
}

impl Recorder {
    /// Start recording `meeting_id` on this platform's sources; chunks are
    /// numbered from `first_seq`.
    pub fn start<E: RecorderEvents>(
        meeting_id: &str,
        first_seq: u32,
        opts: CaptureOptions,
        recording: RecordingOptions,
        outbox: Arc<Outbox>,
        events: Arc<E>,
    ) -> Result<Recorder, AudioError> {
        Self::start_with(Box::new(MixedCapture::new()), meeting_id, first_seq, opts, recording, outbox, events)
    }

    /// The same, on another capture (the tests' fakes).
    pub fn start_with<E: RecorderEvents>(
        mut capture: Box<dyn Capture>,
        meeting_id: &str,
        first_seq: u32,
        opts: CaptureOptions,
        recording: RecordingOptions,
        outbox: Arc<Outbox>,
        events: Arc<E>,
    ) -> Result<Recorder, AudioError> {
        if !is_meeting_id(meeting_id) {
            return Err(AudioError::BadKey(format!("not a meeting id: {meeting_id:?}")));
        }
        let level = Level::default();
        let transcribing = recording.transcribe.is_some();
        let sink = ChunkSink::new(meeting_id, first_seq, outbox, events, level.clone())
            .transcribing(recording.offset_ms, recording.transcribe);
        let report = capture.start(opts, Box::new(sink))?;
        Ok(Recorder { meeting_id: meeting_id.to_string(), capture, report, level, transcribing })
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

    /// KG-12: this recording's chunks are transcribed on the device.
    pub fn transcribing(&self) -> bool {
        self.transcribing
    }

    /// Stop; returns once the last chunk is on disk and its event sent (or,
    /// when transcribing, queued on the worker).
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
        sources: Mutex<Vec<Option<Option<AudioSource>>>>,
        errors: Mutex<Vec<String>>,
    }

    impl RecorderEvents for Seen {
        fn chunk(&self, chunk: &PendingChunk) {
            self.chunks.lock().unwrap().push(chunk.clone());
        }
        fn pcm(&self, frame: &[u8], source: Option<Option<AudioSource>>) {
            self.pcm.lock().unwrap().push(frame.len());
            self.sources.lock().unwrap().push(source);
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

    #[test]
    fn two_sources_say_who_was_loud_with_each_chunk_and_frame() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let mut sink =
            ChunkSink::with_chunker(MTG, 0, Chunker::with_chunk_samples(16_000), outbox.clone(), seen.clone(), Level::default());
        // 1.5 s of the member, then 0.5 s of the call: two chunks of a second.
        let mut feed = |mic: f32, call: f32, samples: usize| {
            for _ in 0..samples / 320 {
                sink.sources(&[mic; 320], &[call; 320]);
                sink.frames(&[mic + call; 320]);
            }
        };
        feed(0.2, 0.0, 24_000);
        feed(0.0, 0.2, 8_000);
        sink.end();
        let part = |from_ms, to_ms, source| crate::activity::Activity { from_ms, to_ms, source };
        let expected = vec![
            Some(vec![part(0, 1_000, AudioSource::Mic)]),
            Some(vec![part(0, 500, AudioSource::Mic), part(500, 1_000, AudioSource::Call)]),
        ];
        let announced: Vec<_> = seen.chunks.lock().unwrap().iter().map(|c| c.activity.clone()).collect();
        assert_eq!(announced, expected);
        // It is on disk with the chunk, for a page that reads it later.
        let kept: Vec<_> = outbox.pending().unwrap().into_iter().map(|c| c.activity).collect();
        assert_eq!(kept, expected);
        let sources = seen.sources.lock().unwrap().clone();
        let (mic, call) = (Some(Some(AudioSource::Mic)), Some(Some(AudioSource::Call)));
        assert_eq!(sources, vec![mic, mic, mic, mic, mic, mic, call, call]);
    }

    #[test]
    fn one_source_says_nothing_about_who_was_loud() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let mut sink = ChunkSink::new(MTG, 0, outbox, seen.clone(), Level::default());
        sink.frames(&[0.2; 8_000]);
        sink.end();
        assert_eq!(seen.chunks.lock().unwrap()[0].activity, None);
        assert!(seen.sources.lock().unwrap().iter().all(Option::is_none));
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
            RecordingOptions::default(),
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
            RecordingOptions::default(),
            outbox,
            Arc::new(Seen::default()),
        );
        assert!(matches!(started, Err(AudioError::BadKey(_))));
    }

    // ── KG-12 ──

    use crate::transcribe::{
        ChunkTranscript, DeviceSegment, SpeechToText, SttProvider, TranscriptEvents, TranscriptState,
    };

    /// Reports how many samples each chunk held, so the cut can be checked.
    struct Counter;
    impl SpeechToText for Counter {
        fn transcribe(&mut self, pcm: &[f32], _language: Option<&str>) -> Result<Vec<DeviceSegment>, String> {
            Ok(vec![DeviceSegment { start_ms: 0, end_ms: 10, text: pcm.len().to_string() }])
        }
    }
    struct CounterProvider;
    impl SttProvider for CounterProvider {
        fn load(&self) -> Result<Box<dyn SpeechToText>, String> {
            Ok(Box::new(Counter))
        }
    }

    #[derive(Default)]
    struct Heard {
        transcripts: Mutex<Vec<ChunkTranscript>>,
        chunks: Mutex<Vec<PendingChunk>>,
    }
    impl TranscriptEvents for Heard {
        fn segments(&self, t: &ChunkTranscript) {
            self.transcripts.lock().unwrap().push(t.clone());
        }
        fn chunk(&self, c: &PendingChunk) {
            self.chunks.lock().unwrap().push(c.clone());
        }
        fn error(&self, _m: &str) {}
    }

    #[test]
    fn every_chunk_carries_its_offset_on_the_meetings_clock() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let mut sink = ChunkSink::with_chunker(MTG, 2, Chunker::with_chunk_samples(8_000), outbox, seen.clone(), Level::default())
            .transcribing(60_000, None);
        for block in vec![0.1f32; 20_800].chunks(777) {
            sink.frames(block);
        }
        sink.end();
        let offsets: Vec<(u32, u64, TranscriptState)> =
            seen.chunks.lock().unwrap().iter().map(|c| (c.seq, c.offset_ms, c.transcript)).collect();
        assert_eq!(
            offsets,
            vec![(2, 60_000, TranscriptState::Off), (3, 60_500, TranscriptState::Off), (4, 61_000, TranscriptState::Off)]
        );
    }

    #[test]
    fn with_a_tap_each_chunk_is_transcribed_from_exactly_its_own_samples() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let heard = Arc::new(Heard::default());
        let worker = Arc::new(TranscribeWorker::start(outbox.clone(), Arc::new(CounterProvider), heard.clone()));
        let tap = TranscribeTap { worker: worker.clone(), language: Some("en".into()) };
        let mut sink = ChunkSink::with_chunker(
            MTG,
            0,
            Chunker::with_chunk_samples(8_000),
            outbox.clone(),
            seen.clone(),
            Level::default(),
        )
        .transcribing(0, Some(tap));
        // 1.3 s, in odd blocks.
        for block in vec![0.2f32; 20_800].chunks(1_001) {
            sink.frames(block);
        }
        sink.end();
        worker.shutdown();

        // Not announced by the recorder: by the worker, once transcribed.
        assert!(seen.chunks.lock().unwrap().is_empty());
        let chunks = heard.chunks.lock().unwrap().clone();
        assert_eq!(chunks.iter().map(|c| c.seq).collect::<Vec<_>>(), vec![0, 1, 2]);
        assert!(chunks.iter().all(|c| c.transcript == TranscriptState::Done));
        let counts: Vec<String> =
            heard.transcripts.lock().unwrap().iter().map(|t| t.segments[0].text.clone()).collect();
        assert_eq!(counts, vec!["8000", "8000", "4800"]);
        let offsets: Vec<u64> = heard.transcripts.lock().unwrap().iter().map(|t| t.offset_ms).collect();
        assert_eq!(offsets, vec![0, 500, 1_000]);
        // The PCM is gone; the audio waits for the page's acknowledgement.
        assert!(outbox.pending_transcriptions().unwrap().is_empty());
        assert_eq!(outbox.pending().unwrap().len(), 3);
    }

    #[test]
    fn with_a_stopped_worker_the_chunk_falls_back_to_upload() {
        let dir = tempfile::tempdir().unwrap();
        let outbox = Arc::new(Outbox::new(dir.path().join("audio")));
        let seen = Arc::new(Seen::default());
        let worker = Arc::new(TranscribeWorker::start(outbox.clone(), Arc::new(CounterProvider), Arc::new(Heard::default())));
        worker.shutdown();
        let tap = TranscribeTap { worker, language: None };
        let mut sink = ChunkSink::with_chunker(MTG, 0, Chunker::with_chunk_samples(8_000), outbox, seen.clone(), Level::default())
            .transcribing(0, Some(tap));
        sink.frames(&[0.1; 8_000]);
        sink.end();
        let chunks = seen.chunks.lock().unwrap().clone();
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].transcript, TranscriptState::Failed);
    }
}
