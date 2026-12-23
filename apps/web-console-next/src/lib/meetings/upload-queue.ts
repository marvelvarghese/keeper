/**
 * The recording's upload queue (KG-5): each ~30-second chunk goes to
 * `PUT …/meetings/{id}/audio/{seq}` in the order it was recorded.
 *
 *   add(seq, chunk) ─▶ queued ─▶ uploading ─▶ uploaded
 *                                   │  ▲
 *                     a failure that may pass (network, 5xx, 429)
 *                                   ▼  │
 *                                retrying ── after the last try ─▶ failed ─(retry)─▶ queued
 *
 * - At most `maxInFlight` (2) chunks are being sent or waiting out a back-off
 *   at once, and the lowest seq always goes first, so chunks land in order.
 * - A chunk gets `maxAttempts` (3) tries, 1 s then 2 s apart; then it is
 *   `failed` until `retry(seq)`. A 429 waits its `Retry-After` and does not
 *   use up a try.
 * - A refusal that will not pass (422, 409 "not recording", 404, 401, 415)
 *   fails at once.
 * - Re-sending a seq is safe: the server replaces the chunk until it is
 *   transcribed, then ignores it.
 * - KG-10: an upload may answer `"saved"` instead of sending — the chunk
 *   went to the device (the audio store and the outbox), which sends it once
 *   the network is back. It is `saved`: settled here, like `uploaded`.
 *
 * Pure TypeScript: the clock and the upload are passed in, so tests drive it
 * with fakes. No DOM.
 */

import type { DeviceTranscriptSegment } from "@saas/contracts/meetings";
import type { AudioActivity } from "@saas/contracts/meetings-activity";
import type { SpokenName } from "@saas/contracts/meetings-names";

export type ChunkStatus = "queued" | "uploading" | "retrying" | "uploaded" | "saved" | "failed";

/** One recorded chunk, as the recorder hands it over. */
export interface RecordedChunk {
  body: Blob;
  durationMs: number;
  contentType: string;
  /**
   * KG-12: transcribed on the device (the desktop app): its segments,
   * relative to the chunk, go up instead of the audio (`body` is empty).
   */
  device?: { segments: DeviceTranscriptSegment[]; offsetMs: number };
  /** KV-2: which source was loud when, for a recording of two. */
  activity?: AudioActivity[];
  /** KV-8: the recording is the microphone alone. */
  oneSource?: true;
  /** KV-9: who the call showed speaking. */
  names?: SpokenName[];
}

/** What the panel shows of a chunk. */
export interface ChunkView {
  seq: number;
  status: ChunkStatus;
  durationMs: number;
  bytes: number;
  /** Tries made so far. */
  attempts: number;
  /** The last error's code, when it failed. */
  error: string | null;
}

/** Sends the chunk; resolves `"saved"` when it was kept on the device instead (KG-10). */
export type UploadChunk = (seq: number, chunk: RecordedChunk) => Promise<void | "saved">;

export interface QueueClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface UploadQueueOptions {
  maxInFlight?: number;
  maxAttempts?: number;
  /** The first back-off; doubles each try. */
  backoffMs?: number;
  clock?: QueueClock;
  /** Called after every change, with the chunks in seq order. */
  onChange?: (chunks: ChunkView[]) => void;
}

export interface DrainResult {
  uploaded: number;
  /** Kept on the device for the outbox to send (KG-10). */
  saved: number;
  failed: number;
}

/** Codes that a retry will not fix. */
const PERMANENT_CODES = new Set([
  // KG-10: the device would not keep the chunk (full, or no outbox).
  "device_full",
  "device_unavailable",
  "validation_failed",
  "bad_request",
  "conflict",
  "not_found",
  "forbidden",
  "unauthenticated",
  "unsupported_media_type",
]);

export type UploadFailure = { kind: "permanent" } | { kind: "wait"; ms: number } | { kind: "retry" };

/** What to do about an upload's error, by its `code` / `status`. */
export function classifyUploadError(err: unknown): UploadFailure {
  const e = (err ?? {}) as { code?: unknown; status?: unknown; retryAfterSeconds?: unknown };
  if (e.code === "rate_limited" || e.status === 429) {
    const s = typeof e.retryAfterSeconds === "number" && e.retryAfterSeconds > 0 ? e.retryAfterSeconds : 5;
    return { kind: "wait", ms: s * 1000 };
  }
  if (typeof e.code === "string" && PERMANENT_CODES.has(e.code)) return { kind: "permanent" };
  if (typeof e.status === "number" && e.status >= 400 && e.status < 500 && e.status !== 408) {
    return { kind: "permanent" };
  }
  return { kind: "retry" };
}

/** The wait before try `attempt + 1` after `attempt` failed tries: 1 s, 2 s, 4 s … */
export function uploadBackoffMs(attempt: number, baseMs = 1000): number {
  return baseMs * 2 ** Math.max(0, attempt - 1);
}

interface Entry {
  seq: number;
  chunk: RecordedChunk;
  status: ChunkStatus;
  attempts: number;
  error: string | null;
  timer: unknown;
}

