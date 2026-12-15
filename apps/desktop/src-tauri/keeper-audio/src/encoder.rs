//! Opus encoding and the 30-second chunk rotation.
//!
//! Every chunk has its own encoder and its own file, so each decodes alone,
//! as the server transcribes them (the browser starts a new MediaRecorder
//! for the same reason, KG-5). Rotation is by sample count, not the clock:
//! a chunk holds exactly [`CHUNK_SAMPLES`] (30 s at 16 kHz), so its duration
//! is exact; the last chunk holds what was left at Stop.

use crate::webm::{write_webm, PACKET_MS};
use crate::{AudioError, CHUNK_SAMPLES, SAMPLE_RATE};

/// Samples in one 20 ms Opus frame at 16 kHz.
pub const FRAME_SAMPLES: usize = (SAMPLE_RATE as usize) * (PACKET_MS as usize) / 1000;

/// The bit rate the browser records at (capture.ts `AUDIO_BITS_PER_SECOND`).
pub const BITS_PER_SECOND: i32 = 32_000;

/// The largest packet libopus will write (RFC 6716 §3.2.1 bounds a frame at
/// 1275 bytes).
const MAX_PACKET: usize = 1_500;

/// A finished chunk: a whole WebM file.
#[derive(Debug, Clone)]
pub struct EncodedChunk {
    /// 0 for the first chunk of a recording, then 1, 2 …
    pub index: u32,
    /// The audio's length, from the sample count.
    pub duration_ms: u32,
    /// The 16 kHz samples it holds (KG-12: the recorder keeps the same
    /// samples for on-device transcription and cuts them at this count).
    pub samples: usize,
    pub bytes: Vec<u8>,
}

/// One chunk being encoded.
pub struct ChunkEncoder {
    encoder: opus::Encoder,
    /// Samples waiting to make up a whole frame.
    pending: Vec<f32>,
    packets: Vec<Vec<u8>>,
    /// Samples accepted so far.
    samples: usize,
    pre_skip_48k: u16,
    scratch: Vec<u8>,
}

impl ChunkEncoder {
    pub fn new() -> Result<Self, AudioError> {
        let mut encoder = opus::Encoder::new(SAMPLE_RATE, opus::Channels::Mono, opus::Application::Voip)?;
        encoder.set_bitrate(opus::Bitrate::Bits(BITS_PER_SECOND))?;
        // The look-ahead is in input samples; OpusHead counts at 48 kHz.
        let lookahead = encoder.get_lookahead()?.max(0) as u32;
        let pre_skip_48k = (lookahead * (48_000 / SAMPLE_RATE)).min(u32::from(u16::MAX)) as u16;
        Ok(ChunkEncoder {
            encoder,
            pending: Vec::with_capacity(FRAME_SAMPLES),
            packets: Vec::with_capacity(CHUNK_SAMPLES / FRAME_SAMPLES + 1),
            samples: 0,
            pre_skip_48k,
            scratch: vec![0u8; MAX_PACKET],
        })
    }

    /// Samples accepted so far.
    pub fn samples(&self) -> usize {
        self.samples
    }

    /// Encode `samples` (16 kHz mono), a frame at a time.
    pub fn push(&mut self, mut samples: &[f32]) -> Result<(), AudioError> {
        self.samples += samples.len();
        while !samples.is_empty() {
            let take = (FRAME_SAMPLES - self.pending.len()).min(samples.len());
            self.pending.extend_from_slice(&samples[..take]);
            samples = &samples[take..];
            if self.pending.len() == FRAME_SAMPLES {
                self.encode_pending()?;
            }
        }
        Ok(())
    }

    fn encode_pending(&mut self) -> Result<(), AudioError> {
        let n = self.encoder.encode_float(&self.pending, &mut self.scratch)?;
        self.packets.push(self.scratch[..n].to_vec());
        self.pending.clear();
        Ok(())
    }

