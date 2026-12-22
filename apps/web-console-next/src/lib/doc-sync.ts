/**
 * The autosave loop for one page's Yjs document (KP1: saves over HTTP, no
 * live room yet).
 *
 *   local edit ─▶ queue ─(every ~1 s while dirty)─▶ saveDoc(merged queue, state vector)
 *                                                    │
 *               apply the answer (what we lack) ◀────┘  with REMOTE_ORIGIN, so it is not sent back
 *
 * While nothing is waiting and the tab is visible, it pulls every 10 s, so a
 * second tab converges without a live connection. Only what a request carried
 * leaves the queue, so an edit made while a save is in flight goes out next.
 *
 * Failures, by what the server said (`code` on the SDK's typed errors):
 *   conflict        send again at once (merging a Yjs update twice is a no-op)
 *   rate_limited    wait `retryAfterSeconds`, then send again
 *   doc_too_large   stop saving; the edits stay in this tab only
 *   page_in_trash   read-only
 *   schema_too_new  read-only: the page was written by a newer app (KB-1)
 *   forbidden / not_found / unauthenticated   stop
 *   anything else (network, 5xx)   back off 1 s, 2 s, 4 s … 30 s, keep the queue
 *
 * Offline (KN-2): a network failure keeps the queue and backs off as above;
 * `retryNow()` (the browser's `online` event) sends at once. Edits made before
 * this loop started (a reload while offline: they came back from the device's
 * copy, see local-doc.ts) are handed in with `queueUpdate`. `onSyncState`
 * reports what the top bar's indicator needs, and `onAcknowledged` the state
 * vector the server is known to hold all of, so the device's copy can tell
 * later what it still has to send.
 *
 * The live room (KC-3): while `setRoomLive(true)`, the room carries every edit
 * and every remote change, so the loop stops pulling and saves only every
 * ROOM_BACKSTOP_MS — a backstop that also acknowledges the device's copy. A
 * save of what the room already stored merges to nothing on the server.
 *
 * Pure TypeScript with Yjs as its only import: the clock and the client are
 * passed in, so tests drive it with a fake of each.
 */

import * as Y from "yjs";

/** The origin every update that came from the server is applied with. */
export const REMOTE_ORIGIN: unique symbol = Symbol("keeper.remote");

export interface DocSyncAnswer {
  seq: number;
  /** What the local document lacks, as a Yjs update. */
  update: Uint8Array;
}

export interface DocSyncClient {
  save(input: { update: Uint8Array; stateVector: Uint8Array }, opts?: { keepalive?: boolean }): Promise<DocSyncAnswer>;
  pull(stateVector: Uint8Array): Promise<DocSyncAnswer>;
}

/**
 * Why a page turned read-only on what the server said: in the trash, not
 * the person's to edit, or written by a newer app than this one (KB-1).
 */
export type ReadOnlyReason = "trashed" | "forbidden" | "schema";

/** The part of the SDK's `client.pages` the loop saves through. */
export interface DocSyncPages {
  saveDoc(
    orgId: string,
    pageId: string,
    input: { update: Uint8Array; stateVector?: Uint8Array; schemaVersion?: number },
    opts?: { keepalive?: boolean },
  ): Promise<DocSyncAnswer>;
  pullDoc(
    orgId: string,
    pageId: string,
    stateVector?: Uint8Array,
    opts?: { keepalive?: boolean },
    schemaVersion?: number,
  ): Promise<DocSyncAnswer>;
}

/**
 * The loop's client for one page: every save and pull names the app's
 * editor schema version, so the server can refuse an app older than the
 * page (409 `schema_too_new`) before it deletes blocks it does not know.
 */
export function createDocSyncClient(
  pages: DocSyncPages,
  orgId: string,
  pageId: string,
  schemaVersion: number,
): DocSyncClient {
  return {
    save: (input, opts) =>
      pages.saveDoc(orgId, pageId, { ...input, schemaVersion }, opts?.keepalive ? { keepalive: true } : {}),
    pull: (stateVector) => pages.pullDoc(orgId, pageId, stateVector, {}, schemaVersion),
  };
}

export interface DocSyncClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type DocSyncStatus =
  /** Everything typed is on the server. */
  | "saved"
  /** Edits are waiting or on their way. */
  | "saving"
  /** The last save failed for a reason that may pass; it is retrying. */
  | "retrying"
  /** The document would exceed the size limit; nothing more is saved. */
  | "too-large"
  /** The page is in the trash, or the person may only read it. */
  | "read-only"
  /** Stopped for good (signed out, the page is gone). */
  | "stopped";

/** What the top bar's indicator needs from one document (KN-2). */
export interface DocSyncState {
  /** Edits not yet acknowledged by the server (queued or in flight). */
  pending: number;
  /** The last request failed without an answer: no network, or no route to the edge. */
  networkError: boolean;
}

