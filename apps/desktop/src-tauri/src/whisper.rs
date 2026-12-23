//! The model for on-device transcription (keeper-meetings KG-12): the three
//! commands Settings → "Transcribe on this device" calls. Granted with the
//! audio commands by the same capability (`audio.rs`).
//!
//! | command | does |
//! |---|---|
//! | `whisper_model_status` | the model: `absent`, `partial` (a download stopped part-way), `ready`; its size, source and SHA-256; whether a download runs |
//! | `whisper_model_download` | download it (resuming a partial one) from the URL fixed in keeper-whisper, verify its SHA-256, keep it under `<app data>/models/`; progress as `whisper://progress` events; resolves with the status |
//! | `whisper_model_remove` | stop a download, let go of the loaded model, delete the files |
//!
//! Nothing is downloaded but by `whisper_model_download`, which only the
//! member's press in Settings calls. The page names no URL and no path.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use keeper_whisper::{HttpFetcher, ModelStatus};
use serde::Serialize;
use tauri::{AppHandle, EventTarget, Emitter, State, WebviewWindow};

use crate::audio::AudioState;

pub const PROGRESS_EVENT: &str = "whisper://progress";

/// The status, and whether a download is running now.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelView {
    #[serde(flatten)]
    status: ModelStatus,
    downloading: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    bytes_done: u64,
    bytes_total: u64,
}

fn view(state: &AudioState) -> ModelView {
    ModelView { status: state.0.models.status(), downloading: state.0.downloading.load(Ordering::SeqCst) }
}

/// Progress events at most this often (plus the first and the last).
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[tauri::command]
pub fn whisper_model_status(state: State<'_, AudioState>) -> ModelView {
    view(state.inner())
}

#[tauri::command]
pub async fn whisper_model_download(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AudioState>,
) -> Result<ModelView, String> {
    let state = state.inner().clone();
    if state.0.downloading.swap(true, Ordering::SeqCst) {
        return Err("the model is already downloading".into());
    }
    state.0.cancel_download.store(false, Ordering::SeqCst);
    let label = window.label().to_string();
    let worker_state = state.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let inner = &worker_state.0;
        let mut last: Option<Instant> = None;
        let mut emit = |done: u64, total: u64| {
            if done == total || last.is_none_or(|t| t.elapsed() >= PROGRESS_EVERY) {
                last = Some(Instant::now());
                let _ = app.emit_to(
                    EventTarget::webview_window(label.as_str()),
                    PROGRESS_EVENT,
                    Progress { bytes_done: done, bytes_total: total },
                );
            }
        };
        inner.models.download(&HttpFetcher::new(), &mut emit, &inner.cancel_download)
    })
    .await;
    state.0.downloading.store(false, Ordering::SeqCst);
    match result {
        Ok(Ok(())) => Ok(view(&state)),
        Ok(Err(e)) => Err(e.to_string()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn whisper_model_remove(state: State<'_, AudioState>) -> Result<ModelView, String> {
    let state = state.inner().clone();
    let inner = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let s = &inner.0;
        // Stop a download first; it gives up between reads.
        s.cancel_download.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + Duration::from_secs(10);
        while s.downloading.load(Ordering::SeqCst) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        // The worker drops the loaded model before its next chunk; a chunk
        // being transcribed now finishes on the copy in memory.
        s.worker.unload();
        s.dictation.cancel(None);
        s.dictation.unload();
        s.models.remove()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(view(&state))
}
