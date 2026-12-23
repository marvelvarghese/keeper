/**
 * Audio capture for a meeting (KG-5), in the browser: the microphone and,
 * when asked, a shared tab's audio, mixed into one mono stream.
 *
 *   getUserMedia(mic) ──────────────┐
 *                                   ├─▶ AudioContext (16 kHz where the browser
 *   getDisplayMedia(tab, audio) ────┘    allows it) ─▶ mono destination ─▶ MediaRecorder
 *        (its video track is stopped at once, or, with slides kept (KY-1),
 *        looked at every 5 seconds: slide-capture.ts)
 *
 * The destination node sums its inputs, so the mix needs no worklet; it is
 * one channel (`channelCount = 1`, explicit down-mix). A browser that cannot
 * join a stream to a 16 kHz context (Firefox refuses mixed sample rates)
 * gets a context at its own rate; Opus encodes either.
 *
 * KG-7 taps the same sources with an AudioWorkletNode (`tapPcm`) that turns
 * them into 16 kHz PCM frames for the live transcript; the MediaRecorder
 * chunks go on beside it (they are the batch path and fill the live gaps).
 *
 *   sources ─▶ AudioWorkletNode (pcm.ts's worklet, from a Blob URL) ─▶ gain 0 ─▶ ctx.destination
 *                 └─ port: 250 ms Int16 LE frames ─▶ onFrame
 *
 * KV-2: with a tab shared, a second worklet (activity.ts) hears the mic and
 * the tab on two inputs, before the mix, and says which was loud.
 *
 * (The muted path to the destination keeps the node pulled in every browser.)
 *
 * This file touches the DOM and is not unit-tested; the rules it uses live
 * in meeting-flow.ts and pcm.ts, and the chunking and uploads in
 * chunk-recorder.ts and upload-queue.ts, which are.
 */

import type { AudioSource } from "@saas/contracts/meetings-activity";
import { ActivityTracker, LEVELS_WORKLET_NAME, LEVELS_WORKLET_SOURCE } from "./activity";
import type { RecorderLike } from "./chunk-recorder";
import { canShareTabAudio, pickRecordingType } from "./meeting-flow";
import { createSlideCapture, SLIDE_VIDEO, type SlideCapture } from "./slide-capture";
import { PCM_FRAME_MS, PCM_WORKLET_NAME, PCM_WORKLET_SOURCE } from "./pcm";

/** The rate the mix runs at where the browser allows it. */
export const MIX_SAMPLE_RATE = 16_000;

/** Opus at this rate keeps a 30-second chunk near 120 KB. */
export const AUDIO_BITS_PER_SECOND = 32_000;

export interface Capture {
  /** The mixed, mono stream to record. */
  stream: MediaStream;
  /** The format the recorders write. */
  contentType: string;
  /** True when a tab's audio is in the mix. */
  hasTabAudio: boolean;
  /** The input level, 0..1, read when asked (for the meter). */
  level(): number;
  /** Called when the shared tab stops sharing (the browser's own Stop sharing). */
  onTabEnded(fn: () => void): void;
  /**
   * Start a 16 kHz PCM tap on the mix (KG-7): `onFrame` gets each 250 ms
   * frame's PCM16LE bytes. Resolves to a function that stops it — its
   * promise settles once the last partial frame has been handed over — or
   * null when this browser has no AudioWorklet.
   */
  tapPcm(onFrame: (bytes: ArrayBuffer, source?: AudioSource | null) => void): Promise<(() => Promise<void>) | null>;
  /**
   * KV-2: which of the two sources was loud, on `Date.now()`'s clock; null
   * for the microphone alone, or without an AudioWorklet.
   */
  activity: ActivityTracker | null;
  /** KY-1: start looking for slides in what is shared; null when nothing is, or they were not asked for. */
  slides(on: Parameters<typeof createSlideCapture>[2]): SlideCapture | null;
  /** Stop every track and close the context. Safe to call twice. */
  release(): void;
}

export type CaptureErrorCode =
  /** This browser cannot record Opus at all. */
  | "unsupported"
  /** The person (or the browser's settings) refused the microphone. */
  | "mic-denied"
  /** There is no microphone. */
  | "no-mic"
  /** Something else went wrong while starting. */
  | "failed";