export interface DocSyncOptions {
  clock?: DocSyncClock;
  /** How long edits gather before a save. */
  saveDelayMs?: number;
  /** How often to pull while idle and visible; 0 turns pulling off. */
  pullIntervalMs?: number;
  /** First back-off after a failure; doubles up to `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  onStatus?: (status: DocSyncStatus) => void;
  /** Read-only because of what the server said (`page_in_trash`, `forbidden`, `schema_too_new`). */
  onReadOnly?: (reason: ReadOnlyReason) => void;
  /** Pending count and network state, whenever either changes (KN-2). */
  onSyncState?: (state: DocSyncState) => void;
  /**
   * The document's state vector at a moment the server held everything in
   * it: after a save or pull answered with nothing left to send (KN-2).
   */
  onAcknowledged?: (stateVector: Uint8Array) => void;
}

/** How long edits gather before an HTTP save while the live room carries them (KC-3). */
export const ROOM_BACKSTOP_MS = 60_000;

const DEFAULTS = {
  saveDelayMs: 1000,
  pullIntervalMs: 10_000,
  backoffMs: 1000,
  maxBackoffMs: 30_000,
};

/** Back-off after `failures` consecutive failures: 1 s, 2 s, 4 s … capped. */
export function backoffDelay(failures: number, baseMs = DEFAULTS.backoffMs, maxMs = DEFAULTS.maxBackoffMs): number {
  if (failures <= 0) return 0;
  return Math.min(maxMs, baseMs * 2 ** (failures - 1));
}

export type SaveFailure =
  | { kind: "resend" }
  | { kind: "wait"; ms: number }
  | { kind: "backoff" }
  | { kind: "too-large" }
  | { kind: "read-only"; reason: ReadOnlyReason }
  | { kind: "stop" };

/**
 * Whether a request failed without an answer from the server: `fetch`
 * rejected (offline, DNS, CORS on a dead edge). The SDK turns every answer,
 * 5xx included, into an error with a string `code`; a bare rejection has none.
 */
export function isNetworkError(err: unknown): boolean {
  if (err === null || typeof err !== "object") return false;
  const e = err as { code?: unknown; status?: unknown; name?: unknown };
  if (typeof e.code === "string" || typeof e.status === "number") return false;
  return e.name === "TypeError" || e.name === "NetworkError" || e.name === "AbortError" || e.name === "TimeoutError";
}

/** What to do about an error from a save, by its `code` (see the table above). */
export function classifySaveError(err: unknown): SaveFailure {
  const e = (err ?? {}) as { code?: unknown; retryAfterSeconds?: unknown };
  switch (e.code) {
    case "conflict":
      return { kind: "resend" };
    case "rate_limited": {
      const s = typeof e.retryAfterSeconds === "number" && e.retryAfterSeconds > 0 ? e.retryAfterSeconds : 5;
      return { kind: "wait", ms: s * 1000 };
    }
    case "doc_too_large":
      return { kind: "too-large" };
    case "page_in_trash":
      return { kind: "read-only", reason: "trashed" };
    case "forbidden":
      return { kind: "read-only", reason: "forbidden" };
    case "schema_too_new":
      return { kind: "read-only", reason: "schema" };
    case "not_found":
    case "unauthenticated":
      return { kind: "stop" };
    default:
      return { kind: "backoff" };
  }
}

/** Under the browsers' 64 KB keepalive cap, leaving room for base64 and JSON. */
const KEEPALIVE_MAX_BYTES = 40_000;

/** Consecutive conflicts answered at once before falling back to back-off. */
const MAX_IMMEDIATE_RESENDS = 3;

