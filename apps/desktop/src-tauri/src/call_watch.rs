//! The desktop app notices calls (keeper-meetings KG-20): the watcher
//! thread, the prompt window, the menu bar or tray icon, and its settings.
//!
//! - **The watcher** polls [`calls::mic_users`] every [`calls::POLL`] while
//!   "Watch for calls" is on and Keeper is not recording, and feeds
//!   [`calls::CallTracker`].
//! - **A call starts**: a small window opens in the top-right corner, above
//!   other windows, without taking focus, on the hosted app's
//!   [`CALL_PROMPT_PATH`] (`?app=Zoom&auto=0`). The page knows the member's
//!   calendar, so it can name the meeting. Its answer is a navigation to
//!   [`CALL_PROMPT_DONE_PATH`] (`?action=record&event=google:…`), which
//!   this side intercepts: the window closes and, for `record`, the main
//!   window comes forward and is sent `call://record` with the app and the
//!   event. The page in the main window makes the meeting and presses
//!   Record (so the consent notice still shows the first time).
//! - **The call ends**: the prompt closes if it is still open; if Keeper is
//!   recording, the main window is sent `call://ended`, and the page offers
//!   to stop.
//! - **The icon**: Open Memorize, Watch for calls, Record calls
//!   automatically (the prompt then records at once and says so), Open at
//!   login, Quit. Closing the main window hides it while watching is on.
//!
//! Nothing is recorded before the member says so or has turned on
//! "Record calls automatically"; the prompt window is never given IPC.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt;

use crate::audio::AudioState;
use crate::calls::{self, CallApp, CallEvent, CallTracker};

pub const PROMPT_LABEL: &str = "call-prompt";
/// The prompt page (apps/web-console-next/src/lib/desktop.ts).
pub const CALL_PROMPT_PATH: &str = "/desktop/call";
/// Where the prompt goes with its answer; the shell intercepts it.
pub const CALL_PROMPT_DONE_PATH: &str = "/desktop/call/done";
/// Started at login: open with the main window hidden.
pub const HIDDEN_ARG: &str = "--hidden";

const PROMPT_WIDTH: f64 = 380.0;
const PROMPT_HEIGHT: f64 = 176.0;

/// What the member chose in the icon's menu, kept in `<app data>/calls.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CallSettings {
    pub watch: bool,
    pub auto_record: bool,
}

impl Default for CallSettings {
    fn default() -> Self {
        CallSettings { watch: true, auto_record: false }
    }
}

impl CallSettings {
    pub fn load(path: &PathBuf) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &PathBuf) {
        if let Ok(bytes) = serde_json::to_vec_pretty(self) {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(path, bytes);
        }
    }
}

/// The shared state: the settings and where they are kept.
pub struct CallWatch {
    settings: Mutex<CallSettings>,
    path: PathBuf,
}

impl CallWatch {
    pub fn new(path: PathBuf) -> Arc<Self> {
        Arc::new(CallWatch { settings: Mutex::new(CallSettings::load(&path)), path })
    }

    pub fn settings(&self) -> CallSettings {
        *self.settings.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn update(&self, f: impl FnOnce(&mut CallSettings)) -> CallSettings {
        let mut s = self.settings.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut s);
        s.save(&self.path);
        *s
    }
}

/// The prompt's answer, from a navigation to [`CALL_PROMPT_DONE_PATH`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PromptAnswer {
    /// Record: the calendar event the page matched (`provider:id`), if any.
    Record { event: Option<String> },
    Dismiss,
}

/// `Some` when `url` is the prompt's answer on the app's own origin.
pub fn prompt_answer(base: &Url, url: &Url) -> Option<PromptAnswer> {
    if url.origin() != base.origin() || url.path().trim_end_matches('/') != CALL_PROMPT_DONE_PATH {
        return None;
    }
    let mut action = None;
    let mut event = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "action" => action = Some(v.into_owned()),
            // A calendar event key: provider, a colon, the provider's id.
            "event" if v.len() <= 1100 && (v.starts_with("google:") || v.starts_with("microsoft:")) => {
                event = Some(v.into_owned())
            }
            _ => {}
        }
    }
    Some(match action.as_deref() {
        Some("record") => PromptAnswer::Record { event },
        _ => PromptAnswer::Dismiss,
    })
}

