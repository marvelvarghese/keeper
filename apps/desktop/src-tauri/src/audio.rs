//! Native recording for the hosted page (keeper-meetings KG-11): the only
//! IPC the page has.
//!
//! Seven commands and two events, granted by one capability (`lib.rs`,
//! [`capability`]) to the main window, and only while it shows the app's own
//! origin:
//!
//! | command | does |
//! |---|---|
//! | `audio_start {meetingId, firstSeq, mic, system}` | start recording; chunks are numbered from `firstSeq` |
//! | `audio_stop` | stop; resolves once the last chunk is on disk and announced |
//! | `audio_status` | recording or not, what was opened, the level, Screen Recording permission |
//! | `audio_pending_chunks` | every chunk on disk waiting for upload |
//! | `audio_chunk_bytes {meetingId, seq}` | one chunk's bytes (an ArrayBuffer) |
//! | `audio_chunk_done {meetingId, seq}` | uploaded: delete it |
//! | `audio_wipe` | sign-out: stop, and delete every chunk |
//!
//! | event (to the window that started) | payload |
//! |---|---|
//! | `audio://chunk` | a [`PendingChunk`]: a chunk is on disk |
//! | `audio://pcm` | `{meetingId, data}`: 250 ms of PCM16LE, base64, for the live transcript |
//!
//! What the page cannot do with them: name a path (a meeting id must be
//! `mtg_<32 hex>`, a seq is a number), read anything but the chunks it
//! recorded, or reach any other native API; there is no fs, shell, http or
//! other plugin permission, and `withGlobalTauri` stays off.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use base64::Engine;
use keeper_audio::capture::{screen_permission, CaptureOptions, CaptureReport, ScreenPermission};
use keeper_audio::outbox::{Outbox, PendingChunk};
use keeper_audio::recorder::{Recorder, RecorderEvents};
use keeper_audio::{CHUNK_CONTENT_TYPE, CHUNK_MS, SAMPLE_RATE};
use serde::Serialize;
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, EventTarget, Emitter, State, WebviewWindow};

pub const CHUNK_EVENT: &str = "audio://chunk";
pub const PCM_EVENT: &str = "audio://pcm";

/// The commands, as `build.rs` declares them to the ACL (each gets an
/// `allow-<command>` permission) and as the capability grants them.
pub const COMMANDS: &[&str] = &[
    "audio_start",
    "audio_stop",
    "audio_status",
    "audio_pending_chunks",
    "audio_chunk_bytes",
    "audio_chunk_done",
    "audio_wipe",
];

/// The capability's identifier.
pub const CAPABILITY: &str = "keeper-audio";

/// The capability: the audio commands, and listening to events, for the main
/// window while it shows `app_origin` (scheme, host and port; no other site
/// the window might navigate to, and no local page).
pub fn capability(app_origin: &str, window: &str) -> CapabilityBuilder {
    let mut cap = CapabilityBuilder::new(CAPABILITY)
        .remote(remote_pattern(app_origin))
        .local(false)
        .window(window);
    for command in COMMANDS {
        cap = cap.permission(format!("allow-{}", command.replace('_', "-")));
    }
    // `listen`/`unlisten` only: the page may not emit events to the app.
    cap.permission("core:event:allow-listen").permission("core:event:allow-unlisten")
}

/// The URL pattern for every page of one origin.
pub fn remote_pattern(app_origin: &str) -> String {
    format!("{}/*", app_origin.trim_end_matches('/'))
}

struct Inner {
    outbox: Arc<Outbox>,
    active: Mutex<Option<Recorder>>,
}

/// The app's audio state: the outbox and the recording, if one runs.
#[derive(Clone)]
pub struct AudioState(Arc<Inner>);

impl AudioState {
    /// `root` is `<app data>/audio`.
    pub fn new(root: PathBuf) -> Self {
        AudioState(Arc::new(Inner { outbox: Arc::new(Outbox::new(root)), active: Mutex::new(None) }))
    }

