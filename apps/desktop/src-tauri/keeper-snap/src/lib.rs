//! The slides of a call's window, for the desktop app (keeper-capture KY-3,
//! design §3).
//!
//! ```text
//! every 5 s: the windows on screen ─▶ window::choose ─▶ that one's picture
//!              ─▶ 96 × 54 grey ─▶ SlideWatcher ─ one to keep ─▶ WebP ─▶ Seen::Slide
//! ```
//!
//! macOS 14 and Windows 10 1903 and later. Linux is not offered it: its portal
//! asks each time and does not say whose window it is. Nothing is kept here,
//! in a file or in a log.

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod picture;
pub mod rules;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod sampler;
pub mod window;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use sampler::{Sampler, Screen, Seen, Slide, LOOK_EVERY, MOST};

/// The system's windows; `None` where it is not offered.
#[cfg(target_os = "macos")]
pub fn screen() -> Option<Box<dyn Screen>> {
    Some(Box::new(macos::Windows))
}
#[cfg(target_os = "windows")]
pub fn screen() -> Option<Box<dyn Screen>> {
    Some(Box::new(windows::Windows::default()))
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android", target_os = "ios")))]
pub fn screen() -> Option<Box<dyn Screen>> {
    None
}

/// Whether this system can be offered it at all.
pub const SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "windows"));
