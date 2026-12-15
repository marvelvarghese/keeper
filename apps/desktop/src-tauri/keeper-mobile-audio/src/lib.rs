//! The phones' native microphone (keeper-meetings KG-13, design §8).
//!
//! Only native code may record with the screen locked: on iOS an
//! `AVAudioEngine` input tap under the `audio` background mode
//! (`ios/Sources/KeeperMobileAudio/KeeperMobileAudioPlugin.swift`), on
//! Android an `AudioRecord` in a microphone foreground service with its
//! notification (`android/src/main/java/ai/sourceplane/keeper/audio/`).
//! Either records mono PCM16LE at its own rate and sends it, in blocks of
//! about 100–250 ms, through a Tauri channel created here in Rust, so the
//! blocks reach Rust without passing through the page (which iOS may
//! suspend when the screen locks).
//!
//! | native command | payload | answer |
//! |---|---|---|
//! | `start` | `{channel, sampleRate}` (the rate asked for; Android honours it, iOS records at the hardware rate) | `{sampleRate}`; rejects (`microphone …`) without permission or a microphone |
//! | `stop` | — | — |
//!
//! | channel message | meaning |
//! |---|---|
//! | `{kind: "pcm", data, rate}` | a block: base64 PCM16LE, mono, at `rate` Hz |
//! | `{kind: "interrupted"}` / `{kind: "resumed"}` | a phone call or Siri took the microphone, and gave it back |
//! | `{kind: "error", message}` | the recorder failed and stopped |
//!
//! [`decode_event`] is the one parser for those messages, plain Rust so it is
//! tested on every platform. On desktops the plugin does nothing (the desktop
//! app records through keeper-audio's own sources).

use base64::Engine;
use serde::Deserialize;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;

#[cfg(mobile)]
mod mobile;
#[cfg(mobile)]
pub use mobile::{MobileAudio, MobileAudioExt};

/// The plugin's name (what follows `tauri-plugin-` in the crate's `links`).
pub const PLUGIN_NAME: &str = "keeper-mobile-audio";

/// The rate the app asks for: what everything after the sources runs at.
pub const WANTED_SAMPLE_RATE: u32 = 16_000;

/// One message from the native recorder.
#[derive(Debug, Clone, PartialEq)]
pub enum RecorderEvent {
    /// Mono PCM16LE at `sample_rate`.
    Pcm { pcm: Vec<u8>, sample_rate: u32 },
    Interrupted,
    Resumed,
    Error(String),
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Wire {
    Pcm { data: String, rate: u32 },
    Interrupted,
    Resumed,
    Error { message: String },
}

/// A channel message as a [`RecorderEvent`]; a message that is not one
/// becomes an `Error` saying so (it is logged, never fatal).
pub fn decode_event(json: &str) -> RecorderEvent {
    match serde_json::from_str::<Wire>(json) {
        Ok(Wire::Pcm { data, rate }) => match base64::engine::general_purpose::STANDARD.decode(data.as_bytes()) {
            Ok(pcm) => RecorderEvent::Pcm { pcm, sample_rate: rate },
            Err(e) => RecorderEvent::Error(format!("a PCM block that is not base64: {e}")),
        },
        Ok(Wire::Interrupted) => RecorderEvent::Interrupted,
        Ok(Wire::Resumed) => RecorderEvent::Resumed,
        Ok(Wire::Error { message }) => RecorderEvent::Error(message),
        Err(e) => RecorderEvent::Error(format!("an unexpected message from the recorder: {e}")),
    }
}

/// The plugin. On iOS and Android it registers the native recorder and
/// manages a [`MobileAudio`]; elsewhere it is empty.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .setup(|_app, _api| {
            #[cfg(mobile)]
            {
                use tauri::Manager;
                let audio = mobile::init(_app, _api)?;
                _app.manage(audio);
            }
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pcm_blocks_decode_to_their_bytes_and_rate() {
        let event = decode_event(r#"{"kind":"pcm","data":"AAD/fwCA","rate":48000}"#);
        assert_eq!(event, RecorderEvent::Pcm { pcm: vec![0x00, 0x00, 0xff, 0x7f, 0x00, 0x80], sample_rate: 48_000 });
    }

    #[test]
    fn the_other_messages_decode() {
        assert_eq!(decode_event(r#"{"kind":"interrupted"}"#), RecorderEvent::Interrupted);
        assert_eq!(decode_event(r#"{"kind":"resumed"}"#), RecorderEvent::Resumed);
        assert_eq!(
            decode_event(r#"{"kind":"error","message":"read failed: -3"}"#),
            RecorderEvent::Error("read failed: -3".into())
        );
    }

    #[test]
    fn garbage_is_an_error_not_a_panic() {
        assert!(matches!(decode_event("not json"), RecorderEvent::Error(_)));
        assert!(matches!(decode_event(r#"{"kind":"pcm","data":"%%%","rate":16000}"#), RecorderEvent::Error(_)));
        assert!(matches!(decode_event(r#"{"kind":"elsewhere"}"#), RecorderEvent::Error(_)));
        assert!(matches!(decode_event(r#"{"kind":"pcm","rate":16000}"#), RecorderEvent::Error(_)));
    }
}
