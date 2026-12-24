/**
 * Native recording inside the desktop app (keeper-meetings KG-11): the seam
 * between the meeting hook and the Tauri shell's `keeper-audio` crate.
 *
 * Inside the desktop app the mic and the call's audio are captured natively
 * (ScreenCaptureKit on macOS, WASAPI loopback on Windows, a monitor source on
 * Linux), mixed to 16 kHz mono and cut into the same 30-second Opus/WebM
 * chunks the browser's MediaRecorder makes. Each chunk is kept on disk until
 * the page acknowledges it. Elsewhere — or when the shell does not grant
 * the commands — the browser path (capture.ts, chunk-recorder.ts) is used,
 * unchanged.
 *
 *   page                                   shell (apps/desktop/src-tauri/src/audio.rs)
 *   listen audio://chunk, audio://pcm ──▶
 *   audio_start {meetingId, firstSeq, mic, system} ──▶ capture ─▶ chunk on disk
 *                             ◀── audio://chunk {meetingId, seq, durationMs, contentType}
 *   audio_chunk_bytes {meetingId, seq} ──▶   ◀── ArrayBuffer
 *   onChunk(chunk) → the upload path (KG-5's UploadQueue today; KG-10's outbox
 *   can take it instead): once it is safe elsewhere, ack(seq)
 *   audio_chunk_done {meetingId, seq} ──▶ deleted from disk
 *                             ◀── audio://pcm {meetingId, data: base64 PCM16LE, 250 ms}
 *   audio_stop ──▶ … the last chunk; then audio_pending_chunks catches any
 *                    event that arrived after the answer
 *   audio_wipe ──▶ sign-out: stop, and delete every chunk on disk
 *
 * The page calls the shell through `window.__TAURI_INTERNALS__` (Tauri 2
 * injects it into every page; `withGlobalTauri` stays off, so there is no
 * `window.__TAURI__` and no @tauri-apps/api dependency). Events are the
 * event plugin's `listen`/`unlisten` commands, as @tauri-apps/api calls them.
 * The shell's ACL decides what the page may call: only these commands, only
 * from the main window, only on the app's own origin.
 *
 * On-device transcription (KG-12). With the model downloaded and the
 * member's switch on, `audio_start {transcribe: true}` has the shell
 * transcribe each chunk (whisper.cpp) before announcing it:
 *
 *                             ◀── audio://device-segment {meetingId, seq, offsetMs, durationMs, segments}
 *                                   (shown in the transcript panel, offline too)
 *                             ◀── audio://chunk {…, transcript: "done", segments}
 *   onChunk(chunk with `device`) → the segments go up instead of the audio
 *   (`PUT …/transcript/device/{seq}`, or a `transcript.device` op when
 *   offline); then ack(seq) deletes the audio from disk: it never leaves the
 *   device. A chunk the shell could not transcribe comes as `failed` and
 *   takes the audio path. Stop waits (up to `transcribeWaitMs`) for the
 *   chunks still being transcribed.
 *
 * Dependency-free and DOM-free apart from `Blob` and `atob`, so it is tested
 * with a fake bridge.
 */

import type { DeviceTranscriptSegment } from "@saas/contracts/meetings";
import type { AudioActivity, AudioSource } from "@saas/contracts/meetings-activity";

/** The commands the shell grants the page. */
export const NATIVE_COMMANDS = [
  "audio_start",
  "audio_stop",
  "audio_status",
  "audio_pending_chunks",
  "audio_chunk_bytes",
  "audio_chunk_done",
  "audio_wipe",
  // KG-12: the on-device transcription model (lib/meetings/device-transcription.ts).
  "whisper_model_status",
  "whisper_model_download",
  "whisper_model_remove",
  // KY-4: voice typing (lib/dictation.ts).
  "dictation_start",
  "dictation_stop",
  "dictation_cancel",
  // KY-3: the slides of the call's window (lib/meetings/native-slides.ts).
  "slides_start",
  "slides_stop",
] as const;
export type NativeCommand = (typeof NATIVE_COMMANDS)[number];

