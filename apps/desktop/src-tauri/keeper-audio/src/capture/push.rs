//! A microphone fed from outside the crate (keeper-meetings KG-13): the
//! phones' native recorders.
//!
//! On iOS and Android the app's own plugin (`keeper-mobile-audio`, Swift and
//! Kotlin) opens the microphone, because only native code may record with the
//! screen locked (iOS's `audio` background mode, Android's foreground
//! service). It hands the PCM to Rust in blocks; [`PushInput`] turns each
//! block into 16 kHz mono and pushes it into the mic's [`SourceBuffer`], and
//! from there the recording is the desktop's: the mixer, the 30-second Opus
//! chunks, the outbox.
//!
//! ```text
//!  native recorder ─ PCM16LE at its own rate ─▶ PushInput::push_pcm16le
//!                                                 └─ to f32, resample to 16 kHz
//!                                                    ─▶ SourceBuffer ─▶ mixer
//! ```
//!
//! [`PushOpener`] is the [`SourceOpener`]: opening the mic attaches the
//! buffer and starts the native recorder ([`NativeMic::start`]); closing it
//! stops the recorder and detaches. There is no system audio: a phone gives
//! no app another app's audio.

use std::sync::{Arc, Mutex};

use super::{Source, SourceOpener, SystemAudioUnavailable, UnavailableReason};
use crate::mix::SourceBuffer;
use crate::resample::Resampler;
use crate::SAMPLE_RATE;

/// The rates a native recorder may report; anything else is refused (a
/// garbled block must not reach the resampler as a rate of 0 or 10 MHz).
pub const MIN_PUSH_RATE: u32 = 8_000;
pub const MAX_PUSH_RATE: u32 = 192_000;

/// Little-endian signed 16-bit samples as floats (−1…1), the inverse of
/// [`crate::float_to_i16`]. A trailing odd byte is ignored.
pub fn pcm16le_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(2)
        .map(|b| {
            let v = i16::from_le_bytes([b[0], b[1]]);
            if v < 0 {
                f32::from(v) / 32768.0
            } else {
                f32::from(v) / 32767.0
            }
        })
        .collect()
}

#[derive(Default)]
struct PushState {
    buffer: Option<Arc<SourceBuffer>>,
    /// The resampler for the rate the recorder last reported.
    resampler: Option<(u32, Resampler)>,
    scratch: Vec<f32>,
}

/// Where a native recorder's blocks go. Shared between the recorder's
/// callback (any thread) and the [`PushOpener`].
#[derive(Default)]
pub struct PushInput {
    state: Mutex<PushState>,
}

impl PushInput {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Start delivering into `buffer` (a new recording: the resampler starts afresh).
    pub fn attach(&self, buffer: Arc<SourceBuffer>) {
        let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        s.buffer = Some(buffer);
        s.resampler = None;
    }

    /// Stop delivering; blocks that still arrive are dropped.
    pub fn detach(&self) {
        let mut s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        s.buffer = None;
        s.resampler = None;
    }

    pub fn is_attached(&self) -> bool {
        self.state.lock().map(|s| s.buffer.is_some()).unwrap_or(false)
    }

    /// One block of mono PCM16LE at `sample_rate`. Returns the 16 kHz samples
    /// pushed (0 when nothing is attached, or the rate is out of range).
    pub fn push_pcm16le(&self, bytes: &[u8], sample_rate: u32) -> usize {
        self.push_f32(&pcm16le_to_f32(bytes), sample_rate)
    }

    /// One block of mono float samples at `sample_rate`.
    pub fn push_f32(&self, samples: &[f32], sample_rate: u32) -> usize {
        if !(MIN_PUSH_RATE..=MAX_PUSH_RATE).contains(&sample_rate) || samples.is_empty() {
            return 0;
        }
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let s = &mut *guard;
        let Some(buffer) = s.buffer.clone() else { return 0 };
        // A recorder that changes rate mid-way (a route change on iOS) gets a
        // fresh resampler; the half-sample of state the old one held is lost.
        if s.resampler.as_ref().map(|(rate, _)| *rate) != Some(sample_rate) {
            s.resampler = Some((sample_rate, Resampler::new(sample_rate, SAMPLE_RATE)));
        }
        let (_, resampler) = s.resampler.as_mut().expect("set above");
        s.scratch.clear();
        resampler.process(samples, &mut s.scratch);
        buffer.push(&s.scratch);
        s.scratch.len()
    }
}

