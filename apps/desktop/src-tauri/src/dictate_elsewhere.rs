//! Voice typing into other apps (keeper-capture KY-5, design §4). **Off until
//! the member turns it on** in Settings, where the page says why macOS will
//! ask for Accessibility; macOS asks then, and never before.
//!
//! Ctrl+Shift+Space is held as in a Keeper page (KY-4). The shortcut is taken
//! from the system only while this is on and Keeper's main window is not in
//! front: there the page has it. What is said becomes text on this computer
//! and is pasted into the app that was in front when the keys went down
//! (`keeper-paste`: never into a password field, and the clipboard is put
//! back). A small window that takes no focus says what is happening.
//!
//! | command | does |
//! |---|---|
//! | `dictation_elsewhere {on?, language?, terms?}` | turn it on or off; tell the member's language and names, kept in memory; answers `{offered, on, permitted}` |
//!
//! | event | payload |
//! |---|---|
//! | `dictation://said` | `{text, pasted}`: for the page the member chose to keep it in, if one |

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use keeper_audio::transcribe::whisper_language;
use keeper_paste::{desk, paste_text, Target, Waits};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::audio::AudioState;
use crate::hold::{work, Event, Keys, Work};

pub const NOTE_LABEL: &str = "dictation-note";
pub const SAID_EVENT: &str = "dictation://said";
/// The page in `frontend/` that says what is happening. No remote page and no IPC.
const NOTE_PAGE: &str = "dictating.html";
const NOTE_SIZE: (f64, f64) = (320.0, 44.0);
const NOTE_STAYS: Duration = Duration::from_secs(3);
/// A hold ends by itself then: more is not heard.
const HOLD_MOST: Duration = Duration::from_secs(120);
/// The most names and terms read of what the page sends.
const MAX_TERMS: usize = 200;

pub fn shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space)
}

/// Kept in `<app data>/dictation.json`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct Settings {
    elsewhere: bool,
}

#[derive(Default)]
struct Hints {
    language: Option<String>,
    terms: Vec<String>,
}