export const CHUNK_EVENT = "audio://chunk";
export const PCM_EVENT = "audio://pcm";
/** KG-12: a chunk's segments, transcribed on the device. */
export const DEVICE_SEGMENT_EVENT = "audio://device-segment";
/** KG-12: the model download's progress. */
export const MODEL_PROGRESS_EVENT = "whisper://progress";
/** KG-20: the corner prompt's Record, sent to the main window `{app, event}`. */
export const CALL_RECORD_EVENT = "call://record";
/** KG-20: the call ended while Keeper records `{app}`. */
export const CALL_ENDED_EVENT = "call://ended";
/** KY-3: whether the call's window is on screen, and a slide of it. */
export const SLIDES_WINDOW_EVENT = "slides://window";
export const SLIDE_EVENT = "slides://slide";
export type NativeEvent =
  | typeof SLIDES_WINDOW_EVENT
  | typeof SLIDE_EVENT
  | typeof CHUNK_EVENT
  | typeof PCM_EVENT
  | typeof DEVICE_SEGMENT_EVENT
  | typeof MODEL_PROGRESS_EVENT
  | typeof CALL_RECORD_EVENT
  | typeof CALL_ENDED_EVENT;

/** KG-20: what `call://record` and `call://ended` carry. */
export interface CallPayload {
  /** How the prompt named the call: "Zoom", "a call in Chrome"… */
  app: string;
  /** The calendar event the prompt matched (`provider:id`), if any. */
  event: string | null;
}

/** How the page reaches the shell. */
export interface NativeBridge {
  invoke<T>(cmd: NativeCommand, args?: Record<string, unknown>): Promise<T>;
  /** Resolves to a function that stops listening. */
  listen<T>(event: NativeEvent, handler: (payload: T) => void): Promise<() => Promise<void>>;
}

/** The part of Tauri's injected internals this uses. */
interface TauriInternals {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
  transformCallback(callback: (response: unknown) => void, once?: boolean): number;
}

interface TauriGlobals {
  __TAURI_INTERNALS__?: Partial<TauriInternals>;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: { unregisterListener?: (event: string, id: number) => void };
}

/** The bridge on Tauri's internals, or null outside the desktop app. */
export function tauriBridge(globals: unknown = typeof window === "undefined" ? null : window): NativeBridge | null {
  const g = globals as TauriGlobals | null;
  const internals = g?.__TAURI_INTERNALS__;
  if (!internals || typeof internals.invoke !== "function" || typeof internals.transformCallback !== "function") {
    return null;
  }
  const invoke = internals.invoke.bind(internals);
  const transformCallback = internals.transformCallback.bind(internals);
  return {
    invoke: <T>(cmd: NativeCommand, args?: Record<string, unknown>) => invoke(cmd, args) as Promise<T>,
    async listen<T>(event: NativeEvent, handler: (payload: T) => void) {
      const id = (await invoke("plugin:event|listen", {
        event,
        target: { kind: "Any" },
        handler: transformCallback((message) => handler((message as { payload: T }).payload)),
      })) as number;
      return async () => {
        g?.__TAURI_EVENT_PLUGIN_INTERNALS__?.unregisterListener?.(event, id);
        await invoke("plugin:event|unlisten", { event, eventId: id }).catch(() => undefined);
      };
    },
  };
}

// --- What the shell answers -------------------------------------------------------

export type UnavailableReason = "permission-denied" | "unsupported" | "no-device" | "failed";
export type ScreenPermission = "granted" | "not-granted" | "not-applicable";

export interface NativeCaptureReport {
  mic: boolean;
  system: boolean;
  micError: string | null;
  systemUnavailable: { reason: UnavailableReason; detail: string } | null;
}