/// The native recorder, as the opener drives it. `start` returns once the
/// recorder runs (or why it cannot: no permission, no microphone); `stop`
/// returns once it has stopped.
pub trait NativeMic: Send + Sync + 'static {
    fn start(&self) -> Result<(), String>;
    fn stop(&self);
}

/// The phones' [`SourceOpener`]: the native microphone, no system audio.
pub struct PushOpener {
    input: Arc<PushInput>,
    native: Arc<dyn NativeMic>,
}

impl PushOpener {
    pub fn new(input: Arc<PushInput>, native: Arc<dyn NativeMic>) -> Self {
        PushOpener { input, native }
    }
}

/// Why a phone records no system audio.
pub const NO_SYSTEM_AUDIO_ON_PHONES: &str = "a phone gives no app another app's audio; the microphone is recorded";

impl SourceOpener for PushOpener {
    fn open_mic(&self, buffer: Arc<SourceBuffer>) -> Result<Source, String> {
        self.input.attach(buffer);
        if let Err(e) = self.native.start() {
            self.input.detach();
            // MixedCapture says "microphone: …" in front of it.
            return Err(e);
        }
        let input = self.input.clone();
        let native = self.native.clone();
        Ok(Source::new(move || {
            native.stop();
            input.detach();
        }))
    }

    fn open_system(&self, _buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable> {
        Err(SystemAudioUnavailable::new(UnavailableReason::Unsupported, NO_SYSTEM_AUDIO_ON_PHONES))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::{Capture, CaptureOptions, FrameSink, MixedCapture};
    use crate::float_to_i16;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    fn pcm(samples: &[f32]) -> Vec<u8> {
        samples.iter().flat_map(|&x| float_to_i16(x).to_le_bytes()).collect()
    }

    #[test]
    fn pcm16le_round_trips_through_the_browsers_conversion() {
        let xs = [0.0, 0.5, -0.5, 1.0, -1.0, 0.25];
        let back = pcm16le_to_f32(&pcm(&xs));
        for (a, b) in xs.iter().zip(&back) {
            assert!((a - b).abs() < 1.0 / 16_000.0, "{a} vs {b}");
        }
        // A trailing odd byte is not a sample.
        assert_eq!(pcm16le_to_f32(&[0, 0, 7]).len(), 1);
    }

    #[test]
    fn nothing_is_pushed_until_attached_or_after_detach() {
        let input = PushInput::new();
        assert_eq!(input.push_pcm16le(&pcm(&[0.1; 160]), 16_000), 0);
        let buffer = Arc::new(SourceBuffer::new());
        input.attach(buffer.clone());
        assert_eq!(input.push_pcm16le(&pcm(&[0.1; 160]), 16_000), 160);
        input.detach();
        assert_eq!(input.push_pcm16le(&pcm(&[0.1; 160]), 16_000), 0);
        assert_eq!(buffer.len(), 160);
    }

    #[test]
    fn other_rates_are_resampled_to_16k_and_bad_rates_refused() {
        let input = PushInput::new();
        let buffer = Arc::new(SourceBuffer::new());
        input.attach(buffer.clone());
        // One second at 48 kHz (iOS's usual hardware rate), in 10 ms blocks.
        let mut pushed = 0;
        for _ in 0..100 {
            pushed += input.push_f32(&[0.2; 480], 48_000);
        }
        assert!((15_900..=16_000).contains(&pushed), "{pushed}");
        assert_eq!(buffer.len(), pushed);
        // Then the route changes to 44.1 kHz: a fresh resampler, still 16 kHz out.
        let more = input.push_f32(&[0.2; 4_410], 44_100);
        assert!((1_590..=1_600).contains(&more), "{more}");
        assert_eq!(input.push_f32(&[0.2; 10], 0), 0);
        assert_eq!(input.push_f32(&[0.2; 10], 10_000_000), 0);
    }

    struct FakeNative {
        input: Arc<PushInput>,
        refuse: bool,
        running: Arc<AtomicBool>,
        started: AtomicUsize,
        stopped: AtomicUsize,
        feeder: Mutex<Option<std::thread::JoinHandle<()>>>,
    }

    impl NativeMic for FakeNative {
        fn start(&self) -> Result<(), String> {
            if self.refuse {
                return Err("permission denied".into());
            }
            self.started.fetch_add(1, Ordering::SeqCst);
            self.running.store(true, Ordering::SeqCst);
            let input = self.input.clone();
            let running = self.running.clone();
            // 48 kHz PCM16LE in 20 ms blocks, as the iOS tap delivers it.
            *self.feeder.lock().unwrap() = Some(std::thread::spawn(move || {
                let started = Instant::now();
                let mut sent: u64 = 0;
                while running.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(20));
                    let due = started.elapsed().as_micros() as u64 * 48 / 1_000;
                    if due > sent {
                        let n = (due - sent) as usize;
                        input.push_pcm16le(&pcm(&vec![0.3; n]), 48_000);
                        sent = due;
                    }
                }
            }));
            Ok(())
        }
        fn stop(&self) {
            self.running.store(false, Ordering::SeqCst);
            if let Some(h) = self.feeder.lock().unwrap().take() {
                let _ = h.join();
            }
            self.stopped.fetch_add(1, Ordering::SeqCst);
        }
    }

