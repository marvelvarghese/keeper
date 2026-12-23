//! Holding a shortcut to speak (keeper-capture KY-5), one hold at a time.
//!
//! The keys' events come on the event thread, and one worker does everything
//! they ask for, in order: opening the microphone, writing, pasting. A hold
//! has a number, so the end of one never stops another, nor the dictation of
//! a page. A new hold is refused while the last is being written.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

/// What a hold does. Every method may block.
pub trait Work<T> {
    /// Open the microphone, or say why not.
    fn begin(&mut self, target: &T) -> Result<(), String>;
    fn listening(&mut self);
    /// Close it, and write what was said into the target.
    fn finish(&mut self, target: T);
    /// Close it and drop what was said: the shortcut was given back.
    fn dropped(&mut self);
    fn refused(&mut self, why: &str);
}

pub enum Event<T> {
    Down(u64, T),
    Up(u64),
    /// No `Up` will come: the shortcut is ours no more.
    Lost(u64),
}

/// The event thread's side.
pub struct Keys<T> {
    to: Sender<Event<T>>,
    /// The last hold's number.
    last: AtomicU64,
    held: AtomicBool,
    /// From a hold's beginning until its words are written.
    at_work: std::sync::Arc<AtomicBool>,
}

impl<T> Keys<T> {
    pub fn new(to: Sender<Event<T>>, at_work: std::sync::Arc<AtomicBool>) -> Self {
        Keys { to, last: AtomicU64::new(0), held: AtomicBool::new(false), at_work }
    }

    /// False when the last hold is still being written.
    pub fn down(&self, target: T) -> bool {
        if self.at_work.swap(true, Ordering::SeqCst) {
            // Pressed again without an `Up` in between: still the same hold.
            return self.held.load(Ordering::SeqCst);
        }
        let hold = self.last.fetch_add(1, Ordering::SeqCst) + 1;
        self.held.store(true, Ordering::SeqCst);
        if self.to.send(Event::Down(hold, target)).is_err() {
            self.at_work.store(false, Ordering::SeqCst);
        }
        true
    }

    pub fn up(&self) {
        if self.held.swap(false, Ordering::SeqCst) {
            let _ = self.to.send(Event::Up(self.last.load(Ordering::SeqCst)));
        }
    }

    pub fn lost(&self) {
        if self.held.swap(false, Ordering::SeqCst) {
            let _ = self.to.send(Event::Lost(self.last.load(Ordering::SeqCst)));
        }
    }
}

/// The worker: until the event thread's side is gone. `most`: a hold ends by
/// itself then, also when its `Up` never comes.
pub fn work<T>(from: &Receiver<Event<T>>, at_work: &AtomicBool, most: Duration, work: &mut impl Work<T>) {
    while let Ok(event) = from.recv() {
        // The end of a hold that ended by itself, or was refused.
        let Event::Down(hold, target) = event else { continue };
        if let Err(why) = work.begin(&target) {
            work.refused(&why);
        } else {
            work.listening();
            let until = Instant::now() + most;
            let finished = loop {
                match from.recv_timeout(until.saturating_duration_since(Instant::now())) {
                    Ok(Event::Up(which)) if which == hold => break true,
                    Err(RecvTimeoutError::Timeout) => break true,
                    Ok(Event::Lost(which)) if which == hold => break false,
                    Err(RecvTimeoutError::Disconnected) => break false,
                    Ok(_) => {}
                }
            };
            if finished {
                work.finish(target);
            } else {
                work.dropped();
            }
        }
        at_work.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::sync::{Arc, Mutex};

    struct Log {
        did: Arc<Mutex<Vec<String>>>,
        refuse: Option<&'static str>,
        slow: Duration,
    }
    impl Work<u32> for Log {
        fn begin(&mut self, target: &u32) -> Result<(), String> {
            std::thread::sleep(self.slow);
            self.did.lock().unwrap().push(format!("begin {target}"));
            self.refuse.map_or(Ok(()), |why| Err(why.into()))
        }
        fn listening(&mut self) {}
        fn finish(&mut self, target: u32) {
            std::thread::sleep(self.slow);
            self.did.lock().unwrap().push(format!("finish {target}"));
        }
        fn dropped(&mut self) {
            self.did.lock().unwrap().push("dropped".into());
        }
        fn refused(&mut self, why: &str) {
            self.did.lock().unwrap().push(why.into());
        }
    }

    /// Does `press` with the keys, then waits for the worker to be idle.
    fn run(refuse: Option<&'static str>, slow: u64, most: Duration, press: impl FnOnce(&Keys<u32>, &AtomicBool)) -> Vec<String> {
        let (to, from) = channel();
        let at_work = Arc::new(AtomicBool::new(false));
        let did = Arc::new(Mutex::new(Vec::new()));
        let mut log = Log { did: did.clone(), refuse, slow: Duration::from_millis(slow) };
        let busy = at_work.clone();
        let worker = std::thread::spawn(move || work(&from, &busy, most, &mut log));
        let keys = Keys::new(to, at_work.clone());
        press(&keys, &at_work);
        drop(keys);
        worker.join().unwrap();
        let did = did.lock().unwrap().clone();
        did
    }
    const LONG: Duration = Duration::from_secs(60);
    fn idle(at_work: &AtomicBool) {
        while at_work.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn let_go_of_before_the_microphone_is_open_it_still_ends() {
        assert_eq!(run(None, 30, LONG, |keys, at_work| { keys.down(1); keys.up(); idle(at_work); }), ["begin 1", "finish 1"]);
    }

    #[test]
    fn a_hold_while_the_last_is_opened_or_written_is_refused_and_its_end_ends_nothing() {
        let did = run(None, 30, LONG, |keys, at_work| {
            assert!(keys.down(1));
            assert!(keys.down(9), "the keys repeat");
            keys.up();
            assert!(!keys.down(2));
            keys.up();
            idle(at_work);
            assert!(keys.down(3));
            keys.up();
            idle(at_work);
        });
        assert_eq!(did, ["begin 1", "finish 1", "begin 3", "finish 3"]);
    }

    #[test]
    fn one_whose_end_never_comes_is_dropped_or_ends_by_itself() {
        assert_eq!(run(None, 0, LONG, |keys, at_work| { keys.down(1); keys.lost(); keys.up(); idle(at_work); keys.down(2); keys.up(); idle(at_work); }), ["begin 1", "dropped", "begin 2", "finish 2"]);
        assert_eq!(run(None, 0, Duration::from_millis(20), |keys, at_work| { keys.down(1); idle(at_work); keys.up(); keys.down(2); keys.up(); idle(at_work); }), ["begin 1", "finish 1", "begin 2", "finish 2"]);
    }

    #[test]
    fn a_refused_one_stops_nothing() {
        assert_eq!(run(Some("busy"), 0, LONG, |keys, at_work| { keys.down(1); keys.up(); idle(at_work); }), ["begin 1", "busy"]);
    }
}