export interface NativeStatus {
  recording: boolean;
  meetingId: string | null;
  report: NativeCaptureReport | null;
  level: number;
  /** `macos`, `windows`, `linux`; the phone app (KG-13) `ios`, `android`. */
  platform: string;
  screenPermission: ScreenPermission;
  contentType: string;
  sampleRate: number;
  chunkMs: number;
  /** KG-12: the model is on this computer (absent from an older desktop build). */
  deviceTranscription?: boolean;
  /** KG-12: the running recording is transcribed on the device. */
  transcribing?: boolean;
  /** KY-4: the shell can take dictation (absent from an older desktop build). */
  dictation?: boolean;
  /** KY-3: the shell offers the slides of the call's window. */
  slides?: boolean;
}

/** KG-12: where a chunk is with the device's transcription. */
export type DeviceTranscriptState = "off" | "pending" | "done" | "failed";

export interface PendingNativeChunk {
  meetingId: string;
  seq: number;
  durationMs: number;
  contentType: string;
  bytes: number;
  createdAtMs: number;
  /** KG-12: where the chunk starts on this device's clock of the meeting. */
  offsetMs?: number;
  /** KG-12 (absent from an older desktop build: `off`). */
  transcript?: DeviceTranscriptState;
  /** KG-12: the device's segments, relative to the chunk, when `done`. */
  segments?: DeviceTranscriptSegment[] | null;
  /** KV-2: which source was loud when; absent for one source, and from an older desktop build. */
  activity?: AudioActivity[];
}

/** KG-12: `audio://device-segment`. */
export interface DeviceChunkTranscript {
  meetingId: string;
  seq: number;
  offsetMs: number;
  durationMs: number;
  segments: DeviceTranscriptSegment[];
  /** KV-2: which source was loud when; absent for one source, and from an older desktop build. */
  activity?: AudioActivity[];
}

/**
 * The shell's status, or null when there is no shell or it does not grant
 * the commands (an older desktop build, or a page on another origin): the
 * browser path is used then.
 */
export async function nativeAudioStatus(bridge: NativeBridge | null = tauriBridge()): Promise<NativeStatus | null> {
  if (!bridge) return null;
  try {
    return await bridge.invoke<NativeStatus>("audio_status");
  } catch {
    return null;
  }
}

/**
 * Whether to explain Screen Recording before macOS asks for it (risk KG-K):
 * on macOS, when the call's audio is wanted, the permission is not granted,
 * and this device has not been told yet.
 */
export function needsScreenRecordingExplainer(
  status: Pick<NativeStatus, "platform" | "screenPermission"> | null,
  wantsSystemAudio: boolean,
  alreadyExplained: boolean,
): boolean {
  return (
    status !== null &&
    wantsSystemAudio &&
    status.platform === "macos" &&
    status.screenPermission !== "granted" &&
    !alreadyExplained
  );
}

/** The explainer's words. */
export const SCREEN_RECORDING_EXPLAINER =
  "Memorize needs Screen Recording permission to hear the call's audio. macOS will ask next.";

/**
 * Whether the shell is the phone app (KG-13): it records the microphone only
 * (a phone gives no app another app's audio), natively, with the screen
 * locked too.
 */
export function isPhonePlatform(platform: string | null | undefined): boolean {
  return platform === "ios" || platform === "android";
}

/**
 * Whether to offer "Include the call's audio" with this shell: on a
 * computer yes, on a phone no (an in-person meeting is the microphone).
 */
export function offersCallAudio(status: Pick<NativeStatus, "platform">): boolean {
  return !isPhonePlatform(status.platform);
}

/** The line to show when the call's audio is not in the recording, or null when it is. */
export function systemAudioNote(report: NativeCaptureReport, platform: string, wanted: boolean): string | null {
  if (!wanted || report.system || !report.systemUnavailable) return null;
  switch (report.systemUnavailable.reason) {
    case "permission-denied":
      return platform === "macos"
        ? "Memorize can't hear the call yet. Allow it in System Settings › Privacy & Security › Screen Recording, then reopen Memorize. Recording the microphone."
        : "Memorize isn't allowed to hear the call. Recording the microphone.";
    case "unsupported":
      return isPhonePlatform(platform)
        ? "A phone can't share another app's audio. Recording the microphone."
        : "This computer can't share the call's audio with Memorize. Recording the microphone.";
    case "no-device":
      return "No speakers or headset to listen to. Recording the microphone.";
    case "failed":
      return "Couldn't capture the call's audio. Recording the microphone.";
  }
}

