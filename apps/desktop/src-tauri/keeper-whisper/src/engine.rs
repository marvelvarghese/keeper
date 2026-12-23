//! whisper.cpp through whisper-rs: the [`SpeechToText`] the worker runs.
//!
//! The model is loaded once per worker (and again after it was removed and
//! downloaded anew), from the verified file only: [`WhisperProvider::load`]
//! hashes it first, so a file changed on disk since its download is refused
//! (the chunk then falls back to uploading its audio). Each chunk is decoded
//! on its own — greedy, no context carried from the chunk before, no
//! translation — on up to four CPU threads.

use std::os::raw::c_int;

use keeper_audio::transcribe::{spoken_text, DeviceSegment, SpeechToText, Spoken, SttProvider};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState};

use crate::model::{verify_sha256, ModelStore};

/// whisper.cpp's timestamps are in centiseconds.
pub fn centiseconds_to_ms(t: i64) -> u32 {
    t.clamp(0, i64::from(u32::MAX / 10)) as u32 * 10
}

/// Threads for one decode: half the machine, at least one, at most four, so
/// the capture and the app stay responsive.
pub fn decode_threads(available: usize) -> c_int {
    (available / 2).clamp(1, 4) as c_int
}

/// A loaded model.
pub struct WhisperStt {
    ctx: WhisperContext,
    threads: c_int,
    dictation_threads: c_int,
    /// KY-4: kept between dictations.
    dictation: Option<WhisperState>,
}

/// Threads for a dictation: someone is waiting, and nothing is being recorded.
pub fn dictation_threads(available: usize) -> c_int {
    available.saturating_sub(1).clamp(1, 8) as c_int
}

