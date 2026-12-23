//! Dictated text into another app (keeper-capture KY-5, design §4).
//!
//! ```text
//! the shortcut goes down: which app is in front ─▶ Target
//! … speech, text …
//! still that app? no password field? ─▶ save the clipboard ─▶ put the text
//!    ─▶ ask both again ─▶ Ctrl/⌘+V ─▶ wait ─▶ put the clipboard back
//! ```
//!
//! Whatever is not certain means that nothing is pasted. What was on the
//! clipboard stays in memory for that moment; neither it nor the text is ever
//! logged. macOS and Windows: Linux gives an app no way to do this under
//! Wayland, and is not offered it.

use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

/// The app the text is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Target(pub u64);

/// What was on the clipboard: its pieces, each in all its formats.
pub type Saved = Vec<Vec<(String, Vec<u8>)>>;

/// Why nothing was pasted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// macOS: Accessibility was not given, or was taken back.
    NotPermitted,
    /// A password field has the cursor, or it cannot be told.
    Secret,
    /// Another app is in front than when the speaking began.
    Moved,
    /// The keys of the shortcut are still held.
    KeysHeld,
    /// What is on the clipboard could not be saved, so it is not replaced.
    Clipboard,
    Failed,
}

impl Why {
    pub fn code(self) -> &'static str {
        match self {
            Why::NotPermitted => "not-permitted",
            Why::Secret => "secret",
            Why::Moved => "moved",
            Why::KeysHeld => "keys-held",
            Why::Clipboard => "clipboard",
            Why::Failed => "failed",
        }
    }
}

/// What the system lets be done.
pub trait Desk: Send {
    /// Whether the system lets this app press keys. `ask`: show its question.
    fn permitted(&mut self, ask: bool) -> bool;
    /// The app in front.
    fn target(&mut self) -> Option<Target>;
    /// Whether what has the cursor hides what is typed; `true` when not known.
    fn secret(&mut self) -> bool;
    /// Whether a modifier is held.
    fn keys_held(&mut self) -> bool;
    fn save(&mut self) -> Result<Saved, Why>;
    /// Put text on the clipboard, marked as not to be remembered.
    fn put(&mut self, text: &str) -> Result<(), Why>;
    /// Changes whenever anyone changes the clipboard.
    fn stamp(&mut self) -> u64;
    fn restore(&mut self, saved: &Saved) -> Result<(), Why>;
    fn paste(&mut self) -> Result<(), Why>;
}

/// The system's desk; `None` where this is not offered.
#[cfg(target_os = "macos")]
pub fn desk() -> Option<Box<dyn Desk>> {
    Some(Box::new(macos::Mac))
}
#[cfg(target_os = "windows")]
pub fn desk() -> Option<Box<dyn Desk>> {
    Some(Box::new(windows::Windows))
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn desk() -> Option<Box<dyn Desk>> {
    None
}

pub const SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "windows"));

/// How long the shortcut's keys may still be held, and how long an app has to
/// read the clipboard.
#[derive(Debug, Clone, Copy)]
pub struct Waits {
    pub keys: Duration,
    pub paste: Duration,
}

impl Default for Waits {
    fn default() -> Self {
        Waits { keys: Duration::from_secs(10), paste: Duration::from_millis(500) }
    }
}

fn may_paste(desk: &mut dyn Desk, target: Target) -> Result<(), Why> {
    if !desk.permitted(false) {
        return Err(Why::NotPermitted);
    }
    if desk.target() != Some(target) {
        return Err(Why::Moved);
    }
    if desk.secret() {
        return Err(Why::Secret);
    }
    Ok(())
}

/// How often putting the clipboard back is tried: another app may hold it.
const RESTORE_TRIES: u32 = 10;

