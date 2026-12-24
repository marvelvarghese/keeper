//! Voice typing (keeper-capture KY-4, design §4): the microphone into memory,
//! the engine, and the text made fit to type.
//!
//! ```text
//!  start ─▶ mic (16 kHz mono) ─▶ a buffer in memory      (the engine loads meanwhile)
//!  stop  ─▶ mic off ─▶ anything louder than a quiet room? ─▶ engine ─▶ tidy ─▶ text
//!  cancel ─▶ mic off, the buffer dropped
//! ```
//!
//! No audio is kept: it is in one buffer, which is overwritten and dropped once
//! it is text, and this module never touches the disk or the network. The text
//! is trimmed of fillers by rule, not by a model, so it is what was said.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::capture::{Capture, CaptureOptions, FrameSink};
use crate::transcribe::{SpeechToText, SttProvider};
use crate::SAMPLE_RATE;

/// The longest one dictation: what is said after it is not heard.
pub const MAX_SECONDS: usize = 120;
/// Whoever started one ends it by then. If not they are gone (the page was
/// loaded again), and the microphone is let go of without them.
const ABANDONED: Duration = Duration::from_secs(MAX_SECONDS as u64 + 10);
/// Shorter than this is a key pressed by mistake.
const MIN_SAMPLES: usize = SAMPLE_RATE as usize * 3 / 10;
/// whisper hears a second at least; a word may be shorter.
const PAD_TO_SAMPLES: usize = SAMPLE_RATE as usize * 11 / 10;
/// The loudest tenth of a second of a quiet room is below this.
const QUIET_RMS: f32 = 0.003;
/// How long the loaded engine is kept for the next dictation.
pub const KEEP_ENGINE: Duration = Duration::from_secs(5 * 60);

/// What a dictation became.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dictated {
    /// Empty: nothing was heard.
    pub text: String,
    /// It went on past [`MAX_SECONDS`].
    pub cut: bool,
}

/// Why there is none. The page knows the codes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DictationError {
    /// One is running already.
    Busy,
    /// None is running: it was cancelled, or never started.
    NotRunning,
    /// The microphone could not be opened.
    Mic(String),
    /// The engine could not be loaded, or failed.
    Engine(String),
}

impl DictationError {
    pub fn code(&self) -> &'static str {
        match self {
            DictationError::Busy => "busy",
            DictationError::NotRunning => "not-running",
            DictationError::Mic(_) => "no-microphone",
            DictationError::Engine(_) => "engine-failed",
        }
    }
}

type Samples = Arc<Mutex<Vec<f32>>>;

struct Buffer {
    samples: Samples,
    cut: Arc<AtomicBool>,
}

impl FrameSink for Buffer {
    fn frames(&mut self, samples: &[f32]) {
        let mut held = lock(&self.samples);
        let room = (MAX_SECONDS * SAMPLE_RATE as usize).saturating_sub(held.len());
        if samples.len() > room {
            self.cut.store(true, Ordering::Release);
        }
        held.extend_from_slice(&samples[..samples.len().min(room)]);
    }
    fn end(&mut self) {}
}

struct Running {
    /// Which one it is: the end of its time ends no later one.
    number: u64,
    capture: Box<dyn Capture>,
    samples: Samples,
    cut: Arc<AtomicBool>,
}

struct Loaded {
    engine: Box<dyn SpeechToText>,
    used: Instant,
}

/// Opens the microphone's capture.
pub type MicFactory = Arc<dyn Fn() -> Box<dyn Capture> + Send + Sync>;

/// One dictation at a time. Cheap to clone.
#[derive(Clone)]
pub struct Dictation(Arc<Inner>);

struct Inner {
    mic: MicFactory,
    provider: Arc<dyn SttProvider>,
    abandoned: Duration,
    keep: Duration,
    /// Someone waits to drop the engine.
    waits: AtomicBool,
    started: AtomicU64,
    running: Mutex<Option<Running>>,
    engine: Mutex<Option<Loaded>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Overwrite the speech before its memory is given back.
fn forget(samples: &Samples) {
    let mut held = lock(samples);
    silence(&mut held);
    *held = Vec::new();
}

fn silence(held: &mut [f32]) {
    held.fill(0.0);
}

impl Dictation {
    pub fn new(mic: MicFactory, provider: Arc<dyn SttProvider>) -> Self {
        Self::with_times(mic, provider, ABANDONED, KEEP_ENGINE)
    }

