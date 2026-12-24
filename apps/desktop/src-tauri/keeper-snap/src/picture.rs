//! A window's picture: made small and grey to be compared, and a WebP to be kept.

use crate::rules::{THUMB_HEIGHT, THUMB_WIDTH};

/// No side of a kept picture is longer (`SNAPSHOT_MAX_SIDE`).
pub const MAX_SIDE: u32 = 1920;
/// The server takes no larger one (`SNAPSHOT_MAX_BYTES`).
pub const MAX_BYTES: usize = 1024 * 1024;
/// Tried in turn, until the picture is small enough.
const QUALITIES: [f32; 3] = [80.0, 60.0, 40.0];
const AIM_BYTES: usize = 300 * 1024;

/// RGBA, without padding.
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl Frame {
    /// `None` when the bytes are not that many pixels.
    pub fn new(width: u32, height: u32, rgba: Vec<u8>) -> Option<Self> {
        (width > 0 && height > 0 && rgba.len() == width as usize * height as usize * 4).then_some(Frame { width, height, rgba })
    }

    /// Each pixel of the new size is the mean of those it covers; never larger.
    fn scaled(&self, width: usize, height: usize) -> Vec<u8> {
        let (from_w, from_h) = (self.width as usize, self.height as usize);
        let span = |i: usize, from: usize, to: usize| {
            let start = i * from / to;
            start..((i + 1) * from / to).max(start + 1).min(from)
        };
        let mut out = Vec::with_capacity(width * height * 4);
        for y in 0..height {
            let rows = span(y, from_h, height);
            for x in 0..width {
                let columns = span(x, from_w, width);
                let mut sum = [0u32; 3];
                for row in rows.clone() {
                    for px in self.rgba[(row * from_w + columns.start) * 4..(row * from_w + columns.end) * 4].chunks_exact(4) {
                        for (s, &v) in sum.iter_mut().zip(px) {
                            *s += u32::from(v);
                        }
                    }
                }
                let n = (rows.len() * columns.len()) as u32;
                out.extend(sum.map(|s| ((s + n / 2) / n) as u8));
                out.push(255);
            }
        }
        out
    }

    pub fn thumb(&self) -> Vec<u8> {
        self.scaled(THUMB_WIDTH, THUMB_HEIGHT)
            .chunks_exact(4)
            .map(|p| (0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2])).round() as u8)
            .collect()
    }

    /// The size it is kept at.
    pub fn fitted(&self) -> (u32, u32) {
        let scale = (f64::from(MAX_SIDE) / f64::from(self.width.max(self.height))).min(1.0);
        let side = |v: u32| ((f64::from(v) * scale).round() as u32).max(1);
        (side(self.width), side(self.height))
    }

    /// `None` when even the least of them is too large for the server.
    pub fn webp(&self) -> Option<Vec<u8>> {
        let (width, height) = self.fitted();
        let scaled;
        let pixels = if (width, height) == (self.width, self.height) {
            &self.rgba
        } else {
            scaled = self.scaled(width as usize, height as usize);
            &scaled
        };
        // Without alpha: the file is then the plain kind the server reads the size of.
        let rgb: Vec<u8> = pixels.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
        let mut picture = Vec::new();
        for quality in QUALITIES {
            picture = webp::Encoder::from_rgb(&rgb, width, height).encode(quality).to_vec();
            if picture.len() <= AIM_BYTES {
                break;
            }
        }
        (picture.len() <= MAX_BYTES && !picture.is_empty()).then_some(picture)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn halves(width: u32, height: u32) -> Frame {
        let rgba = (0..height).flat_map(|_| (0..width).flat_map(|x| if x < width / 2 { [255, 255, 255, 255] } else { [10, 20, 200, 0] })).collect();
        Frame::new(width, height, rgba).unwrap()
    }

    #[test]
    fn is_made_small_and_grey() {
        let thumb = halves(1920, 1080).thumb();
        assert_eq!(thumb.len(), THUMB_WIDTH * THUMB_HEIGHT);
        assert_eq!((thumb[0], thumb[THUMB_WIDTH - 1]), (255, 38));
        // A window smaller than the small picture is one all the same.
        assert_eq!(halves(40, 20).thumb().len(), THUMB_WIDTH * THUMB_HEIGHT);
    }

    #[test]
    fn is_kept_as_a_plain_webp_no_side_over_1920() {
        let frame = halves(3840, 1000);
        assert_eq!(frame.fitted(), (1920, 500));
        let webp = frame.webp().unwrap();
        assert_eq!((&webp[..4], &webp[8..16]), (&b"RIFF"[..], &b"WEBPVP8 "[..]));
        // Where the server reads them (meetings-worker, src/snapshots/webp.ts).
        assert_eq!((u16::from_le_bytes([webp[26], webp[27]]), u16::from_le_bytes([webp[28], webp[29]])), (1920, 500));
        assert_eq!(halves(800, 600).fitted(), (800, 600));
    }

    #[test]
    fn needs_all_its_pixels() {
        assert!(Frame::new(2, 2, vec![0; 15]).is_none());
        assert!(Frame::new(0, 2, vec![]).is_none());
    }
}
