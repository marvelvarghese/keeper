//! Capture: the sources, and the mixer that turns them into one stream of
//! 16 kHz mono frames.
//!
//! [`Capture`] is the seam: `start(mic, system)` delivers frames to a
//! [`FrameSink`] until `stop`. [`MixedCapture`] is the one implementation;
//! what differs per platform is only how a source is opened, behind
//! [`SourceOpener`]:
//!
//! | platform | microphone | system audio |
//! |---|---|---|
//! | macOS 13+ | cpal (CoreAudio) | ScreenCaptureKit, audio only (`macos.rs`) |
//! | Windows | cpal (WASAPI) | WASAPI loopback on the default output, through cpal (`windows.rs`) |
//! | Linux | cpal (ALSA) | a "monitor" input if cpal lists one (PipeWire/Pulse through ALSA), else unavailable (`linux.rs`) |
//!
//! Each source down-mixes and resamples on its own audio thread and pushes
//! into its own [`SourceBuffer`]; the mixer thread, paced by the wall clock
//! and running [`MIX_DELAY_MS`] behind it so the sources' bursts have
//! arrived, takes the same count from each and sums them.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::mix::{mix, mix_two, SourceBuffer};
use crate::{AudioError, SAMPLE_RATE};

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod cpal_input;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
// The phones' microphone, fed by the app's native plugin (KG-13). Plain
// Rust, so it compiles (and is tested) everywhere.
pub mod push;
#[cfg(target_os = "windows")]
mod windows;

/// How far the mixer runs behind the wall clock.
pub const MIX_DELAY_MS: u64 = 100;

/// How often the mixer wakes.
const MIX_TICK: Duration = Duration::from_millis(20);

/// What to record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CaptureOptions {
    pub mic: bool,
    pub system: bool,
}

/// Why system audio is not in the recording.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum UnavailableReason {
    /// macOS: Screen Recording permission was refused (or not yet granted).
    PermissionDenied,
    /// This system cannot capture other apps' audio (an older macOS; Linux
    /// without a monitor source; a mobile target).
    Unsupported,
    /// No output device to listen to.
    NoDevice,
    /// It could be opened but failed.
    Failed,
}

/// System audio was asked for and is not recorded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemAudioUnavailable {
    pub reason: UnavailableReason,
    pub detail: String,
}

impl SystemAudioUnavailable {
    pub fn new(reason: UnavailableReason, detail: impl Into<String>) -> Self {
        SystemAudioUnavailable { reason, detail: detail.into() }
    }
}

/// What started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureReport {
    pub mic: bool,
    pub system: bool,
    /// Set when the mic was asked for and could not be opened.
    pub mic_error: Option<String>,
    /// Set when system audio was asked for and is not recorded.
    pub system_unavailable: Option<SystemAudioUnavailable>,
}

/// Where the mixed frames go. Called on the mixer thread.
pub trait FrameSink: Send + 'static {
    /// 16 kHz mono samples, −1…1, in order, with no gaps.
    fn frames(&mut self, samples: &[f32]);
    /// KV-2: the microphone's and the call's own samples for the block the
    /// next `frames` brings, mixed. Only when both are being recorded.
    fn sources(&mut self, _mic: &[f32], _call: &[f32]) {}
    /// The capture stopped; no more frames follow.
    fn end(&mut self);
}

/// Start and stop a capture.
pub trait Capture: Send {
    /// Open the sources asked for and start delivering frames to `sink`.
    /// Fails only when no source at all could be opened.
    fn start(&mut self, opts: CaptureOptions, sink: Box<dyn FrameSink>) -> Result<CaptureReport, AudioError>;
    /// Stop the sources, deliver what they had, call `sink.end()`, and
    /// return once that is done. Safe to call twice.
    fn stop(&mut self);
}

/// An open source: closing it stops its device.
pub struct Source {
    close: Option<Box<dyn FnOnce() + Send>>,
}

impl Source {
    pub fn new(close: impl FnOnce() + Send + 'static) -> Self {
        Source { close: Some(Box::new(close)) }
    }

    pub fn close(mut self) {
        if let Some(f) = self.close.take() {
            f();
        }
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        if let Some(f) = self.close.take() {
            f();
        }
    }
}

/// How a platform opens its sources. Each pushes 16 kHz mono into `buffer`.
pub trait SourceOpener: Send + Sync {
    fn open_mic(&self, buffer: Arc<SourceBuffer>) -> Result<Source, String>;
    fn open_system(&self, buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable>;
}

/// Screen Recording permission (macOS); elsewhere not applicable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ScreenPermission {
    Granted,
    /// Not granted: never asked, or refused (macOS does not say which).
    NotGranted,
    NotApplicable,
}

/// Whether system audio needs Screen Recording permission here, and whether it has it.
pub fn screen_permission() -> ScreenPermission {
    #[cfg(target_os = "macos")]
    {
        macos::screen_permission()
    }
    #[cfg(not(target_os = "macos"))]
    {
        ScreenPermission::NotApplicable
    }
}

/// This platform's sources.
pub struct PlatformSources;