    fn with_times(mic: MicFactory, provider: Arc<dyn SttProvider>, abandoned: Duration, keep: Duration) -> Self {
        Dictation(Arc::new(Inner { mic, provider, abandoned, keep, waits: AtomicBool::new(false), started: AtomicU64::new(0), running: Mutex::new(None), engine: Mutex::new(None) }))
    }

    pub fn is_running(&self) -> bool {
        lock(&self.0.running).is_some()
    }

    /// Open the microphone, and answer this dictation's number. Blocks while the
    /// system asks for it. The engine
    /// loads on a thread of its own, so that it is there when the key is let go.
    pub fn start(&self) -> Result<u64, DictationError> {
        let mut running = lock(&self.0.running);
        if running.is_some() {
            return Err(DictationError::Busy);
        }
        // All its room at once: made larger later it would leave copies of the speech behind.
        let samples: Samples = Arc::new(Mutex::new(Vec::with_capacity(MAX_SECONDS * SAMPLE_RATE as usize)));
        let cut = Arc::new(AtomicBool::new(false));
        let mut capture = (self.0.mic)();
        let sink = Buffer { samples: samples.clone(), cut: cut.clone() };
        capture
            .start(CaptureOptions { mic: true, system: false }, Box::new(sink))
            .map_err(|e| DictationError::Mic(e.to_string()))?;
        let number = self.0.started.fetch_add(1, Ordering::Relaxed) + 1;
        *running = Some(Running { number, capture, samples, cut });
        // Without the thread that ends it, it does not begin.
        if let Err(error) = self.end_if_abandoned(number) {
            drop(running);
            self.cancel(Some(number));
            return Err(DictationError::Mic(error.to_string()));
        }
        drop(running);
        let warm = self.clone();
        let _ = std::thread::Builder::new().name("keeper-dictation-load".into()).spawn(move || {
            // Its failure is told when it is needed.
            let mut engine = lock(&warm.0.engine);
            if warm.0.load(&mut engine).is_ok() {
                if let Some(loaded) = engine.as_mut() {
                    let _ = loaded.engine.warm();
                    loaded.used = Instant::now();
                }
            }
            drop(engine);
            warm.unload_when_idle();
        });
        Ok(number)
    }

    /// Take the one that runs, if it is this one; `None`: whichever it is.
    fn take(&self, number: Option<u64>) -> Option<Running> {
        lock(&self.0.running).take_if(|r| number.is_none_or(|n| r.number == n))
    }

    /// Let go of the microphone and drop what it heard. False when it did not
    /// run. `number`: only that one, so that a late cancel ends no other.
    pub fn cancel(&self, number: Option<u64>) -> bool {
        let Some(mut running) = self.take(number) else { return false };
        running.capture.stop();
        forget(&running.samples);
        true
    }

    fn end_if_abandoned(&self, number: u64) -> std::io::Result<()> {
        let inner = Arc::downgrade(&self.0);
        let abandoned = self.0.abandoned;
        std::thread::Builder::new().name("keeper-dictation-end".into()).spawn(move || {
            std::thread::sleep(abandoned);
            let Some(inner) = inner.upgrade() else { return };
            Dictation(inner).cancel(Some(number));
        })?;
        Ok(())
    }

    /// Let go of the microphone and write down what it heard. `language` is
    /// whisper's code, or `None` to detect it; `terms` are spelled as given.
    pub fn stop(&self, number: Option<u64>, language: Option<&str>, terms: &[String]) -> Result<Dictated, DictationError> {
        let mut running = self.take(number).ok_or(DictationError::NotRunning)?;
        running.capture.stop();
        let result = self.write_down(&running, language, terms);
        forget(&running.samples);
        result
    }

