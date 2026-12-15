//! Noticing a call (keeper-meetings KG-20).
//!
//! Every [`POLL`] the watcher asks the system which other apps are using the
//! microphone, and runs the answer through [`CallTracker`]: a call has
//! started once a call app (or a browser) has held the microphone for
//! [`START_AFTER`], and has ended once it has let go for [`END_AFTER`]. The
//! app then asks the member; it never records without being told to (or,
//! with "Record calls automatically" on, without showing that it does).
//!
//! How each system says who is using the microphone, with no permission and
//! no new prompt:
//!
//! | system | how |
//! |---|---|
//! | macOS | CoreAudio's `kAudioDevicePropertyDeviceIsRunningSomewhere` on the default input says the microphone is in use; the running apps (`ps -axco comm`) say which call app it is likely to be |
//! | Windows | the privacy registry, `HKCU\…\CapabilityAccessManager\ConsentStore\microphone`: an app whose `LastUsedTimeStop` is 0 is using it now (read with `reg query`, no window) |
//! | Linux | PulseAudio or PipeWire's source outputs (`pactl list source-outputs`): each recording client with its application name and process |
//!
//! Keeper's own recording is ignored: the watcher skips while one runs, and
//! its own process is filtered out where the system names processes.

use std::time::Duration;

/// How often the system is asked.
pub const POLL: Duration = Duration::from_secs(2);
/// How long a call app must hold the microphone before the app asks.
pub const START_AFTER: Duration = Duration::from_secs(6);
/// How long the microphone must be free before the call counts as over.
pub const END_AFTER: Duration = Duration::from_secs(30);

/// Who is using the microphone, as far as the system says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicUser {
    /// The app as the system names it (a process name, a package, a path).
    pub raw: String,
}

/// What kind of app a microphone user is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallApp {
    /// A call app Keeper knows by name: "Zoom", "Microsoft Teams"…
    Known(&'static str),
    /// A web browser: a call in a tab (Meet, a Teams or Zoom web call…).
    Browser(&'static str),
}

impl CallApp {
    /// How the prompt names it.
    pub fn label(&self) -> String {
        match self {
            CallApp::Known(name) => (*name).to_string(),
            CallApp::Browser(name) => format!("a call in {name}"),
        }
    }
}

const KNOWN: &[(&str, &str)] = &[
    ("zoom.us", "Zoom"),
    ("zoom", "Zoom"),
    ("cpthost", "Zoom"),
    ("ms-teams", "Microsoft Teams"),
    ("microsoft teams", "Microsoft Teams"),
    ("msteams", "Microsoft Teams"),
    ("teams", "Microsoft Teams"),
    ("webex", "Webex"),
    ("ciscowebex", "Webex"),
    ("slack", "Slack"),
    ("facetime", "FaceTime"),
    ("discord", "Discord"),
    ("skype", "Skype"),
    ("whatsapp", "WhatsApp"),
    ("signal", "Signal"),
    ("telegram", "Telegram"),
    ("gotomeeting", "GoTo Meeting"),
    ("bluejeans", "BlueJeans"),
    ("ringcentral", "RingCentral"),
    ("around", "Around"),
    ("tuple", "Tuple"),
];

const BROWSERS: &[(&str, &str)] = &[
    ("google chrome", "Chrome"),
    ("chrome", "Chrome"),
    ("chromium", "Chromium"),
    ("msedge", "Edge"),
    ("microsoft edge", "Edge"),
    ("firefox", "Firefox"),
    ("safari", "Safari"),
    ("com.apple.webkit", "Safari"),
    ("arc", "Arc"),
    ("brave", "Brave"),
    ("opera", "Opera"),
    ("vivaldi", "Vivaldi"),
];

/// The last part of a path or package, lower case, without `.exe`/`.app`.
fn stem(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\', '#']).next().unwrap_or(raw).trim().to_ascii_lowercase();
    last.trim_end_matches(".exe").trim_end_matches(".app").to_string()
}

fn matches(s: &str, family: &str, needle: &str) -> bool {
    s == needle
        || family == needle
        || s.starts_with(&format!("{needle} "))
        || family.ends_with(&format!(".{needle}"))
}

/// What `raw` is, or `None` for something that is not a call (dictation, a
/// voice memo, a game…). A Windows packaged app is named by its package
/// family (`MSTeams_8wekyb3d8bbwe`).
pub fn classify(raw: &str) -> Option<CallApp> {
    let s = stem(raw);
    let family = s.split('_').next().unwrap_or(&s).to_string();
    if let Some((_, name)) = KNOWN.iter().find(|(needle, _)| matches(&s, &family, needle)) {
        return Some(CallApp::Known(name));
    }
    BROWSERS
        .iter()
        .find(|(needle, _)| matches(&s, &family, needle))
        .map(|(_, name)| CallApp::Browser(name))
}

/// The call app among microphone users: a known call app first, then a browser.
pub fn call_app<'a>(users: impl IntoIterator<Item = &'a MicUser>) -> Option<CallApp> {
    let mut browser = None;
    for user in users {
        match classify(&user.raw) {
            Some(app @ CallApp::Known(_)) => return Some(app),
            Some(app @ CallApp::Browser(_)) => browser = browser.or(Some(app)),
            None => {}
        }
    }
    browser
}

