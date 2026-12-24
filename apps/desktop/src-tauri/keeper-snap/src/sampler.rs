//! The look every 5 seconds, on a thread of its own.

use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::picture::Frame;
use crate::rules::{hash_of, SlideWatcher};
use crate::window::WindowInfo;

pub const LOOK_EVERY: Duration = Duration::from_secs(5);
/// What a meeting keeps at most (`SNAPSHOTS_MAX_PER_MEETING`).
pub const MOST: usize = 100;

/// What the system can show. Used on the sampler's thread alone.
pub trait Screen: Send {
    /// The windows on screen now.
    fn windows(&mut self) -> Result<Vec<WindowInfo>, String>;
    /// One window's picture; `None` when it has none yet.
    fn picture(&mut self, window: &WindowInfo) -> Result<Option<Frame>, String>;
    /// No window is looked at for now: let go of the last.
    fn rest(&mut self) {}
}

pub struct Slide {
    pub webp: Vec<u8>,
    /// When it came on screen, in the recording.
    pub at_ms: u64,
    pub hash: String,
}

pub enum Seen {
    /// Whether there is a window of the call to look at; said when that changes.
    Window(bool),
    Slide(Slide),
}

/// Runs until it is dropped or stopped.
pub struct Sampler {
    stop: Sender<()>,
    thread: Option<JoinHandle<()>>,
}

impl Sampler {
    /// `choose` is asked before every look. `offset_ms`: the moment of the
    /// recording it starts at.
    pub fn start(
        mut screen: Box<dyn Screen>,
        offset_ms: u64,
        every: Duration,
        choose: impl Fn(&[WindowInfo]) -> Option<WindowInfo> + Send + 'static,
        seen: impl Fn(Seen) + Send + 'static,
    ) -> std::io::Result<Self> {
        let (stop, stopped) = channel::<()>();
        let thread = std::thread::Builder::new().name("memorize-slides".into()).spawn(move || {
            let started = Instant::now();
            let mut watcher = SlideWatcher::default();
            let mut had: Option<bool> = None;
            let mut kept = 0;
            while kept < MOST {
                let at_ms = offset_ms + started.elapsed().as_millis() as u64;
                let window = screen.windows().ok().and_then(|all| choose(&all));
                let frame = window.as_ref().and_then(|w| screen.picture(w).ok()).flatten();
                if window.is_none() {
                    screen.rest();
                }
                if had != Some(window.is_some()) {
                    had = Some(window.is_some());
                    seen(Seen::Window(window.is_some()));
                }
                if let Some(frame) = frame {
                    let grey = frame.thumb();
                    let hash = hash_of(&grey);
                    if let Some(shown_at) = watcher.sample(grey, at_ms) {
                        if let Some(webp) = frame.webp() {
                            kept += 1;
                            seen(Seen::Slide(Slide { webp, at_ms: shown_at, hash }));
                        }
                    }
                }
                match stopped.recv_timeout(every) {
                    Err(RecvTimeoutError::Timeout) => {}
                    _ => break,
                }
            }
        })?;
        Ok(Sampler { stop, thread: Some(thread) })
    }

    /// Nothing is seen once this returns.
    pub fn stop(mut self) {
        self.end();
    }

    fn end(&mut self) {
        let _ = self.stop.send(());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        self.end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// A window that shows each of these for some looks; `None`: it is not there.
    struct Deck {
        looks: Vec<Option<u8>>,
        at: usize,
    }
    impl Screen for Deck {
        fn windows(&mut self) -> Result<Vec<WindowInfo>, String> {
            let shows = self.looks.get(self.at).copied().flatten();
            self.at += 1;
            Ok(shows.map(|v| WindowInfo { id: u64::from(v), pid: 1, app: "zoom".into(), title: "Zoom Meeting".into(), width: 960, height: 540 }).into_iter().collect())
        }
        fn picture(&mut self, window: &WindowInfo) -> Result<Option<Frame>, String> {
            let v = window.id as u32;
            // Bars at a place of its own for each.
            Ok(Frame::new(960, 540, (0..540u32).flat_map(|_| (0..960u32).flat_map(move |x| if x / 60 % (v + 2) == 0 { [20, 20, 20, 255] } else { [230, 230, 230, 255] })).collect()))
        }
    }

    #[test]
    fn hands_over_each_slide_once_and_says_when_there_is_no_window() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let looks = vec![None, Some(1), Some(1), Some(1), Some(2), Some(2), None, Some(2), Some(2)];
        let n = looks.len();
        let sampler = Sampler::start(
            Box::new(Deck { looks, at: 0 }),
            60_000,
            Duration::from_millis(20),
            |all| all.first().cloned(),
            move |s| log.lock().unwrap().push(match s {
                Seen::Window(there) => format!("window {there}"),
                Seen::Slide(slide) => {
                    assert!(slide.at_ms >= 60_000 && slide.hash.len() == 64 && slide.webp.starts_with(b"RIFF"));
                    "slide".into()
                }
            }),
        )
        .unwrap();
        // Until the deck is over, on a slow machine too.
        let until = Instant::now() + Duration::from_secs(20);
        while seen.lock().unwrap().len() < 7 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        sampler.stop();
        let seen = seen.lock().unwrap();
        assert_eq!(seen[..], ["window false", "window true", "slide", "slide", "window false", "window true", "window false"], "after {n} looks");
    }

    #[test]
    fn stops_at_once() {
        let started = Instant::now();
        let sampler = Sampler::start(Box::new(Deck { looks: vec![], at: 0 }), 0, Duration::from_secs(60), |_| None, |_| ()).unwrap();
        drop(sampler);
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
