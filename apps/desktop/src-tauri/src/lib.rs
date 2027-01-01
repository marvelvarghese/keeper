//! The Memorize desktop app (keeper-offline KN-6, design §8).
//!
//! One window that loads the hosted app (its service worker and IndexedDB
//! make it work offline exactly as the web app does), plus four small native
//! things:
//!
//! - `keeper://w/<ws>/p/<page>` and `keeper://w/<ws>/home` open in the window
//!   (`links.rs`); a link that starts a second copy goes to the running one;
//! - Cmd/Ctrl+Shift+K opens a small always-on-top quick-note window on the
//!   app's `/quick-note`, which closes itself by navigating to
//!   `/quick-note/done` (intercepted here; the page never loads);
//! - the main window remembers its size and place;
//! - the title bar is the system's.
//!
//! - native recording (keeper-meetings KG-11, `audio.rs`): the mic and the
//!   call's audio through the `keeper-audio` crate, chunks kept on disk until
//!   the page has uploaded them.
//! - on-device transcription (keeper-meetings KG-12, `whisper.rs` and the
//!   `keeper-whisper` crate): when the member downloaded the model and turned
//!   it on, each chunk is transcribed here by whisper.cpp and its text is
//!   sent instead of its audio.
//!
//! SECURITY. The pages are remote. KN-6 gave them nothing native; KG-11
//! supersedes that with one narrow grant: the `keeper-audio` capability,
//! added at start, lets the MAIN window call the seven `audio_*` commands
//! (and KG-12's three `whisper_model_*` ones: status, download from a URL
//! fixed in Rust, remove; and KY-4's three `dictation_*` ones, which answer
//! text and never audio) and listen to events, and only while it shows the
//! app's own origin
//! (`remote.urls` = `<app origin>/*`, `local` off). The quick-note window,
//! any other site the main window navigates to, and the bundled placeholder
//! get nothing. The commands are declared to the ACL (build.rs), so none is
//! callable without the capability. There is no fs, shell, http or other
//! plugin permission, and `withGlobalTauri` stays off (the page calls through
//! `__TAURI_INTERNALS__`, which Tauri injects into every page; the ACL, not
//! the injection, is the gate). Everything else native is driven from Rust.

//!
//! ON THE PHONES (keeper-meetings KG-13) the same crate is the iOS and
//! Android app: one window on the hosted app (risk KG-D's fallback: the
//! static export builds but cannot reach the API from the shell's origin;
//! see ../README.md, "Mobile"), the same `keeper-audio` capability, and the
//! microphone recorded natively by the `keeper-mobile-audio` plugin
//! (`mobile_audio.rs`) so a meeting goes on with the screen locked. No
//! quick-note window, shortcut, window state or single-instance (desktop
//! plugins, not built for the phones), and no on-device transcription.

mod audio;
// KG-20: noticing a call, and the icon that keeps the app watching.
#[cfg(desktop)]
mod call_watch;
#[cfg(desktop)]
mod calls;
#[cfg(desktop)]
mod dictation;
mod links;
#[cfg(mobile)]
mod mobile_audio;
#[cfg(desktop)]
mod whisper;

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The hosted app the windows load: prod unless the build said otherwise
/// (`KEEPER_APP_URL`, checked by build.rs).
const DEFAULT_APP_URL: &str = "https://keeper-web-console-next-prod.cookpool.workers.dev";

const MAIN_LABEL: &str = "main";
#[cfg_attr(mobile, allow(dead_code))]
const QUICK_NOTE_LABEL: &str = "quick-note";
/// The app's quick-note screen (apps/web-console-next/src/lib/desktop.ts).
#[cfg_attr(mobile, allow(dead_code))]
const QUICK_NOTE_PATH: &str = "/quick-note";
/// Where the quick note goes when it is saved or dismissed.
#[cfg_attr(mobile, allow(dead_code))]
const QUICK_NOTE_DONE_PATH: &str = "/quick-note/done";

/// Set on every page before it runs, so the app knows it is inside the
/// desktop app (it also sees Tauri's own `__TAURI_INTERNALS__`). KG-13 adds
/// `platform` (`std::env::consts::OS`: `macos`, `windows`, `linux`, `ios`,
/// `android`), so the page can tell a phone from a computer
/// (`isMobileShell` in apps/web-console-next/src/lib/desktop.ts). KL-6 adds
/// `titleBar`: `overlay` where the window has none of its own and the page
/// leaves room for the three buttons (the main window on macOS), else `system`.
fn shell_marker(title_bar: &str) -> String {
    format!(
        "Object.defineProperty(window, '__KEEPER_DESKTOP__', {{ value: Object.freeze({{ scheme: 'keeper', version: '{}', platform: '{}', titleBar: '{}' }}), configurable: false }});",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        title_bar,
    )
}