/** The line to show when native recording could not start at all. */
export function nativeStartErrorText(err: unknown): string {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (/microphone/i.test(message)) return "Couldn't open the microphone. Allow Memorize to use it, then try again.";
  if (/already running/i.test(message)) return "Another recording is running in Memorize.";
  return "Couldn't start recording.";
}

// --- PCM, for the live transcript and the meter --------------------------------------

/** base64 → bytes. */
export function base64ToBytes(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** The meter's level of a PCM16LE frame: RMS × 4, capped at 1 (capture.ts's scale). */
export function pcmLevel(bytes: ArrayBuffer): number {
  const view = new DataView(bytes);
  const n = Math.floor(bytes.byteLength / 2);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = view.getInt16(i * 2, true) / 32768;
    sum += x * x;
  }
  return Math.min(1, Math.sqrt(sum / n) * 4);
}

/** A chunk's bytes as the shell answered them: an ArrayBuffer, or (over some IPC paths) an array of numbers. */
function toBytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new Error("The desktop app sent no chunk bytes");
}

// --- A native recording --------------------------------------------------------------

/** One chunk, ready for the upload path. */
export interface NativeChunk {
  seq: number;
  /** Empty when `device` is set: the audio is not read off the disk. */
  body: Blob;
  durationMs: number;
  contentType: string;
  /** KG-12: transcribed on the device: send these instead of the audio. */
  device?: { segments: DeviceTranscriptSegment[]; offsetMs: number };
  /** KV-2. */
  activity?: AudioActivity[];
}

export interface NativeSessionOptions {
  bridge: NativeBridge;
  meetingId: string;
  /** The first chunk's seq (0, or past an interrupted recording's chunks). */
  firstSeq: number;
  mic: boolean;
  system: boolean;
  /**
   * A chunk to upload: chunks left on disk for this meeting by an earlier
   * session first, then each new one. The chunk stays on disk until
   * `ack(seq)`.
   */
  onChunk: (chunk: NativeChunk) => void;
  /** A chunk announced but not readable (logged; it stays on disk). */
  onError?: (error: unknown) => void;
  /** KG-12: transcribe each chunk on the device (the shell ignores it without the model). */
  transcribe?: boolean;
  /** KG-12: the meeting's language (BCP 47), or null to detect it. */
  language?: string | null;
  /** KG-12: where the first chunk starts on the meeting's clock (for showing device segments). */
  offsetMs?: number;
  /** KG-12: a chunk's device segments, as soon as they are made. */
  onDeviceSegments?: (transcript: DeviceChunkTranscript) => void;
  /** KG-12: how long Stop waits for chunks still being transcribed before sending their audio. */
  transcribeWaitMs?: number;
  /** For tests: the pause between looks at the disk while Stop waits. */
  sleep?: (ms: number) => Promise<void>;
}

/** KG-12: Stop waits this long, at most, for the last chunks' device transcription. */
export const TRANSCRIBE_WAIT_MS = 120_000;
const TRANSCRIBE_POLL_MS = 500;

export interface NativeSession {
  report: NativeCaptureReport;
  /** The call's audio is in the mix. */
  hasSystemAudio: boolean;
  /** The input level, 0..1, from the last PCM frame. */
  level(): number;
  /** The live transcript's tap: 250 ms PCM16LE frames. Same contract as `Capture.tapPcm`. */
  tapPcm(onFrame: (bytes: ArrayBuffer, source?: AudioSource | null) => void): Promise<(() => Promise<void>) | null>;
  /** Stop capturing; resolves once every chunk of the recording has been handed to `onChunk`. */
  stop(): Promise<void>;
  /** Stop listening. Safe to call twice. */
  release(): void;
  /** The chunk is uploaded (or safe in another outbox): delete it from disk. */
  ack(seq: number): Promise<void>;
}

