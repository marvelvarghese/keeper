/**
 * Which source was loud, and when (KV-2), in the browser: the microphone and
 * the shared tab are measured before the mix, 100 ms at a time, by an
 * AudioWorklet (a timer would be slowed down in a background tab, which is
 * where a recording tab sits during a call).
 *
 *   mic ─▶ input 0 ┐
 *                  ├─ KeeperLevels ─ port: { mic, call, atMs } every 100 ms ─▶ ActivityTracker
 *   tab ─▶ input 1 ┘
 *
 * The tracker keeps the source of each frame on the page's clock, so a
 * recorder's chunk asks for its own stretch and a live frame for the last
 * 250 ms. The rules (thresholds, the call over its echo) are the server's:
 * `@saas/contracts/meetings-activity`; the desktop app has the same in Rust.
 *
 * Pure TypeScript but for the worklet's source, which the tests run as well.
 */

import { ACTIVITY_ECHO_MS, ACTIVITY_FRAME_MS, frameSource, type AudioActivity, type AudioSource } from "@saas/contracts/meetings-activity";

/** One 100 ms frame's levels: RMS of each source, and its end on the audio context's clock. */
export interface LevelFrame {
  mic: number;
  call: number;
  atMs: number;
}

/** On the page's clock. */
interface Heard {
  fromMs: number;
  toMs: number;
  source: AudioSource | null;
}

/** Frames kept: longer than a chunk runs, and than its recorder takes to stop. */
const KEPT_MS = 5 * 60_000;
/** Messages the clocks are compared over: two seconds. */
const SKEW_FRAMES = 20;
const ECHO_FRAMES = Math.round(ACTIVITY_ECHO_MS / ACTIVITY_FRAME_MS);

export class ActivityTracker {
  private frames: Heard[] = [];
  private recentCall: number[] = [];
  /** The page's clock less the context's, for the last messages. */
  private skews: number[] = [];

  /** `nowMs`: when the frame's message arrived, on the clock `between` is asked in. */
  push(frame: LevelFrame, nowMs: number): void {
    // The smallest of the last few: one late message moves nothing. Not the
    // smallest ever: the context's clock stops while the machine sleeps or the
    // audio is interrupted, and the page's does not.
    this.skews.push(nowMs - frame.atMs);
    if (this.skews.length > SKEW_FRAMES) this.skews.shift();
    const toMs = frame.atMs + Math.min(...this.skews);
    this.recentCall.push(frame.call);
    if (this.recentCall.length > ECHO_FRAMES) this.recentCall.shift();
    const source = frameSource(frame.mic, frame.call, Math.max(...this.recentCall));
    this.frames.push({ fromMs: toMs - ACTIVITY_FRAME_MS, toMs, source });
    while (this.frames.length > 0 && this.frames[0]!.toMs < toMs - KEPT_MS) this.frames.shift();
  }

  /** What was active in `[fromMs, toMs)` of the page's clock, relative to `fromMs`. */
  between(fromMs: number, toMs: number): AudioActivity[] {
    const out: AudioActivity[] = [];
    for (const frame of this.frames) {
      if (frame.source === null) continue;
      const from = Math.round(Math.max(frame.fromMs, fromMs) - fromMs);
      const to = Math.round(Math.min(frame.toMs, toMs) - fromMs);
      if (to <= from) continue;
      const last = out[out.length - 1];
      if (last && last.source === frame.source && from - last.toMs <= 1) last.toMs = to;
      else out.push({ fromMs: from, toMs: to, source: frame.source });
    }
    return out;
  }

  /** The source active for most of the last `ms`, or null when neither was. */
  lately(ms: number): AudioSource | null {
    const recent = this.frames.slice(-Math.max(1, Math.round(ms / ACTIVITY_FRAME_MS)));
    const mic = recent.filter((frame) => frame.source === "mic").length;
    const call = recent.filter((frame) => frame.source === "call").length;
    if (mic + call === 0) return null;
    return mic > call ? "mic" : "call";
  }
}

export const LEVELS_WORKLET_NAME = "keeper-levels";

/** Input 0 is the microphone, input 1 the tab; each posted level is an RMS over 100 ms. */
export const LEVELS_WORKLET_SOURCE = `
class KeeperLevels extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = Math.round((sampleRate * ${ACTIVITY_FRAME_MS}) / 1000);
    this.filled = 0;
    this.mic = 0;
    this.call = 0;
  }
  process(inputs) {
    var mic = inputs[0] && inputs[0][0];
    var call = inputs[1] && inputs[1][0];
    var n = (mic || call || { length: 128 }).length;
    for (var i = 0; i < n; i++) {
      if (mic) this.mic += mic[i] * mic[i];
      if (call) this.call += call[i] * call[i];
      this.filled += 1;
      if (this.filled === this.frame) {
        this.port.postMessage({
          mic: Math.sqrt(this.mic / this.frame),
          call: Math.sqrt(this.call / this.frame),
          atMs: ((currentFrame + i + 1) * 1000) / sampleRate
        });
        this.filled = 0;
        this.mic = 0;
        this.call = 0;
      }
    }
    return true;
  }
}
registerProcessor(${JSON.stringify(LEVELS_WORKLET_NAME)}, KeeperLevels);
`;
