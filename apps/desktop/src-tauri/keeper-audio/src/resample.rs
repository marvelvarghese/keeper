//! Down-mixing and resampling a source to 16 kHz mono.
//!
//! The resampler is linear interpolation, streaming (its state carries across
//! calls, so the output does not depend on how the input was cut into
//! blocks). When it reduces the rate by 2× or more it first runs the input
//! through a moving average as long as the ratio (3 samples for 48 → 16 kHz),
//! a cheap low-pass that takes most of what would alias above 8 kHz. Speech
//! recognition needs no better; the browser's worklet does without even that
//! (pcm.ts).

/// Average interleaved frames of `channels` samples into mono, appending to `out`.
pub fn downmix_into(interleaved: &[f32], channels: usize, out: &mut Vec<f32>) {
    if channels <= 1 {
        out.extend_from_slice(interleaved);
        return;
    }
    let scale = 1.0 / channels as f32;
    out.extend(interleaved.chunks_exact(channels).map(|frame| frame.iter().sum::<f32>() * scale));
}

/// Average planar channels (one slice each, the same length) into mono, appending to `out`.
pub fn downmix_planar_into(planes: &[&[f32]], out: &mut Vec<f32>) {
    match planes.len() {
        0 => {}
        1 => out.extend_from_slice(planes[0]),
        n => {
            let len = planes.iter().map(|p| p.len()).min().unwrap_or(0);
            let scale = 1.0 / n as f32;
            out.extend((0..len).map(|i| planes.iter().map(|p| p[i]).sum::<f32>() * scale));
        }
    }
}

/// A streaming resampler from `in_rate` to `out_rate`, mono.
pub struct Resampler {
    /// Input samples per output sample.
    step: f64,
    /// Where the next output falls, in input samples from the start of the
    /// next block; −1 is the last sample of the previous block.
    pos: f64,
    /// The last (filtered) input sample of the previous block.
    last: f32,
    identity: bool,
    /// The moving average's length (1: none).
    taps: usize,
    history: std::collections::VecDeque<f32>,
    sum: f32,
    filtered: Vec<f32>,
}

impl Resampler {
    pub fn new(in_rate: u32, out_rate: u32) -> Self {
        let in_rate = in_rate.max(1);
        let out_rate = out_rate.max(1);
        let ratio = in_rate as f64 / out_rate as f64;
        let taps = if ratio >= 2.0 { ratio.round() as usize } else { 1 };
        Resampler {
            step: ratio,
            pos: 0.0,
            last: 0.0,
            identity: in_rate == out_rate,
            taps,
            history: std::collections::VecDeque::with_capacity(taps),
            sum: 0.0,
            filtered: Vec::new(),
        }
    }

    /// Resample `input`, appending the output to `out`.
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.identity {
            out.extend_from_slice(input);
            return;
        }
        if input.is_empty() {
            return;
        }
        // The low-pass, stateful across blocks.
        let mut filtered = std::mem::take(&mut self.filtered);
        filtered.clear();
        if self.taps > 1 {
            for &x in input {
                self.history.push_back(x);
                self.sum += x;
                if self.history.len() > self.taps {
                    self.sum -= self.history.pop_front().unwrap_or(0.0);
                }
                filtered.push(self.sum / self.history.len() as f32);
            }
        } else {
            filtered.extend_from_slice(input);
        }

        let n = filtered.len();
        let at = |i: isize, last: f32, f: &[f32]| if i < 0 { last } else { f[i as usize] };
        while self.pos < (n as f64) - 1.0 {
            let base = self.pos.floor();
            let frac = (self.pos - base) as f32;
            let i = base as isize;
            let a = at(i, self.last, &filtered);
            let b = at(i + 1, self.last, &filtered);
            out.push(a + (b - a) * frac);
            self.pos += self.step;
        }
        self.pos -= n as f64;
        self.last = filtered[n - 1];
        // Rounding the running sum drifts over hours; resetting it each block
        // from the history keeps it exact.
        if self.taps > 1 {
            self.sum = self.history.iter().sum();
        }
        self.filtered = filtered;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(rate: u32, freq: f32, secs: f32) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        (0..n).map(|i| (2.0 * std::f32::consts::PI * freq * i as f32 / rate as f32).sin() * 0.5).collect()
    }

    fn zero_crossings(x: &[f32]) -> usize {
        x.windows(2).filter(|w| (w[0] < 0.0) != (w[1] < 0.0)).count()
    }

    #[test]
    fn downmix_averages_channels() {
        let mut out = Vec::new();
        downmix_into(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
        assert_eq!(out, vec![0.5, 0.5, 0.0]);
        let mut mono = Vec::new();
        downmix_into(&[0.25, 0.75], 1, &mut mono);
        assert_eq!(mono, vec![0.25, 0.75]);
        let mut planar = Vec::new();
        downmix_planar_into(&[&[1.0, 0.0], &[0.0, 0.0]], &mut planar);
        assert_eq!(planar, vec![0.5, 0.0]);
    }

    #[test]
    fn same_rate_is_a_copy() {
        let mut r = Resampler::new(16_000, 16_000);
        let mut out = Vec::new();
        r.process(&[0.1, 0.2, 0.3], &mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3]);
    }

    #[test]
    fn output_length_follows_the_ratio() {
        for in_rate in [44_100u32, 48_000, 96_000, 8_000, 22_050] {
            let mut r = Resampler::new(in_rate, 16_000);
            let mut out = Vec::new();
            let input = vec![0.0f32; in_rate as usize * 3];
            for block in input.chunks(441) {
                r.process(block, &mut out);
            }
            let expected = 16_000 * 3;
            assert!(
                (out.len() as i64 - expected as i64).abs() <= 2,
                "{in_rate}: {} samples, wanted about {expected}",
                out.len()
            );
        }
    }

    #[test]
    fn block_size_does_not_change_the_output() {
        let input = sine(48_000, 440.0, 0.5);
        let mut whole = Vec::new();
        Resampler::new(48_000, 16_000).process(&input, &mut whole);
        let mut pieces = Vec::new();
        let mut r = Resampler::new(48_000, 16_000);
        for block in input.chunks(97) {
            r.process(block, &mut pieces);
        }
        assert_eq!(whole.len(), pieces.len());
        for (a, b) in whole.iter().zip(&pieces) {
            assert!((a - b).abs() < 1e-4, "{a} vs {b}");
        }
    }

    #[test]
    fn a_tone_keeps_its_pitch_and_level() {
        let input = sine(48_000, 440.0, 1.0);
        let mut out = Vec::new();
        Resampler::new(48_000, 16_000).process(&input, &mut out);
        // 440 Hz crosses zero 880 times a second.
        let zc = zero_crossings(&out);
        assert!((875..=885).contains(&zc), "{zc} zero crossings");
        let rms = (out.iter().map(|x| x * x).sum::<f32>() / out.len() as f32).sqrt();
        // 0.5 amplitude: RMS 0.354; the 3-tap average costs under 1% at 440 Hz.
        assert!((rms - 0.354).abs() < 0.02, "rms {rms}");
    }

    #[test]
    fn upsampling_a_constant_stays_constant() {
        let mut r = Resampler::new(8_000, 16_000);
        let mut out = Vec::new();
        r.process(&[0.25; 800], &mut out);
        // The very first output interpolates from the initial silence.
        assert!(out[2..].iter().all(|x| (x - 0.25).abs() < 1e-6));
    }
}
