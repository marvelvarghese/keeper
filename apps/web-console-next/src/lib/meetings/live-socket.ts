/**
 * The live transcript's socket (KG-7): one WebSocket to
 * `wss://<api>/v1/organizations/{org}/meetings/{id}/live`, as the writer
 * (this tab records and sends 16 kHz PCM) or as a viewer (`?role=viewer`,
 * receives only). The protocol is in `@saas/contracts/meetings-live` and
 * apps/meetings-worker/docs/architecture.md.
 *
 *            open ─▶ connecting ──ready──▶ live ──drop──▶ reconnecting ──ready──▶ live
 *                        │                   │                 │ 5 tries failed
 *                        │ 5 tries failed    │ 4401/4403/4404, 4002
 *                        ▼                   ▼                 ▼
 *                     offline             offline           offline
 *   stop() or 4000 `stopped` from anywhere ─▶ ended
 *
 * - The token goes as the subprotocol `bearer.<token>` beside `keeper.v1`
 *   (a browser WebSocket cannot set `Authorization`); the edge strips it.
 * - Reconnects wait 1 s, 2 s, 5 s, 5 s, 5 s; five tries in a row that fail
 *   end it (`offline`). A `ready` resets the count. A browser cannot tell a
 *   refused upgrade (404, 409) from a network drop — both close with 1006 —
 *   so both are retried; only the server's own close codes stop it early.
 * - While not live, frames wait in a buffer of at most 10 s (oldest dropped).
 * - The clock (the server's): the first `ready` says where the meeting's
 *   audio clock stands (`clockMs`, 0 for a new meeting); every frame this
 *   socket is given advances it by its samples ÷ 16 kHz, sent or not. On a
 *   reconnect, if audio was lost (dropped from the buffer, or sent into a
 *   socket that died), the writer sends `{"type":"resume","offsetMs"}` with
 *   the clock at its first buffered frame before sending it, so the server's
 *   clock skips the gap; the recording's chunks fill it after Stop.
 * - A writer whose `ready` says `viewer` (the server still holds the writer
 *   socket of a connection that just died) closes and tries again.
 * - stop(): a writer sends `{"type":"stop"}` and waits (up to 3 s) for the
 *   server to transcribe the last audio and close with `stopped`.
 * - The device offline (KG-10, `online()` says no): no socket is tried and no
 *   retry waits; it goes `offline` with `no_network` at once, so a recording
 *   made offline costs no reconnect storm. `wake()` (the browser's `online`
 *   event) tries again from there with a fresh count; the clock goes on, so
 *   the first frame after the gap is sent with `resume` and the recording's
 *   chunks fill the gap after Stop.
 *
 * Pure TypeScript: the socket factory and timers are passed in, so the tests
 * drive it with fakes. No DOM.
 */

import type { AudioSource } from "@saas/contracts/meetings-activity";
import {
  MEETING_LIVE_BEARER_PROTOCOL_PREFIX,
  MEETING_LIVE_CLOSE_CODES,
  MEETING_LIVE_PROTOCOL,
  MEETING_LIVE_SAMPLE_RATE,
  type MeetingLiveCloseReason,
  type MeetingLiveErrorCode,
  type MeetingLiveInterimMessage,
  type MeetingLiveRole,
  type MeetingLiveSegmentMessage,
  type MeetingLiveServerMessage,
} from "@saas/contracts/meetings-live";

/** The slice of the browser's WebSocket this uses. */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type SocketFactory = (url: string, protocols: string[]) => SocketLike;

export interface LiveTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type LiveSocketState = "connecting" | "live" | "reconnecting" | "offline" | "ended";

/** Why a socket is `offline`. */
export type LiveOfflineReason =
  /** It never reached `ready` (no route, refused, no network). */
  | "unavailable"
  /** It was live, then five reconnects failed. */
  | "gave_up"
  /** 4401: the token is no longer valid. */
  | "revoked"
  /** 4403 / 4404: not allowed, or no such meeting. */
  | "refused"
  /** 4002: the session reached its four-hour limit. */
  | "max_duration"
  /** 4001 for a viewer: nobody has sent audio for two minutes. */
  | "idle"
  /** KG-10: the device is offline; `wake()` tries again once it is back. */
  | "no_network"
  /** KW-2: 4003: someone in the meeting stopped the recording, for good. */
  | "participant_stopped"
  /** KW-3: 4005: a rule of the workspace no longer lets this meeting be recorded. */
  | "recording_refused"
  /** KG-12: not opened: this computer transcribes the recording itself. */
  | "on_device";