    fn write_down(&self, running: &Running, language: Option<&str>, terms: &[String]) -> Result<Dictated, DictationError> {
        let cut = running.cut.load(Ordering::Acquire);
        let mut pcm = lock(&running.samples);
        // Not one sound, not even noise: macOS gives this when it was told no.
        if pcm.len() >= MIN_SAMPLES && pcm.iter().all(|&s| s == 0.0) {
            return Err(DictationError::Mic("it gives nothing but zeros".into()));
        }
        if pcm.len() < MIN_SAMPLES || is_quiet(&pcm) {
            return Ok(Dictated { text: String::new(), cut: false });
        }
        if pcm.len() < PAD_TO_SAMPLES {
            pcm.resize(PAD_TO_SAMPLES, 0.0);
        }
        let mut engine = lock(&self.0.engine);
        self.0.load(&mut engine).map_err(DictationError::Engine)?;
        let loaded = engine.as_mut().expect("loaded above");
        let spoken = loaded.engine.dictate(&pcm, language, terms).map_err(DictationError::Engine)?;
        loaded.used = Instant::now();
        Ok(Dictated { text: tidy(&spoken.text, spoken.language.as_deref().or(language)), cut })
    }

    /// Drop the engine now (its model is being removed).
    pub fn unload(&self) {
        *lock(&self.0.engine) = None;
    }

    /// One thread at a time waits until the engine was not used for
    /// [`KEEP_ENGINE`], however the dictations in between ended.
    fn unload_when_idle(&self) {
        if self.0.waits.swap(true, Ordering::SeqCst) {
            return;
        }
        let inner = Arc::downgrade(&self.0);
        let keep = self.0.keep;
        let waiting = std::thread::Builder::new().name("keeper-dictation-idle".into()).spawn(move || {
            let mut wait = keep;
            loop {
                std::thread::sleep(wait);
                let Some(inner) = inner.upgrade() else { return };
                let mut engine = lock(&inner.engine);
                let idle = engine.as_ref().map_or(keep, |e| e.used.elapsed());
                if idle >= keep {
                    *engine = None;
                    // Under the engine's lock: whoever loads it next finds no one waiting.
                    inner.waits.store(false, Ordering::SeqCst);
                    return;
                }
                wait = keep - idle;
            }
        });
        if waiting.is_err() {
            self.0.waits.store(false, Ordering::SeqCst);
        }
    }
}

impl Inner {
    fn load(&self, engine: &mut Option<Loaded>) -> Result<(), String> {
        if engine.is_none() {
            *engine = Some(Loaded { engine: self.provider.load()?, used: Instant::now() });
        }
        Ok(())
    }
}

/// No tenth of a second is louder than a quiet room. An engine given silence
/// makes words up.
pub fn is_quiet(pcm: &[f32]) -> bool {
    pcm.chunks(SAMPLE_RATE as usize / 10).all(|part| {
        let power: f32 = part.iter().map(|s| s * s).sum::<f32>() / part.len() as f32;
        power.sqrt() < QUIET_RMS
    })
}

/// Sounds of thinking, by language: only what is no word in it. With the
/// language not known, only what is a word in none of those we know.
fn fillers(language: Option<&str>) -> &'static [&'static str] {
    match language.unwrap_or("") {
        "en" => &["um", "umm", "uh", "uhh", "uhm", "erm", "er", "hm", "hmm"],
        "de" => &["äh", "ähm", "öh", "öhm", "hm", "hmm"],
        "nl" => &["eh", "ehm", "uh", "uhm", "hm", "hmm"],
        "fr" => &["euh", "heu", "hum", "hmm"],
        "es" => &["em", "ehm", "mmm", "hmm"],
        "it" => &["ehm", "uhm", "mmm", "hmm"],
        "pt" => &["hum", "hmm", "ahn"],
        "sv" | "da" | "no" | "nb" | "nn" => &["öh", "öhm", "øh", "øhm", "ehm", "hm", "hmm"],
        "fi" => &["öö", "ööh", "hmm"],
        "pl" => &["yyy", "eee", "hmm"],
        _ => &["uhm", "uhh", "umm", "erm", "ähm", "euh", "øhm", "hmm"],
    }
}

fn is_mark(c: char) -> bool {
    matches!(c, ',' | '.' | '!' | '?' | '…' | ';' | ':' | '-' | '–' | '—')
}

