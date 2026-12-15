/**
 * The live transcript's audio (KG-7): the mixed stream, as the live session
 * wants it — signed 16-bit little-endian PCM, one channel, 16 kHz, in 250 ms
 * frames (`@saas/contracts/meetings-live`).
 *
 * The browser runs this in an AudioWorklet (capture.ts loads
 * `PCM_WORKLET_SOURCE` from a Blob URL), on the audio thread, block by block
 * (128 samples at the context's rate). The worklet cannot import modules, so
 * its source is a string that mirrors `PcmFramer` line for line; the tests
 * run both on the same input and compare the frames, so the two cannot drift
 * apart unnoticed.
 *
 * Resampling is linear interpolation: the mix runs at 16 kHz where the
 * browser allows it (capture.ts), so it is a no-op there; Firefox's 44.1 or
 * 48 kHz context is brought down to 16 kHz without a low-pass filter, which
 * aliases a little above 8 kHz — speech is fine.
 *
 * Pure TypeScript, no DOM: tested in tests/web-console-next.
 */

import { MEETING_LIVE_SAMPLE_RATE } from "@saas/contracts/meetings-live";

/** The length of one frame sent to the live session. */
export const PCM_FRAME_MS = 250;

/** The name the worklet registers its processor under. */
export const PCM_WORKLET_NAME = "keeper-pcm-tap";

/** One float sample (−1…1) as a signed 16-bit integer, clamped. */
export function floatToInt16(x: number): number {
  const s = x > 1 ? 1 : x < -1 ? -1 : Number.isNaN(x) ? 0 : x;
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
}

/** A frame's samples as little-endian bytes, whatever the platform's order. */
export function int16ToLeBytes(samples: Int16Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true);
  return buffer;
}

/** Little-endian bytes back to samples (the tests read frames with it). */
export function leBytesToInt16(bytes: ArrayBuffer): Int16Array {
  const view = new DataView(bytes);
  const out = new Int16Array(bytes.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

/** Samples in a frame of `frameMs` at `rate`. */
export function frameSamples(rate = MEETING_LIVE_SAMPLE_RATE, frameMs = PCM_FRAME_MS): number {
  return Math.round((rate * frameMs) / 1000);
}

export interface PcmFramerOptions {
  /** The rate of the samples pushed in (the AudioContext's). */
  inputRate: number;
  /** The rate of the frames out; 16 kHz. */
  outputRate?: number;
  frameMs?: number;
}

/**
 * Float32 blocks in, Int16 frames out: resampled to `outputRate` by linear
 * interpolation (the position carries across blocks, so block edges add no
 * clicks) and cut into frames of `frameMs`.
 */
export class PcmFramer {
  readonly inputRate: number;
  readonly outputRate: number;
  readonly frameLength: number;
  /** Input samples per output sample. */
  private readonly step: number;
  /** Where the next output sample is, in the current block's samples; −1 is `last`. */
  private t = 0;
  /** The previous block's last sample. */
  private last = 0;
  private frame: Int16Array;
  private filled = 0;

  constructor(options: PcmFramerOptions) {
    this.inputRate = options.inputRate;
    this.outputRate = options.outputRate ?? MEETING_LIVE_SAMPLE_RATE;
    this.step = this.inputRate / this.outputRate;
    this.frameLength = frameSamples(this.outputRate, options.frameMs ?? PCM_FRAME_MS);
    this.frame = new Int16Array(this.frameLength);
  }

  /** Push one block; returns the frames it completed (often none). */
  push(input: Float32Array): Int16Array[] {
    const out: Int16Array[] = [];
    const n = input.length;
    if (n === 0) return out;
    let t = this.t;
    while (t <= n - 1) {
      const i = Math.floor(t);
      const frac = t - i;
      const a = i < 0 ? this.last : input[i]!;
      const b = frac > 0 ? input[i + 1]! : a;
      this.frame[this.filled++] = floatToInt16(a + (b - a) * frac);
      if (this.filled === this.frameLength) {
        out.push(this.frame);
        this.frame = new Int16Array(this.frameLength);
        this.filled = 0;
      }
      t += this.step;
    }
    this.t = t - n;
    this.last = input[n - 1]!;
    return out;
  }

  /** The samples of the frame not yet complete, if any (at Stop). */
  flush(): Int16Array | null {
    if (this.filled === 0) return null;
    const rest = this.frame.slice(0, this.filled);
    this.frame = new Int16Array(this.frameLength);
    this.filled = 0;
    return rest;
  }
}

/**
 * The AudioWorklet module: `PcmFramer`, `floatToInt16` and `int16ToLeBytes`
 * again, in plain JavaScript, around an AudioWorkletProcessor that reads the
 * first channel of its input and posts each frame's bytes (transferred) to
 * the main thread. A `{ type: "flush" }` message posts the partial frame.
 * `sampleRate` is the worklet scope's global: the context's rate.
 */
export const PCM_WORKLET_SOURCE = `
function floatToInt16(x) {
  var s = x > 1 ? 1 : x < -1 ? -1 : x !== x ? 0 : x;
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
}
function int16ToLeBytes(samples) {
  var buffer = new ArrayBuffer(samples.length * 2);
  var view = new DataView(buffer);
  for (var i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i], true);
  return buffer;
}
class KeeperPcmTap extends AudioWorkletProcessor {
  constructor(options) {
    super();
    var o = (options && options.processorOptions) || {};
    this.outputRate = o.outputRate || ${MEETING_LIVE_SAMPLE_RATE};
    this.step = sampleRate / this.outputRate;
    this.frameLength = Math.round((this.outputRate * (o.frameMs || ${PCM_FRAME_MS})) / 1000);
    this.frame = new Int16Array(this.frameLength);
    this.filled = 0;
    this.t = 0;
    this.last = 0;
    var self = this;
    this.port.onmessage = function (e) {
      if (e.data && e.data.type === "flush" && self.filled > 0) {
        var rest = self.frame.slice(0, self.filled);
        self.frame = new Int16Array(self.frameLength);
        self.filled = 0;
        var bytes = int16ToLeBytes(rest);
        self.port.postMessage(bytes, [bytes]);
      }
    };
  }
  process(inputs) {
    var input = inputs[0] && inputs[0][0];
    if (!input || input.length === 0) return true;
    var n = input.length;
    var t = this.t;
    while (t <= n - 1) {
      var i = Math.floor(t);
      var frac = t - i;
      var a = i < 0 ? this.last : input[i];
      var b = frac > 0 ? input[i + 1] : a;
      this.frame[this.filled++] = floatToInt16(a + (b - a) * frac);
      if (this.filled === this.frameLength) {
        var bytes = int16ToLeBytes(this.frame);
        this.port.postMessage(bytes, [bytes]);
        this.frame = new Int16Array(this.frameLength);
        this.filled = 0;
      }
      t += this.step;
    }
    this.t = t - n;
    this.last = input[n - 1];
    return true;
  }
}
registerProcessor(${JSON.stringify(PCM_WORKLET_NAME)}, KeeperPcmTap);
`;