impl SourceOpener for PlatformSources {
    fn open_mic(&self, buffer: Arc<SourceBuffer>) -> Result<Source, String> {
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        {
            cpal_input::open_default_mic(buffer)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            // The phones record through their native plugin: the app opens
            // the mic with `push::PushOpener`, not with these sources.
            let _ = buffer;
            Err("no microphone here: on a phone the app's native recorder feeds it (capture/push.rs)".into())
        }
    }

    fn open_system(&self, buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable> {
        #[cfg(target_os = "macos")]
        {
            macos::open_system(buffer)
        }
        #[cfg(target_os = "windows")]
        {
            windows::open_system(buffer)
        }
        #[cfg(target_os = "linux")]
        {
            linux::open_system(buffer)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            let _ = buffer;
            Err(SystemAudioUnavailable::new(UnavailableReason::Unsupported, "no system audio on this platform"))
        }
    }
}

struct Running {
    sources: Vec<Source>,
    stop: Arc<AtomicBool>,
    mixer: JoinHandle<()>,
}

/// The mic and system audio, mixed. See the module docs.
pub struct MixedCapture {
    opener: Box<dyn SourceOpener>,
    running: Option<Running>,
}

impl MixedCapture {
    /// This platform's sources.
    pub fn new() -> Self {
        Self::with_opener(Box::new(PlatformSources))
    }

    /// Other sources (the tests' fakes).
    pub fn with_opener(opener: Box<dyn SourceOpener>) -> Self {
        MixedCapture { opener, running: None }
    }

    pub fn is_running(&self) -> bool {
        self.running.is_some()
    }
}

impl Default for MixedCapture {
    fn default() -> Self {
        Self::new()
    }
}

impl Capture for MixedCapture {
    fn start(&mut self, opts: CaptureOptions, mut sink: Box<dyn FrameSink>) -> Result<CaptureReport, AudioError> {
        if self.running.is_some() {
            return Err(AudioError::Busy);
        }
        // The call's first, then the microphone's.
        let mut buffers: Vec<Arc<SourceBuffer>> = Vec::new();
        let mut sources = Vec::new();
        let mut report = CaptureReport { mic: false, system: false, mic_error: None, system_unavailable: None };

        if opts.system {
            let buffer = Arc::new(SourceBuffer::new());
            match self.opener.open_system(buffer.clone()) {
                Ok(source) => {
                    sources.push(source);
                    buffers.push(buffer);
                    report.system = true;
                }
                Err(why) => report.system_unavailable = Some(why),
            }
        }
        if opts.mic {
            let buffer = Arc::new(SourceBuffer::new());
            match self.opener.open_mic(buffer.clone()) {
                Ok(source) => {
                    sources.push(source);
                    buffers.push(buffer);
                    report.mic = true;
                }
                Err(e) => report.mic_error = Some(e),
            }
        }
        if sources.is_empty() {
            let mut why = Vec::new();
            if let Some(e) = &report.mic_error {
                why.push(format!("microphone: {e}"));
            }
            if let Some(s) = &report.system_unavailable {
                why.push(format!("system audio: {}", s.detail));
            }
            if why.is_empty() {
                why.push("nothing to record".into());
            }
            return Err(AudioError::Capture(why.join("; ")));
        }

        let both = report.mic && report.system;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let mixer = std::thread::Builder::new()
            .name("keeper-audio-mixer".into())
            .spawn(move || {
                let refs: Vec<&SourceBuffer> = buffers.iter().map(|b| b.as_ref()).collect();
                let mut deliver = |n: usize| {
                    if both {
                        let (mixed, mic, call) = mix_two(refs[1], refs[0], n);
                        sink.sources(&mic, &call);
                        sink.frames(&mixed);
                    } else {
                        sink.frames(&mix(&refs, n));
                    }
                };
                let started = Instant::now();
                let delay = Duration::from_millis(MIX_DELAY_MS);
                let mut produced: u64 = 0;
                while !stop_flag.load(Ordering::Acquire) {
                    std::thread::sleep(MIX_TICK);
                    let elapsed = started.elapsed().saturating_sub(delay);
                    let due = elapsed.as_micros() as u64 * u64::from(SAMPLE_RATE) / 1_000_000;
                    if due > produced {
                        let n = (due - produced) as usize;
                        produced = due;
                        deliver(n);
                    }
                }
                // The sources are closed: what they left is the end of the recording.
                let rest = refs.iter().map(|b| b.len()).max().unwrap_or(0);
                if rest > 0 {
                    deliver(rest);
                }
                sink.end();
            })
            .map_err(|e| AudioError::Capture(format!("mixer thread: {e}")))?;

        self.running = Some(Running { sources, stop, mixer });
        Ok(report)
    }

