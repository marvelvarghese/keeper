//! whisper.cpp through whisper-rs: the [`SpeechToText`] the worker runs.
//!
//! The model is loaded once per worker (and again after it was removed and
//! downloaded anew), from the verified file only: [`WhisperProvider::load`]
//! hashes it first, so a file changed on disk since its download is refused
//! (the chunk then falls back to uploading its audio). Each chunk is decoded
//! on its own — greedy, no context carried from the chunk before, no
//! translation — on up to four CPU threads.

use std::os::raw::c_int;

use keeper_audio::transcribe::{DeviceSegment, SpeechToText, SttProvider};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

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
        Ok(Box::new(WhisperStt { ctx, threads: decode_threads(available) }))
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
    fn without_a_model_nothing_loads() {
        let dir = tempfile::tempdir().unwrap();
        let provider = WhisperProvider::new(ModelStore::new(dir.path().join("models"), BASE_MODEL));
        let err = provider.load().err().unwrap();
        assert!(err.contains("no model"), "{err}");
    }
}