/// The text without its fillers, on one line: the marks around one go with it,
/// but for the end of its sentence, and the sentence keeps its capital.
pub fn tidy(text: &str, language: Option<&str>) -> String {
    let fillers = fillers(language);
    let mut out: Vec<String> = Vec::new();
    let mut capital = false;
    for token in text.split_whitespace() {
        let core = token.trim_matches(is_mark);
        // In capitals it is something else: ER, UM.
        let shouted = core.chars().count() > 1 && core.chars().all(|c| c.is_uppercase());
        if !core.is_empty() && !shouted && fillers.contains(&core.to_lowercase().as_str()) {
            let starts = out.last().is_none_or(|last| ends_sentence(last));
            let ending = token.trim_end().chars().last().filter(|c| matches!(c, '.' | '!' | '?'));
            if starts {
                capital |= core.chars().next().is_some_and(char::is_uppercase);
            } else if let Some(last) = out.last_mut() {
                if let Some(end) = ending {
                    let kept = last.trim_end_matches(is_mark).len();
                    last.truncate(kept);
                    last.push(end);
                } else if token.ends_with(',') && last.ends_with(',') {
                    // "I, um, think": both commas were the filler's.
                    last.pop();
                }
            }
            continue;
        }
        if capital {
            let mut chars = token.chars();
            let first = chars.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
            out.push(first + chars.as_str());
            capital = false;
        } else {
            out.push(token.to_string());
        }
    }
    out.join(" ")
}

