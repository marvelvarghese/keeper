//! A recording's sound, for the native apps (keeper-phones KZ-12): what the
//! microphone gives becomes the chunks the server takes, thirty seconds each,
//! every one a file of its own. The encoder is the desktop's (keeper-audio);
//! the phones only open the microphone and send the chunks.

use std::sync::{Arc, Mutex};

use keeper_audio::encoder::{Chunker, EncodedChunk};
use keeper_audio::resample::Resampler;
use keeper_audio::SAMPLE_RATE;

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum VoiceError {
    #[error("The sound could not be written")]
    Encode,
    #[error("The recording is over")]
    Over,
}

/// One part of a recording, to be sent as `audio/webm`.
#[derive(Debug, Clone, uniffi::Record)]
pub struct Chunk {
    /// From 0, in the order it was said.
    pub seq: u32,
    pub duration_ms: u32,
    pub bytes: Vec<u8>,
}

impl From<EncodedChunk> for Chunk {
    fn from(from: EncodedChunk) -> Self {
        Chunk { seq: from.index, duration_ms: from.duration_ms, bytes: from.bytes }
    }
}

struct Recording {
    rate: u32,
    resampler: Resampler,
    chunker: Chunker,
    level: f32,
    samples: u64,
}

/// A recording under way.
#[derive(uniffi::Object)]
pub struct Voice(Mutex<Option<Recording>>);

#[uniffi::export]
impl Voice {
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        Arc::new(Voice(Mutex::new(Some(Recording {
            rate: SAMPLE_RATE,
            resampler: Resampler::new(SAMPLE_RATE, SAMPLE_RATE),
            chunker: Chunker::new(),
            level: 0.0,
            samples: 0,
        }))))
    }

    /// Mono sound as 16-bit little-endian numbers, `rate` a second; answers
    /// the chunks it completed. The rate may change on the way: a headset does that.
    pub fn push(&self, pcm: Vec<u8>, rate: u32) -> Result<Vec<Chunk>, VoiceError> {
        let mut held = self.lock();
        let recording = held.as_mut().ok_or(VoiceError::Over)?;
        if rate != recording.rate {
            recording.rate = rate;
            recording.resampler = Resampler::new(rate, SAMPLE_RATE);
        }
        let heard: Vec<f32> = pcm.as_chunks::<2>().0.iter().map(|two| f32::from(i16::from_le_bytes(*two)) / 32768.0).collect();
        recording.level = heard.iter().fold(0.0, |most, sample| most.max(sample.abs()));
        let mut samples = Vec::with_capacity(heard.len());
        recording.resampler.process(&heard, &mut samples);
        recording.samples += samples.len() as u64;
        let done = recording.chunker.push(&samples).map_err(|_| VoiceError::Encode)?;
        Ok(done.into_iter().map(Chunk::from).collect())
    }

    /// How loud the last sound was, 0 to 1: that something is heard is shown.
    pub fn level(&self) -> f32 {
        self.lock().as_ref().map_or(0.0, |recording| recording.level)
    }

    /// How much has been recorded: by what was heard, not by the clock, so a pause is not counted.
    pub fn length_ms(&self) -> u64 {
        self.lock().as_ref().map_or(0, |recording| recording.samples * 1000 / u64::from(SAMPLE_RATE))
    }

    /// Ends it; answers the last, shorter chunk if there is any sound in it.
    pub fn finish(&self) -> Result<Option<Chunk>, VoiceError> {
        let mut recording = self.lock().take().ok_or(VoiceError::Over)?;
        Ok(recording.chunker.finish().map_err(|_| VoiceError::Encode)?.map(Chunk::from))
    }
}

impl Voice {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Recording>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}