const realClock: QueueClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class UploadQueue {
  private readonly entries = new Map<number, Entry>();
  private readonly clock: QueueClock;
  private readonly maxInFlight: number;
  private readonly maxAttempts: number;
  private readonly backoffMs: number;
  private waiters: Array<() => void> = [];
  private disposed = false;

  constructor(
    private readonly upload: UploadChunk,
    private readonly options: UploadQueueOptions = {},
  ) {
    this.clock = options.clock ?? realClock;
    this.maxInFlight = Math.max(1, options.maxInFlight ?? 2);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.backoffMs = options.backoffMs ?? 1000;
  }

  /** Queue a chunk under `seq`. A seq already queued is replaced only once it has failed. */
  add(seq: number, chunk: RecordedChunk): void {
    if (this.disposed) return;
    const existing = this.entries.get(seq);
    if (existing && existing.status !== "failed") return;
    this.entries.set(seq, { seq, chunk, status: "queued", attempts: 0, error: null, timer: null });
    this.changed();
    this.pump();
  }

  /** Send a failed chunk again, with fresh tries. */
  retry(seq: number): void {
    const e = this.entries.get(seq);
    if (!e || e.status !== "failed" || this.disposed) return;
    e.status = "queued";
    e.attempts = 0;
    e.error = null;
    this.changed();
    this.pump();
  }

  /** Send every failed chunk again. */
  retryFailed(): void {
    for (const e of this.sorted()) if (e.status === "failed") this.retry(e.seq);
  }

  get chunks(): ChunkView[] {
    return this.sorted().map((e) => ({
      seq: e.seq,
      status: e.status,
      durationMs: e.chunk.durationMs,
      bytes: e.chunk.body.size,
      attempts: e.attempts,
      error: e.error,
    }));
  }

  /** True while something is queued, on its way, or waiting out a back-off. */
  get busy(): boolean {
    return this.sorted().some((e) => e.status === "queued" || e.status === "uploading" || e.status === "retrying");
  }

  /**
   * Resolves once nothing is queued, uploading or retrying: every chunk is
   * uploaded or failed.
   */
  drain(): Promise<DrainResult> {
    if (!this.busy) return Promise.resolve(this.result());
    return new Promise((resolve) => {
      this.waiters.push(() => resolve(this.result()));
    });
  }

  /** Stop every timer; anything in flight still settles, nothing new starts. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.entries.values()) {
      if (e.timer !== null) this.clock.clearTimeout(e.timer);
      e.timer = null;
      if (e.status === "queued" || e.status === "retrying") {
        e.status = "failed";
        e.error = e.error ?? "cancelled";
      }
    }
    this.settleWaiters();
  }

  // --- internals --------------------------------------------------------------

  private sorted(): Entry[] {
    return [...this.entries.values()].sort((a, b) => a.seq - b.seq);
  }

  private result(): DrainResult {
    let uploaded = 0;
    let saved = 0;
    let failed = 0;
    for (const e of this.entries.values()) {
      if (e.status === "uploaded") uploaded += 1;
      else if (e.status === "saved") saved += 1;
      else if (e.status === "failed") failed += 1;
    }
    return { uploaded, saved, failed };
  }

  private active(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.status === "uploading" || e.status === "retrying") n += 1;
    return n;
  }

  private pump(): void {
    if (this.disposed) return;
    for (const e of this.sorted()) {
      if (this.active() >= this.maxInFlight) break;
      if (e.status === "queued") this.send(e);
    }
    this.settleWaiters();
  }

  private send(e: Entry): void {
    e.status = "uploading";
    e.attempts += 1;
    this.changed();
    this.upload(e.seq, e.chunk).then(
      (outcome) => {
        e.status = outcome === "saved" ? "saved" : "uploaded";
        e.error = null;
        this.changed();
        this.pump();
      },
      (err: unknown) => this.onError(e, err),
    );
  }

  private onError(e: Entry, err: unknown): void {
    const code = (err as { code?: unknown } | null)?.code;
    e.error = typeof code === "string" ? code : "network_error";
    if (this.disposed) {
      e.status = "failed";
      this.changed();
      this.settleWaiters();
      return;
    }
    const failure = classifyUploadError(err);
    if (failure.kind === "permanent" || (failure.kind === "retry" && e.attempts >= this.maxAttempts)) {
      e.status = "failed";
      this.changed();
      this.pump();
      return;
    }
    // A 429 is the server pacing us, not this chunk failing: it costs no try.
    if (failure.kind === "wait") e.attempts -= 1;
    const ms = failure.kind === "wait" ? failure.ms : uploadBackoffMs(e.attempts, this.backoffMs);
    e.status = "retrying";
    this.changed();
    e.timer = this.clock.setTimeout(() => {
      e.timer = null;
      if (this.disposed || e.status !== "retrying") return;
      this.send(e);
    }, ms);
  }

  private changed(): void {
    this.options.onChange?.(this.chunks);
  }

  private settleWaiters(): void {
    if (this.busy || this.waiters.length === 0) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }
}