pub struct Elsewhere {
    path: PathBuf,
    on: AtomicBool,
    /// The system would not give the shortcut: another app has it.
    taken: AtomicBool,
    hints: Mutex<Hints>,
    keys: Keys<Option<Target>>,
    /// The worker's end, until it is started.
    from: Mutex<Option<Receiver<Event<Option<Target>>>>>,
    at_work: Arc<AtomicBool>,
    /// Which note is shown, so that an older one's end does not hide it.
    note: Mutex<u64>,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Elsewhere {
    pub fn new(path: PathBuf) -> Arc<Self> {
        let settings: Settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let (to, from) = channel();
        let at_work = Arc::new(AtomicBool::new(false));
        Arc::new(Elsewhere {
            path,
            on: AtomicBool::new(settings.elsewhere && keeper_paste::SUPPORTED),
            taken: AtomicBool::new(false),
            hints: Mutex::default(),
            keys: Keys::new(to, at_work.clone()),
            from: Mutex::new(Some(from)),
            at_work,
            note: Mutex::default(),
        })
    }

    /// Start the worker, once. `base` is the app's address.
    pub fn start(self: &Arc<Self>, app: AppHandle, audio: AudioState, base: Url) {
        let Some(from) = locked(&self.from).take() else { return };
        let state = self.clone();
        let spawned = std::thread::Builder::new().name("memorize-dictation".into()).spawn(move || {
            let at_work = state.at_work.clone();
            work(&from, &at_work, HOLD_MOST, &mut Speaking { app, audio, state, base, number: None });
        });
        if let Err(error) = spawned {
            eprintln!("memorize: dictation into other apps is off: {error}");
        }
    }

    /// What is chosen is what is in the file: else "off" could be on again next time.
    fn set(&self, on: bool) -> Result<(), String> {
        // Off at once, whatever becomes of the file.
        if !on {
            self.on.store(false, Ordering::SeqCst);
        }
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let bytes = serde_json::to_vec(&Settings { elsewhere: on }).map_err(|e| e.to_string())?;
        std::fs::write(&self.path, bytes).map_err(|e| e.to_string())?;
        self.on.store(on, Ordering::SeqCst);
        Ok(())
    }

    /// Signing out: the next member on this computer starts without it, and
    /// without this one's names.
    pub fn sign_out(self: &Arc<Self>, app: &AppHandle) {
        *locked(&self.hints) = Hints::default();
        if self.on.load(Ordering::SeqCst) {
            if let Err(error) = self.set(false) {
                eprintln!("memorize: dictation into other apps could not be turned off for good: {error}");
            }
        }
        self.sync_soon(app);
    }

    fn sync_soon(self: &Arc<Self>, app: &AppHandle) {
        let (state, handle) = (self.clone(), app.clone());
        let _ = app.run_on_main_thread(move || state.sync(&handle, main_in_front(&handle)));
    }

    /// Take the shortcut from the system, or give it back.
    pub fn sync(&self, app: &AppHandle, main_in_front: bool) {
        let shortcuts = app.global_shortcut();
        let wanted = self.on.load(Ordering::SeqCst) && !main_in_front;
        if !wanted {
            // The end of a hold is not told any more.
            self.keys.lost();
        }
        if wanted == shortcuts.is_registered(shortcut()) {
            return;
        }
        let done = if wanted { shortcuts.register(shortcut()) } else { shortcuts.unregister(shortcut()) };
        if wanted {
            self.taken.store(done.is_err(), Ordering::SeqCst);
        }
        if let Err(error) = done {
            eprintln!("memorize: the dictation shortcut: {error}");
        }
    }
}

fn main_in_front(app: &AppHandle) -> bool {
    app.get_webview_window(crate::MAIN_LABEL).is_some_and(|w| w.is_focused().unwrap_or(false))
}

#[derive(Serialize)]
pub struct Answer {
    /// This system can.
    offered: bool,
    on: bool,
    /// The system lets it press keys.
    permitted: bool,
    /// Another app has the shortcut.
    taken: bool,
}

#[tauri::command]
pub async fn dictation_elsewhere(app: AppHandle, state: State<'_, Arc<Elsewhere>>, on: Option<bool>, language: Option<String>, terms: Option<Vec<String>>) -> Result<Answer, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(mut desk) = desk() else { return Ok(Answer { offered: false, on: false, permitted: false, taken: false }) };
        if language.is_some() || terms.is_some() {
            let mut terms = terms.unwrap_or_default();
            terms.truncate(MAX_TERMS);
            *locked(&state.hints) = Hints { language: whisper_language(language.as_deref()), terms };
        }
        if let Some(on) = on {
            state.set(on)?;
            state.sync_soon(&app);
        }
        // Only the member's own turning it on brings up the system's question.
        Ok(Answer { offered: true, on: state.on.load(Ordering::SeqCst), permitted: desk.permitted(on == Some(true)), taken: state.taken.load(Ordering::SeqCst) })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone, Serialize)]
struct Said {
    text: String,
    pasted: bool,
}

/// The shortcut went down or up, somewhere that is not Keeper. On the event
/// thread: the worker does what takes time.
pub fn pressed(app: &AppHandle, shortcut_state: ShortcutState) {
    let Some(state) = app.try_state::<Arc<Elsewhere>>() else { return };
    match shortcut_state {
        ShortcutState::Pressed => {
            if !state.on.load(Ordering::SeqCst) {
                return;
            }
            // The app in front is asked at once, before anything can change it.
            let target = desk().and_then(|mut desk| desk.target());
            if !state.keys.down(target) {
                let (app, state) = (app.clone(), state.inner().clone());
                std::thread::spawn(move || note(&app, &state, "busy", true));
            }
        }
        ShortcutState::Released => state.keys.up(),
    }
}

struct Speaking {
    app: AppHandle,
    audio: AudioState,
    state: Arc<Elsewhere>,
    base: Url,
    /// The dictation of this hold: neither its end nor its cancel touches a page's.
    number: Option<u64>,
}

impl Speaking {
    fn note(&self, what: &str, brief: bool) {
        note(&self.app, &self.state, what, brief);
    }

    /// Only to the app's own page: the main window goes elsewhere to sign in.
    fn tell(&self, text: String, pasted: bool) {
        let ours = self.app.get_webview_window(crate::MAIN_LABEL).and_then(|w| w.url().ok()).is_some_and(|url| url.origin() == self.base.origin());
        if ours {
            let _ = self.app.emit_to(EventTarget::webview_window(crate::MAIN_LABEL), SAID_EVENT, Said { text, pasted });
        }
    }
}

impl Work<Option<Target>> for Speaking {
    fn begin(&mut self, target: &Option<Target>) -> Result<(), String> {
        let mut desk = desk().ok_or("failed")?;
        if target.is_none() {
            return Err("moved".into());
        }
        if !desk.permitted(false) {
            return Err("not-permitted".into());
        }
        if desk.secret() {
            return Err("secret".into());
        }
        self.number = Some(crate::dictation::begin(&self.audio)?);
        Ok(())
    }

