// PCM for the live session (KG-6): the browser sends signed 16-bit
// little-endian mono samples at 16 kHz. The `whisper-window` provider cuts
// them into windows of a few seconds — at a quiet point when there is one —
// and sends each window to Whisper as a WAV file.

import { MEETING_LIVE_SAMPLE_RATE } from "@saas/contracts/meetings-live";

export const SAMPLES_PER_MS = MEETING_LIVE_SAMPLE_RATE / 1000;

/** A window is at least this long, unless it is the last one of a session… */
export const WINDOW_MIN_MS = 4_000;
/** …and never longer than this. */
export const WINDOW_MAX_MS = 6_000;
/** Quiet points are looked for in frames of this length. */
export const QUIET_FRAME_MS = 100;
/**
 * A frame whose RMS (samples scaled to −1…1) is under this is quiet: about
 * −40 dBFS, under speech and over a quiet room's hiss.
 */
export const QUIET_RMS = 0.01;

export const WAV_HEADER_BYTES = 44;

/** Whole milliseconds of `samples` at 16 kHz (rounded down). */
export function samplesToMs(samples: number): number {
  return Math.floor(samples / SAMPLES_PER_MS);
}

/** Samples in `ms` at 16 kHz. */
export function msToSamples(ms: number): number {
  return Math.round(ms * SAMPLES_PER_MS);
}

/** A frame's bytes as samples, read little-endian whatever the platform. */
export function pcmFromBytes(bytes: ArrayBuffer): Int16Array {
  const view = new DataView(bytes);
  const samples = new Int16Array(bytes.byteLength >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true);
  return samples;
}

/** Root mean square of `samples[from, to)`, scaled so full scale is 1. */
export function rms(samples: Int16Array, from = 0, to = samples.length): number {
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) {
    const s = samples[i]! / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / (to - from));
}

/** True when every frame of the samples is quiet: no speech to transcribe. */
export function isSilent(samples: Int16Array): boolean {
  const frame = msToSamples(QUIET_FRAME_MS);
  for (let from = 0; from < samples.length; from += frame) {
    if (rms(samples, from, Math.min(samples.length, from + frame)) >= QUIET_RMS) return false;
  }
  return true;
}

/**
 * A WAV file (RIFF, PCM format 1) of mono 16-bit samples: the 44-byte header
 * then the samples little-endian.
 */
export function encodeWav(samples: Int16Array, sampleRate = MEETING_LIVE_SAMPLE_RATE): ArrayBuffer {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true); // the file's size after this field
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // the fmt chunk's size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes a second
  view.setUint16(32, 2, true); // bytes a frame
  view.setUint16(34, 16, true); // bits a sample
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(WAV_HEADER_BYTES + i * 2, samples[i]!, true);
  return buffer;
}

/** A window cut from the stream, on the meeting's audio clock. */
export interface PcmWindow {
  startMs: number;
  endMs: number;
  samples: Int16Array;
  /** No frame of it is above QUIET_RMS: not worth a transcription. */
  silent: boolean;
}

/**
 * Buffers samples and cuts windows. A window ends at the end of the first
 * quiet frame after WINDOW_MIN_MS, or at WINDOW_MAX_MS when there is none.
 * The clock is kept in samples so it never drifts by rounding; it is the
 * position of the first buffered sample.
 */
export class PcmWindower {
  private buffer = new Int16Array(msToSamples(WINDOW_MAX_MS) * 2);
  private length = 0;

  constructor(private clockSamples = 0) {}

  /** Where the next window starts, in samples on the meeting's clock. */
  get startSamples(): number {
    return this.clockSamples;
  }

  /** Where the buffered audio ends, in samples on the meeting's clock. */
  get endSamples(): number {
    return this.clockSamples + this.length;
  }

  get bufferedSamples(): number {
    return this.length;
  }

  /** Move the clock forward over audio not heard (only with nothing buffered). */
  skipTo(samples: number): void {
    if (this.length > 0) throw new Error("cannot move the clock with audio buffered");
    this.clockSamples = Math.max(this.clockSamples, samples);
  }

  /** Add samples; answer the windows that are now complete. */
  push(samples: Int16Array): PcmWindow[] {
    if (this.length + samples.length > this.buffer.length) {
      const grown = new Int16Array(Math.max(this.buffer.length * 2, this.length + samples.length));
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
    this.buffer.set(samples, this.length);
    this.length += samples.length;

    const windows: PcmWindow[] = [];
    for (;;) {
      const cut = this.findCut();
      if (cut === null) break;
      windows.push(this.take(cut));
    }
    return windows;
  }

  /** Whatever is buffered, as a last window; null when nothing is. */
  flush(): PcmWindow | null {
    return this.length > 0 ? this.take(this.length) : null;
  }

  private findCut(): number | null {
    const min = msToSamples(WINDOW_MIN_MS);
    const max = msToSamples(WINDOW_MAX_MS);
    if (this.length < min) return null;
    const frame = msToSamples(QUIET_FRAME_MS);
    // The frames that end between the minimum and the maximum.
    for (let end = min; end <= Math.min(this.length, max); end += frame) {
      if (rms(this.buffer, end - frame, end) < QUIET_RMS) return end;
    }
    return this.length >= max ? max : null;
  }

  private take(count: number): PcmWindow {
    const samples = this.buffer.slice(0, count);
    this.buffer.copyWithin(0, count, this.length);
    this.length -= count;
    const startSamples = this.clockSamples;
    this.clockSamples += count;
    return {
      startMs: samplesToMs(startSamples),
      endMs: samplesToMs(this.clockSamples),
      samples,
      silent: isSilent(samples),
    };
  }
}