const realClock: DocSyncClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class DocSync {
  private readonly clock: DocSyncClock;
  private readonly opts: Required<
    Omit<DocSyncOptions, "clock" | "onStatus" | "onReadOnly" | "onSyncState" | "onAcknowledged">
  >;
  private readonly queue: Uint8Array[] = [];
  private saveTimer: unknown = null;
  private pullTimer: unknown = null;
  private inFlight: Promise<void> | null = null;
  private failures = 0;
  private conflicts = 0;
  /** Set while a failure is waited out: no save leaves before it. */
  private blockedUntilTimer = false;
  private visible = true;
  private status: DocSyncStatus = "saved";
  private halted = false;
  private disposed = false;
  private networkError = false;
  private lastState: DocSyncState = { pending: 0, networkError: false };
  private roomLive = false;

  constructor(
    private readonly doc: Y.Doc,
    private readonly client: DocSyncClient,
    private readonly options: DocSyncOptions = {},
  ) {
    this.clock = options.clock ?? realClock;
    this.opts = {
      saveDelayMs: options.saveDelayMs ?? DEFAULTS.saveDelayMs,
      pullIntervalMs: options.pullIntervalMs ?? DEFAULTS.pullIntervalMs,
      backoffMs: options.backoffMs ?? DEFAULTS.backoffMs,
      maxBackoffMs: options.maxBackoffMs ?? DEFAULTS.maxBackoffMs,
    };
    doc.on("update", this.onUpdate);
    this.schedulePull();
  }

  /** Edits not yet acknowledged by the server. */
  get pending(): number {
    return this.queue.length;
  }

  get currentStatus(): DocSyncStatus {
    return this.status;
  }

  /** Whether the last request failed for want of a network. */
  get offline(): boolean {
    return this.networkError;
  }

  /**
   * Queue an update made before this loop started: edits from an earlier
   * session that the server has not acknowledged (local-doc.ts works out
   * which). Sent with the next save, as if typed now.
   */
  queueUpdate(update: Uint8Array): void {
    if (this.disposed || update.byteLength <= 2) return;
    this.queue.push(update);
    if (this.halted) return;
    this.setStatus(this.failures > 0 ? "retrying" : "saving");
    this.clearPull();
    this.scheduleSave(0);
  }

  /**
   * Try now instead of waiting out the back-off: the browser says it is
   * online again. Pulls when nothing is waiting, so the tab catches up too.
   */
  retryNow(): void {
    if (this.halted || this.disposed) return;
    if (this.queue.length > 0) {
      if (this.inFlight) return;
      this.scheduleSave(0, true);
      return;
    }
    void this.refresh();
  }

  /** The tab's visibility: pulls happen only while visible. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) this.schedulePull();
    else this.clearPull();
  }

  /**
   * Send what is queued now, without waiting for the save delay (the tab is
   * hidden, the page is left). Resolves when this attempt settles; failures
   * are handled as usual. `keepalive` lets the request outlive the page.
   */
  flush(opts: { keepalive?: boolean } = {}): Promise<void> {
    if (this.halted || this.queue.length === 0) return this.inFlight ?? Promise.resolve();
    if (this.inFlight) return this.inFlight.then(() => this.flush(opts));
    this.clearSave();
    return this.send(opts);
  }

  /**
   * Ask the server now for what this document lacks, without waiting for the
   * next pull: after a write made elsewhere that this tab should show at once
   * (KG-5: Enhance appends its notes on the server). Works while hidden and
   * while edits are queued (merging is order-free); content is never created
   * here, only received.
   */
  refresh(): Promise<void> {
    if (this.halted || this.disposed) return Promise.resolve();
    this.clearPull();
    return this.pull(true);
  }

  /**
   * KC-3: whether the live room carries edits now. While it does, no pulls,
   * and saves wait ROOM_BACKSTOP_MS; when it stops, what is queued goes at
   * once and pulling resumes.
   */
  setRoomLive(live: boolean): void {
    if (this.roomLive === live || this.disposed) return;
    this.roomLive = live;
    if (live) {
      this.clearPull();
      if (this.saveTimer !== null && !this.blockedUntilTimer) this.scheduleSave(this.saveDelay(), true);
      return;
    }
    if (this.queue.length > 0 && !this.blockedUntilTimer) this.scheduleSave(0, true);
    else this.schedulePull();
  }

  get isRoomLive(): boolean {
    return this.roomLive;
  }

  private saveDelay(): number {
    return this.roomLive ? ROOM_BACKSTOP_MS : this.opts.saveDelayMs;
  }

  /** Stop listening and stop every timer. Anything in flight still lands. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.doc.off("update", this.onUpdate);
    this.clearSave();
    this.clearPull();
  }

  // --- internals --------------------------------------------------------------

  private readonly onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === REMOTE_ORIGIN || this.disposed) return;
    this.queue.push(update);
    if (this.halted) return;
    this.setStatus(this.failures > 0 ? "retrying" : "saving");
    this.clearPull();
    this.scheduleSave(this.saveDelay());
  };

  private setStatus(next: DocSyncStatus): void {
    this.emitState();
    if (this.status === next) return;
    this.status = next;
    this.options.onStatus?.(next);
  }

  private emitState(): void {
    const next: DocSyncState = { pending: this.queue.length, networkError: this.networkError };
    if (next.pending === this.lastState.pending && next.networkError === this.lastState.networkError) return;
    this.lastState = next;
    this.options.onSyncState?.(next);
  }

  /** The server holds everything this document holds: tell the device's copy. */
  private acknowledge(): void {
    if (this.queue.length > 0 || this.disposed) return;
    this.options.onAcknowledged?.(Y.encodeStateVector(this.doc));
  }

  private scheduleSave(ms: number, force = false): void {
    if (this.disposed || this.halted) return;
    if (this.saveTimer !== null) {
      if (!force) return;
      this.clock.clearTimeout(this.saveTimer);
    }
    this.saveTimer = this.clock.setTimeout(() => {
      this.saveTimer = null;
      this.blockedUntilTimer = false;
      void this.send();
    }, ms);
  }

  private clearSave(): void {
    if (this.saveTimer !== null) this.clock.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.blockedUntilTimer = false;
  }

  private schedulePull(): void {
    if (this.disposed || this.halted || !this.visible || this.roomLive || this.opts.pullIntervalMs <= 0) return;
    if (this.pullTimer !== null) return;
    this.pullTimer = this.clock.setTimeout(() => {
      this.pullTimer = null;
      void this.pull();
    }, this.opts.pullIntervalMs);
  }

  private clearPull(): void {
    if (this.pullTimer !== null) this.clock.clearTimeout(this.pullTimer);
    this.pullTimer = null;
  }

  private apply(update: Uint8Array): void {
    if (update.byteLength > 2) Y.applyUpdate(this.doc, update, REMOTE_ORIGIN);
  }

  private send(opts: { keepalive?: boolean } = {}): Promise<void> {
    if (this.halted || this.inFlight || this.queue.length === 0) return this.inFlight ?? Promise.resolve();
    if (this.blockedUntilTimer && !opts.keepalive) return Promise.resolve();
    const count = this.queue.length;
    const update = count === 1 ? this.queue[0]! : Y.mergeUpdates(this.queue.slice(0, count));
    const stateVector = Y.encodeStateVector(this.doc);
    this.setStatus(this.failures > 0 ? "retrying" : "saving");
    const run = (async () => {
      try {
        // Browsers refuse a keepalive body over 64 KB; a bigger one goes as
        // an ordinary request and may not outlive the page.
        const keepalive = opts.keepalive === true && update.byteLength < KEEPALIVE_MAX_BYTES;
        const answer = await this.client.save({ update, stateVector }, keepalive ? { keepalive: true } : undefined);
        this.queue.splice(0, count);
        this.failures = 0;
        this.conflicts = 0;
        this.networkError = false;
        this.apply(answer.update);
        if (this.queue.length > 0) {
          this.setStatus("saving");
          this.scheduleSave(this.saveDelay());
        } else {
          this.setStatus("saved");
          this.acknowledge();
          this.schedulePull();
        }
      } catch (err) {
        this.onSaveError(err);
      } finally {
        this.inFlight = null;
      }
    })();
    this.inFlight = run;
    return run;
  }

  private onSaveError(err: unknown): void {
    this.networkError = isNetworkError(err);
    const failure = classifySaveError(err);
    switch (failure.kind) {
      case "resend":
        this.conflicts += 1;
        if (this.conflicts <= MAX_IMMEDIATE_RESENDS) {
          this.scheduleSave(0, true);
          return;
        }
        this.retryLater(backoffDelay(++this.failures, this.opts.backoffMs, this.opts.maxBackoffMs));
        return;
      case "wait":
        this.failures += 1;
        this.retryLater(failure.ms);
        return;
      case "backoff":
        this.failures += 1;
        this.retryLater(backoffDelay(this.failures, this.opts.backoffMs, this.opts.maxBackoffMs));
        return;
      case "too-large":
        this.halt("too-large");
        return;
      case "read-only":
        this.halt("read-only");
        this.options.onReadOnly?.(failure.reason);
        return;
      case "stop":
        this.halt("stopped");
        return;
    }
  }

  private retryLater(ms: number): void {
    this.setStatus("retrying");
    this.blockedUntilTimer = true;
    this.scheduleSave(ms, true);
  }

  private halt(status: DocSyncStatus): void {
    this.halted = true;
    this.clearSave();
    this.clearPull();
    this.setStatus(status);
  }

  private async pull(force = false): Promise<void> {
    if (this.halted || this.disposed) return;
    if (!force && !this.visible) return;
    if (!force && (this.inFlight || this.queue.length > 0)) return; // a save pulls too
    try {
      const answer = await this.client.pull(Y.encodeStateVector(this.doc));
      this.apply(answer.update);
      if (this.networkError) {
        this.networkError = false;
        this.emitState();
      }
      if (!this.inFlight) this.acknowledge();
    } catch (err) {
      if (isNetworkError(err) !== this.networkError) {
        this.networkError = isNetworkError(err);
        this.emitState();
      }
      const failure = classifySaveError(err);
      if (failure.kind === "read-only") {
        this.halt("read-only");
        this.options.onReadOnly?.(failure.reason);
        return;
      }
      if (failure.kind === "stop") {
        this.halt("stopped");
        return;
      }
      // Anything else: try again at the next interval.
    }
    this.schedulePull();
  }
}
