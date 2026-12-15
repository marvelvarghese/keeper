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
 * Dependency-free and DOM-free apart from `Blob` and `atob`, so it is tested
 * with a fake bridge.
 */

/** The commands the shell grants the page. */
export const NATIVE_COMMANDS = [
  "audio_start",
  "audio_stop",
  "audio_status",
  "audio_pending_chunks",
  "audio_chunk_bytes",
  "audio_chunk_done",
  "audio_wipe",
] as const;
export type NativeCommand = (typeof NATIVE_COMMANDS)[number];

export const CHUNK_EVENT = "audio://chunk";
export const PCM_EVENT = "audio://pcm";
export type NativeEvent = typeof CHUNK_EVENT | typeof PCM_EVENT;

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
  /** `macos`, `windows`, `linux`. */
  platform: string;
  screenPermission: ScreenPermission;
  contentType: string;
  sampleRate: number;
  chunkMs: number;
}

export interface PendingNativeChunk {
  meetingId: string;
  seq: number;
  durationMs: number;
  contentType: string;
  bytes: number;
  createdAtMs: number;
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

/** The line to show when the call's audio is not in the recording, or null when it is. */
export function systemAudioNote(report: NativeCaptureReport, platform: string, wanted: boolean): string | null {
  if (!wanted || report.system || !report.systemUnavailable) return null;
  switch (report.systemUnavailable.reason) {
    case "permission-denied":
      return platform === "macos"
        ? "Memorize can't hear the call yet. Allow it in System Settings › Privacy & Security › Screen Recording, then reopen Memorize. Recording the microphone."
        : "Memorize isn't allowed to hear the call. Recording the microphone.";
    case "unsupported":
      return "This computer can't share the call's audio with Memorize. Recording the microphone.";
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
  body: Blob;
  durationMs: number;
  contentType: string;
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
}

export interface NativeSession {
  report: NativeCaptureReport;
  /** The call's audio is in the mix. */
  hasSystemAudio: boolean;
  /** The input level, 0..1, from the last PCM frame. */
  level(): number;
  /** The live transcript's tap: 250 ms PCM16LE frames. Same contract as `Capture.tapPcm`. */
  tapPcm(onFrame: (bytes: ArrayBuffer) => void): Promise<(() => Promise<void>) | null>;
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
  add(chunk: Pick<PendingNativeChunk, "meetingId" | "seq" | "durationMs" | "contentType">): Promise<void> {
    if (chunk.meetingId !== this.meetingId || this.seen.has(chunk.seq)) return this.chain;
    this.seen.add(chunk.seq);
    this.chain = this.chain.then(async () => {
      try {
        const raw = await this.bridge.invoke<unknown>("audio_chunk_bytes", { meetingId: this.meetingId, seq: chunk.seq });
        const bytes = toBytes(raw);
        this.deliver({
          seq: chunk.seq,
          body: new Blob([bytes.slice()], { type: chunk.contentType }),
          durationMs: chunk.durationMs,
          contentType: chunk.contentType,
        });
      } catch (err) {
        // Not readable now: forget it was seen, so a later sweep offers it again.
        this.seen.delete(chunk.seq);
        this.onError(err);
      }
    });
    return this.chain;
  }

  /** Every chunk of this meeting still on disk. */
  async sweep(): Promise<void> {
    let pending: PendingNativeChunk[] = [];
    try {
      pending = await this.bridge.invoke<PendingNativeChunk[]>("audio_pending_chunks");
    } catch (err) {
      this.onError(err);
    }
    const mine = pending.filter((c) => c.meetingId === this.meetingId).sort((a, b) => a.seq - b.seq);
    for (const c of mine) void this.add(c);
    await this.chain;
  }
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
  let pcmSink: ((bytes: ArrayBuffer) => void) | null = null;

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
      await bridge.listen<{ meetingId: string; data: string }>(PCM_EVENT, (frame) => {
        if (frame.meetingId !== meetingId || released) return;
        let bytes: ArrayBuffer;
        try {
          bytes = base64ToBytes(frame.data);
        } catch {
          return;
        }
        lastLevel = pcmLevel(bytes);
        pcmSink?.(bytes);
      }),
    );
    await deliverer.sweep();
    const report = await bridge.invoke<NativeCaptureReport>("audio_start", {
      meetingId,
      firstSeq: opts.firstSeq,
      mic: opts.mic,
      system: opts.system,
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
            // (a page that missed it): what is on disk is the truth.
            await deliverer.sweep();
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