/** Hand this meeting's chunks to `deliver` once each, in seq order, reading their bytes from the shell. */
class Deliverer {
  private readonly seen = new Set<number>();
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly bridge: NativeBridge,
    private readonly meetingId: string,
    private readonly deliver: (chunk: NativeChunk) => void,
    private readonly onError: (error: unknown) => void,
  ) {}

  /** Queue a chunk; resolves when it (and every one queued before it) is handed over. */
  add(
    chunk: Pick<PendingNativeChunk, "meetingId" | "seq" | "durationMs" | "contentType"> &
      Partial<Pick<PendingNativeChunk, "transcript" | "segments" | "offsetMs" | "activity">>,
    opts: { force?: boolean } = {},
  ): Promise<void> {
    if (chunk.meetingId !== this.meetingId || this.seen.has(chunk.seq)) return this.chain;
    // KG-12: still being transcribed: the shell announces it when done.
    if (chunk.transcript === "pending" && !opts.force) return this.chain;
    this.seen.add(chunk.seq);
    const device = deviceOf(chunk);
    const activity = Array.isArray(chunk.activity) ? { activity: chunk.activity } : {};
    this.chain = this.chain.then(async () => {
      if (device) {
        // Its text goes up, not its audio: nothing to read off the disk.
        this.deliver({
          seq: chunk.seq,
          body: new Blob([], { type: chunk.contentType }),
          durationMs: chunk.durationMs,
          contentType: chunk.contentType,
          device,
          ...activity,
        });
        return;
      }
      try {
        const raw = await this.bridge.invoke<unknown>("audio_chunk_bytes", { meetingId: this.meetingId, seq: chunk.seq });
        const bytes = toBytes(raw);
        this.deliver({
          seq: chunk.seq,
          body: new Blob([bytes.slice()], { type: chunk.contentType }),
          durationMs: chunk.durationMs,
          contentType: chunk.contentType,
          ...activity,
        });
      } catch (err) {
        // Not readable now: forget it was seen, so a later sweep offers it again.
        this.seen.delete(chunk.seq);
        this.onError(err);
      }
    });
    return this.chain;
  }

  /** Every chunk of this meeting still on disk; resolves with those still being transcribed. */
  async sweep(): Promise<number> {
    let pending: PendingNativeChunk[] = [];
    try {
      pending = await this.bridge.invoke<PendingNativeChunk[]>("audio_pending_chunks");
    } catch (err) {
      this.onError(err);
    }
    const mine = pending.filter((c) => c.meetingId === this.meetingId).sort((a, b) => a.seq - b.seq);
    for (const c of mine) void this.add(c);
    await this.chain;
    return mine.filter((c) => c.transcript === "pending" && !this.seen.has(c.seq)).length;
  }

  /**
   * KG-12: after Stop, wait for the chunks still being transcribed (each is
   * handed over as the shell finishes it); past `waitMs`, hand the rest over
   * as audio.
   */
  async drainTranscriptions(waitMs: number, sleep: (ms: number) => Promise<void>, now: () => number): Promise<void> {
    const until = now() + waitMs;
    let left = await this.sweep();
    while (left > 0 && now() < until) {
      await sleep(TRANSCRIBE_POLL_MS);
      left = await this.sweep();
    }
    if (left === 0) return;
    let pending: PendingNativeChunk[] = [];
    try {
      pending = await this.bridge.invoke<PendingNativeChunk[]>("audio_pending_chunks");
    } catch (err) {
      this.onError(err);
    }
    for (const c of pending.filter((p) => p.meetingId === this.meetingId).sort((a, b) => a.seq - b.seq)) {
      void this.add(c, { force: true });
    }
    await this.chain;
  }
}

/** KG-12: a chunk's device transcript, when the shell made one. */
export function deviceOf(
  chunk: Partial<Pick<PendingNativeChunk, "transcript" | "segments" | "offsetMs">>,
): NativeChunk["device"] | undefined {
  if (chunk.transcript !== "done" || !Array.isArray(chunk.segments)) return undefined;
  return { segments: chunk.segments, offsetMs: chunk.offsetMs ?? 0 };
}