    /// Close the chunk: the last partial frame is padded with silence (the
    /// file's Duration is the real length) and the file is written.
    pub fn finish(mut self, index: u32) -> Result<EncodedChunk, AudioError> {
        if !self.pending.is_empty() {
            self.pending.resize(FRAME_SAMPLES, 0.0);
            self.encode_pending()?;
        }
        let duration_ms = (self.samples as u64 * 1000 / u64::from(SAMPLE_RATE)) as u32;
        let bytes = write_webm(&self.packets, self.pre_skip_48k, SAMPLE_RATE, u64::from(duration_ms));
        Ok(EncodedChunk { index, duration_ms, samples: self.samples, bytes })
    }
}

/// Cuts a stream of 16 kHz mono samples into chunks of `chunk_samples`.
pub struct Chunker {
    chunk_samples: usize,
    current: Option<ChunkEncoder>,
    next_index: u32,
}

impl Chunker {
    pub fn new() -> Self {
        Self::with_chunk_samples(CHUNK_SAMPLES)
    }

    /// A chunker with another length (the tests use short ones).
    pub fn with_chunk_samples(chunk_samples: usize) -> Self {
        Chunker { chunk_samples: chunk_samples.max(FRAME_SAMPLES), current: None, next_index: 0 }
    }

    /// Feed samples; returns the chunks they completed, in order.
    pub fn push(&mut self, mut samples: &[f32]) -> Result<Vec<EncodedChunk>, AudioError> {
        let mut done = Vec::new();
        while !samples.is_empty() {
            if self.current.is_none() {
                self.current = Some(ChunkEncoder::new()?);
            }
            let encoder = self.current.as_mut().expect("just set");
            let room = self.chunk_samples - encoder.samples();
            let take = room.min(samples.len());
            encoder.push(&samples[..take])?;
            samples = &samples[take..];
            if encoder.samples() >= self.chunk_samples {
                let full = self.current.take().expect("present");
                done.push(full.finish(self.next_index)?);
                self.next_index += 1;
            }
        }
        Ok(done)
    }

    /// Stop: the chunk in progress, if it holds any audio.
    pub fn finish(&mut self) -> Result<Option<EncodedChunk>, AudioError> {
        match self.current.take() {
            Some(encoder) if encoder.samples() > 0 => {
                let chunk = encoder.finish(self.next_index)?;
                self.next_index += 1;
                Ok(Some(chunk))
            }
            _ => Ok(None),
        }
    }
}

impl Default for Chunker {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::webm::read;

    fn tone(freq: f32, samples: usize, amplitude: f32) -> Vec<f32> {
        (0..samples)
            .map(|i| (2.0 * std::f32::consts::PI * freq * i as f32 / SAMPLE_RATE as f32).sin() * amplitude)
            .collect()
    }

    /// Decode a chunk's blocks back to 16 kHz samples, dropping the pre-skip.
    fn decode(file: &[u8]) -> Vec<f32> {
        let pre_skip_16k = decoded_pre_skip(file);
        let mut decoder = opus::Decoder::new(SAMPLE_RATE, opus::Channels::Mono).unwrap();
        let mut out = Vec::new();
        let mut frame = vec![0f32; 5760];
        for (_, packet) in read::blocks(file) {
            let n = decoder.decode_float(&packet, &mut frame, false).unwrap();
            out.extend_from_slice(&frame[..n]);
        }
        out.drain(..pre_skip_16k.min(out.len()));
        out
    }

    fn rms(x: &[f32]) -> f32 {
        (x.iter().map(|v| v * v).sum::<f32>() / x.len().max(1) as f32).sqrt()
    }

    fn zero_crossings(x: &[f32]) -> usize {
        x.windows(2).filter(|w| (w[0] < 0.0) != (w[1] < 0.0)).count()
    }