/// The main window's title bar (KL-6). Windows and Linux keep the system's: a
/// page that did not load would otherwise leave a window nobody can close.
const MAIN_TITLE_BAR: &str = if cfg!(target_os = "macos") { "overlay" } else { "system" };

/// What the app's own pages may do to the main window on macOS, where it has
/// no title bar (KL-6): be dragged by its top, and zoomed by a double click
/// there. Not its size, place, or any other window.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn window_capability(app_origin: &str) -> tauri::ipc::CapabilityBuilder {
    tauri::ipc::CapabilityBuilder::new("keeper-window")
        .remote(audio::remote_pattern(app_origin))
        .local(false)
        .window(MAIN_LABEL)
        .permission("core:window:allow-start-dragging")
        .permission("core:window:allow-internal-toggle-maximize")
}

fn app_url() -> Url {
    let raw = match option_env!("KEEPER_APP_URL") {
        Some(url) if !url.is_empty() => url,
        _ => DEFAULT_APP_URL,
    };
    Url::parse(raw).expect("KEEPER_APP_URL is a URL (checked by build.rs)")
}

/// Where the main window opens when no link launched the app: at sign-in,
/// never on the marketing landing page, on desktop and phone alike. `/login`
/// forwards a signed-in person to their workspace.
fn app_start(base: &Url) -> Url {
    base.join("login").unwrap_or_else(|_| base.clone())
}

/// The app URL a deep link opens, or `None` if it is not one we open.
fn deep_link_target(base: &Url, link: &Url) -> Option<Url> {
    let path = links::app_path(link.as_str())?;
    base.join(&path).ok()
}

fn reveal(window: &WebviewWindow) {
    // Minimising is a desktop notion (not in Tauri's mobile window API).
    #[cfg(desktop)]
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn open_deep_links(app: &AppHandle, base: &Url, urls: &[Url]) {
    // The last link that is one of ours wins; the rest are ignored.
    let Some(target) = urls.iter().rev().find_map(|u| deep_link_target(base, u)) else {
        return;
    };
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.navigate(target);
        reveal(&window);
    }
}

#[cfg_attr(mobile, allow(dead_code))]
fn is_quick_note_done(base: &Url, url: &Url) -> bool {
    url.origin() == base.origin() && url.path().trim_end_matches('/') == QUICK_NOTE_DONE_PATH
}