/**
 * Start a native recording. Listens first, so no chunk is missed; hands over
 * this meeting's chunks left on disk by an earlier session (a crash, a
 * reload) before the new ones; then starts the capture. Rejects when no
 * source could be opened (nothing then runs).
 */
export async function startNativeSession(opts: NativeSessionOptions): Promise<NativeSession> {
  const { bridge, meetingId } = opts;
  const onError = opts.onError ?? (() => undefined);
  const deliverer = new Deliverer(bridge, meetingId, opts.onChunk, onError);
  let lastLevel = 0;
  let pcmSink: ((bytes: ArrayBuffer, source?: AudioSource | null) => void) | null = null;

  const unlisten: Array<() => Promise<void>> = [];
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    pcmSink = null;
    for (const stop of unlisten.splice(0)) void stop().catch(() => undefined);
  };

  try {
    unlisten.push(
      await bridge.listen<PendingNativeChunk>(CHUNK_EVENT, (chunk) => {
        void deliverer.add(chunk);
      }),
    );
    unlisten.push(
      await bridge.listen<DeviceChunkTranscript>(DEVICE_SEGMENT_EVENT, (t) => {
        if (t.meetingId !== meetingId || released) return;
        opts.onDeviceSegments?.(t);
      }),
    );
    unlisten.push(
      await bridge.listen<{ meetingId: string; data: string; source?: AudioSource | null }>(PCM_EVENT, (frame) => {
        if (frame.meetingId !== meetingId || released) return;
        let bytes: ArrayBuffer;
        try {
          bytes = base64ToBytes(frame.data);
        } catch {
          return;
        }
        lastLevel = pcmLevel(bytes);
        pcmSink?.(bytes, frame.source);
      }),
    );
    await deliverer.sweep();
    const report = await bridge.invoke<NativeCaptureReport>("audio_start", {
      meetingId,
      firstSeq: opts.firstSeq,
      mic: opts.mic,
      system: opts.system,
      // KG-12; an older shell ignores them.
      transcribe: opts.transcribe === true,
      language: opts.language ?? null,
      offsetMs: Math.max(0, Math.round(opts.offsetMs ?? 0)),
    });

    let stopping: Promise<void> | null = null;
    return {
      report,
      hasSystemAudio: report.system,
      level: () => (released ? 0 : lastLevel),
      async tapPcm(onFrame) {
        if (released) return null;
        pcmSink = onFrame;
        return async () => {
          if (pcmSink === onFrame) pcmSink = null;
        };
      },
      stop() {
        stopping ??= (async () => {
          try {
            await bridge.invoke("audio_stop");
          } finally {
            // The last chunk's event may arrive after the answer, or not at all
            // (a page that missed it): what is on disk is the truth. KG-12:
            // chunks still being transcribed are waited for.
            await deliverer.drainTranscriptions(
              opts.transcribeWaitMs ?? TRANSCRIBE_WAIT_MS,
              opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
              Date.now,
            );
            lastLevel = 0;
          }
        })();
        return stopping;
      },
      release,
      ack: (seq) => ackNativeChunk(bridge, meetingId, seq),
    };
  } catch (err) {
    release();
    throw err;
  }
}

/**
 * A chunk is uploaded (or safe in another outbox): the shell deletes it from
 * disk. Never rejects; a chunk not deleted is offered again by the next
 * native recording of its meeting, and re-uploading a seq is safe (KG-5).
 */
export async function ackNativeChunk(bridge: NativeBridge, meetingId: string, seq: number): Promise<void> {
  try {
    await bridge.invoke("audio_chunk_done", { meetingId, seq });
  } catch {
    // Left on disk.
  }
}

/** Sign-out inside the desktop app: stop any native recording and delete every chunk on disk. */
export async function wipeNativeAudio(bridge: NativeBridge | null = tauriBridge()): Promise<void> {
  if (!bridge) return;
  try {
    await bridge.invoke("audio_wipe");
  } catch {
    // An older desktop build without the command, or a page it does not
    // grant it to: nothing of ours is on disk then.
  }
}