/** Waits before each reconnect; their count is the tries allowed in a row. */
export const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 5_000, 5_000] as const;

/** The most audio kept while not live. */
export const LIVE_BUFFER_MS = 10_000;

/** A socket that has not said `ready` by then is closed and tried again. */
export const LIVE_READY_TIMEOUT_MS = 10_000;

/** How long stop() waits for the server's `stopped` close. */
export const LIVE_STOP_WAIT_MS = 3_000;

const SAMPLES_PER_MS = MEETING_LIVE_SAMPLE_RATE / 1000;
const OPEN = 1;

/** `wss://…/v1/organizations/{org}/meetings/{id}/live`, from the API's https origin. */
export function liveSocketUrl(apiBase: string, orgId: string, meetingId: string, role: MeetingLiveRole): string {
  const base = apiBase.replace(/\/+$/, "").replace(/^http(s?):/i, (_m, s: string) => `ws${s}:`);
  const path = `/v1/organizations/${encodeURIComponent(orgId)}/meetings/${encodeURIComponent(meetingId)}/live`;
  return `${base}${path}${role === "viewer" ? "?role=viewer" : ""}`;
}

/** The subprotocols to offer: `keeper.v1` and the token. */
export function liveSocketProtocols(token: string): string[] {
  return [MEETING_LIVE_PROTOCOL, `${MEETING_LIVE_BEARER_PROTOCOL_PREFIX}${token}`];
}

export interface LiveSocketOptions {
  url: string;
  token: string;
  role: MeetingLiveRole;
  createSocket: SocketFactory;
  timers?: LiveTimers;
  delaysMs?: readonly number[];
  bufferMs?: number;
  readyTimeoutMs?: number;
  stopWaitMs?: number;
  onState?: (state: LiveSocketState, reason: LiveOfflineReason | null) => void;
  /** The role the server gave (a writer may be told `viewer`; it then retries). */
  onReady?: (ready: { role: MeetingLiveRole; clockMs: number }) => void;
  onSegment?: (segment: MeetingLiveSegmentMessage) => void;
  onInterim?: (interim: MeetingLiveInterimMessage) => void;
  onError?: (code: MeetingLiveErrorCode) => void;
  /** KG-10: whether the device is online (`navigator.onLine`); assumed so when absent. */
  online?: () => boolean;
}

const realTimers: LiveTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

interface Frame {
  bytes: ArrayBuffer;
  /** Samples given to this socket before this frame. */
  start: number;
  samples: number;
  /** KV-2: which source it holds; undefined for a recording of one. */
  source: AudioSource | null | undefined;
}

function closeCode(reason: MeetingLiveCloseReason): number {
  return MEETING_LIVE_CLOSE_CODES[reason];
}

export class LiveSocket {
  private readonly timers: LiveTimers;
  private readonly delays: readonly number[];
  private readonly bufferSamples: number;
  private readonly readyTimeoutMs: number;
  private readonly stopWaitMs: number;

  private ws: SocketLike | null = null;
  private _state: LiveSocketState = "connecting";
  private _reason: LiveOfflineReason | null = null;
  private everReady = false;
  /** Failed tries since the last `ready`. */
  private failures = 0;
  private retryTimer: unknown = null;
  private readyTimer: unknown = null;
  private started = false;

  /** The meeting's clock at sample 0 of this socket (the first `ready`'s clockMs). */
  private baseMs: number | null = null;
  /** Samples given to send(), sent or not. */
  private produced = 0;
  private pending: Frame[] = [];
  private pendingSamples = 0;
  /** KV-2: the source this connection was last told; undefined before the first. */
  private toldSource: AudioSource | null | undefined;
  /** The current socket has said `ready`: frames go straight out. */
  private live = false;

  private stopping: Promise<void> | null = null;
  private settleStop: (() => void) | null = null;

  constructor(private readonly options: LiveSocketOptions) {
    this.timers = options.timers ?? realTimers;
    this.delays = options.delaysMs ?? RECONNECT_DELAYS_MS;
    this.bufferSamples = (options.bufferMs ?? LIVE_BUFFER_MS) * SAMPLES_PER_MS;
    this.readyTimeoutMs = options.readyTimeoutMs ?? LIVE_READY_TIMEOUT_MS;
    this.stopWaitMs = options.stopWaitMs ?? LIVE_STOP_WAIT_MS;
  }

