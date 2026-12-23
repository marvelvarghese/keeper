//! KV-2: which source was loud, and when, measured before the mix.
//!
//! The same rules as the browser's (`@saas/contracts/meetings-activity` and
//! `lib/meetings/activity.ts`): frames of 100 ms; a source under
//! [`MIN_RMS`] says nothing; while there is anything on the call, the
//! microphone counts only when it is clearly louder than the loudest call frame of the last 300 ms, since
//! without headphones it hears the call. A test keeps the numbers equal.

use serde::{Deserialize, Serialize};

use crate::SAMPLE_RATE;

/// Samples in one 100 ms frame.
pub const FRAME: usize = SAMPLE_RATE as usize / 10;
pub const MIN_RMS: f32 = 0.01;
pub const MIC_OVER_CALL: f32 = 4.0;
/// A call this loud can be heard from the speakers.
pub const CALL_FLOOR: f32 = 0.002;
/// Frames the call's echo may last: 300 ms.
pub const ECHO_FRAMES: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioSource {
    Mic,
    Call,
}

/// A stretch in which one source was active, relative to its chunk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub from_ms: u32,
    pub to_ms: u32,
    pub source: AudioSource,
}

struct Interval {
    from: u64,
    to: u64,
    source: AudioSource,
}

/// Measures the two sources of one recording, in step with its mix.
#[derive(Default)]
pub struct ActivityMeter {
    mic: f32,
    call: f32,
    filled: usize,
    /// The last call levels, this frame's last.
    recent: [f32; ECHO_FRAMES],
    /// Samples measured so far, whole frames only.
    at: u64,
    intervals: Vec<Interval>,
}

impl ActivityMeter {
    /// The next samples of both sources: the same count of each.
    pub fn push(&mut self, mic: &[f32], call: &[f32]) {
        for (m, c) in mic.iter().zip(call) {
            self.mic += m * m;
            self.call += c * c;
            self.filled += 1;
            if self.filled == FRAME {
                self.frame(FRAME);
            }
        }
    }

    /// Close the last, partial frame (at Stop).
    pub fn finish(&mut self) {
        if self.filled > 0 {
            self.frame(self.filled);
        }
    }

    fn frame(&mut self, n: usize) {
        let mic = (self.mic / n as f32).sqrt();
        let call = (self.call / n as f32).sqrt();
        self.recent.rotate_left(1);
        self.recent[ECHO_FRAMES - 1] = call;
        let recent = self.recent.iter().copied().fold(0.0, f32::max);
        let source = if mic >= MIN_RMS && (recent < CALL_FLOOR || mic > recent * MIC_OVER_CALL) {
            Some(AudioSource::Mic)
        } else if call >= MIN_RMS {
            Some(AudioSource::Call)
        } else {
            None
        };
        let to = self.at + n as u64;
        if let Some(source) = source {
            match self.intervals.last_mut() {
                Some(last) if last.source == source && last.to == self.at => last.to = to,
                _ => self.intervals.push(Interval { from: self.at, to, source }),
            }
        }
        self.at = to;
        self.mic = 0.0;
        self.call = 0.0;
        self.filled = 0;
    }

    /// The source active for most of `[from, to)` samples.
    pub fn source_of(&self, from: u64, to: u64) -> Option<AudioSource> {
        let (mut mic, mut call) = (0, 0);
        for i in self.intervals.iter().rev().take_while(|i| i.to > from) {
            let n = i.to.min(to).saturating_sub(i.from.max(from));
            match i.source {
                AudioSource::Mic => mic += n,
                AudioSource::Call => call += n,
            }
        }
        match (mic, call) {
            (0, 0) => None,
            _ if mic > call => Some(AudioSource::Mic),
            _ => Some(AudioSource::Call),
        }
    }

