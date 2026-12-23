//! Which looks at a window are slides: the browser's rules (KY-1) again, in
//! Rust. Both are tested on `apps/desktop/slide-cases.json`: change the rules
//! in both, and the table.

/// The small picture that is compared.
pub const THUMB_WIDTH: usize = 96;
pub const THUMB_HEIGHT: usize = 54;
const CELLS: usize = THUMB_WIDTH * THUMB_HEIGHT;

/// A cell has changed when its grey differs by more than this, of 255.
const CELL_CHANGED: i16 = 10;
/// The picture is still while fewer of its cells change.
const STILL_SHARE: f64 = 0.005;
/// It is another slide once this many differ from the last one kept.
const OTHER_SHARE: f64 = 0.02;
/// A cell that changed in this many of the last comparisons is a face or a film.
const BUSY_TIMES: usize = 3;
const BUSY_OF: usize = 4;
/// With this much of the picture moving there is no slide in it.
const BUSY_MOST: f64 = 0.5;
/// Greys closer together than this are an empty picture.
const EMPTY_RANGE: u8 = 8;

fn differs(a: u8, b: u8) -> bool {
    (i16::from(a) - i16::from(b)).abs() > CELL_CHANGED
}

fn over(count: usize, share: f64) -> bool {
    count as f64 > CELLS as f64 * share
}

/// 256 bits, in hex: whether each of 16 × 16 parts of the small picture is
/// lighter than the part to its left.
pub fn hash_of(grey: &[u8]) -> String {
    let part = |column: usize, row: usize| {
        let (x0, x1) = (column * THUMB_WIDTH / 17, (column + 1) * THUMB_WIDTH / 17);
        let (y0, y1) = (row * THUMB_HEIGHT / 16, (row + 1) * THUMB_HEIGHT / 16);
        let sum: u32 = (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))).map(|(x, y)| u32::from(grey[y * THUMB_WIDTH + x])).sum();
        f64::from(sum) / ((x1 - x0) * (y1 - y0)) as f64
    };
    let mut hex = String::with_capacity(64);
    for row in 0..16 {
        for start in (0..16).step_by(4) {
            let nibble = (start..start + 4).fold(0, |n, i| (n << 1) | u32::from(part(i + 1, row) > part(i, row)));
            hex.push(char::from_digit(nibble, 16).unwrap_or('0'));
        }
    }
    hex
}

fn is_empty(grey: &[u8]) -> bool {
    let (low, high) = grey.iter().fold((255, 0), |(low, high), &v| (v.min(low), v.max(high)));
    high.saturating_sub(low) < EMPTY_RANGE
}

/// See `SlideWatcher` in slides.ts.
#[derive(Default)]
pub struct SlideWatcher {
    last: Option<Vec<u8>>,
    /// When what is on screen now was first seen.
    since: u64,
    kept: Option<Vec<u8>>,
    /// Since when it differs from the last one kept.
    other_since: Option<u64>,
    /// Which cells changed in each of the last comparisons.
    changes: Vec<Vec<bool>>,
}

impl SlideWatcher {
    /// One look, at a moment of the recording. The moment it came on screen
    /// when this picture is one to keep, else `None`.
    pub fn sample(&mut self, grey: Vec<u8>, at_ms: u64) -> Option<u64> {
        let Some(before) = self.last.replace(grey.clone()) else {
            self.since = at_ms;
            return None;
        };
        let changed: Vec<bool> = grey.iter().zip(&before).map(|(&a, &b)| differs(a, b)).collect();
        self.changes.push(changed);
        if self.changes.len() > BUSY_OF {
            self.changes.remove(0);
        }
        let latest = &self.changes[self.changes.len() - 1];

        let (mut busy, mut moved, mut other) = (0, 0, 0);
        for i in 0..CELLS {
            if self.changes.iter().filter(|c| c[i]).count() >= BUSY_TIMES {
                busy += 1;
                continue;
            }
            moved += usize::from(latest[i]);
            other += usize::from(self.kept.as_ref().is_some_and(|kept| differs(grey[i], kept[i])));
        }
        if self.kept.is_some() && !over(other, OTHER_SHARE) {
            self.other_since = None;
        } else {
            self.other_since.get_or_insert(at_ms);
        }
        if over(moved, STILL_SHARE) {
            self.since = at_ms;
            return None;
        }
        if over(busy, BUSY_MOST) || is_empty(&grey) || (self.kept.is_some() && self.other_since.is_none()) {
            return None;
        }
        let shown_at = if self.kept.is_none() { self.since } else { self.since.max(self.other_since.unwrap_or(0)) };
        self.kept = Some(grey);
        self.other_since = None;
        Some(shown_at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The table both apps are tested on (tests/web-console-next/src/meeting-slides.test.ts).
    #[test]
    fn decides_as_the_browser_does() {
        let table: Value = serde_json::from_str(include_str!("../../../slide-cases.json")).unwrap();
        let cases = table.as_array().unwrap();
        assert!(cases.len() >= 6);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let mut watcher = SlideWatcher::default();
            for (i, sample) in case["samples"].as_array().unwrap().iter().enumerate() {
                let number = |v: &Value| usize::try_from(v.as_u64().unwrap()).unwrap();
                let mut grey = vec![u8::try_from(sample["grey"].as_u64().unwrap()).unwrap(); CELLS];
                for r in sample["boxes"].as_array().unwrap() {
                    let [x, y, w, h, v] = [0, 1, 2, 3, 4].map(|k| number(&r[k]));
                    for row in y..y + h {
                        grey[row * THUMB_WIDTH + x..row * THUMB_WIDTH + x + w].fill(u8::try_from(v).unwrap());
                    }
                }
                assert_eq!(hash_of(&grey), sample["hash"].as_str().unwrap(), "{name}, look {i}");
                assert_eq!(watcher.sample(grey, i as u64 * 5_000), sample["kept"].as_u64(), "{name}, look {i}");
            }
        }
    }
}