    struct Count(Arc<Mutex<(usize, f32, bool)>>);
    impl FrameSink for Count {
        fn frames(&mut self, samples: &[f32]) {
            let mut c = self.0.lock().unwrap();
            c.0 += samples.len();
            c.1 = c.1.max(samples.iter().cloned().fold(0.0, f32::max));
        }
        fn end(&mut self) {
            self.0.lock().unwrap().2 = true;
        }
    }

    fn fake(input: &Arc<PushInput>, refuse: bool) -> Arc<FakeNative> {
        Arc::new(FakeNative {
            input: input.clone(),
            refuse,
            running: Arc::new(AtomicBool::new(false)),
            started: AtomicUsize::new(0),
            stopped: AtomicUsize::new(0),
            feeder: Mutex::new(None),
        })
    }

    #[test]
    fn a_pushed_mic_records_through_the_mixer_with_no_system_audio() {
        let input = PushInput::new();
        let native = fake(&input, false);
        let mut capture = MixedCapture::with_opener(Box::new(PushOpener::new(input.clone(), native.clone())));
        let seen = Arc::new(Mutex::new((0usize, 0.0f32, false)));
        let report = capture
            .start(CaptureOptions { mic: true, system: true }, Box::new(Count(seen.clone())))
            .unwrap();
        assert!(report.mic && !report.system);
        assert_eq!(report.system_unavailable.unwrap().reason, UnavailableReason::Unsupported);
        std::thread::sleep(Duration::from_millis(500));
        capture.stop();

        assert_eq!(native.started.load(Ordering::SeqCst), 1);
        assert_eq!(native.stopped.load(Ordering::SeqCst), 1);
        assert!(!input.is_attached());
        let (n, peak, ended) = *seen.lock().unwrap();
        assert!(ended);
        // About 8 000 for 500 ms; a busy macOS runner oversleeps and stops
        // late (11 298 and 11 398 seen in CI), so the bound is loose: the
        // test is that the mic flows and stops, not the scheduler's accuracy.
        assert!((5_000..=16_000).contains(&n), "{n} samples at 16 kHz");
        assert!((peak - 0.3).abs() < 0.01, "the mic's level came through: {peak}");
    }

    #[test]
    fn a_refused_mic_is_an_error_and_leaves_nothing_attached() {
        let input = PushInput::new();
        let native = fake(&input, true);
        let mut capture = MixedCapture::with_opener(Box::new(PushOpener::new(input.clone(), native)));
        let seen = Arc::new(Mutex::new((0usize, 0.0f32, false)));
        let err = capture
            .start(CaptureOptions { mic: true, system: false }, Box::new(Count(seen)))
            .unwrap_err();
        assert_eq!(err.to_string(), "capture: microphone: permission denied");
        assert!(!input.is_attached());
        assert!(!capture.is_running());
    }
}