/// The prompt page's address for a call in `app`.
pub fn prompt_url(base: &Url, app: &CallApp, auto: bool) -> Option<Url> {
    let mut url = base.join(CALL_PROMPT_PATH).ok()?;
    url.query_pairs_mut()
        .append_pair("app", &app.label())
        .append_pair("auto", if auto { "1" } else { "0" });
    Some(url)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CallPayload {
    app: String,
    event: Option<String>,
}

fn close_prompt(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(PROMPT_LABEL) {
        let _ = window.close();
    }
}

fn open_prompt(app: &AppHandle, base: &Url, call: &CallApp, auto: bool) {
    if app.get_webview_window(PROMPT_LABEL).is_some() {
        return;
    }
    let Some(url) = prompt_url(base, call, auto) else { return };
    let handle = app.clone();
    let origin = base.clone();
    let label = call.label();
    let mut builder = WebviewWindowBuilder::new(app, PROMPT_LABEL, WebviewUrl::External(url))
        .title("Memorize")
        .inner_size(PROMPT_WIDTH, PROMPT_HEIGHT)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible_on_all_workspaces(true)
        .on_navigation(move |next| {
            let Some(answer) = prompt_answer(&origin, next) else {
                // Only the prompt and its own sign-in check may load here.
                return next.origin() == origin.origin() && next.path().starts_with(CALL_PROMPT_PATH);
            };
            let handle = handle.clone();
            let label = label.clone();
            // Off the navigation callback: closing a window inside it can
            // deadlock on Windows.
            tauri::async_runtime::spawn(async move {
                close_prompt(&handle);
                if let PromptAnswer::Record { event } = answer {
                    if let Some(main) = handle.get_webview_window(crate::MAIN_LABEL) {
                        crate::reveal(&main);
                    }
                    let _ = handle.emit_to(
                        EventTarget::webview_window(crate::MAIN_LABEL),
                        "call://record",
                        CallPayload { app: label, event },
                    );
                }
            });
            false
        });
    // The top-right corner of the main screen, under the menu bar.
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size().to_logical::<f64>(scale);
        let pos = monitor.position().to_logical::<f64>(scale);
        builder = builder.position(pos.x + size.width - PROMPT_WIDTH - 16.0, pos.y + 40.0);
    }
    if let Err(err) = builder.build() {
        eprintln!("memorize: could not open the call prompt: {err}");
    }
}

/// Start the watcher thread.
pub fn start(app: AppHandle, base: Url, audio: AudioState, watch: Arc<CallWatch>) {
    std::thread::Builder::new()
        .name("memorize-calls".into())
        .spawn(move || {
            let started = Instant::now();
            let mut tracker = CallTracker::new();
            loop {
                std::thread::sleep(calls::POLL);
                let settings = watch.settings();
                if !settings.watch {
                    tracker = CallTracker::new();
                    audio.note_call(None);
                    continue;
                }
                let recording = audio.is_recording();
                // KY-4: nor is someone dictating a call, where the system does
                // not say whose the busy microphone is.
                if cfg!(target_os = "macos") && !recording && audio.is_dictating() {
                    continue;
                }
                // While Keeper records, the busy microphone is ours: only the
                // systems that name processes can still tell the call app
                // apart (Windows, Linux); macOS cannot, and waits for Stop.
                let users = if recording && cfg!(target_os = "macos") {
                    tracker.active().map(|_| vec![])
                } else {
                    calls::mic_users()
                };
                let Some(users) = users else { continue };
                let now_ms = started.elapsed().as_millis() as u64;
                let app_now = if recording && cfg!(target_os = "macos") {
                    tracker.active().cloned()
                } else {
                    calls::call_app(users.iter())
                };
                let changed = tracker.observe(now_ms, app_now);
                // KY-3: whose window may be looked at.
                audio.note_call(tracker.active().cloned());
                match changed {
                    Some(CallEvent::Started(call)) => {
                        if !recording {
                            let handle = app.clone();
                            let base = base.clone();
                            let auto = settings.auto_record;
                            let _ = app.run_on_main_thread(move || open_prompt(&handle, &base, &call, auto));
                        }
                    }
                    Some(CallEvent::Ended(call)) => {
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || close_prompt(&handle));
                        if audio.is_recording() {
                            let _ = app.emit_to(
                                EventTarget::webview_window(crate::MAIN_LABEL),
                                "call://ended",
                                CallPayload { app: call.label(), event: None },
                            );
                        }
                    }
                    None => {}
                }
            }
        })
        .expect("start the call watcher");
}

