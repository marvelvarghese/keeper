//! System audio on Windows: WASAPI loopback on the default output device.
//!
//! cpal's WASAPI host opens an input stream on an *output* (render) device in
//! loopback mode (`AUDCLNT_STREAMFLAGS_LOOPBACK`), so the call's audio is
//! whatever the default speakers or headset play, in the device's mix format.
//! No permission is involved. A call app that plays to another device than
//! the default is not heard (README, "Recording a call").

use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait};

use super::cpal_input::open_input;
use super::{Source, SystemAudioUnavailable, UnavailableReason};
use crate::mix::SourceBuffer;

pub fn open_system(buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| SystemAudioUnavailable::new(UnavailableReason::NoDevice, "no output device"))?;
    let config = device.default_output_config().map_err(|e| {
        SystemAudioUnavailable::new(UnavailableReason::Failed, format!("output device: {e}"))
    })?;
    open_input(device, config, buffer, "loopback")
        .map_err(|e| SystemAudioUnavailable::new(UnavailableReason::Failed, format!("WASAPI loopback: {e}")))
}