    fn listening(&mut self) {
        self.note("listening", false);
    }

    fn finish(&mut self, target: Option<Target>) {
        self.note("working", false);
        let (language, terms) = {
            let hints = locked(&self.state.hints);
            (hints.language.clone(), hints.terms.clone())
        };
        let text = match self.audio.0.dictation.stop(self.number, language.as_deref(), &terms) {
            Ok(said) if said.text.is_empty() => return self.note("nothing", true),
            Ok(said) => said.text,
            // `not-running`: a meeting recording took the microphone.
            Err(error) => return self.note(error.code(), true),
        };
        let (Some(mut desk), Some(target)) = (desk(), target) else { return self.note("failed", true) };
        let pasted = paste_text(desk.as_mut(), &text, target, Waits::default());
        self.note(
            match pasted {
                Ok(true) => "done",
                Ok(false) => "clipboard-lost",
                Err(why) => why.code(),
            },
            true,
        );
        self.tell(text, pasted.is_ok());
    }

    fn dropped(&mut self) {
        self.audio.0.dictation.cancel(self.number);
        self.note("moved", true);
    }

    fn refused(&mut self, why: &str) {
        self.note(why, true);
    }
}

/// Say it in the small window; `brief`: only for a moment.
fn note(app: &AppHandle, state: &Arc<Elsewhere>, what: &str, brief: bool) {
    let mine = {
        let mut shown = locked(&state.note);
        *shown += 1;
        *shown
    };
    // Not on the main thread: making a window there can deadlock on Windows.
    show_note(app, what);
    if !brief {
        return;
    }
    let stays = if what == "done" { Duration::ZERO } else { NOTE_STAYS };
    let (app, state) = (app.clone(), state.clone());
    std::thread::spawn(move || {
        std::thread::sleep(stays);
        if *locked(&state.note) == mine {
            if let Some(window) = app.get_webview_window(NOTE_LABEL) {
                let _ = window.close();
            }
        }
    });
}

fn show_note(app: &AppHandle, what: &str) {
    // One of ours, always; checked as it goes into a script.
    if !what.bytes().all(|b| b.is_ascii_lowercase() || b == b'-') {
        return;
    }
    if let Some(window) = app.get_webview_window(NOTE_LABEL) {
        let _ = window.eval(format!("location.hash = '{what}'"));
        return;
    }
    let mut builder = WebviewWindowBuilder::new(app, NOTE_LABEL, WebviewUrl::App(format!("{NOTE_PAGE}#{what}").into()))
        .title("Memorize")
        .inner_size(NOTE_SIZE.0, NOTE_SIZE.1)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        // The cursor stays where the text is to go.
        .focused(false)
        .focusable(false)
        .visible_on_all_workspaces(true);
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor();
        let (size, at) = (monitor.size().to_logical::<f64>(scale), monitor.position().to_logical::<f64>(scale));
        builder = builder.position(at.x + (size.width - NOTE_SIZE.0) / 2.0, at.y + size.height - NOTE_SIZE.1 - 96.0);
    }
    if let Err(error) = builder.build() {
        eprintln!("memorize: could not show the dictation note: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_off_until_turned_on_and_then_remembered() {
        let path = std::env::temp_dir().join(format!("memorize-elsewhere-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        assert!(!Elsewhere::new(path.clone()).on.load(Ordering::SeqCst));
        Elsewhere::new(path.clone()).set(true).unwrap();
        assert_eq!(Elsewhere::new(path.clone()).on.load(Ordering::SeqCst), keeper_paste::SUPPORTED);
        std::fs::write(&path, "not json").unwrap();
        assert!(!Elsewhere::new(path.clone()).on.load(Ordering::SeqCst));
        let _ = std::fs::remove_file(&path);
    }

    /// Each thing the shell may say has words in the note's page.
    #[test]
    fn the_note_has_words_for_everything() {
        let page = include_str!("../../frontend/dictating.html");
        for what in ["listening", "working", "nothing", "done", "recording", "no-model", "busy", "not-running", "no-microphone", "engine-failed", "not-permitted", "secret", "moved", "keys-held", "clipboard", "clipboard-lost", "failed"] {
            assert!(page.contains(&format!("\"{what}\":")), "{what}");
        }
    }
}
