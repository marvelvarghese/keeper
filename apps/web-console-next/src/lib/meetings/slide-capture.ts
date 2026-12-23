/**
 * The slides of a shared tab or window (KY-1), in the browser: the share's
 * video track, looked at every 5 seconds and otherwise dropped. No video is
 * recorded.
 *
 *   track ─▶ MediaStreamTrackProcessor ─▶ the latest frame ─┐ every 5 s
 *            (or a <video>, where there is none)            ├─▶ 96 × 54 grey ─▶ SlideWatcher
 *   AudioWorklet ─ a tick every second ─────────────────────┘        └─ to keep ─▶ WebP ─▶ onSlide
 *
 * The clock is an AudioWorklet's: a recording tab is in the background, where
 * a timer slows down to once a minute. This file touches the DOM and is not
 * unit-tested; its rules are in slides.ts, which is.
 */

import { SNAPSHOT_MAX_BYTES, SNAPSHOT_MAX_SIDE } from "@saas/contracts/meetings";
import type { Slide } from "./slide-queue";
import { fitWithin, hashOf, maySample, SAMPLE_EVERY_MS, SlideWatcher, surfaceOf, THUMB_HEIGHT, THUMB_WIDTH, toGrey } from "./slides";

/** What is asked of the share when slides are kept; without them its picture is not looked at. */
export const SLIDE_VIDEO = { frameRate: { max: 1 }, width: { max: SNAPSHOT_MAX_SIDE }, height: { max: SNAPSHOT_MAX_SIDE }, cursor: "never" } as MediaTrackConstraints;

/** Tried in turn, until the picture is small enough. */
const QUALITIES = [0.8, 0.6, 0.4];
const AIM_BYTES = 300 * 1024;

const TICK_NAME = "keeper-tick";
const TICK_SOURCE = `
class KeeperTick extends AudioWorkletProcessor {
  constructor() { super(); this.next = 0; this.port.onmessage = () => { this.over = true; }; }
  process() {
    if (this.over) return false;
    if (currentTime >= this.next) { this.next = currentTime + 1; this.port.postMessage(0); }
    return true;
  }
}
registerProcessor(${JSON.stringify(TICK_NAME)}, KeeperTick);
`;

/** Call `fn` about once a second, also in the background. Answers how to stop it. */
async function everySecond(ctx: AudioContext, fn: () => void): Promise<() => void> {
  const url = URL.createObjectURL(new Blob([TICK_SOURCE], { type: "text/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(ctx, TICK_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = fn;
    // It is silent; the path keeps it running.
    node.connect(ctx.destination);
    return () => {
      node.port.onmessage = null;
      node.port.postMessage("over");
      node.disconnect();
    };
  } catch {
    const timer = window.setInterval(fn, 1000);
    return () => window.clearInterval(timer);
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface FrameSource {
  /** The picture on screen now, if there is one yet, and since when at the latest. */
  latest(): { image: CanvasImageSource; width: number; height: number; since: number } | null;
  close(): void;
}

type Processor = new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> };

/** The track's frames as they come: a still tab sends none, so the last one is held. */
function framesOf(track: MediaStreamTrack): FrameSource {
  const TrackProcessor = (window as { MediaStreamTrackProcessor?: Processor }).MediaStreamTrackProcessor;
  if (TrackProcessor) {
    const reader = new TrackProcessor({ track }).readable.getReader();
    let held: VideoFrame | null = null;
    let since = 0;
    let open = true;
    void (async () => {
      while (open) {
        const { done, value } = await reader.read();
        if (done) break;
        held?.close();
        held = value;
        since = Date.now();
        if (!open) held.close();
      }
    })().catch(() => undefined);
    return {
      latest: () => (held ? { image: held, width: held.displayWidth, height: held.displayHeight, since } : null),
      close() {
        open = false;
        held?.close();
        held = null;
        void reader.cancel().catch(() => undefined);
      },
    };
  }
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = new MediaStream([track]);
  void video.play().catch(() => undefined);
  return {
    latest: () => (video.readyState >= 2 && video.videoWidth > 0 ? { image: video, width: video.videoWidth, height: video.videoHeight, since: Date.now() } : null),
    close() {
      video.pause();
      video.srcObject = null;
    },
  };
}

function toWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob?.type === "image/webp" ? blob : null), "image/webp", quality));
}