export class CaptureError extends Error {
  constructor(
    readonly code: CaptureErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CaptureError";
  }
}

/** The line to show for a capture error. */
export function captureErrorText(code: CaptureErrorCode): string {
  switch (code) {
    case "unsupported":
      return "This browser can't record audio.";
    case "mic-denied":
      return "Allow the microphone to record.";
    case "no-mic":
      return "No microphone found.";
    case "failed":
      return "Couldn't start recording.";
  }
}

/** What this browser can do, asked once when the panel mounts. */
export function recordingSupport(): { contentType: string | null; tabAudio: boolean } {
  if (typeof window === "undefined") return { contentType: null, tabAudio: false };
  const hasMedia = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const Recorder = (window as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
  const contentType =
    hasMedia && Recorder && typeof window.AudioContext === "function"
      ? pickRecordingType((t) => Recorder.isTypeSupported(t))
      : null;
  const tabAudio = canShareTabAudio({
    hasGetDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === "function",
    userAgent: navigator.userAgent,
  });
  return { contentType, tabAudio };
}

function micError(err: unknown): CaptureError {
  const name = (err as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new CaptureError("mic-denied", "Microphone permission was refused");
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return new CaptureError("no-mic", "No microphone");
  }
  return new CaptureError("failed", "Could not open the microphone");
}

function makeContext(): AudioContext {
  try {
    return new AudioContext({ sampleRate: MIX_SAMPLE_RATE });
  } catch {
    return new AudioContext();
  }
}

/** KV-2: measure the mic and the tab apart. Best effort: without it the transcript has no speakers. */
async function trackActivity(ctx: AudioContext, mic: AudioNode, tab: AudioNode): Promise<ActivityTracker | null> {
  if (typeof AudioWorkletNode !== "function" || !ctx.audioWorklet) return null;
  const url = URL.createObjectURL(new Blob([LEVELS_WORKLET_SOURCE], { type: "text/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(ctx, LEVELS_WORKLET_NAME, {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    const tracker = new ActivityTracker();
    node.port.onmessage = (event: MessageEvent) => tracker.push(event.data as { mic: number; call: number; atMs: number }, Date.now());
    mic.connect(node, 0, 0);
    tab.connect(node, 0, 1);
    // It writes nothing to its output; the path keeps it running in every browser.
    node.connect(ctx.destination);
    return tracker;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Open the mic (and, with `shareTab`, ask for a tab), and mix them. A tab
 * the person declines to share is not an error: recording goes on with the
 * mic alone (`hasTabAudio` false).
 */
export async function startCapture(opts: { shareTab: boolean; slides?: boolean }): Promise<Capture> {
  const { contentType } = recordingSupport();
  if (!contentType) throw new CaptureError("unsupported", "No Opus recorder in this browser");

  const tracks: MediaStreamTrack[] = [];
  let mic: MediaStream;
  try {
    mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (err) {
    throw micError(err);
  }
  tracks.push(...mic.getTracks());

  let tab: MediaStream | null = null;
  let picture: MediaStreamTrack | null = null;
  if (opts.shareTab && typeof navigator.mediaDevices.getDisplayMedia === "function") {
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: opts.slides ? SLIDE_VIDEO : true });
      // Without slides only the audio is wanted; video is asked for because browsers require it.
      for (const v of display.getVideoTracks()) {
        if (opts.slides && !picture) picture = v;
        else v.stop();
      }
      if (picture) tracks.push(picture);
      const audio = display.getAudioTracks();
      tracks.push(...audio);
      if (audio.length > 0) tab = new MediaStream(audio);
    } catch {
      // Declined or cancelled: the mic alone.
    }
  }

  let ctx = makeContext();
  const connect = (context: AudioContext) => {
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    destination.channelCountMode = "explicit";
    destination.channelInterpretation = "speakers";
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    const micSource = context.createMediaStreamSource(mic);
    micSource.connect(destination);
    micSource.connect(analyser);
    const sources: AudioNode[] = [micSource];
    if (tab) {
      const tabSource = context.createMediaStreamSource(tab);
      tabSource.connect(destination);
      tabSource.connect(analyser);
      sources.push(tabSource);
    }
    return { destination, analyser, sources };
  };

  let graph: ReturnType<typeof connect>;
  try {
    graph = connect(ctx);
  } catch {
    // Firefox: "Connecting AudioNodes from AudioContexts with different sample-rate".
    void ctx.close().catch(() => undefined);
    ctx = new AudioContext();
    try {
      graph = connect(ctx);
    } catch {
      for (const t of tracks) t.stop();
      void ctx.close().catch(() => undefined);
      throw new CaptureError("failed", "Could not mix the audio");
    }
  }
  if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);

  const activity = graph.sources[1] ? await trackActivity(ctx, graph.sources[0]!, graph.sources[1]) : null;

  const samples = new Uint8Array(graph.analyser.fftSize);
  let released = false;
  const tabEnded: Array<() => void> = [];
  for (const t of tab?.getAudioTracks() ?? []) {
    t.addEventListener("ended", () => tabEnded.forEach((fn) => fn()));
  }

  return {
    stream: graph.destination.stream,
    contentType,
    hasTabAudio: tab !== null,
    activity,
    level() {
      if (released) return 0;
      graph.analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) {
        const x = (v - 128) / 128;
        sum += x * x;
      }
      // RMS, scaled so ordinary speech reaches the upper half.
      return Math.min(1, Math.sqrt(sum / samples.length) * 4);
    },
    onTabEnded(fn) {
      tabEnded.push(fn);
    },
    slides(on) {
      return picture && !released ? createSlideCapture(picture, ctx, on) : null;
    },
    async tapPcm(onFrame) {
      if (released || typeof AudioWorkletNode !== "function" || !ctx.audioWorklet) return null;
      const url = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: "text/javascript" }));
      try {
        await ctx.audioWorklet.addModule(url);
      } catch {
        return null;
      } finally {
        URL.revokeObjectURL(url);
      }
      if (released) return null;
      let node: AudioWorkletNode;
      try {
        node = new AudioWorkletNode(ctx, PCM_WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCount: 1,
          channelCountMode: "explicit",
          channelInterpretation: "speakers",
          processorOptions: { frameMs: PCM_FRAME_MS },
        });
      } catch {
        return null;
      }
      const mute = ctx.createGain();
      mute.gain.value = 0;
      for (const source of graph.sources) source.connect(node);
      node.connect(mute);
      mute.connect(ctx.destination);
      let open = true;
      node.port.onmessage = (event: MessageEvent) => {
        if (open && event.data instanceof ArrayBuffer && event.data.byteLength > 0) onFrame(event.data, activity?.lately(PCM_FRAME_MS));
      };
      let stopped: Promise<void> | null = null;
      return () => {
        if (stopped) return stopped;
        // The partial frame arrives on the port after this: take it, then let go.
        node.port.postMessage({ type: "flush" });
        stopped = new Promise<void>((resolve) =>
          setTimeout(() => {
            open = false;
            node.port.onmessage = null;
            resolve();
          }, 100),
        );
        for (const source of graph.sources) {
          try {
            source.disconnect(node);
          } catch {
            // Already disconnected (the context closed).
          }
        }
        try {
          node.disconnect();
          mute.disconnect();
        } catch {
          // Already disconnected.
        }
        return stopped;
      };
    },
    release() {
      if (released) return;
      released = true;
      for (const t of tracks) t.stop();
      for (const t of graph.destination.stream.getTracks()) t.stop();
      void ctx.close().catch(() => undefined);
    },
  };
}

/** A MediaRecorder on the mixed stream, in the chosen format, seen through the slice ChunkRecorder uses. */
export function createMediaRecorder(stream: MediaStream, contentType: string): RecorderLike {
  const recorder = new MediaRecorder(stream, { mimeType: contentType, audioBitsPerSecond: AUDIO_BITS_PER_SECOND });
  // Its handlers take a BlobEvent, which carries `data` as RecorderLike's do.
  return recorder as unknown as RecorderLike;
}