/// What changed this poll.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallEvent {
    Started(CallApp),
    Ended(CallApp),
}

/// The debounce: started after [`START_AFTER`] of use, ended after
/// [`END_AFTER`] without. Times are milliseconds on any monotonic clock.
#[derive(Debug, Default)]
pub struct CallTracker {
    busy_since: Option<(u64, CallApp)>,
    active: Option<CallApp>,
    free_since: Option<u64>,
}

impl CallTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// The call that is on, if any.
    pub fn active(&self) -> Option<&CallApp> {
        self.active.as_ref()
    }

    /// Feed one poll: `app` is who holds the microphone now (None: nobody
    /// that counts, or Keeper itself).
    pub fn observe(&mut self, now_ms: u64, app: Option<CallApp>) -> Option<CallEvent> {
        match (self.active.is_some(), app) {
            (false, Some(app)) => {
                let since = match &self.busy_since {
                    Some((t, same)) if *same == app => *t,
                    _ => {
                        self.busy_since = Some((now_ms, app.clone()));
                        now_ms
                    }
                };
                if now_ms.saturating_sub(since) >= START_AFTER.as_millis() as u64 {
                    self.busy_since = None;
                    self.free_since = None;
                    self.active = Some(app.clone());
                    return Some(CallEvent::Started(app));
                }
                None
            }
            (false, None) => {
                self.busy_since = None;
                None
            }
            (true, Some(_)) => {
                self.free_since = None;
                None
            }
            (true, None) => {
                let since = *self.free_since.get_or_insert(now_ms);
                if now_ms.saturating_sub(since) >= END_AFTER.as_millis() as u64 {
                    self.free_since = None;
                    return self.active.take().map(CallEvent::Ended);
                }
                None
            }
        }
    }
}

// ── What each system says ───────────────────────────────────

/// The apps using the microphone now, Keeper excluded where the system can
/// tell. `None`: the system could not be asked this time.
pub fn mic_users() -> Option<Vec<MicUser>> {
    platform::mic_users()
}

#[cfg(target_os = "macos")]
mod platform {
    use super::MicUser;
    use std::ffi::c_void;
    use std::process::Command;

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    const fn four(code: &[u8; 4]) -> u32 {
        ((code[0] as u32) << 24) | ((code[1] as u32) << 16) | ((code[2] as u32) << 8) | code[3] as u32
    }

    const SYSTEM_OBJECT: u32 = 1;
    const DEFAULT_INPUT_DEVICE: u32 = four(b"dIn ");
    const RUNNING_SOMEWHERE: u32 = four(b"gone");
    const SCOPE_GLOBAL: u32 = four(b"glob");
    const ELEMENT_MAIN: u32 = 0;

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyData(
            object: u32,
            address: *const AudioObjectPropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            data_size: *mut u32,
            data: *mut c_void,
        ) -> i32;
    }

    fn get_u32(object: u32, selector: u32) -> Option<u32> {
        let address = AudioObjectPropertyAddress { selector, scope: SCOPE_GLOBAL, element: ELEMENT_MAIN };
        let mut value: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: a plain CoreAudio property read into a u32 of the stated size.
        let status = unsafe {
            AudioObjectGetPropertyData(object, &address, 0, std::ptr::null(), &mut size, (&mut value as *mut u32).cast())
        };
        (status == 0).then_some(value)
    }

    /// Whether any process is using the default input device.
    fn mic_in_use() -> Option<bool> {
        let device = get_u32(SYSTEM_OBJECT, DEFAULT_INPUT_DEVICE)?;
        if device == 0 {
            return Some(false);
        }
        get_u32(device, RUNNING_SOMEWHERE).map(|v| v != 0)
    }

    pub fn mic_users() -> Option<Vec<MicUser>> {
        if !mic_in_use()? {
            return Some(Vec::new());
        }
        // macOS does not say which process holds the microphone: the running
        // apps are the candidates, and the tracker picks the call app.
        let out = Command::new("/bin/ps").args(["-axco", "comm"]).output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        Some(
            text.lines()
                .skip(1)
                .map(|l| MicUser { raw: l.trim().to_string() })
                .filter(|u| !u.raw.is_empty())
                .collect(),
        )
    }
}