    fn take_active(&self) -> Option<Recorder> {
        self.0.active.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

/// Sends a recording's events to the window that started it.
struct Emit {
    app: AppHandle,
    window: String,
    meeting_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PcmPayload<'a> {
    meeting_id: &'a str,
    /// PCM16LE, base64.
    data: String,
}

impl RecorderEvents for Emit {
    fn chunk(&self, chunk: &PendingChunk) {
        let _ = self.app.emit_to(EventTarget::webview_window(self.window.as_str()), CHUNK_EVENT, chunk);
    }

    fn pcm(&self, frame: &[u8]) {
        let payload = PcmPayload {
            meeting_id: &self.meeting_id,
            data: base64::engine::general_purpose::STANDARD.encode(frame),
        };
        let _ = self.app.emit_to(EventTarget::webview_window(self.window.as_str()), PCM_EVENT, payload);
    }

    fn error(&self, message: &str) {
        eprintln!("memorize: recording {}: {message}", self.meeting_id);
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub async fn audio_start(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AudioState>,
    meeting_id: String,
    first_seq: u32,
    mic: bool,
    system: bool,
) -> Result<CaptureReport, String> {
    let state = state.inner().clone();
    if state.0.active.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        return Err("a recording is already running".into());
    }
    let events = Arc::new(Emit { app, window: window.label().to_string(), meeting_id: meeting_id.clone() });
    let outbox = state.0.outbox.clone();
    // Opening devices blocks (on macOS, on the permission prompts).
    let recorder = tauri::async_runtime::spawn_blocking(move || {
        Recorder::start(&meeting_id, first_seq, CaptureOptions { mic, system }, outbox, events)
    })
    .await
    .map_err(err)?
    .map_err(err)?;
    let report = recorder.report().clone();
    let mut active = state.0.active.lock().unwrap_or_else(|e| e.into_inner());
    if active.is_some() {
        // Two starts raced: keep the first.
        drop(active);
        let _ = tauri::async_runtime::spawn_blocking(move || recorder.stop());
        return Err("a recording is already running".into());
    }
    *active = Some(recorder);
    Ok(report)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopReport {
    stopped: bool,
    meeting_id: Option<String>,
}

#[tauri::command]
pub async fn audio_stop(state: State<'_, AudioState>) -> Result<StopReport, String> {
    let Some(recorder) = state.take_active() else {
        return Ok(StopReport { stopped: false, meeting_id: None });
    };
    let meeting_id = recorder.meeting_id().to_string();
    tauri::async_runtime::spawn_blocking(move || recorder.stop()).await.map_err(err)?;
    Ok(StopReport { stopped: true, meeting_id: Some(meeting_id) })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    recording: bool,
    meeting_id: Option<String>,
    report: Option<CaptureReport>,
    level: f32,
    /// `macos`, `windows`, `linux`.
    platform: &'static str,
    screen_permission: ScreenPermission,
    content_type: &'static str,
    sample_rate: u32,
    chunk_ms: u32,
}

#[tauri::command]
pub fn audio_status(state: State<'_, AudioState>) -> Status {
    let active = state.0.active.lock().unwrap_or_else(|e| e.into_inner());
    Status {
        recording: active.is_some(),
        meeting_id: active.as_ref().map(|r| r.meeting_id().to_string()),
        report: active.as_ref().map(|r| r.report().clone()),
        level: active.as_ref().map(|r| r.level()).unwrap_or(0.0),
        platform: std::env::consts::OS,
        screen_permission: screen_permission(),
        content_type: CHUNK_CONTENT_TYPE,
        sample_rate: SAMPLE_RATE,
        chunk_ms: CHUNK_MS,
    }
}

#[tauri::command]
pub async fn audio_pending_chunks(state: State<'_, AudioState>) -> Result<Vec<PendingChunk>, String> {
    state.0.outbox.pending().map_err(err)
}

#[tauri::command]
pub async fn audio_chunk_bytes(
    state: State<'_, AudioState>,
    meeting_id: String,
    seq: u32,
) -> Result<tauri::ipc::Response, String> {
    let bytes = state.0.outbox.read(&meeting_id, seq).map_err(err)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn audio_chunk_done(state: State<'_, AudioState>, meeting_id: String, seq: u32) -> Result<bool, String> {
    state.0.outbox.done(&meeting_id, seq).map_err(err)
}

/// Sign-out: stop any recording (its last chunk is written, then deleted
/// with the rest) and delete every chunk.
#[tauri::command]
pub async fn audio_wipe(state: State<'_, AudioState>) -> Result<(), String> {
    if let Some(recorder) = state.take_active() {
        tauri::async_runtime::spawn_blocking(move || recorder.stop()).await.map_err(err)?;
    }
    state.0.outbox.wipe().map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pattern_covers_one_origin() {
        assert_eq!(
            remote_pattern("https://keeper-web-console-next-prod.cookpool.workers.dev"),
            "https://keeper-web-console-next-prod.cookpool.workers.dev/*"
        );
        assert_eq!(remote_pattern("http://localhost:3000/"), "http://localhost:3000/*");
    }

    #[test]
    fn every_command_is_declared_to_the_acl() {
        // build.rs passes the same list (it cannot import this module); keep them equal.
        let build_rs = include_str!("../build.rs");
        for command in COMMANDS {
            assert!(build_rs.contains(&format!("\"{command}\"")), "{command} missing from build.rs");
        }
    }
}