    /// The activity of `[from, to)` samples, relative to `from`; what ended
    /// before it is forgotten.
    pub fn take(&mut self, from: u64, to: u64) -> Vec<Activity> {
        self.intervals.retain(|i| i.to > from);
        let ms = |samples: u64| (samples * 1000 / u64::from(SAMPLE_RATE)) as u32;
        self.intervals
            .iter()
            .filter(|i| i.from < to)
            .map(|i| Activity { from_ms: ms(i.from.max(from) - from), to_ms: ms(i.to.min(to) - from), source: i.source })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(level: f32, frames: usize) -> Vec<f32> {
        vec![level; frames * FRAME]
    }

    fn measure(parts: &[(f32, f32, usize)]) -> Vec<Activity> {
        let mut meter = ActivityMeter::default();
        let mut total = 0;
        for &(mic, call, frames) in parts {
            // In blocks that do not line up with the frames.
            let (m, c) = (tone(mic, frames), tone(call, frames));
            for (m, c) in m.chunks(333).zip(c.chunks(333)) {
                meter.push(m, c);
            }
            total += (frames * FRAME) as u64;
        }
        meter.take(0, total)
    }

    fn at(from_ms: u32, to_ms: u32, source: AudioSource) -> Activity {
        Activity { from_ms, to_ms, source }
    }

    #[test]
    fn each_source_where_it_was_loud() {
        assert_eq!(
            measure(&[(0.1, 0.0, 10), (0.0, 0.0, 5), (0.0, 0.1, 10)]),
            vec![at(0, 1_000, AudioSource::Mic), at(1_500, 2_500, AudioSource::Call)]
        );
    }

    #[test]
    fn the_call_wins_over_its_echo_and_the_echos_tail() {
        // The mic hears the call at 80 % of its level, and 200 ms longer.
        assert_eq!(measure(&[(0.08, 0.1, 10), (0.08, 0.0, 2), (0.0, 0.0, 5)]), vec![at(0, 1_000, AudioSource::Call)]);
    }

    #[test]
    fn a_quiet_call_from_loud_speakers_is_no_one_not_the_member() {
        assert_eq!(measure(&[(0.012, 0.008, 10)]), vec![]);
        assert_eq!(measure(&[(0.06, 0.02, 10)]), vec![at(0, 1_000, AudioSource::Call)]);
    }

    #[test]
    fn a_mic_clearly_louder_than_the_call_wins() {
        assert_eq!(measure(&[(0.5, 0.1, 10)]), vec![at(0, 1_000, AudioSource::Mic)]);
    }

    #[test]
    fn a_chunk_takes_its_own_part_and_a_frame_its_source() {
        let mut meter = ActivityMeter::default();
        meter.push(&tone(0.1, 20), &tone(0.0, 20));
        meter.push(&tone(0.0, 10), &tone(0.1, 10));
        let s = |frames: usize| (frames * FRAME) as u64;
        assert_eq!(meter.take(0, s(10)), vec![at(0, 1_000, AudioSource::Mic)]);
        assert_eq!(meter.take(s(10), s(30)), vec![at(0, 1_000, AudioSource::Mic), at(1_000, 2_000, AudioSource::Call)]);
        assert_eq!(meter.source_of(s(18), s(21)), Some(AudioSource::Mic));
        assert_eq!(meter.source_of(s(25), s(27)), Some(AudioSource::Call));
        assert_eq!(meter.source_of(s(40), s(42)), None);
    }

    #[test]
    fn the_rules_are_the_browsers() {
        let ts = include_str!("../../../../../packages/contracts/src/meetings-activity.ts");
        for (name, value) in [
            ("ACTIVITY_FRAME_MS", (FRAME * 1000 / SAMPLE_RATE as usize).to_string()),
            ("ACTIVITY_MIN_RMS", MIN_RMS.to_string()),
            ("ACTIVITY_MIC_OVER_CALL", MIC_OVER_CALL.to_string()),
            ("ACTIVITY_CALL_FLOOR", CALL_FLOOR.to_string()),
            ("ACTIVITY_ECHO_MS", (ECHO_FRAMES * 100).to_string()),
        ] {
            assert!(ts.contains(&format!("export const {name} = {value};")), "{name} is not {value}");
        }
    }
}
