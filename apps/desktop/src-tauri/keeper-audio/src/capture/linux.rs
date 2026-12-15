//! System audio on Linux, best effort (design §8).
//!
//! cpal talks to ALSA. On a desktop running PipeWire or PulseAudio, the ALSA
//! plugin can list the sound server's sources, and a sink's *monitor* source
//! carries what it plays. When cpal lists an input whose name says
//! "monitor", that is recorded; otherwise system audio is unavailable and the
//! recording is the microphone alone, with a reason the app shows. A native
//! PipeWire capture is left for later.

use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait};

use super::cpal_input::open_input;
use super::{Source, SystemAudioUnavailable, UnavailableReason};
use crate::mix::SourceBuffer;

/// Whether an input device's name looks like a monitor of an output.
pub fn is_monitor_name(name: &str) -> bool {
    name.to_ascii_lowercase().contains("monitor")
}

pub fn open_system(buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable> {
    let host = cpal::default_host();
    let devices = host.input_devices().map_err(|e| {
        SystemAudioUnavailable::new(UnavailableReason::Unsupported, format!("listing inputs: {e}"))
    })?;
    let monitor = devices
        .filter(|d| d.name().map(|n| is_monitor_name(&n)).unwrap_or(false))
        .find_map(|d| d.default_input_config().ok().map(|c| (d, c)));
    let Some((device, config)) = monitor else {
        return Err(SystemAudioUnavailable::new(
            UnavailableReason::Unsupported,
            "no monitor source (PipeWire/PulseAudio) is visible to ALSA",
        ));
    };
    open_input(device, config, buffer, "monitor")
        .map_err(|e| SystemAudioUnavailable::new(UnavailableReason::Failed, format!("monitor source: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monitor_names() {
        assert!(is_monitor_name("Monitor of Built-in Audio Analog Stereo"));
        assert!(is_monitor_name("alsa_output.pci-0000_00_1f.3.analog-stereo.monitor"));
        assert!(!is_monitor_name("default"));
        assert!(!is_monitor_name("pulse"));
    }
}