/// Paste into the app that was in front when the speaking began. True when the
/// clipboard is as it was, or holds what was copied since; false when it could
/// not be put back. One at a time: two would save each other's text.
pub fn paste_text(desk: &mut dyn Desk, text: &str, target: Target, waits: Waits) -> Result<bool, Why> {
    may_paste(desk, target)?;
    // With Ctrl+Shift still down it would be another shortcut.
    let until = Instant::now() + waits.keys;
    while desk.keys_held() {
        if Instant::now() >= until {
            return Err(Why::KeysHeld);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let before = desk.stamp();
    let saved = desk.save()?;
    // Something was copied while it was saved.
    if desk.stamp() != before {
        return Err(Why::Clipboard);
    }
    let put = desk.put(text);
    let ours = desk.stamp();
    // Saving takes a moment, in which the cursor may have gone elsewhere.
    let pasted = put
        .and_then(|()| may_paste(desk, target))
        .and_then(|()| if desk.keys_held() { Err(Why::KeysHeld) } else { desk.paste() });
    if pasted.is_ok() {
        std::thread::sleep(waits.paste);
    }
    let mut tries = 0;
    let back = loop {
        // Something else was copied since: that stays.
        if desk.stamp() != ours && tries == 0 {
            break true;
        }
        if desk.restore(&saved).is_ok() {
            break true;
        }
        tries += 1;
        if tries == RESTORE_TRIES {
            break false;
        }
        std::thread::sleep(waits.paste / 5);
    };
    pasted.map(|()| back)
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: Target = Target(7);

    struct Fake {
        permitted: bool,
        front: Vec<u64>,
        secret: Vec<bool>,
        held: usize,
        held_again: bool,
        clipboard: Saved,
        stamp: u64,
        can_save: bool,
        copied_during_paste: bool,
        copied_during_save: bool,
        /// How many times putting it back fails.
        stuck: u32,
        pasted: Vec<String>,
    }
    impl Default for Fake {
        fn default() -> Self {
            Fake { permitted: true, front: vec![], secret: vec![], held: 0, held_again: false, clipboard: before(), stamp: 1, can_save: true, copied_during_paste: false, copied_during_save: false, stuck: 0, pasted: vec![] }
        }
    }
    fn before() -> Saved {
        vec![vec![("text".into(), b"mine".to_vec()), ("html".into(), b"<b>mine</b>".to_vec())], vec![("image".into(), vec![0, 1, 2])]]
    }
    fn text(t: &str) -> Saved {
        vec![vec![("text".into(), t.as_bytes().to_vec())]]
    }
    impl Desk for Fake {
        fn permitted(&mut self, _ask: bool) -> bool {
            self.permitted
        }
        fn target(&mut self) -> Option<Target> {
            Some(if self.front.is_empty() { APP } else { Target(self.front.remove(0)) })
        }
        fn secret(&mut self) -> bool {
            !self.secret.is_empty() && self.secret.remove(0)
        }
        fn keys_held(&mut self) -> bool {
            self.held = self.held.saturating_sub(1);
            self.held > 0 || (self.held_again && self.clipboard != before())
        }
        fn save(&mut self) -> Result<Saved, Why> {
            self.stamp += u64::from(self.copied_during_save);
            self.can_save.then(|| self.clipboard.clone()).ok_or(Why::Clipboard)
        }
        fn put(&mut self, t: &str) -> Result<(), Why> {
            self.stamp += 1;
            self.clipboard = text(t);
            Ok(())
        }
        fn stamp(&mut self) -> u64 {
            self.stamp
        }
        fn restore(&mut self, saved: &Saved) -> Result<(), Why> {
            if self.stuck > 0 {
                self.stuck -= 1;
                return Err(Why::Clipboard);
            }
            self.stamp += 1;
            self.clipboard = saved.clone();
            Ok(())
        }
        fn paste(&mut self) -> Result<(), Why> {
            self.pasted.push(String::from_utf8(self.clipboard[0][0].1.clone()).unwrap());
            if self.copied_during_paste {
                self.stamp += 1;
                self.clipboard = text("new");
            }
            Ok(())
        }
    }
    fn run(fake: &mut Fake) -> Result<bool, Why> {
        paste_text(fake, "said", APP, Waits { keys: Duration::from_millis(100), paste: Duration::ZERO })
    }

    #[test]
    fn pastes_and_puts_everything_back() {
        let mut desk = Fake { held: 3, ..Fake::default() };
        assert_eq!(run(&mut desk), Ok(true));
        assert_eq!(desk.pasted, ["said"]);
        assert_eq!(desk.clipboard, before());
    }

    #[test]
    fn nothing_is_pasted_and_the_clipboard_is_as_it_was() {
        let cases = [
            (Fake { permitted: false, ..Fake::default() }, Why::NotPermitted),
            (Fake { front: vec![8], ..Fake::default() }, Why::Moved),
            // It moved while the clipboard was being saved.
            (Fake { front: vec![7, 8], ..Fake::default() }, Why::Moved),
            (Fake { secret: vec![true], ..Fake::default() }, Why::Secret),
            (Fake { secret: vec![false, true], ..Fake::default() }, Why::Secret),
            (Fake { held: usize::MAX, ..Fake::default() }, Why::KeysHeld),
            // Pressed again while the clipboard was being saved.
            (Fake { held_again: true, ..Fake::default() }, Why::KeysHeld),
            (Fake { copied_during_save: true, ..Fake::default() }, Why::Clipboard),
            (Fake { can_save: false, ..Fake::default() }, Why::Clipboard),
        ];
        for (mut desk, why) in cases {
            assert_eq!(run(&mut desk), Err(why));
            assert!(desk.pasted.is_empty(), "{why:?}");
            assert_eq!(desk.clipboard, before(), "{why:?}");
        }
    }

    #[test]
    fn what_was_copied_meanwhile_stays() {
        let mut desk = Fake { copied_during_paste: true, ..Fake::default() };
        assert_eq!(run(&mut desk), Ok(true));
        assert_eq!(desk.clipboard, text("new"));
    }

    #[test]
    fn says_when_the_clipboard_could_not_be_put_back_and_that_it_was_written() {
        let mut desk = Fake { stuck: 3, ..Fake::default() };
        assert_eq!(run(&mut desk), Ok(true));
        assert_eq!(desk.clipboard, before());
        let mut desk = Fake { stuck: 99, ..Fake::default() };
        assert_eq!(run(&mut desk), Ok(false));
        assert_eq!(desk.pasted, ["said"]);
    }
}
