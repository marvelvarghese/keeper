//! System audio on macOS 13+: ScreenCaptureKit, audio only.
//!
//! A content filter on the main display with no windows excluded, a stream
//! configured for audio (16 kHz, one channel, this process's own audio
//! excluded) and a 2×2 video size that nobody reads; only an audio output
//! handler is added. ScreenCaptureKit needs the Screen Recording permission
//! (risk KG-K): the app explains why before macOS asks, and the page asks for
//! it by starting a capture with system audio (`CGRequestScreenCaptureAccess`
//! below). Refused, the recording goes on with the microphone alone.
//!
//! macOS applies a newly granted Screen Recording permission to an app only
//! after it is restarted; until then `SCShareableContent::get` fails and the
//! report says `permission-denied`.

use std::sync::{Arc, Mutex};

use screencapturekit::prelude::*;

use super::{ScreenPermission, Source, SystemAudioUnavailable, UnavailableReason};
use crate::mix::SourceBuffer;
use crate::resample::{downmix_into, downmix_planar_into, Resampler};
use crate::SAMPLE_RATE;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    /// macOS 10.15+: whether this app may capture the screen (and its audio). Never prompts.
    fn CGPreflightScreenCaptureAccess() -> bool;
    /// macOS 10.15+: ask for it; prompts the first time only.
    fn CGRequestScreenCaptureAccess() -> bool;
}

pub fn screen_permission() -> ScreenPermission {
    // SAFETY: a CoreGraphics call with no arguments and no preconditions.
    if unsafe { CGPreflightScreenCaptureAccess() } {
        ScreenPermission::Granted
    } else {
        ScreenPermission::NotGranted
    }
}

/// The rate and channels asked of ScreenCaptureKit.
const SCK_RATE: i32 = SAMPLE_RATE as i32;
const SCK_CHANNELS: i32 = 1;

/// Turns ScreenCaptureKit's audio buffers into 16 kHz mono in the source's buffer.
struct AudioHandler {
    buffer: Arc<SourceBuffer>,
    state: Mutex<HandlerState>,
}

struct HandlerState {
    resampler: Resampler,
    mono: Vec<f32>,
    out: Vec<f32>,
}

fn f32s(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|b| f32::from_ne_bytes([b[0], b[1], b[2], b[3]])).collect()
}

impl SCStreamOutputTrait for AudioHandler {
    fn did_output_sample_buffer(&self, sample: CMSampleBuffer, of_type: SCStreamOutputType) {
        if !matches!(of_type, SCStreamOutputType::Audio) {
            return;
        }
        let Ok(list) = sample.audio_buffer_list() else { return };
        let Ok(mut state) = self.state.lock() else { return };
        let state = &mut *state;
        state.mono.clear();
        // ScreenCaptureKit delivers 32-bit float. One buffer per channel
        // (planar), or one interleaved buffer: either way, mono.
        let planes: Vec<(Vec<f32>, usize)> =
            list.iter().map(|b| (f32s(b.data()), (b.number_channels as usize).max(1))).collect();
        match planes.as_slice() {
            [] => return,
            [(samples, channels)] => downmix_into(samples, *channels, &mut state.mono),
            many => {
                let slices: Vec<&[f32]> = many.iter().map(|(s, _)| s.as_slice()).collect();
                downmix_planar_into(&slices, &mut state.mono);
            }
        }
        state.out.clear();
        let HandlerState { resampler, mono, out } = state;
        resampler.process(mono, out);
        self.buffer.push(out);
    }
}

pub fn open_system(buffer: Arc<SourceBuffer>) -> Result<Source, SystemAudioUnavailable> {
    // SAFETY: as above. The request shows the system prompt the first time.
    let allowed = unsafe { CGPreflightScreenCaptureAccess() } || unsafe { CGRequestScreenCaptureAccess() };
    if !allowed {
        return Err(SystemAudioUnavailable::new(
            UnavailableReason::PermissionDenied,
            "Screen Recording permission is not granted",
        ));
    }
    let content = SCShareableContent::get().map_err(|e| {
        SystemAudioUnavailable::new(UnavailableReason::PermissionDenied, format!("ScreenCaptureKit: {e:?}"))
    })?;
    let display = content
        .displays()
        .into_iter()
        .next()
        .ok_or_else(|| SystemAudioUnavailable::new(UnavailableReason::NoDevice, "no display to capture"))?;
    let failed = |what: &str, e: &dyn std::fmt::Debug| {
        SystemAudioUnavailable::new(UnavailableReason::Failed, format!("ScreenCaptureKit {what}: {e:?}"))
    };
    let filter = SCContentFilter::create()
        .with_display(&display)
        .with_excluding_windows(&[])
        .build()
        .map_err(|e| failed("filter", &e))?;
    let config = SCStreamConfiguration::new()
        .with_width(2)
        .with_height(2)
        .with_captures_audio(true)
        .with_sample_rate(SCK_RATE)
        .with_channel_count(SCK_CHANNELS)
        .with_excludes_current_process_audio(true);
    let mut stream = SCStream::new(&filter, &config).map_err(|e| failed("stream", &e))?;
    let handler = AudioHandler {
        buffer,
        state: Mutex::new(HandlerState {
            // The stream was asked for 16 kHz; if it sends 16 kHz this is a copy.
            resampler: Resampler::new(SCK_RATE as u32, SAMPLE_RATE),
            mono: Vec::new(),
            out: Vec::new(),
        }),
    };
    stream
        .add_output_handler(handler, SCStreamOutputType::Audio)
        .map_err(|e| failed("audio output", &e))?;
    stream.start_capture().map_err(|e| {
        // Starting is where a refused permission shows on some versions.
        SystemAudioUnavailable::new(UnavailableReason::PermissionDenied, format!("ScreenCaptureKit start: {e:?}"))
    })?;
    Ok(Source::new(move || {
        let _ = stream.stop_capture();
        drop(stream);
    }))
}