    #[test]
    fn a_tone_round_trips_through_opus_in_webm() {
        let input = tone(440.0, SAMPLE_RATE as usize, 0.5); // 1 s
        let mut enc = ChunkEncoder::new().unwrap();
        enc.push(&input).unwrap();
        let chunk = enc.finish(0).unwrap();
        assert_eq!(chunk.duration_ms, 1_000);
        assert_eq!(&chunk.bytes[..4], &[0x1A, 0x45, 0xDF, 0xA3]);
        // 32 kb/s: about 4 KB a second, plus the container.
        assert!(chunk.bytes.len() > 1_000 && chunk.bytes.len() < 12_000, "{} bytes", chunk.bytes.len());

        let decoded = decode(&chunk.bytes);
        assert_eq!(decoded.len(), 50 * FRAME_SAMPLES - decoded_pre_skip(&chunk.bytes));
        // Skip the encoder's warm-up; compare the steady part.
        let steady = &decoded[1_600..decoded.len() - 1_600];
        let level = rms(steady);
        assert!((level - 0.354).abs() < 0.06, "rms {level}");
        // 440 Hz: 880 zero crossings a second.
        let zc = zero_crossings(steady) as f32 * SAMPLE_RATE as f32 / steady.len() as f32;
        assert!((zc - 880.0).abs() < 30.0, "{zc} crossings/s");
    }

    /// OpusHead's pre-skip, at 16 kHz.
    fn decoded_pre_skip(file: &[u8]) -> usize {
        let top = read::elements(file);
        let segment = read::elements(read::find(&top, 0x1853_8067).unwrap());
        let tracks = read::elements(read::find(&segment, 0x1654_AE6B).unwrap());
        let track = read::elements(read::find(&tracks, 0xAE).unwrap());
        let head = read::find(&track, 0x63A2).unwrap();
        usize::from(u16::from_le_bytes([head[10], head[11]])) / 3
    }

    #[test]
    fn the_last_partial_frame_is_padded_and_the_duration_is_exact() {
        let mut enc = ChunkEncoder::new().unwrap();
        enc.push(&tone(300.0, 1_000, 0.3)).unwrap(); // 62.5 ms
        let chunk = enc.finish(4).unwrap();
        assert_eq!(chunk.index, 4);
        assert_eq!(chunk.duration_ms, 62);
        assert_eq!(read::blocks(&chunk.bytes).len(), 4); // 3 whole frames and a padded one
    }

    #[test]
    fn chunks_rotate_on_the_sample_count() {
        // 0.5 s chunks so the test is quick; the rule is the same at 30 s.
        let per_chunk = 8_000;
        let mut chunker = Chunker::with_chunk_samples(per_chunk);
        let audio = tone(220.0, per_chunk * 2 + 3_000, 0.4);
        let mut chunks = Vec::new();
        // Pushed in odd-sized blocks, as the mixer delivers them.
        for block in audio.chunks(1_234) {
            chunks.extend(chunker.push(block).unwrap());
        }
        assert_eq!(chunks.len(), 2);
        chunks.extend(chunker.finish().unwrap());
        assert_eq!(chunks.len(), 3);
        let indexes: Vec<u32> = chunks.iter().map(|c| c.index).collect();
        assert_eq!(indexes, vec![0, 1, 2]);
        let durations: Vec<u32> = chunks.iter().map(|c| c.duration_ms).collect();
        assert_eq!(durations, vec![500, 500, 187]);
        // Each decodes on its own, from its own header.
        for chunk in &chunks {
            let decoded = decode(&chunk.bytes);
            assert!(!decoded.is_empty());
        }
        // Nothing more after Stop.
        assert!(chunker.finish().unwrap().is_none());
    }

    #[test]
    fn thirty_seconds_make_exactly_one_chunk() {
        let mut chunker = Chunker::new();
        let silence = vec![0.0f32; 16_000];
        let mut chunks = Vec::new();
        for _ in 0..30 {
            chunks.extend(chunker.push(&silence).unwrap());
        }
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].duration_ms, 30_000);
        assert_eq!(read::blocks(&chunks[0].bytes).len(), 1_500);
        assert!(chunker.finish().unwrap().is_none());
    }

    #[test]
    fn stop_with_nothing_recorded_makes_no_chunk() {
        let mut chunker = Chunker::new();
        assert!(chunker.finish().unwrap().is_none());
    }
}