#[cfg(desktop)]
fn open_quick_note(app: &AppHandle, base: &Url) {
    if let Some(window) = app.get_webview_window(QUICK_NOTE_LABEL) {
        reveal(&window);
        return;
    }
    let Ok(url) = base.join(QUICK_NOTE_PATH) else { return };
    let handle = app.clone();
    let origin = base.clone();
    let built = WebviewWindowBuilder::new(app, QUICK_NOTE_LABEL, WebviewUrl::External(url))
        .title("Quick note")
        .inner_size(440.0, 300.0)
        .min_inner_size(320.0, 220.0)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .focused(true)
        .initialization_script(shell_marker("system"))
        .on_navigation(move |next| {
            if !is_quick_note_done(&origin, next) {
                return true;
            }
            // Saved (or dismissed): close instead of loading the address.
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(window) = handle.get_webview_window(QUICK_NOTE_LABEL) {
                    let _ = window.close();
                }
            });
            false
        })
        .build();
    if let Err(err) = built {
        eprintln!("memorize: could not open the quick note: {err}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let base = app_url();
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

        // First, so a second copy hands over before anything else starts.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                reveal(&window);
            }
        }));

        // Cmd+Shift+K on macOS, Ctrl+Shift+K elsewhere.
        let modifier = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
        let quick_note = Shortcut::new(Some(modifier | Modifiers::SHIFT), Code::KeyK);
        let shortcut_base = base.clone();
        builder = builder
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(move |app, shortcut, event| {
                        if shortcut == &quick_note && event.state() == ShortcutState::Pressed {
                            // Off the event thread: building a window here can
                            // deadlock on Windows.
                            let app = app.clone();
                            let base = shortcut_base.clone();
                            tauri::async_runtime::spawn(async move { open_quick_note(&app, &base) });
                        }
                    })
                    .build(),
            )
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_denylist(&[QUICK_NOTE_LABEL, call_watch::PROMPT_LABEL])
                    .build(),
            )
            // KG-20: "Open at login" (off until the member turns it on in the
            // icon's menu); a launch at login starts with the window hidden.
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec![call_watch::HIDDEN_ARG]),
            ));
    }

    #[cfg(desktop)]
    {
        builder = builder.invoke_handler(tauri::generate_handler![
            audio::audio_start,
            audio::audio_stop,
            audio::audio_status,
            audio::audio_pending_chunks,
            audio::audio_chunk_bytes,
            audio::audio_chunk_done,
            audio::audio_wipe,
            whisper::whisper_model_status,
            whisper::whisper_model_download,
            whisper::whisper_model_remove,
            dictation::dictation_start,
            dictation::dictation_stop,
            dictation::dictation_cancel,
        ]);
    }

    // KG-13, the phones: the same audio commands (no whisper_model_*), and
    // the native microphone plugin they drive.
    #[cfg(mobile)]
    {
        builder = builder.plugin(tauri_plugin_keeper_mobile_audio::init()).invoke_handler(
            tauri::generate_handler![
                audio::audio_start,
                audio::audio_stop,
                audio::audio_status,
                audio::audio_pending_chunks,
                audio::audio_chunk_bytes,
                audio::audio_chunk_done,
                audio::audio_wipe,
            ],
        );
    }

    builder
        .plugin(tauri_plugin_deep_link::init())
        .setup(move |app| {
            use tauri_plugin_deep_link::DeepLinkExt;

            // Native recording (KG-11): the outbox under the app's data
            // directory, and the one capability the page gets.
            #[cfg(desktop)]
            {
                match app.path().app_data_dir() {
                    Ok(dir) => {
                        // KG-12: the model (only if the member downloaded it)
                        // under <app data>/models, and the transcription
                        // worker, whose events go to the main window.
                        let state = audio::AudioState::new(
                            dir.join("audio"),
                            dir.join("models"),
                            app.handle().clone(),
                            MAIN_LABEL,
                        );
                        state.resume_transcriptions();
                        app.manage(state);
                        let origin = base.origin().ascii_serialization();
                        if let Err(err) = app.add_capability(audio::capability(&origin, MAIN_LABEL)) {
                            // The page then sees no native recording and uses the browser's.
                            eprintln!("memorize: native recording is off: {err}");
                        }
                    }
                    Err(err) => eprintln!("memorize: no data directory, native recording is off: {err}"),
                }
            }

            // KG-13, the phones: the outbox the same, the source the native
            // microphone, the capability the same (the main window, the app's
            // origin, the audio commands and events).
            #[cfg(mobile)]
            {
                match app.path().app_data_dir() {
                    Ok(dir) => {
                        let capture = mobile_audio::capture_factory(app.handle().clone());
                        app.manage(audio::AudioState::new_mobile(dir.join("audio"), capture));
                        let origin = base.origin().ascii_serialization();
                        if let Err(err) = app.add_capability(audio::capability(&origin, MAIN_LABEL)) {
                            eprintln!("memorize: native recording is off: {err}");
                        }
                    }
                    Err(err) => eprintln!("memorize: no data directory, native recording is off: {err}"),
                }
            }

            // Linux and Windows learn the scheme from the installer; this also
            // covers an AppImage and a development run.
            #[cfg(any(windows, target_os = "linux"))]
            {
                if let Err(err) = app.deep_link().register_all() {
                    eprintln!("memorize: could not register keeper:// links: {err}");
                }
            }

            // Launched by a link: start there.
            let start = app
                .deep_link()
                .get_current()
                .ok()
                .flatten()
                .and_then(|urls| urls.iter().rev().find_map(|u| deep_link_target(&base, u)))
                .unwrap_or_else(|| app_start(&base));

            let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::External(start))
                .initialization_script(shell_marker(MAIN_TITLE_BAR));
            // KG-20: opened at login, the app starts in the menu bar / tray.
            #[cfg(desktop)]
            let builder = builder.visible(!std::env::args().any(|a| a == call_watch::HIDDEN_ARG));
            // iOS (KG-18): Info.ios.plist lists WKAppBoundDomains (service
            // workers need them), and with that key WKWebView runs no user
            // script — not Tauri's IPC, not the shell marker — unless the
            // webview limits itself to those domains. Without this the page
            // never knew it was in the phone app: no safe-area class (the
            // header sat under the status bar) and no native recording.
            #[cfg(target_os = "ios")]
            let builder = builder.limit_navigations_to_app_bound_domains(true);
            // Desktop only: on a phone a size makes the webview lay the page
            // out at that width (1200 pt on iOS showed the desktop layout's
            // left edge); there the window is the screen.
            #[cfg(desktop)]
            let builder = builder
                .title("Memorize")
                .inner_size(1200.0, 800.0)
                .min_inner_size(480.0, 360.0);
            // KL-6: no title bar. The three buttons lie over the app's menu,
            // which has a strip of its own to drag the window by.
            #[cfg(target_os = "macos")]
            let builder = {
                let origin = base.origin().ascii_serialization();
                if let Err(err) = app.add_capability(window_capability(&origin)) {
                    eprintln!("memorize: the window cannot be dragged by the page: {err}");
                }
                builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(tauri::LogicalPosition::new(20.0, 22.0))
            };
            builder.build()?;

            // KG-20: watch for calls, from the menu bar / tray. Closing the
            // window hides it while watching is on; Quit is in the icon's menu.
            #[cfg(desktop)]
            {
                if let Ok(dir) = app.path().app_data_dir() {
                    let watch = call_watch::CallWatch::new(dir.join("calls.json"));
                    if let Err(err) = call_watch::tray(app.handle(), watch.clone()) {
                        eprintln!("memorize: no menu bar / tray icon: {err}");
                    }
                    if let Some(audio) = app.try_state::<audio::AudioState>() {
                        call_watch::start(app.handle().clone(), base.clone(), audio.inner().clone(), watch.clone());
                    }
                    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
                        let window = main.clone();
                        let audio = app.try_state::<audio::AudioState>().map(|s| s.inner().clone());
                        main.on_window_event(move |event| {
                            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                                // KY-4: nobody is listened to without a window that says so.
                                if let Some(audio) = audio.clone() {
                                    std::thread::spawn(move || audio.0.dictation.cancel(None));
                                }
                                if watch.settings().watch {
                                    api.prevent_close();
                                    let _ = window.hide();
                                }
                            }
                        });
                    }
                }
            }

            let handle = app.handle().clone();
            let link_base = base.clone();
            app.deep_link().on_open_url(move |event| {
                open_deep_links(&handle, &link_base, &event.urls());
            });

            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
                let modifier = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
                let quick_note = Shortcut::new(Some(modifier | Modifiers::SHIFT), Code::KeyK);
                // Another app may hold the shortcut: the app still runs.
                if let Err(err) = app.global_shortcut().register(quick_note) {
                    eprintln!("memorize: could not register the quick-note shortcut: {err}");
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Memorize");
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_app_opens_at_sign_in_not_the_landing_page() {
        let base = Url::parse("https://keeper-web-console-next-stage.cookpool.workers.dev").unwrap();
        assert_eq!(super::app_start(&base).as_str(), "https://keeper-web-console-next-stage.cookpool.workers.dev/login");
    }

    use super::*;

    #[test]
    fn default_app_url_is_prod() {
        if option_env!("KEEPER_APP_URL").unwrap_or("").is_empty() {
            assert_eq!(app_url().as_str(), format!("{DEFAULT_APP_URL}/"));
        }
    }

    #[test]
    fn the_marker_names_the_version_and_the_platform() {
        let marker = shell_marker("overlay");
        assert!(marker.contains("titleBar: 'overlay'"));
        assert!(marker.contains("'__KEEPER_DESKTOP__'"));
        assert!(marker.contains(&format!("version: '{}'", env!("CARGO_PKG_VERSION"))));
        assert!(marker.contains(&format!("platform: '{}'", std::env::consts::OS)));
        assert!(marker.contains("configurable: false"));
    }

    #[test]
    fn deep_links_become_app_urls_on_the_app_origin() {
        let base = Url::parse("https://keeper-web-console-next-stage.cookpool.workers.dev").unwrap();
        let link = Url::parse("keeper://w/acme/p/pg_0123456789abcdef0123456789abcdef").unwrap();
        assert_eq!(
            deep_link_target(&base, &link).unwrap().as_str(),
            "https://keeper-web-console-next-stage.cookpool.workers.dev/w/acme/p/pg_0123456789abcdef0123456789abcdef"
        );
        let other = Url::parse("keeper://w/acme/settings").unwrap();
        assert!(deep_link_target(&base, &other).is_none());
    }

    #[test]
    fn only_the_app_origins_done_address_closes_the_quick_note() {
        let base = Url::parse(DEFAULT_APP_URL).unwrap();
        assert!(is_quick_note_done(&base, &base.join("/quick-note/done").unwrap()));
        assert!(is_quick_note_done(&base, &base.join("/quick-note/done/").unwrap()));
        assert!(!is_quick_note_done(&base, &base.join("/quick-note").unwrap()));
        let elsewhere = Url::parse("https://example.com/quick-note/done").unwrap();
        assert!(!is_quick_note_done(&base, &elsewhere));
    }
}
