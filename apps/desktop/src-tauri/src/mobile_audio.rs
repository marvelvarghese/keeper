//! The phones' microphone (keeper-meetings KG-13): the `keeper-mobile-audio`
//! plugin's native recorder as keeper-audio's push source, so a phone's
//! recording is the desktop's from the mixer on (30-second Opus chunks, the
//! outbox, the `audio://chunk` and `audio://pcm` events, the upload).
//!
//! The blocks arrive on a channel created in Rust: they never pass through
//! the page, which iOS may suspend once the screen locks; the recorder, the
//! mixer and the encoder are native threads that iOS (the `audio` background
//! mode) and Android (the microphone foreground service and its wake lock)
//! keep running.

use std::sync::Arc;

use keeper_audio::capture::push::{NativeMic, PushInput, PushOpener};
use keeper_audio::capture::{Capture, MixedCapture};
use tauri::AppHandle;
use tauri_plugin_keeper_mobile_audio::{MobileAudioExt, RecorderEvent};

use crate::audio::CaptureFactory;

/// The plugin's recorder, as the push source drives it.
struct PluginMic {
    app: AppHandle,
    input: Arc<PushInput>,
}

impl NativeMic for PluginMic {
    fn start(&self) -> Result<(), String> {
        let input = self.input.clone();
        let rate = self.app.mobile_audio().start(move |event| match event {
            RecorderEvent::Pcm { pcm, sample_rate } => {
                input.push_pcm16le(&pcm, sample_rate);
            }
            // The mixer fills the gap with silence, so the chunks stay on
            // the meeting's clock across a phone call.
            RecorderEvent::Interrupted => eprintln!("memorize: the microphone was interrupted"),
            RecorderEvent::Resumed => eprintln!("memorize: the microphone is back"),
            RecorderEvent::Error(message) => eprintln!("memorize: the microphone: {message}"),
        })?;
        eprintln!("memorize: recording the microphone at {rate} Hz");
        Ok(())
    }

    fn stop(&self) {
        if let Err(err) = self.app.mobile_audio().stop() {
            eprintln!("memorize: stopping the microphone: {err}");
        }
    }
}

/// Every recording's capture: the native microphone, mixed alone.
pub fn capture_factory(app: AppHandle) -> CaptureFactory {
    let input = PushInput::new();
    Arc::new(move || {
        let native = Arc::new(PluginMic { app: app.clone(), input: input.clone() });
        Box::new(MixedCapture::with_opener(Box::new(PushOpener::new(input.clone(), native)))) as Box<dyn Capture>
    })
}