#[cfg(windows)]
mod platform {
    use super::MicUser;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

    pub fn mic_users() -> Option<Vec<MicUser>> {
        let out = Command::new("reg")
            .args(["query", KEY, "/s", "/v", "LastUsedTimeStop"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        let own = std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()));
        Some(super::parse_windows_registry(&String::from_utf8_lossy(&out.stdout), own.as_deref()))
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::MicUser;
    use std::process::Command;

    pub fn mic_users() -> Option<Vec<MicUser>> {
        let out = Command::new("pactl").args(["list", "source-outputs"]).env("LC_ALL", "C").output().ok()?;
        if !out.status.success() {
            return None;
        }
        Some(super::parse_pactl(&String::from_utf8_lossy(&out.stdout), std::process::id()))
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod platform {
    use super::MicUser;

    pub fn mic_users() -> Option<Vec<MicUser>> {
        None
    }
}

/// `reg query … /s /v LastUsedTimeStop`: each key whose value is `0x0` is
/// using the microphone now. Keeper's own executable (`own`, lower case) is
/// left out.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_windows_registry(text: &str, own: Option<&str>) -> Vec<MicUser> {
    let mut users = Vec::new();
    let mut key: Option<&str> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("HKEY_") {
            key = Some(trimmed);
            continue;
        }
        if !trimmed.starts_with("LastUsedTimeStop") || trimmed.split_whitespace().last() != Some("0x0") {
            continue;
        }
        let Some(key) = key else { continue };
        let name = key.rsplit('\\').next().unwrap_or(key);
        if name.eq_ignore_ascii_case("NonPackaged") {
            continue;
        }
        if own.is_some_and(|own| name.to_ascii_lowercase().ends_with(own)) {
            continue;
        }
        users.push(MicUser { raw: name.to_string() });
    }
    users
}

/// `pactl list source-outputs`: one block per recording client, with its
/// `application.name`, `application.process.binary` and
/// `application.process.id`. The client whose process is `own_pid` is left out.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_pactl(text: &str, own_pid: u32) -> Vec<MicUser> {
    fn value(line: &str) -> Option<String> {
        let (_, v) = line.split_once('=')?;
        Some(v.trim().trim_matches('"').to_string())
    }
    struct Block {
        name: Option<String>,
        binary: Option<String>,
        pid: Option<u32>,
    }
    let mut users = Vec::new();
    let mut block = Block { name: None, binary: None, pid: None };
    let flush = |b: &mut Block, users: &mut Vec<MicUser>| {
        if b.pid != Some(own_pid) {
            if let Some(raw) = b.binary.take().or_else(|| b.name.take()) {
                users.push(MicUser { raw });
            }
        }
        *b = Block { name: None, binary: None, pid: None };
    };
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with("Source Output #") {
            flush(&mut block, &mut users);
        } else if t.starts_with("application.name") {
            block.name = value(t);
        } else if t.starts_with("application.process.binary") {
            block.binary = value(t);
        } else if t.starts_with("application.process.id") {
            block.pid = value(t).and_then(|v| v.parse().ok());
        }
    }
    flush(&mut block, &mut users);
    users
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(raw: &str) -> MicUser {
        MicUser { raw: raw.to_string() }
    }

    #[test]
    fn knows_the_call_apps_by_their_names_on_each_system() {
        assert_eq!(classify("zoom.us"), Some(CallApp::Known("Zoom")));
        assert_eq!(classify(r"C:#Users#ada#AppData#Roaming#Zoom#bin#Zoom.exe"), Some(CallApp::Known("Zoom")));
        assert_eq!(classify("MSTeams_8wekyb3d8bbwe"), Some(CallApp::Known("Microsoft Teams")));
        assert_eq!(classify("Microsoft Teams"), Some(CallApp::Known("Microsoft Teams")));
        assert_eq!(classify("/usr/bin/zoom"), Some(CallApp::Known("Zoom")));
        assert_eq!(classify("FaceTime"), Some(CallApp::Known("FaceTime")));
        assert_eq!(classify("Google Chrome"), Some(CallApp::Browser("Chrome")));
        assert_eq!(classify("firefox"), Some(CallApp::Browser("Firefox")));
        assert_eq!(classify(r"C:#Program Files#Microsoft#Edge#Application#msedge.exe"), Some(CallApp::Browser("Edge")));
        assert_eq!(classify("Dictation"), None);
        assert_eq!(classify("Voice Memos"), None);
        assert_eq!(CallApp::Browser("Chrome").label(), "a call in Chrome");
    }

    #[test]
    fn prefers_a_call_app_to_a_browser() {
        let users = [user("Google Chrome"), user("Finder"), user("zoom.us")];
        assert_eq!(call_app(users.iter()), Some(CallApp::Known("Zoom")));
        let only_browser = [user("Safari"), user("Notes")];
        assert_eq!(call_app(only_browser.iter()), Some(CallApp::Browser("Safari")));
        assert_eq!(call_app([user("Siri")].iter()), None);
    }

    #[test]
    fn a_call_starts_after_six_seconds_and_ends_after_thirty_quiet_ones() {
        let zoom = || Some(CallApp::Known("Zoom"));
        let mut t = CallTracker::new();
        assert_eq!(t.observe(0, zoom()), None);
        assert_eq!(t.observe(4_000, zoom()), None);
        assert_eq!(t.observe(6_000, zoom()), Some(CallEvent::Started(CallApp::Known("Zoom"))));
        assert_eq!(t.observe(8_000, zoom()), None);
        // A short drop does not end it.
        assert_eq!(t.observe(10_000, None), None);
        assert_eq!(t.observe(20_000, zoom()), None);
        assert_eq!(t.observe(22_000, None), None);
        assert_eq!(t.observe(50_000, None), None);
        assert_eq!(t.observe(52_000, None), Some(CallEvent::Ended(CallApp::Known("Zoom"))));
        assert_eq!(t.active(), None);
    }

    #[test]
    fn a_blip_is_not_a_call() {
        let mut t = CallTracker::new();
        assert_eq!(t.observe(0, Some(CallApp::Known("Zoom"))), None);
        assert_eq!(t.observe(2_000, None), None);
        assert_eq!(t.observe(4_000, Some(CallApp::Known("Zoom"))), None);
        assert_eq!(t.observe(8_000, Some(CallApp::Known("Zoom"))), None);
        assert_eq!(t.observe(10_000, Some(CallApp::Known("Zoom"))), Some(CallEvent::Started(CallApp::Known("Zoom"))));
    }

    #[test]
    fn reads_the_windows_privacy_registry() {
        let text = r"
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\MSTeams_8wekyb3d8bbwe
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe
    LastUsedTimeStop    REG_QWORD    0x1db4f2a9c3e1a20

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged\C:#Users#ada#AppData#Roaming#Zoom#bin#Zoom.exe
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged\C:#Program Files#Memorize#memorize.exe
    LastUsedTimeStop    REG_QWORD    0x0
";
        let users = parse_windows_registry(text, Some("memorize.exe"));
        assert_eq!(users, vec![user("MSTeams_8wekyb3d8bbwe"), user(r"C:#Users#ada#AppData#Roaming#Zoom#bin#Zoom.exe")]);
    }

    #[test]
    fn reads_pulseaudio_source_outputs_and_leaves_keeper_out() {
        let text = r#"
Source Output #41
	Driver: protocol-native.c
	Properties:
		application.name = "ZOOM VoiceEngine"
		application.process.id = "3121"
		application.process.binary = "zoom"
Source Output #42
	Properties:
		application.name = "Memorize"
		application.process.id = "777"
		application.process.binary = "memorize"
Source Output #43
	Properties:
		application.name = "Firefox"
		application.process.id = "2001"
"#;
        let users = parse_pactl(text, 777);
        assert_eq!(users, vec![user("zoom"), user("Firefox")]);
        assert_eq!(call_app(users.iter()), Some(CallApp::Known("Zoom")));
    }
}