  get state(): LiveSocketState {
    return this._state;
  }

  get offlineReason(): LiveOfflineReason | null {
    return this._reason;
  }

  /** Audio given to send() so far, in ms of the recording (for the tests and the status). */
  get producedMs(): number {
    return Math.floor(this.produced / SAMPLES_PER_MS);
  }

  /** Audio waiting for a connection, in ms. */
  get bufferedMs(): number {
    return Math.floor(this.pendingSamples / SAMPLES_PER_MS);
  }

  open(): void {
    if (this.started) return;
    this.started = true;
    if (!this.isOnline()) {
      this.setState("offline", "no_network");
      return;
    }
    this.connect();
  }

  /**
   * The device is back online (KG-10): a socket that went offline for want of
   * a network tries again, with a fresh count of tries. Anything else is left
   * as it is.
   */
  wake(): void {
    if (!this.started || this.stopping) return;
    if (this._state !== "offline" || this._reason !== "no_network") return;
    if (!this.isOnline()) return;
    this.failures = 0;
    // Out of `offline` on purpose: only `no_network` may come back.
    this._state = this.everReady ? "reconnecting" : "connecting";
    this._reason = null;
    this.options.onState?.(this._state, null);
    this.connect();
  }

  private isOnline(): boolean {
    return this.options.online ? this.options.online() : true;
  }

  /**
   * One frame of PCM16LE mono 16 kHz audio (writer only), and (KV-2) the
   * source active in it, when two are recorded.
   */
  send(bytes: ArrayBuffer, source?: AudioSource | null): void {
    if (this.options.role !== "writer") return;
    const samples = bytes.byteLength >> 1;
    if (samples === 0) return;
    const frame: Frame = { bytes, start: this.produced, samples, source };
    this.produced += samples;
    if (this._state === "ended" || this.stopping) return;
    if (this._state === "offline" && this._reason !== "no_network") return;
    if (this.live && this.ws && this.ws.readyState === OPEN) {
      if (this.sendFrame(this.ws, frame)) return;
    }
    this.pending.push(frame);
    this.pendingSamples += samples;
    while (this.pendingSamples > this.bufferSamples && this.pending.length > 0) {
      const dropped = this.pending.shift()!;
      this.pendingSamples -= dropped.samples;
    }
  }

