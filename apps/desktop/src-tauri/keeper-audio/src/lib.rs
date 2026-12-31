//! keeper-audio (keeper-meetings KG-11, design §8): native audio capture for
//! the Memorize desktop app.
//!
//! ```text
//!  microphone (cpal) ───────┐  each source: down-mix to mono, resample to
//!                           ├─ 16 kHz (resample.rs), into its own buffer
//!  system audio ────────────┘  (mix.rs)
//!    macOS 13+  ScreenCaptureKit, audio only
//!    Windows    WASAPI loopback on the default output (cpal)
//!    Linux      a PulseAudio/PipeWire monitor source, if cpal lists one
//!
//!  mixer thread, paced by the wall clock: sums the buffers (silence where a
//!  source has nothing) into 16 kHz mono f32 frames  ─▶  FrameSink
//!
//!  Recorder (recorder.rs), the sink:
//!    ├─ Chunker: 30 s of samples per chunk, each a fresh Opus encoder
//!    │   (encoder.rs) muxed into a whole WebM file (webm.rs)  ─▶  Outbox
//!    │   (outbox.rs: <data>/audio/<meetingId>/<seq>.webm + index.json)
//!    ├─ 250 ms PCM16LE frames for the live transcript, and the input level
//!    └─ KG-12, with on-device transcription on: each chunk's samples kept
//!        beside it and handed to the TranscribeWorker (transcribe.rs), which
//!        runs a speech-to-text engine (keeper-whisper) one chunk at a time
//! ```
//!
//! The chunks are the browser's format (KG-5): 16 kHz mono Opus in WebM,
//! 30 seconds each, every one decodable on its own, so the server's path is
//! unchanged.
//!
//! Platform code is behind `#[cfg(target_os = …)]` in `capture/`, each behind
//! the [`capture::Capture`] trait, so every platform compiles on its own.

#[cfg(feature = "capture")]
pub mod activity;
#[cfg(feature = "capture")]
pub mod capture;
#[cfg(feature = "capture")]
pub mod dictation;
pub mod encoder;
#[cfg(feature = "capture")]
pub mod mix;
#[cfg(feature = "capture")]
pub mod outbox;
#[cfg(feature = "capture")]
pub mod recorder;
pub mod resample;
#[cfg(feature = "capture")]
pub mod transcribe;
pub mod webm;

/// The rate everything after the sources runs at (the browser's, KG-5).
pub const SAMPLE_RATE: u32 = 16_000;

/// How long one chunk runs.
pub const CHUNK_MS: u32 = 30_000;

/// Samples in one chunk.
pub const CHUNK_SAMPLES: usize = (SAMPLE_RATE as usize) * (CHUNK_MS as usize) / 1000;

/// The media type of a chunk, as the upload sends it.
pub const CHUNK_CONTENT_TYPE: &str = "audio/webm";

/// The file extension of a chunk on disk.
pub const CHUNK_EXTENSION: &str = "webm";

/// The live transcript's frame length (`PCM_FRAME_MS` in the web app).
pub const PCM_FRAME_MS: u32 = 250;

/// Samples in one live PCM frame.
pub const PCM_FRAME_SAMPLES: usize = (SAMPLE_RATE as usize) * (PCM_FRAME_MS as usize) / 1000;

/// Anything that can go wrong in this crate, as text the app can show or log.
#[derive(Debug)]
pub enum AudioError {
    /// The Opus encoder refused.
    Encode(String),
    /// Reading or writing the outbox.
    Io(std::io::Error),
    /// A meeting id or seq that is not one we write.
    BadKey(String),
    /// No source could be opened.
    Capture(String),
    /// A recording is already running.
    Busy,
}

impl std::fmt::Display for AudioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AudioError::Encode(m) => write!(f, "encoder: {m}"),
            AudioError::Io(e) => write!(f, "disk: {e}"),
            AudioError::BadKey(m) => write!(f, "bad key: {m}"),
            AudioError::Capture(m) => write!(f, "capture: {m}"),
            AudioError::Busy => write!(f, "a recording is already running"),
        }
    }
}

impl std::error::Error for AudioError {}

impl From<std::io::Error> for AudioError {
    fn from(e: std::io::Error) -> Self {
        AudioError::Io(e)
    }
}

impl From<opus::Error> for AudioError {
    fn from(e: opus::Error) -> Self {
        AudioError::Encode(e.to_string())
    }
}

/// A float sample (−1…1) as a signed 16-bit integer, clamped; the web app's
/// `floatToInt16` (pcm.ts), so the live frames match the browser's.
pub fn float_to_i16(x: f32) -> i16 {
    let s = if x.is_nan() { 0.0 } else { x.clamp(-1.0, 1.0) };
    if s < 0.0 {
        (s * 32768.0).round() as i16
    } else {
        (s * 32767.0).round() as i16
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_is_thirty_seconds_at_16k() {
        assert_eq!(CHUNK_SAMPLES, 480_000);
        assert_eq!(PCM_FRAME_SAMPLES, 4_000);
    }

    #[test]
    fn float_to_i16_matches_the_browser() {
        assert_eq!(float_to_i16(0.0), 0);
        assert_eq!(float_to_i16(1.0), 32767);
        assert_eq!(float_to_i16(-1.0), -32768);
        assert_eq!(float_to_i16(2.0), 32767);
        assert_eq!(float_to_i16(-2.0), -32768);
        assert_eq!(float_to_i16(f32::NAN), 0);
        assert_eq!(float_to_i16(0.5), 16384); // round(16383.5)
    }
}
