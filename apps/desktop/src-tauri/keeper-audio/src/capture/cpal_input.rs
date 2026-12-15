//! An input stream through cpal, as a [`Source`]: the microphone on every
//! desktop platform, WASAPI loopback on Windows (an input stream built on an
//! output device), a monitor source on Linux.
//!
//! A cpal `Stream` is not `Send` on every platform, so each lives on a thread
//! of its own that builds it, plays it, and drops it when the source closes.
//! The data callback runs on the device's audio thread: it converts to f32,
//! down-mixes, resamples to 16 kHz and pushes into the source's buffer.

use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use super::Source;
use crate::mix::SourceBuffer;
use crate::resample::{downmix_into, Resampler};
use crate::SAMPLE_RATE;

/// How long opening a device may take. Long: on macOS the first open waits
/// on the microphone permission prompt.
const OPEN_TIMEOUT: Duration = Duration::from_secs(120);

/// The default microphone.
pub fn open_default_mic(buffer: Arc<SourceBuffer>) -> Result<Source, String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or_else(|| "no microphone".to_string())?;
    let config = device.default_input_config().map_err(|e| format!("microphone: {e}"))?;
    open_input(device, config, buffer, "mic")
}

/// Build, play and keep an input stream on `device` with `config`.
pub fn open_input(
    device: cpal::Device,
    config: cpal::SupportedStreamConfig,
    buffer: Arc<SourceBuffer>,
    label: &'static str,
) -> Result<Source, String> {
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let thread = std::thread::Builder::new()
        .name(format!("keeper-audio-{label}"))
        .spawn(move || {
            let stream = match build(&device, &config, buffer) {
                Ok(stream) => stream,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            if let Err(e) = stream.play() {
                let _ = ready_tx.send(Err(format!("{label}: {e}")));
                return;
            }
            let _ = ready_tx.send(Ok(()));
            // Until the source closes (or its sender is dropped).
            let _ = stop_rx.recv();
            drop(stream);
        })
        .map_err(|e| format!("{label} thread: {e}"))?;

    match ready_rx.recv_timeout(OPEN_TIMEOUT) {
        Ok(Ok(())) => Ok(Source::new(move || {
            let _ = stop_tx.send(());
            let _ = thread.join();
        })),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        // The thread ends by itself once stop_tx is dropped here.
        Err(_) => Err(format!("{label}: the device did not open")),
    }
}

fn build(
    device: &cpal::Device,
    supported: &cpal::SupportedStreamConfig,
    buffer: Arc<SourceBuffer>,
) -> Result<cpal::Stream, String> {
    let config: cpal::StreamConfig = supported.config();
    match supported.sample_format() {
        cpal::SampleFormat::F32 => build_typed::<f32>(device, &config, buffer),
        cpal::SampleFormat::I16 => build_typed::<i16>(device, &config, buffer),
        cpal::SampleFormat::U16 => build_typed::<u16>(device, &config, buffer),
        cpal::SampleFormat::I32 => build_typed::<i32>(device, &config, buffer),
        cpal::SampleFormat::F64 => build_typed::<f64>(device, &config, buffer),
        cpal::SampleFormat::I8 => build_typed::<i8>(device, &config, buffer),
        cpal::SampleFormat::U8 => build_typed::<u8>(device, &config, buffer),
        other => Err(format!("sample format {other:?} is not supported")),
    }
}

fn build_typed<T>(device: &cpal::Device, config: &cpal::StreamConfig, buffer: Arc<SourceBuffer>) -> Result<cpal::Stream, String>
where
    T: cpal::SizedSample,
    f32: cpal::FromSample<T>,
{
    let channels = usize::from(config.channels.max(1));
    let mut resampler = Resampler::new(config.sample_rate.0, SAMPLE_RATE);
    let mut floats: Vec<f32> = Vec::new();
    let mut mono: Vec<f32> = Vec::new();
    let mut out: Vec<f32> = Vec::new();
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                floats.clear();
                floats.extend(data.iter().map(|&s| <f32 as cpal::FromSample<T>>::from_sample_(s)));
                mono.clear();
                downmix_into(&floats, channels, &mut mono);
                out.clear();
                resampler.process(&mono, &mut out);
                buffer.push(&out);
            },
            |err| eprintln!("keeper-audio: input stream error: {err}"),
            None,
        )
        .map_err(|e| e.to_string())
}
