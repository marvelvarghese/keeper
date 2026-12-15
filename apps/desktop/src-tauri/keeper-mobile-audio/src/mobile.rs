//! The native recorder, from Rust (iOS and Android only).

use std::sync::Arc;

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Manager, Runtime};

use crate::{decode_event, RecorderEvent, WANTED_SAMPLE_RATE};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "ai.sourceplane.keeper.audio";

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_keeper_mobile_audio);

pub(crate) fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<MobileAudio<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "MobileAudioPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_keeper_mobile_audio)?;
    Ok(MobileAudio(handle))
}

/// The native recorder.
pub struct MobileAudio<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartPayload {
    channel: Channel,
    sample_rate: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartAnswer {
    sample_rate: f64,
}

impl<R: Runtime> MobileAudio<R> {
    /// Ask for the microphone (the system's prompt, the first time), start
    /// recording, and call `on_event` with every block until [`Self::stop`].
    /// Blocks until the recorder runs or refuses; returns the rate it records
    /// at. Call it off the main thread.
    pub fn start<F>(&self, on_event: F) -> Result<u32, String>
    where
        F: Fn(RecorderEvent) + Send + Sync + 'static,
    {
        let on_event = Arc::new(on_event);
        let channel = Channel::new(move |body| {
            match body {
                InvokeResponseBody::Json(json) => on_event(decode_event(&json)),
                InvokeResponseBody::Raw(_) => on_event(RecorderEvent::Error("a raw message from the recorder".into())),
            }
            Ok(())
        });
        let answer: StartAnswer = self
            .0
            .run_mobile_plugin("start", StartPayload { channel, sample_rate: WANTED_SAMPLE_RATE })
            .map_err(|e| e.to_string())?;
        Ok(answer.sample_rate.round() as u32)
    }

    /// Stop recording (and, on Android, the foreground service and its notification).
    pub fn stop(&self) -> Result<(), String> {
        self.0.run_mobile_plugin::<()>("stop", ()).map_err(|e| e.to_string())
    }
}

/// `app.mobile_audio()`.
pub trait MobileAudioExt<R: Runtime> {
    fn mobile_audio(&self) -> &MobileAudio<R>;
}

impl<R: Runtime, T: Manager<R>> MobileAudioExt<R> for T {
    fn mobile_audio(&self) -> &MobileAudio<R> {
        self.state::<MobileAudio<R>>().inner()
    }
}
