//! Which window is the call's. Only one that is sure to be: a call app has
//! others (its chats, its calendar), and a browser's shows whatever tab is in
//! front. It is asked again before every look, so a window that becomes
//! something else is looked at no more.

/// A window on screen, as the system names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowInfo {
    pub id: u64,
    /// The process it belongs to.
    pub pid: u32,
    /// The app: a name (macOS) or the path of its program (Windows).
    pub app: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
}

/// The calls whose window can be told. Others keep no slides.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Call {
    Zoom,
    Teams,
    /// In a tab: Meet, or the web version of the other two.
    Browser,
}

/// Smaller ones are controls, a thumbnail of the call, a notice.
const LEAST: (u32, u32) = (480, 270);

/// Teams' own places, whose title begins with their name.
const TEAMS_PLACES: &[&str] = &["activity", "chat", "teams", "calendar", "calls", "files", "onedrive", "apps", "search", "settings", "microsoft teams", "copilot", "people"];

fn is_call(call: Call, title: &str) -> bool {
    let title = title.trim().to_lowercase();
    let zoom = title.starts_with("zoom meeting") || title.starts_with("zoom webinar");
    let teams = title
        .split_once(" | ")
        .is_some_and(|(first, rest)| rest.contains("microsoft teams") && !TEAMS_PLACES.contains(&first.trim()));
    // "Meet - abc-defg-hij": its start page is "Google Meet".
    let meet = title.strip_prefix("meet ").is_some_and(|rest| rest.starts_with(['-', '–', '—']));
    match call {
        Call::Zoom => zoom,
        Call::Teams => teams,
        Call::Browser => meet || zoom || teams,
    }
}

/// The largest window of the call, if one is on screen. `is_app`: whether a
/// window's app is the call's.
pub fn choose(windows: &[WindowInfo], call: Call, own_pid: u32, is_app: impl Fn(&str) -> bool) -> Option<&WindowInfo> {
    windows
        .iter()
        .filter(|w| w.pid != own_pid && w.width >= LEAST.0 && w.height >= LEAST.1 && is_app(&w.app) && is_call(call, &w.title))
        .max_by_key(|w| u64::from(w.width) * u64::from(w.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(id: u64, app: &str, title: &str, width: u32, height: u32) -> WindowInfo {
        WindowInfo { id, pid: 1, app: app.into(), title: title.into(), width, height }
    }
    fn chosen(windows: &[WindowInfo], call: Call, app: &str) -> Option<u64> {
        choose(windows, call, 99, |a| a == app).map(|w| w.id)
    }

    #[test]
    fn takes_the_largest_window_of_the_call() {
        let windows = [
            window(1, "zoom", "Zoom Workplace", 2000, 1200),
            window(2, "zoom", "Zoom Meeting", 900, 600),
            window(3, "zoom", "Zoom Meeting", 1200, 800),
            window(4, "zoom", "Zoom Meeting", 200, 100),
            window(5, "mail", "Zoom Meeting tomorrow", 3000, 2000),
        ];
        assert_eq!(chosen(&windows, Call::Zoom, "zoom"), Some(3));
        assert_eq!(chosen(&windows[..1], Call::Zoom, "zoom"), None);
    }

    #[test]
    fn never_a_chat_or_a_calendar() {
        for title in ["Chat | Ada | Microsoft Teams", "Calendar | Microsoft Teams", "Activity | Microsoft Teams", "Microsoft Teams", ""] {
            assert_eq!(chosen(&[window(1, "teams", title, 1200, 800)], Call::Teams, "teams"), None, "{title}");
        }
        assert_eq!(chosen(&[window(1, "teams", "Weekly sync | Microsoft Teams", 1200, 800)], Call::Teams, "teams"), Some(1));
    }

    #[test]
    fn a_browser_only_while_the_call_s_tab_is_in_front() {
        let shows = |title: &str| chosen(&[window(1, "chrome", title, 1200, 800)], Call::Browser, "chrome").is_some();
        for title in ["Meet - abc-defg-hij - Google Chrome", "Meet – Weekly sync", "Zoom Meeting - Google Chrome", "Weekly sync | Microsoft Teams - Microsoft Edge"] {
            assert!(shows(title), "{title}");
        }
        for title in ["Inbox (3) - Mail", "Google Meet", "Meet the team - Example", "My bank", "Chat | Ada | Microsoft Teams"] {
            assert!(!shows(title), "{title}");
        }
    }

    #[test]
    fn never_keeper_s_own() {
        let mut own = window(1, "zoom", "Zoom Meeting", 1200, 800);
        own.pid = 99;
        assert_eq!(chosen(&[own], Call::Zoom, "zoom"), None);
    }
}
