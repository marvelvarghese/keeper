//! keeper-whisper (keeper-meetings KG-12, design §8): transcription on the
//! member's own computer, for the Memorize desktop app.
//!
//! - [`model`]: the pinned model (whisper.cpp `ggml-base`, multilingual,
//!   147,951,465 bytes) — its opt-in, resumable download from the official
//!   Hugging Face repository, its SHA-256 check before it is used, its
//!   removal;
//! - [`engine`]: whisper.cpp through whisper-rs, CPU only, as the
//!   `keeper_audio::transcribe::SpeechToText` the transcription worker runs.
//!
//! Nothing here touches the network unless the member asked for the model.

pub mod engine;
pub mod model;

pub use engine::{WhisperProvider, WhisperStt};
pub use model::{DownloadError, HttpFetcher, ModelState, ModelStatus, ModelStore, BASE_MODEL};
