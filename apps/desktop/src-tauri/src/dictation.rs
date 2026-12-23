//! Voice typing for the hosted page (keeper-capture KY-4, design §4): three
//! commands, granted with the audio commands by the same capability
//! (`audio.rs`). What is heard stays in memory (keeper-audio's `dictation`),
//! becomes text here with the model the member downloaded (KG-12), and only
//! the text reaches the page.
//!
//! | command | does |
//! |---|---|
//! | `dictation_start` | open the microphone, and answer this dictation's number; refused while a meeting is recorded, or without the model |
//! | `dictation_stop {number, language?, terms?}` | let go of it, and answer `{text, cut}`; `text` is empty when nothing was heard |
//! | `dictation_cancel {number}` | let go of it and drop what was heard |
//!
//! They fail with a code the page knows: `recording`, `no-model`, `busy`,
//! `not-running`, `no-microphone`, `engine-failed`.

use keeper_audio::dictation::{Dictated, DictationError};
use keeper_audio::transcribe::whisper_language;
use tauri::State;

use crate::audio::AudioState;

/// The most names and terms read of what the page sends.
const MAX_TERMS: usize = 200;

fn code(error: DictationError) -> String {
    if let DictationError::Mic(detail) | DictationError::Engine(detail) = &error {
        eprintln!("memorize: dictation: {detail}");
    }
    error.code().to_string()
}

async fn blocking<T: Send + 'static>(run: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run).await.map_err(|e| e.to_string())?
}

/// Open the microphone, for a page or (KY-5) for another app. It blocks.
pub(crate) fn begin(state: &AudioState) -> Result<u64, String> {
    if state.is_recording() {
        return Err("recording".into());
    }
    if state.0.models.ready_path().is_none() {
        return Err("no-model".into());
    }
    let number = state.0.dictation.start().map_err(code)?;
    // A recording may have started while the system asked for the microphone.
    if state.is_recording() {
        state.0.dictation.cancel(Some(number));
        return Err("recording".into());
    }
    Ok(number)
}

#[tauri::command]
pub async fn dictation_start(state: State<'_, AudioState>) -> Result<u64, String> {
    let state = state.inner().clone();
    blocking(move || begin(&state)).await
}

#[tauri::command]
pub async fn dictation_stop(
    state: State<'_, AudioState>,
    number: u64,
    language: Option<String>,
    terms: Option<Vec<String>>,
) -> Result<Dictated, String> {
    let state = state.inner().clone();
    let language = whisper_language(language.as_deref());
    let mut terms = terms.unwrap_or_default();
    terms.truncate(MAX_TERMS);
    blocking(move || match state.0.dictation.stop(Some(number), language.as_deref(), &terms) {
        // A meeting began to be recorded: it has the microphone now.
        Err(DictationError::NotRunning) if state.is_recording() => Err("recording".into()),
        said => said.map_err(code),
    })
    .await
}

#[tauri::command]
pub async fn dictation_cancel(state: State<'_, AudioState>, number: u64) -> Result<bool, String> {
    let state = state.inner().clone();
    blocking(move || Ok(state.0.dictation.cancel(Some(number)))).await
}