fn ends_sentence(word: &str) -> bool {
    word.ends_with(['.', '!', '?', '…'])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::CaptureReport;
    use crate::transcribe::{DeviceSegment, Spoken};
    use crate::AudioError;

    /// A microphone that hears `said` at once.
    struct Mic {
        said: Vec<f32>,
        sink: Option<Box<dyn FrameSink>>,
        open: Arc<AtomicBool>,
    }
    impl Capture for Mic {
        fn start(&mut self, opts: CaptureOptions, mut sink: Box<dyn FrameSink>) -> Result<CaptureReport, AudioError> {
            assert_eq!(opts, CaptureOptions { mic: true, system: false });
            sink.frames(&self.said);
            self.sink = Some(sink);
            self.open.store(true, Ordering::SeqCst);
            Ok(CaptureReport { mic: true, system: false, mic_error: None, system_unavailable: None })
        }
        fn stop(&mut self) {
            if let Some(mut sink) = self.sink.take() {
                sink.end();
            }
            self.open.store(false, Ordering::SeqCst);
        }
    }

    type Heard = Arc<Mutex<Vec<(usize, Option<String>, Vec<String>)>>>;
    struct Engine {
        says: &'static str,
        heard: Heard,
    }
    impl SpeechToText for Engine {
        fn transcribe(&mut self, _: &[f32], _: Option<&str>) -> Result<Vec<DeviceSegment>, String> {
            unreachable!("dictation asks for text")
        }
        fn dictate(&mut self, pcm: &[f32], language: Option<&str>, terms: &[String]) -> Result<Spoken, String> {
            lock(&self.heard).push((pcm.len(), language.map(String::from), terms.to_vec()));
            if self.says == "fail" {
                return Err("broken".into());
            }
            Ok(Spoken { text: self.says.into(), language: Some("en".into()) })
        }
    }
    struct Provider {
        says: &'static str,
        heard: Heard,
        loads: Arc<Mutex<u32>>,
    }
    impl SttProvider for Provider {
        fn load(&self) -> Result<Box<dyn SpeechToText>, String> {
            *lock(&self.loads) += 1;
            if self.says == "no model" {
                return Err("no model on this device".into());
            }
            Ok(Box::new(Engine { says: self.says, heard: self.heard.clone() }))
        }
    }

    struct Bench {
        dictation: Dictation,
        open: Arc<AtomicBool>,
        heard: Heard,
        loads: Arc<Mutex<u32>>,
    }
    fn bench(seconds: f32, loudness: f32, says: &'static str) -> Bench {
        bench_for(seconds, loudness, says, ABANDONED, KEEP_ENGINE)
    }
    fn bench_for(seconds: f32, loudness: f32, says: &'static str, abandoned: Duration, keep: Duration) -> Bench {
        let open = Arc::new(AtomicBool::new(false));
        let mic_open = open.clone();
        let mic: MicFactory = Arc::new(move || {
            let said = (0..(seconds * SAMPLE_RATE as f32) as usize).map(|i| if i % 2 == 0 { loudness } else { -loudness }).collect();
            Box::new(Mic { said, sink: None, open: mic_open.clone() })
        });
        let heard: Heard = Arc::default();
        let loads = Arc::new(Mutex::new(0));
        let provider = Provider { says, heard: heard.clone(), loads: loads.clone() };
        Bench { dictation: Dictation::with_times(mic, Arc::new(provider), abandoned, keep), open, heard, loads }
    }

    #[test]
    fn one_that_nobody_ends_lets_go_of_the_microphone_and_no_later_one_does() {
        // Whole seconds: a busy machine wakes a thread some hundred milliseconds late.
        let b = bench_for(2.0, 0.1, "Hello.", Duration::from_secs(3), KEEP_ENGINE);
        b.dictation.start().unwrap();
        std::thread::sleep(Duration::from_millis(2500));
        b.dictation.cancel(None);
        // The first one's time ends during the second, and leaves it alone.
        b.dictation.start().unwrap();
        std::thread::sleep(Duration::from_millis(1000));
        assert!(b.dictation.is_running() && b.open.load(Ordering::SeqCst));
        let until = Instant::now() + Duration::from_secs(10);
        while b.dictation.is_running() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(50));
        assert!(!b.dictation.is_running() && !b.open.load(Ordering::SeqCst));
        assert_eq!(b.dictation.stop(None, None, &[]), Err(DictationError::NotRunning));
        assert!(lock(&b.heard).is_empty());
    }

    #[test]
    fn what_is_said_becomes_text_and_the_microphone_is_let_go() {
        let b = bench(2.0, 0.1, " Um, ship it on Friday.");
        b.dictation.start().unwrap();
        assert!(b.dictation.is_running() && b.open.load(Ordering::SeqCst));
        assert_eq!(b.dictation.start(), Err(DictationError::Busy));
        let said = b.dictation.stop(None, Some("en"), &["Orunbase".into()]).unwrap();
        assert_eq!(said, Dictated { text: "Ship it on Friday.".into(), cut: false });
        assert!(!b.dictation.is_running() && !b.open.load(Ordering::SeqCst));
        assert_eq!(*lock(&b.heard), vec![(32_000, Some("en".into()), vec!["Orunbase".into()])]);
        assert_eq!(b.dictation.stop(None, None, &[]), Err(DictationError::NotRunning));
    }

    #[test]
    fn silence_and_a_slip_of_the_key_ask_no_engine() {
        for (seconds, loudness) in [(3.0, 0.001), (0.2, 0.5), (0.0, 0.0)] {
            let b = bench(seconds, loudness, "Thank you.");
            b.dictation.start().unwrap();
            assert_eq!(b.dictation.stop(None, None, &[]).unwrap().text, "");
            assert!(lock(&b.heard).is_empty());
        }
    }

    #[test]
    fn a_short_word_is_given_the_second_the_engine_needs() {
        let b = bench(0.5, 0.1, "Yes.");
        b.dictation.start().unwrap();
        b.dictation.stop(None, None, &[]).unwrap();
        assert_eq!(lock(&b.heard)[0].0, PAD_TO_SAMPLES);
    }

    #[test]
    fn a_long_one_is_cut_and_says_so() {
        let b = bench(MAX_SECONDS as f32 + 5.0, 0.1, "On and on.");
        b.dictation.start().unwrap();
        assert!(b.dictation.stop(None, None, &[]).unwrap().cut);
        assert_eq!(lock(&b.heard)[0].0, MAX_SECONDS * SAMPLE_RATE as usize);
    }

    #[test]
    fn cancelled_nothing_is_written_down() {
        let b = bench(2.0, 0.1, "Never mind.");
        b.dictation.start().unwrap();
        assert!(b.dictation.cancel(None));
        assert!(!b.dictation.cancel(None));
        assert!(!b.open.load(Ordering::SeqCst));
        assert_eq!(b.dictation.stop(None, None, &[]), Err(DictationError::NotRunning));
        assert!(lock(&b.heard).is_empty());
    }

    #[test]
    fn a_failure_says_what_failed_and_leaves_it_ready() {
        for says in ["fail", "no model"] {
            let b = bench(2.0, 0.1, says);
            b.dictation.start().unwrap();
            assert_eq!(b.dictation.stop(None, None, &[]).unwrap_err().code(), "engine-failed");
            assert!(!b.dictation.is_running());
            b.dictation.start().unwrap();
        }
    }

    #[test]
    fn the_engine_is_loaded_once_and_again_after_it_was_dropped() {
        let b = bench(2.0, 0.1, "One.");
        for _ in 0..3 {
            b.dictation.start().unwrap();
            b.dictation.stop(None, None, &[]).unwrap();
        }
        assert_eq!(*lock(&b.loads), 1);
        b.dictation.unload();
        b.dictation.start().unwrap();
        b.dictation.stop(None, None, &[]).unwrap();
        assert_eq!(*lock(&b.loads), 2);
    }

    #[test]
    fn the_audio_is_overwritten_before_it_is_dropped() {
        let mut held = vec![0.5; 10];
        silence(&mut held);
        assert_eq!(held, vec![0.0; 10]);
        let samples: Samples = Arc::new(Mutex::new(vec![0.5; 10]));
        forget(&samples);
        assert_eq!(lock(&samples).capacity(), 0);
    }

    #[test]
    fn this_module_writes_nothing_to_disk_and_sends_nothing() {
        let code = include_str!("dictation.rs").split("#[cfg(test)]").next().unwrap();
        for way_out in ["std::fs", "File::", "std::net", "ureq", "Outbox"] {
            assert!(!code.contains(way_out), "{way_out}");
        }
    }

    #[test]
    fn fillers_go_and_the_sentence_stays_whole() {
        let en = |t: &str| tidy(t, Some("en"));
        assert_eq!(en("Um, so I, uh, think we should, er, wait."), "So I think we should wait.");
        assert_eq!(en("It works. Uh, mostly."), "It works. Mostly.");
        assert_eq!(en("We could go, um."), "We could go.");
        assert_eq!(en("Is it Friday, um?"), "Is it Friday?");
        assert_eq!(en(" Hmm. "), "");
        assert_eq!(en("um the ER is an umbrella term"), "the ER is an umbrella term");
        assert_eq!(en("line one\nline two"), "line one line two");
    }

    #[test]
    fn a_word_of_another_language_is_no_filler() {
        assert_eq!(tidy("Er kommt um acht, ähm, neun.", Some("de")), "Er kommt um acht neun.");
        assert_eq!(tidy("Há um problema.", Some("pt")), "Há um problema.");
        assert_eq!(tidy("Er kommt um acht.", None), "Er kommt um acht.");
        assert_eq!(tidy("今日は会議です。", Some("ja")), "今日は会議です。");
    }

    #[test]
    fn the_end_of_one_ends_no_other() {
        let b = bench(2.0, 0.1, "Two.");
        let first = b.dictation.start().unwrap();
        assert!(b.dictation.cancel(Some(first)));
        let second = b.dictation.start().unwrap();
        assert!(!b.dictation.cancel(Some(first)));
        assert_eq!(b.dictation.stop(Some(first), None, &[]), Err(DictationError::NotRunning));
        assert_eq!(b.dictation.stop(Some(second), None, &[]).unwrap().text, "Two.");
    }

    #[test]
    fn a_microphone_that_gives_only_zeros_was_refused() {
        let b = bench(2.0, 0.0, "Thank you.");
        b.dictation.start().unwrap();
        assert_eq!(b.dictation.stop(None, None, &[]).unwrap_err().code(), "no-microphone");
        assert!(lock(&b.heard).is_empty());
    }

    /// Also after a cancel, and after nothing was heard.
    #[test]
    fn the_engine_is_dropped_when_it_was_not_used_for_a_while() {
        let b = bench_for(2.0, 0.001, "One.", ABANDONED, Duration::from_millis(100));
        let gone = || {
            let until = Instant::now() + Duration::from_secs(10);
            while (lock(&b.dictation.0.engine).is_some() || *lock(&b.loads) == 0 || b.dictation.0.waits.load(Ordering::SeqCst)) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            lock(&b.dictation.0.engine).is_none()
        };
        b.dictation.start().unwrap();
        b.dictation.cancel(None);
        assert!(gone());
        b.dictation.start().unwrap();
        assert_eq!(b.dictation.stop(None, None, &[]).unwrap().text, "");
        while *lock(&b.loads) < 2 {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(gone());
    }
}