  /**
   * End it. A live writer sends `stop` and waits for the server to close
   * (it transcribes the last audio first), up to `stopWaitMs`.
   */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.clearRetry();
    this.clearReadyTimer();
    this.pending = [];
    this.pendingSamples = 0;
    const ws = this.ws;
    const canSay = this.options.role === "writer" && this.live && ws !== null && ws.readyState === OPEN;
    if (!ws || !canSay) {
      this.stopping = Promise.resolve();
      if (ws) this.drop(ws, 1000, "done");
      this.setState("ended", null);
      return this.stopping;
    }
    this.stopping = new Promise<void>((resolve) => {
      const timer = this.timers.setTimeout(() => finish(), this.stopWaitMs);
      const finish = () => {
        this.timers.clearTimeout(timer);
        this.settleStop = null;
        if (this.ws) this.drop(this.ws, 1000, "done");
        this.setState("ended", null);
        resolve();
      };
      this.settleStop = finish;
    });
    if (!this.trySend(ws, JSON.stringify({ type: "stop" }))) this.settleStop?.();
    return this.stopping;
  }

  // --- internals --------------------------------------------------------------

  private setState(state: LiveSocketState, reason: LiveOfflineReason | null): void {
    if (this._state === state && this._reason === reason) return;
    // `ended` is final; `offline` may only end.
    if (this._state === "ended") return;
    if (this._state === "offline" && state !== "ended") return;
    this._state = state;
    this._reason = reason;
    this.options.onState?.(state, reason);
  }

  /** A frame, after its source when that changed on this connection. */
  private sendFrame(ws: SocketLike, frame: Frame): boolean {
    if (frame.source !== undefined && frame.source !== this.toldSource) {
      if (!this.trySend(ws, JSON.stringify({ type: "source", source: frame.source }))) return false;
      this.toldSource = frame.source;
    }
    return this.trySend(ws, frame.bytes);
  }

  private trySend(ws: SocketLike, data: string | ArrayBuffer): boolean {
    try {
      ws.send(data);
      return true;
    } catch {
      return false;
    }
  }

  private connect(): void {
    this.live = false;
    this.toldSource = undefined;
    let ws: SocketLike;
    try {
      ws = this.options.createSocket(this.options.url, liveSocketProtocols(this.options.token));
    } catch {
      this.failed();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onmessage = (event) => {
      if (ws === this.ws) this.message(ws, event.data);
    };
    ws.onclose = (event) => {
      if (ws === this.ws) this.closed(event.code);
    };
    ws.onerror = () => undefined;
    this.clearReadyTimer();
    this.readyTimer = this.timers.setTimeout(() => {
      this.readyTimer = null;
      if (ws !== this.ws || this.live) return;
      this.drop(ws, 1000, "no ready");
      this.failed();
    }, this.readyTimeoutMs);
  }

  /** Forget a socket (its events no longer count) and close it. */
  private drop(ws: SocketLike, code: number, reason: string): void {
    if (ws === this.ws) this.ws = null;
    this.live = false;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  private message(ws: SocketLike, data: unknown): void {
    if (typeof data !== "string") return;
    let msg: MeetingLiveServerMessage;
    try {
      msg = JSON.parse(data) as MeetingLiveServerMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case "ready":
        this.ready(ws, msg.role, msg.clockMs);
        return;
      case "segment":
        this.options.onSegment?.(msg);
        return;
      case "interim":
        this.options.onInterim?.(msg);
        return;
      case "error":
        this.options.onError?.(msg.code);
        return;
      case "closed":
        // The close frame that follows carries the same reason as its code.
        return;
    }
  }

  private ready(ws: SocketLike, role: MeetingLiveRole, clockMs: number): void {
    this.clearReadyTimer();
    this.options.onReady?.({ role, clockMs });
    if (this.stopping) return;
    if (this.options.role === "writer" && role !== "writer") {
      // The server still holds the writer of a connection that just died.
      this.drop(ws, 1000, "busy");
      this.failed();
      return;
    }
    this.everReady = true;
    this.failures = 0;
    this.live = true;
    if (this.options.role === "writer") {
      const clock = Number.isFinite(clockMs) ? Math.max(0, clockMs) : 0;
      if (this.baseMs === null) this.baseMs = clock;
      const next = this.pending[0]?.start ?? this.produced;
      const offsetMs = this.baseMs + Math.floor(next / SAMPLES_PER_MS);
      if (offsetMs > clock) this.trySend(ws, JSON.stringify({ type: "resume", offsetMs }));
      const frames = this.pending;
      this.pending = [];
      this.pendingSamples = 0;
      for (const f of frames) {
        if (!this.sendFrame(ws, f)) break;
      }
    }
    this.setState("live", null);
  }

  private closed(code: number): void {
    const ws = this.ws;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
    }
    this.ws = null;
    this.live = false;
    this.clearReadyTimer();
    if (this.stopping) {
      this.settleStop?.();
      return;
    }
    if (code === closeCode("stopped")) return this.setState("ended", null);
    if (code === closeCode("token_revoked")) return this.setState("offline", "revoked");
    if (code === closeCode("participant_stopped")) return this.setState("offline", "participant_stopped");
    if (code === closeCode("recording_refused")) return this.setState("offline", "recording_refused");
    if (code === 4403 || code === 4404) return this.setState("offline", "refused");
    if (code === closeCode("max_duration")) return this.setState("offline", "max_duration");
    if (code === closeCode("idle") && this.options.role === "viewer") return this.setState("offline", "idle");
    this.failed();
  }

  /** A try failed or a live socket dropped: wait and try again, or give up. */
  private failed(): void {
    if (this.stopping) return;
    if (!this.isOnline()) {
      // No network: no tries to spend on it. The buffer keeps the last 10 s.
      this.clearRetry();
      this.setState("offline", "no_network");
      return;
    }
    if (this.failures >= this.delays.length) {
      this.pending = [];
      this.pendingSamples = 0;
      this.setState("offline", this.everReady ? "gave_up" : "unavailable");
      return;
    }
    const delay = this.delays[this.failures]!;
    this.failures += 1;
    this.setState(this.everReady ? "reconnecting" : "connecting", null);
    this.clearRetry();
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopping) this.connect();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private clearReadyTimer(): void {
    if (this.readyTimer !== null) this.timers.clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }
}
