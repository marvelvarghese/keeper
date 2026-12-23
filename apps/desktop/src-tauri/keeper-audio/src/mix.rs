//! Mixing the sources.
//!
//! Each source (the mic, system audio) runs on its own device clock and
//! delivers 16 kHz mono samples into its own [`SourceBuffer`] from its audio
//! thread. The mixer takes the same number of samples from every buffer and
//! sums them, as the browser's destination node does (KG-5); a source that
//! has fewer gives silence for the rest (a source that has stopped, or one
//! that only sends while something plays, as ScreenCaptureKit may), and a
//! source that has run ahead by more than [`MAX_LAG_SAMPLES`] loses its
//! oldest samples, so two clocks that drift apart cannot pull the mix out of
//! step by more than that.

use std::collections::VecDeque;
use std::sync::Mutex;

/// The most a source may be ahead of the mixer before its oldest samples go:
/// 300 ms.
pub const MAX_LAG_SAMPLES: usize = 4_800;

/// One source's samples, waiting for the mixer.
#[derive(Default)]
pub struct SourceBuffer {
    samples: Mutex<VecDeque<f32>>,
}

impl SourceBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    /// Append samples (from the source's audio thread).
    pub fn push(&self, samples: &[f32]) {
        let Ok(mut q) = self.samples.lock() else { return };
        q.extend(samples.iter().copied());
        // A mixer that has stopped pulling must not let this grow forever.
        let cap = MAX_LAG_SAMPLES * 20;
        if q.len() > cap {
            let excess = q.len() - cap;
            q.drain(..excess);
        }
    }

    /// Samples waiting.
    pub fn len(&self) -> usize {
        self.samples.lock().map(|q| q.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Add up to `out.len()` samples into `out`; returns how many there were.
    /// Drops the oldest if more than `out.len() + MAX_LAG_SAMPLES` wait.
    fn add_into(&self, out: &mut [f32]) -> usize {
        let Ok(mut q) = self.samples.lock() else { return 0 };
        let keep = out.len() + MAX_LAG_SAMPLES;
        if q.len() > keep {
            let excess = q.len() - keep;
            q.drain(..excess);
        }
        let n = q.len().min(out.len());
        for (slot, x) in out.iter_mut().zip(q.drain(..n)) {
            *slot += x;
        }
        n
    }
}

/// Take `n` samples from every source and sum them, clamped to −1…1.
pub fn mix(sources: &[&SourceBuffer], n: usize) -> Vec<f32> {
    let mut out = vec![0.0f32; n];
    for source in sources {
        source.add_into(&mut out);
    }
    for x in &mut out {
        *x = x.clamp(-1.0, 1.0);
    }
    out
}

/// The same sum from the microphone and the call, with each one's own samples
/// beside it (KV-2: who was loud is measured before the mix).
pub fn mix_two(mic: &SourceBuffer, call: &SourceBuffer, n: usize) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let (mic, call) = (mix(&[mic], n), mix(&[call], n));
    let mixed = mic.iter().zip(&call).map(|(m, c)| (m + c).clamp(-1.0, 1.0)).collect();
    (mixed, mic, call)
}

/// The input level of a block, 0…1: its RMS, scaled as the browser's meter
/// is (capture.ts), so ordinary speech reaches the upper half.
pub fn level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let mean = samples.iter().map(|x| x * x).sum::<f32>() / samples.len() as f32;
    (mean.sqrt() * 4.0).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_the_sources() {
        let mic = SourceBuffer::new();
        let system = SourceBuffer::new();
        mic.push(&[0.25, 0.25, 0.25]);
        system.push(&[0.5, -0.25, 0.0]);
        assert_eq!(mix(&[&mic, &system], 3), vec![0.75, 0.0, 0.25]);
        assert!(mic.is_empty() && system.is_empty());
    }

    #[test]
    fn a_short_source_is_padded_with_silence() {
        let mic = SourceBuffer::new();
        let system = SourceBuffer::new();
        mic.push(&[0.5, 0.5]);
        assert_eq!(mix(&[&mic, &system], 4), vec![0.5, 0.5, 0.0, 0.0]);
    }

    #[test]
    fn two_sources_are_mixed_and_kept_apart() {
        let mic = SourceBuffer::new();
        let call = SourceBuffer::new();
        mic.push(&[0.8, 0.5]);
        call.push(&[0.8]);
        assert_eq!(mix_two(&mic, &call, 2), (vec![1.0, 0.5], vec![0.8, 0.5], vec![0.8, 0.0]));
    }

    #[test]
    fn the_sum_is_clamped() {
        let a = SourceBuffer::new();
        let b = SourceBuffer::new();
        a.push(&[0.8, -0.8]);
        b.push(&[0.8, -0.8]);
        assert_eq!(mix(&[&a, &b], 2), vec![1.0, -1.0]);
    }

    #[test]
    fn a_source_that_runs_ahead_loses_its_oldest_samples() {
        let fast = SourceBuffer::new();
        let mut samples = vec![0.0f32; 100 + MAX_LAG_SAMPLES + 50];
        // The 50 oldest are marked; they are the ones dropped.
        for s in samples.iter_mut().take(50) {
            *s = 1.0;
        }
        fast.push(&samples);
        let out = mix(&[&fast], 100);
        assert!(out.iter().all(|&x| x == 0.0));
        assert_eq!(fast.len(), MAX_LAG_SAMPLES);
    }

    #[test]
    fn leftover_samples_wait_for_the_next_pull() {
        let mic = SourceBuffer::new();
        mic.push(&[0.1, 0.2, 0.3, 0.4]);
        assert_eq!(mix(&[&mic], 2), vec![0.1, 0.2]);
        assert_eq!(mix(&[&mic], 2), vec![0.3, 0.4]);
    }

    #[test]
    fn level_is_scaled_rms() {
        assert_eq!(level(&[]), 0.0);
        assert_eq!(level(&[0.0; 10]), 0.0);
        assert!((level(&[0.1; 10]) - 0.4).abs() < 1e-5);
        assert_eq!(level(&[1.0; 10]), 1.0);
    }
}
