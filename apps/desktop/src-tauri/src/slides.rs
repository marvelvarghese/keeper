//! The slides of a call's window (keeper-capture KY-3, design §3): two
//! commands for the page, and what it is sent. `keeper-snap` looks; this says
//! at which window: that of the call the app noticed (`calls.rs`), and at no
//! other.
//!
//! | command | does |
//! |---|---|
//! | `slides_start {meetingId, offsetMs}` | look at the call's window while this meeting is recorded |
//! | `slides_stop` | look no more; Stop, and signing out, do it too |
//!
//! | event | payload |
//! |---|---|
//! | `slides://window` | `{meetingId, there}`: whether the call's window is on screen |
//! | `slides://slide` | `{meetingId, atMs, hash, data}`: a WebP, base64 |
//!
//! **Off** until it was tried in real calls: only an app started with
//! `KEEPER_SLIDES=1` offers it (`slides` in `audio_status`).

use std::sync::Mutex;

use base64::Engine;
use keeper_snap::window::{choose, Call, WindowInfo};
use keeper_snap::{Sampler, Seen, LOOK_EVERY};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, State, WebviewWindow};

use crate::audio::AudioState;
use crate::calls::{self, CallApp};

pub const WINDOW_EVENT: &str = "slides://window";
pub const SLIDE_EVENT: &str = "slides://slide";

/// Whether this app offers it: a system that can, and a tester who asked.
pub fn offered() -> bool {
    keeper_snap::SUPPORTED && std::env::var_os("KEEPER_SLIDES").is_some_and(|v| v == "1")
}

#[derive(Default)]
pub struct Slides {
    sampler: Mutex<Option<Sampler>>,
    /// The call the watcher noticed.
    call: Mutex<Option<CallApp>>,
}

impl Slides {
    pub fn note_call(&self, call: Option<CallApp>) {
        *self.call.lock().unwrap_or_else(|e| e.into_inner()) = call;
    }

    /// Nothing is sent once this returns. It may wait for a look to end.
    pub fn stop(&self) {
        let sampler = self.sampler.lock().unwrap_or_else(|e| e.into_inner()).take();
        drop(sampler);
    }

    /// The call that is on. Where the system names who uses the microphone it
    /// can be asked; macOS cannot, as Keeper itself uses it.
    fn call(&self) -> Option<CallApp> {
        let noticed = self.call.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if noticed.is_some() || cfg!(target_os = "macos") {
            return noticed;
        }
        calls::call_app(calls::mic_users()?.iter())
    }
}

/// The calls whose window can be told from the app's others.
fn kind(app: &CallApp) -> Option<Call> {
    match app {
        CallApp::Known("Zoom") => Some(Call::Zoom),
        CallApp::Known("Microsoft Teams") => Some(Call::Teams),
        CallApp::Known(_) => None,
        CallApp::Browser(_) => Some(Call::Browser),
    }
}

/// The window of this call among those on screen.
fn window_of(app: &CallApp, windows: &[WindowInfo], own_pid: u32) -> Option<WindowInfo> {
    choose(windows, kind(app)?, own_pid, |raw| calls::classify(raw).as_ref() == Some(app)).cloned()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowPayload {
    meeting_id: String,
    there: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SlidePayload {
    meeting_id: String,
    at_ms: u64,
    hash: String,
    data: String,
}

#[tauri::command]
pub async fn slides_start(app: AppHandle, window: WebviewWindow, state: State<'_, AudioState>, meeting_id: String, offset_ms: u64) -> Result<(), String> {
    if !offered() {
        return Err("off".into());
    }
    let state = state.inner().clone();
    if state.recording_meeting().as_deref() != Some(meeting_id.as_str()) {
        return Err("not-recording".into());
    }
    let screen = keeper_snap::screen().ok_or("unsupported")?;
    let target = EventTarget::webview_window(window.label());
    let looking = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.0.slides.stop();
        let sampler = Sampler::start(
            screen,
            offset_ms,
            LOOK_EVERY,
            move |windows| window_of(&looking.0.slides.call()?, windows, std::process::id()),
            {
                let meeting_id = meeting_id.clone();
                move |seen| {
                    let meeting_id = meeting_id.clone();
                    let _ = match seen {
                        Seen::Window(there) => app.emit_to(target.clone(), WINDOW_EVENT, WindowPayload { meeting_id, there }),
                        Seen::Slide(slide) => {
                            let data = base64::engine::general_purpose::STANDARD.encode(&slide.webp);
                            app.emit_to(target.clone(), SLIDE_EVENT, SlidePayload { meeting_id, at_ms: slide.at_ms, hash: slide.hash, data })
                        }
                    };
                }
            },
        )
        .map_err(|e| e.to_string())?;
        *state.0.slides.sampler.lock().unwrap_or_else(|e| e.into_inner()) = Some(sampler);
        // The recording may have been stopped while it started.
        if state.recording_meeting().as_deref() != Some(meeting_id.as_str()) {
            state.0.slides.stop();
            return Err("not-recording".to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn slides_stop(state: State<'_, AudioState>) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.0.slides.stop()).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(id: u64, app: &str, title: &str) -> WindowInfo {
        WindowInfo { id, pid: 1, app: app.into(), title: title.into(), width: 1200, height: 800 }
    }

    #[test]
    fn looks_at_the_noticed_call_s_window_as_each_system_names_apps() {
        let windows = [
            window(1, "Google Chrome", "Zoom Meeting"),
            window(2, "zoom.us", "Zoom Meeting"),
            window(3, r"C:\Program Files\Zoom\bin\Zoom.exe", "Zoom Meeting"),
            window(4, "Slack", "Huddle"),
            window(5, r"C:\Program Files\WindowsApps\MSTeams_1.2_x64__8wekyb3d8bbwe\ms-teams.exe", "Weekly sync | Microsoft Teams"),
        ];
        let id = |app: CallApp, from: usize| window_of(&app, &windows[from..], 9).map(|w| w.id);
        assert!(matches!(id(CallApp::Known("Zoom"), 0), Some(2 | 3)));
        assert_eq!(id(CallApp::Known("Zoom"), 2), Some(3));
        assert_eq!(id(CallApp::Browser("Chrome"), 0), Some(1));
        assert_eq!(id(CallApp::Browser("Edge"), 0), None);
        assert_eq!(id(CallApp::Known("Slack"), 0), None);
        assert_eq!(id(CallApp::Known("Microsoft Teams"), 0), Some(5));
        assert_eq!(window_of(&CallApp::Known("Zoom"), &windows, 1), None);
    }

    #[test]
    fn is_off_unless_a_tester_asked() {
        assert!(std::env::var_os("KEEPER_SLIDES").is_some() || !offered());
    }
}