/// The menu bar / tray icon and its menu.
pub fn tray(app: &AppHandle, watch: Arc<CallWatch>) -> tauri::Result<()> {
    let settings = watch.settings();
    let open = MenuItem::with_id(app, "open", "Open Memorize", true, None::<&str>)?;
    let watching = CheckMenuItem::with_id(app, "watch", "Watch for calls", true, settings.watch, None::<&str>)?;
    let auto = CheckMenuItem::with_id(
        app,
        "auto",
        "Record calls automatically",
        settings.watch,
        settings.auto_record,
        None::<&str>,
    )?;
    let at_login = CheckMenuItem::with_id(
        app,
        "login",
        "Open at login",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit Memorize", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &PredefinedMenuItem::separator(app)?,
            &watching,
            &auto,
            &at_login,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let auto_item = auto.clone();
    let mut builder = TrayIconBuilder::with_id("memorize")
        .tooltip("Memorize")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => {
                if let Some(main) = app.get_webview_window(crate::MAIN_LABEL) {
                    crate::reveal(&main);
                }
            }
            "watch" => {
                let s = watch.update(|s| s.watch = !s.watch);
                let _ = auto_item.set_enabled(s.watch);
                if !s.watch {
                    close_prompt(app);
                }
            }
            "auto" => {
                watch.update(|s| s.auto_record = !s.auto_record);
            }
            "login" => {
                let launcher = app.autolaunch();
                let on = launcher.is_enabled().unwrap_or(false);
                let _ = if on { launcher.disable() } else { launcher.enable() };
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Windows and Linux: a left click opens the app; the menu is on the right.
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                if !cfg!(target_os = "macos") {
                    if let Some(main) = tray.app_handle().get_webview_window(crate::MAIN_LABEL) {
                        crate::reveal(&main);
                    }
                }
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Url {
        Url::parse("https://keeper.example").unwrap()
    }

    #[test]
    fn reads_the_prompt_answer_on_the_app_origin_only() {
        let b = base();
        let record = b.join("/desktop/call/done?action=record&event=google:abc_123").unwrap();
        assert_eq!(prompt_answer(&b, &record), Some(PromptAnswer::Record { event: Some("google:abc_123".into()) }));
        let plain = b.join("/desktop/call/done?action=record").unwrap();
        assert_eq!(prompt_answer(&b, &plain), Some(PromptAnswer::Record { event: None }));
        let odd_event = b.join("/desktop/call/done?action=record&event=javascript:alert(1)").unwrap();
        assert_eq!(prompt_answer(&b, &odd_event), Some(PromptAnswer::Record { event: None }));
        let no = b.join("/desktop/call/done?action=dismiss").unwrap();
        assert_eq!(prompt_answer(&b, &no), Some(PromptAnswer::Dismiss));
        assert_eq!(prompt_answer(&b, &b.join("/desktop/call").unwrap()), None);
        let elsewhere = Url::parse("https://evil.example/desktop/call/done?action=record").unwrap();
        assert_eq!(prompt_answer(&b, &elsewhere), None);
    }

    #[test]
    fn the_prompt_page_names_the_app() {
        let url = prompt_url(&base(), &CallApp::Browser("Chrome"), true).unwrap();
        assert_eq!(url.path(), "/desktop/call");
        assert_eq!(url.query(), Some("app=a+call+in+Chrome&auto=1"));
    }

    #[test]
    fn settings_default_to_watching_and_asking() {
        assert_eq!(CallSettings::default(), CallSettings { watch: true, auto_record: false });
        let parsed: CallSettings = serde_json::from_str(r#"{"autoRecord":true}"#).unwrap();
        assert_eq!(parsed, CallSettings { watch: true, auto_record: true });
    }
}