    fn stop(&mut self) {
        let Some(running) = self.running.take() else { return };
        // Sources first, so nothing arrives after the mixer's last pull.
        for source in running.sources {
            source.close();
        }
        running.stop.store(true, Ordering::Release);
        let _ = running.mixer.join();
    }
}

impl Drop for MixedCapture {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// A source that pushes a constant at 16 kHz in 10 ms bursts.
    fn fake_source(buffer: Arc<SourceBuffer>, value: f32) -> Source {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let handle = std::thread::spawn(move || {
            let started = Instant::now();
            let mut pushed: u64 = 0;
            while !flag.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(10));
                let due = started.elapsed().as_micros() as u64 * 16 / 1_000;
                if due > pushed {
                    buffer.push(&vec![value; (due - pushed) as usize]);
                    pushed = due;
                }
            }
        });
        Source::new(move || {
            stop.store(true, Ordering::Release);
            let _ = handle.join();
        })
    }

    struct Fakes {
        mic: Option<f32>,
        system: Result<f32, UnavailableReason>,
    }

    impl SourceOpener for Fakes {
        fn open_mic(&self, buffer: Arc<SourceBuffer>) -> Result<Source, String> {
            self.mic.map(|v| fake_source(buffer, v)).ok_or_else(|| "no microphone".to_string())
        }
        fn open_system(&self, buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable> {
            match self.system {
                Ok(v) => Ok(fake_source(buffer, v)),
                Err(reason) => Err(SystemAudioUnavailable::new(reason, "fake")),
            }
        }
    }

    #[derive(Default)]
    struct Collected {
        samples: Vec<f32>,
        ended: bool,
        frames_after_end: bool,
    }

    struct Collect(Arc<Mutex<Collected>>);

    impl FrameSink for Collect {
        fn frames(&mut self, samples: &[f32]) {
            let mut c = self.0.lock().unwrap();
            if c.ended {
                c.frames_after_end = true;
            }
            c.samples.extend_from_slice(samples);
        }
        fn end(&mut self) {
            self.0.lock().unwrap().ended = true;
        }
    }

    #[test]
    fn mixes_both_sources_at_16k_until_stop() {
        let collected = Arc::new(Mutex::new(Collected::default()));
        let mut capture = MixedCapture::with_opener(Box::new(Fakes { mic: Some(0.25), system: Ok(0.5) }));
        let report = capture
            .start(CaptureOptions { mic: true, system: true }, Box::new(Collect(collected.clone())))
            .unwrap();
        assert!(report.mic && report.system);
        assert!(report.system_unavailable.is_none());
        let began = std::time::Instant::now();
        std::thread::sleep(Duration::from_millis(600));
        capture.stop();
        capture.stop(); // twice is harmless
        let elapsed = began.elapsed().as_secs_f64();

        let c = collected.lock().unwrap();
        assert!(c.ended && !c.frames_after_end);
        // 16 kHz for as long as the capture really ran: a loaded CI runner can
        // oversleep the 600 ms by a lot (0.85 s was seen on macOS), so the
        // bound follows the measured time, with room for scheduling.
        let n = c.samples.len();
        let expected = elapsed * 16_000.0;
        assert!(
            (n as f64) >= expected * 0.5 && (n as f64) <= expected * 1.3 + 2_000.0,
            "{n} samples in {elapsed:.3} s"
        );
        // Past the first burst, both sources are in every sample.
        let steady = &c.samples[2_000..n - 2_000];
        let mixed = steady.iter().filter(|&&x| (x - 0.75).abs() < 1e-6).count();
        // (A loaded runner can starve a fake for a tick: most, not all.)
        assert!(mixed * 4 >= steady.len() * 3, "{mixed} of {} mixed", steady.len());
    }

    #[test]
    fn system_audio_unavailable_records_the_mic_and_says_why() {
        let collected = Arc::new(Mutex::new(Collected::default()));
        let mut capture = MixedCapture::with_opener(Box::new(Fakes {
            mic: Some(0.25),
            system: Err(UnavailableReason::PermissionDenied),
        }));
        let report = capture
            .start(CaptureOptions { mic: true, system: true }, Box::new(Collect(collected.clone())))
            .unwrap();
        assert!(report.mic && !report.system);
        assert_eq!(report.system_unavailable.unwrap().reason, UnavailableReason::PermissionDenied);
        std::thread::sleep(Duration::from_millis(300));
        capture.stop();
        assert!(collected.lock().unwrap().ended);
    }

    #[test]
    fn no_source_at_all_is_an_error_and_nothing_runs() {
        let mut capture = MixedCapture::with_opener(Box::new(Fakes { mic: None, system: Err(UnavailableReason::Unsupported) }));
        let collected = Arc::new(Mutex::new(Collected::default()));
        let err = capture
            .start(CaptureOptions { mic: true, system: true }, Box::new(Collect(collected.clone())))
            .unwrap_err();
        assert!(matches!(err, AudioError::Capture(_)));
        assert!(!capture.is_running());
    }

    #[test]
    fn a_second_start_while_running_is_refused() {
        let mut capture = MixedCapture::with_opener(Box::new(Fakes { mic: Some(0.1), system: Ok(0.1) }));
        let a = Arc::new(Mutex::new(Collected::default()));
        capture.start(CaptureOptions { mic: true, system: false }, Box::new(Collect(a.clone()))).unwrap();
        let b = Arc::new(Mutex::new(Collected::default()));
        let again = capture.start(CaptureOptions { mic: true, system: false }, Box::new(Collect(b)));
        assert!(matches!(again, Err(AudioError::Busy)));
        capture.stop();
    }
}