export interface SlideCapture {
  /** From here on, moments count from this one of the page's clock, plus `offsetMs`. */
  start(startedAt: number, offsetMs: number): void;
  /** Let go of the share's picture; its sound goes on. Safe to call twice. */
  stop(): void;
}

export function createSlideCapture(
  track: MediaStreamTrack,
  ctx: AudioContext,
  on: {
    slide: (slide: Slide) => void;
    /** Nothing more is taken: what is shared may not be looked at, or is not shared any more. */
    over: (why: "screen" | "unknown" | "ended" | "unreadable") => void;
  },
): SlideCapture {
  let stopped = false;
  let frames: FrameSource | null = null;
  let stopTick: (() => void) | null = null;
  const watcher = new SlideWatcher();
  const small = document.createElement("canvas");
  small.width = THUMB_WIDTH;
  small.height = THUMB_HEIGHT;
  const smallContext = small.getContext("2d", { willReadFrequently: true });
  const large = document.createElement("canvas");

  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopTick?.();
    frames?.close();
    track.stop();
    small.width = large.width = 0;
  };
  /** Asked before every look: a browser may let another surface be shared in this one's place. */
  const allowed = () => {
    const surface = surfaceOf(track.getSettings());
    if (maySample(surface)) return true;
    stop();
    on.over(surface === "monitor" ? "screen" : "unknown");
    return false;
  };
  const ended = () => {
    if (stopped) return;
    stop();
    on.over("ended");
  };
  track.addEventListener("ended", ended);

  // Of a still tab the last frame came when it last changed: nearer the moment than the look that finds it.
  let looked = 0;
  const look = async (from: number, offsetMs: number) => {
    const frame = frames?.latest();
    if (!frame || !smallContext) return;
    smallContext.imageSmoothingQuality = "high";
    smallContext.drawImage(frame.image, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    const grey = toGrey(smallContext.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data);
    const shownAt = watcher.sample(grey, Math.max(frame.since, looked, from) - from + offsetMs);
    looked = Date.now();
    if (shownAt === null) return;
    const size = fitWithin(frame.width, frame.height, SNAPSHOT_MAX_SIDE);
    large.width = size.width;
    large.height = size.height;
    large.getContext("2d")?.drawImage(frame.image, 0, 0, size.width, size.height);
    let picture: Blob | null = null;
    for (const quality of QUALITIES) {
      picture = await toWebp(large, quality);
      if (!picture || picture.size <= AIM_BYTES) break;
    }
    if (!stopped && picture && picture.size <= SNAPSHOT_MAX_BYTES) on.slide({ picture, atMs: Math.max(0, Math.round(shownAt)), hash: hashOf(grey) });
  };

  return {
    start(startedAt, offsetMs) {
      if (stopped) return;
      // Sharing may have been stopped before anyone listened for it.
      if (track.readyState === "ended") return ended();
      if (!allowed()) return;
      try {
        frames = framesOf(track);
      } catch {
        stop();
        return on.over("unreadable");
      }
      let next = startedAt;
      let looking = false;
      const tick = () => {
        const now = Date.now();
        if (stopped || looking || now < next || !allowed()) return;
        next = now + SAMPLE_EVERY_MS - 200;
        looking = true;
        void look(startedAt, offsetMs)
          .catch(() => undefined)
          .finally(() => (looking = false));
      };
      void everySecond(ctx, tick).then((end) => {
        if (stopped) end();
        else stopTick = end;
      });
    },
    stop,
  };
}