impl SpeechToText for WhisperStt {
    fn transcribe(&mut self, pcm: &[f32], language: Option<&str>) -> Result<Vec<DeviceSegment>, String> {
        let mut state = self.ctx.create_state().map_err(|e| format!("whisper state: {e:?}"))?;
        let lang = language.unwrap_or("auto").to_string();
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(self.threads);
        params.set_language(Some(lang.as_str()));
        params.set_translate(false);
        params.set_no_context(true);
        params.set_suppress_blank(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        state.full(params, pcm).map_err(|e| format!("whisper: {e:?}"))?;

        let mut out = Vec::new();
        for i in 0..state.full_n_segments() {
            let Some(segment) = state.get_segment(i) else { continue };
            let text = segment.to_str_lossy().map(|t| t.into_owned()).unwrap_or_default();
            out.push(DeviceSegment {
                start_ms: centiseconds_to_ms(segment.start_timestamp()),
                end_ms: centiseconds_to_ms(segment.end_timestamp()),
                text,
            });
        }
        Ok(out)
    }

    /// KY-4: a state of its own, and one short run of it. whisper.cpp detects
    /// a language with the encoder context the state last ran with, all of it
    /// in a new one: two seconds that would be waited for after speaking.
    fn warm(&mut self) -> Result<(), String> {
        if self.dictation.is_some() {
            return Ok(());
        }
        let mut state = self.ctx.create_state().map_err(|e| format!("whisper state: {e:?}"))?;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(self.dictation_threads);
        params.set_language(Some("en"));
        params.set_audio_ctx(audio_context(0));
        params.set_max_tokens(1);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        state.full(params, &[0.0; 17_600]).map_err(|e| format!("whisper: {e:?}"))?;
        self.dictation = Some(state);
        Ok(())
    }

    /// KY-4: one dictation. Greedy and without times as they are not shown; the
    /// encoder looks at what was said and not at thirty seconds of it, which is
    /// most of the wait.
    fn dictate(&mut self, pcm: &[f32], language: Option<&str>, terms: &[String]) -> Result<Spoken, String> {
        self.warm()?;
        let state = self.dictation.as_mut().expect("made by warm");
        // One it does not know is detected, not refused.
        let lang = language.filter(|l| whisper_rs::get_lang_id(l).is_some()).unwrap_or("auto").to_string();
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(self.dictation_threads);
        params.set_language(Some(lang.as_str()));
        params.set_translate(false);
        params.set_no_context(true);
        params.set_suppress_blank(true);
        // Past one window of 30 seconds they say where a sentence ended, for the
        // next to begin there and not in the middle of a word.
        params.set_no_timestamps(pcm.len() <= WINDOW_SAMPLES);
        params.set_audio_ctx(audio_context(pcm.len()));
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        if let Some(prompt) = spelling_prompt(terms) {
            params.set_initial_prompt(&prompt);
        }
        if let Err(e) = state.full(params, pcm) {
            let _ = state.pcm_to_mel(&[0.0; 17_600], 1);
            return Err(format!("whisper: {e:?}"));
        }
        let segments: Vec<String> = (0..state.full_n_segments())
            .filter_map(|i| state.get_segment(i))
            .filter(|s| s.no_speech_probability() < NO_SPEECH)
            .filter_map(|s| s.to_str_lossy().map(|t| t.into_owned()).ok())
            .collect();
        // What was said is not left in the state: silence takes its place.
        let _ = state.pcm_to_mel(&[0.0; 17_600], 1);
        let spoken_in = whisper_rs::get_lang_str(state.full_lang_id_from_state()).map(String::from);
        Ok(Spoken { text: spoken_text(segments.iter().map(String::as_str)), language: spoken_in })
    }
}

/// What whisper hears at once.
const WINDOW_SAMPLES: usize = 30 * 16_000;

/// More likely than this that a segment is no speech: it is left out.
const NO_SPEECH: f32 = 0.8;

/// whisper's encoder context for this many samples: 50 a second, and room to
/// spare, as it hears the end of a tight one badly; 0 is all of it.
pub fn audio_context(samples: usize) -> c_int {
    let needed = samples / 320 + 256;
    if needed >= 1_500 || samples > 25 * 16_000 {
        0
    } else {
        needed.max(768) as c_int
    }
}

/// The most of a vocabulary the model is told: it reads 224 tokens before the speech.
const PROMPT_MAX_CHARS: usize = 500;

/// Names and terms as the model takes them: words it "just read".
pub fn spelling_prompt(terms: &[String]) -> Option<String> {
    let mut prompt = String::new();
    for term in terms {
        // A NUL would end the program: the text goes to C.
        let term: String = term.chars().filter(|c| !c.is_control()).collect();
        let term = term.trim();
        if term.is_empty() {
            continue;
        }
        if prompt.chars().count() + term.chars().count() + 2 > PROMPT_MAX_CHARS {
            break;
        }
        if !prompt.is_empty() {
            prompt.push_str(", ");
        }
        prompt.push_str(term);
    }
    (!prompt.is_empty()).then(|| prompt + ".")
}

/// Loads [`WhisperStt`] from the model store.
pub struct WhisperProvider {
    store: ModelStore,
}

impl WhisperProvider {
    pub fn new(store: ModelStore) -> Self {
        // whisper.cpp and ggml log to stderr by default; without whisper-rs's
        // log features this sends their logs nowhere.
        whisper_rs::install_logging_hooks();
        WhisperProvider { store }
    }
}

impl SttProvider for WhisperProvider {
    fn load(&self) -> Result<Box<dyn SpeechToText>, String> {
        let path = self.store.ready_path().ok_or("no model on this device")?;
        match verify_sha256(&path, self.store.spec().sha256) {
            Ok(true) => {}
            Ok(false) => return Err("the model on disk does not match its checksum".into()),
            Err(e) => return Err(format!("reading the model: {e}")),
        }
        let ctx = WhisperContext::new_with_params(&path, WhisperContextParameters::default())
            .map_err(|e| format!("loading the model: {e:?}"))?;
        let available = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
        Ok(Box::new(WhisperStt { ctx, threads: decode_threads(available), dictation_threads: dictation_threads(available), dictation: None }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::BASE_MODEL;

    #[test]
    fn timestamps_are_centiseconds() {
        assert_eq!(centiseconds_to_ms(0), 0);
        assert_eq!(centiseconds_to_ms(153), 1_530);
        assert_eq!(centiseconds_to_ms(3_000), 30_000);
        assert_eq!(centiseconds_to_ms(-5), 0);
    }

    #[test]
    fn decoding_leaves_room_for_the_capture() {
        assert_eq!(decode_threads(1), 1);
        assert_eq!(decode_threads(2), 1);
        assert_eq!(decode_threads(6), 3);
        assert_eq!(decode_threads(16), 4);
    }

    #[test]
    fn the_encoder_looks_at_what_was_said() {
        assert_eq!(audio_context(16_000), 768);
        assert_eq!(audio_context(20 * 16_000), 1_256);
        assert_eq!(audio_context(26 * 16_000), 0);
        assert_eq!(audio_context(120 * 16_000), 0);
    }

    #[test]
    fn terms_are_told_as_words_and_never_end_the_program() {
        assert_eq!(spelling_prompt(&[]), None);
        assert_eq!(spelling_prompt(&["\0".into(), "  ".into()]), None);
        assert_eq!(spelling_prompt(&["Orun\0base".into(), "Zyntriq\n".into()]).unwrap(), "Orunbase, Zyntriq.");
        let many: Vec<String> = (0..500).map(|i| format!("Term{i}")).collect();
        assert!(spelling_prompt(&many).unwrap().len() <= PROMPT_MAX_CHARS + 1);
    }

    /// With the real model, by hand: `KEEPER_MODEL=…/ggml-base.bin
    /// KEEPER_WAVS=a.wav:b.wav cargo test --release -p keeper-whisper dictates
    /// -- --ignored --nocapture`. The files are 16 kHz mono, 16 bits.
    #[test]
    #[ignore = "needs the model and recordings"]
    fn dictates_real_speech() {
        let ctx = WhisperContext::new_with_params(std::env::var("KEEPER_MODEL").unwrap(), WhisperContextParameters::default()).unwrap();
        let n = std::thread::available_parallelism().unwrap().get();
        let mut stt = WhisperStt { ctx, threads: decode_threads(n), dictation_threads: dictation_threads(n), dictation: None };
        let started = std::time::Instant::now();
        stt.warm().unwrap();
        println!("wav: warm in {} ms", started.elapsed().as_millis());
        let terms: Vec<String> = std::env::var("KEEPER_TERMS").unwrap_or_default().split(',').filter(|t| !t.is_empty()).map(String::from).collect();
        for path in std::env::var("KEEPER_WAVS").unwrap().split(':') {
            let bytes = std::fs::read(path).unwrap();
            let pcm: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32_768.0).collect();
            for language in [Some("en"), None] {
                let started = std::time::Instant::now();
                let said = stt.dictate(&pcm, language, &terms).unwrap();
                println!("{path} {:.1}s {language:?} in {} ms [{:?}]: {}", pcm.len() as f32 / 16_000.0, started.elapsed().as_millis(), said.language, keeper_audio::dictation::tidy(&said.text, said.language.as_deref()));
            }
        }
    }

    #[test]
    fn without_a_model_nothing_loads() {
        let dir = tempfile::tempdir().unwrap();
        let provider = WhisperProvider::new(ModelStore::new(dir.path().join("models"), BASE_MODEL));
        let err = provider.load().err().unwrap();
        assert!(err.contains("no model"), "{err}");
    }
}
