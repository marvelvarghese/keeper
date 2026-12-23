/**
 * The outbox (keeper-offline KN-3, design §3): every change to the page tree
 * (create, rename and re-decorate, move, favourite, trash, restore) is an
 * operation stored on the device first and sent to the server after, one at
 * a time, in the order it was made. A document save is not an op: doc-sync
 * and the device's copy of each page (local-doc.ts) carry those.
 *
 *   order      ops are kept in IndexedDB (`keeper:<usr>:<org>`, store
 *              `outbox`) under an auto-increment `seq`, and only the oldest is
 *              ever in flight: a create always lands before a rename of the
 *              same page, a parent before its sub-page.
 *   replay     each op carries an `Idempotency-Key` made when it was
 *              enqueued; a retry after a lost answer sends the same key, and
 *              the edge answers with the stored response for 24 hours
 *              (`apps/api-edge/src/idempotency.ts`). A `page.create` carries
 *              its client-made `pg_` id (KN-1), so it is idempotent past that.
 *   one sender every tab of one person and workspace sends under one Web Lock
 *              (`keeper:outbox:<usr>:<org>`), so two tabs never replay the
 *              same op at once. Ops are re-read from the store inside the
 *              lock, so a tab sends what another tab enqueued.
 *   answers    2xx: done. Network error, 5xx: back off 1, 2, 5, 15, 30 s and
 *              try again. 429: wait `Retry-After`. 401: stop sending until
 *              the person signs in again (nothing is dropped). Any other 4xx
 *              (404, 403, 409, 422): the server refused; the op is dropped,
 *              with every later op that depends on it, and the app rolls its
 *              change back and says so once. A refused op is never retried
 *              under another identity (design §5).
 *
 * Meetings (keeper-meetings KG-10, design §10) ride the same queue: a
 * meeting made on this device is a `page.create` then a `meeting.create`
 * (client `mtg_` id, attached to that page); a chunk recorded offline is an
 * `audio.upload` whose bytes wait in the audio store
 * (`keeper:<usr>:<org>:audio`, lib/meetings/audio-store.ts) and are deleted
 * there once the server answered 2xx; `meeting.stop` and `meeting.enhance`
 * follow the chunks. KG-12: a chunk the desktop app transcribed itself is a
 * `transcript.device` op instead, its segments in the op and no audio kept;
 * it counts as a chunk everywhere an `audio.upload` does (`isChunkOp`). A refused meeting op drops the later ops of that
 * meeting (a refused chunk only itself, or with the chunks after it when the
 * meeting stopped taking audio). Enhance's 503 `llm_not_configured` and 502
 * `enhance_failed` are refusals, not outages; an Enhance that finds the
 * meeting still transcribing waits (`notBefore`) without holding back the
 * ops of other pages behind it.
 *
 * Plain TypeScript: IndexedDB, the lock, the clock and the API are all
 * injected, so tests drive it on fake-indexeddb with a fake client.
 */

import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import type { AudioActivity } from "@saas/contracts/meetings-activity";
import type { SpokenName } from "@saas/contracts/meetings-names";
import {
  isClientMeetingId,
  type CreateMeetingRequest,
  type CreateMeetingResponse,
  type DeviceTranscriptSegment,
  type EnhanceMeetingRequest,
  type EnhanceMeetingResponse,
  type PutDeviceTranscriptRequest,
  type PutDeviceTranscriptResponse,
  type StopMeetingRequest,
  type ConfirmRecordingRequest,
  type RecordingCheckResponse,
  type StopMeetingResponse,
  type UploadAudioChunkResponse,
} from "@saas/contracts/meetings";
import {
  isClientPageId,
  type CreatePageRequest,
  type CreatePageResponse,
  type DeleteFavoriteResponse,
  type PutFavoriteResponse,
  type RestorePageResponse,
  type TrashPageResponse,
  type UpdatePageRequest,
  type UpdatePageResponse,
} from "@saas/contracts/pages";
import { localDataHalted, noteLocalDb } from "./local-registry";

// --- Operations ------------------------------------------------------------------

export type PageOutboxOp =
  | { kind: "page.create"; id: string; parentId: string | null; title: string; afterId?: string; /** KT-3: at the top of this teamspace. */ teamspaceId?: string; /** KG-33: a meeting is made on it next; for this device only, never sent. */ meeting?: true }
  | { kind: "page.update"; id: string; title?: string; icon?: string | null; cover?: string | null }
  | { kind: "page.move"; id: string; parentId: string | null; afterId?: string; beforeId?: string; /** KT-3: to the top of this section (null: the workspace's own). */ teamspaceId?: string | null; /** KG-33: the page holds a meeting; for this device only, never sent. */ meeting?: true }
  | { kind: "favorite.put" | "favorite.delete"; id: string }
  | { kind: "page.trash" | "page.restore"; id: string };

/**
 * A meeting's ops (KG-10). `id` is the meeting (`mtg_…`), `pageId` its page,
 * so the sync indicator and the refusal rules know which page they touch.
 */
export type MeetingOutboxOp =
  /** KG-15: `calendarEvent` when the meeting was made from a calendar event. */
  | { kind: "meeting.create"; id: string; pageId: string; calendarEvent?: MeetingCalendarEvent }
  | { kind: "audio.upload"; id: string; pageId: string; seq: number; durationMs: number; contentType: string; activity?: AudioActivity[]; oneSource?: true; names?: SpokenName[] }
  /**
   * KG-12: a chunk transcribed on the device (the desktop app's whisper.cpp),
   * sent instead of its audio. The segments ride in the op itself (a few KB);
   * the audio is never queued, and leaves the device not at all.
   */
  | {
      kind: "transcript.device";
      id: string;
      pageId: string;
      seq: number;
      durationMs: number;
      segments: DeviceTranscriptSegment[];
      /** KV-2: which source was loud when, for a recording of two. */
      activity?: AudioActivity[];
    }
  | { kind: "meeting.stop"; id: string; pageId: string; day?: string; names?: string[] }
  /** KW-3: what a rule asks before recording, confirmed offline: ahead of the recording. */
  | { kind: "meeting.confirm"; id: string; pageId: string; ruleId: string; version: string }
  | { kind: "meeting.enhance"; id: string; pageId: string; templateId?: string };

export type OutboxOp = PageOutboxOp | MeetingOutboxOp;

export type OutboxOpKind = OutboxOp["kind"];

export function isMeetingOp(op: OutboxOp): op is MeetingOutboxOp {
  return (
    op.kind === "meeting.create" ||
    op.kind === "audio.upload" ||
    op.kind === "transcript.device" ||
    op.kind === "meeting.stop" ||
    op.kind === "meeting.confirm" ||
    op.kind === "meeting.enhance"
  );
}

/** A chunk's op (KG-10's audio, or KG-12's device transcript): what Stop follows. */
export function isChunkOp(op: OutboxOp): op is Extract<MeetingOutboxOp, { kind: "audio.upload" | "transcript.device" }> {
  return op.kind === "audio.upload" || op.kind === "transcript.device";
}

/** The page an op touches: its own id, or a meeting op's page. */
export function opPageId(op: OutboxOp): string {
  return isMeetingOp(op) ? op.pageId : op.id;
}

/** What the app remembers about an op to undo it and to name it in a toast. */
export interface OutboxContext {
  /** The page's title when the op was made, for "Couldn't move 'Trip plan'". */
  label?: string;
  /** The values a `page.update` or `page.move` replaced. */
  before?: { title?: string; icon?: string | null; cover?: string | null; parentId?: string | null; teamspaceId?: string | null };
}

export interface OutboxEntry {
  /** Order of sending; assigned by the store. */
  seq: number;
  op: OutboxOp;
  /** Made at enqueue; the same on every attempt. */
  idempotencyKey: string;
  createdAt: number;
  attempts: number;
  lastError: string | null;
  context: OutboxContext;
  /**
   * Not before this time (ms since the epoch): an Enhance waiting for its
   * meeting's transcript (KG-10). Later ops of other pages go meanwhile.
   */
  notBefore?: number;
}

export type NewOutboxEntry = Omit<OutboxEntry, "seq">;

// --- Where ops are kept ------------------------------------------------------------

export interface OutboxStore {
  /** Append; resolves with the entry and its `seq`. */
  add(entry: NewOutboxEntry): Promise<OutboxEntry>;
  /** Every entry, oldest first. */
  list(): Promise<OutboxEntry[]>;
  /** Rewrite an entry (its attempts and last error). */
  put(entry: OutboxEntry): Promise<void>;
  remove(seqs: readonly number[]): Promise<void>;
}

/** The person-and-workspace database of design §2. */
export function outboxDbName(userId: string, orgId: string): string {
  return `keeper:${userId}:${orgId}`;
}

/** The Web Lock every tab of one person and workspace sends under. */
export function outboxLockName(userId: string, orgId: string): string {
  return `keeper:outbox:${userId}:${orgId}`;
}

export const OUTBOX_STORE = "outbox";
const OUTBOX_DB_VERSION = 1;

/**
 * The outbox in IndexedDB. A connection is opened for each call and closed
 * after it, so sign-out's `deleteDatabase` is never blocked by an idle tab.
 */
export function idbOutboxStore(dbName: string, idb: IDBFactory = globalThis.indexedDB): OutboxStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      if (localDataHalted()) {
        reject(new Error("local data halted for sign-out"));
        return;
      }
      // Noted for sign-out's wipe where `indexedDB.databases()` is missing (KN-4).
      noteLocalDb(dbName);
      const req = idb.open(dbName, OUTBOX_DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(OUTBOX_STORE)) {
          req.result.createObjectStore(OUTBOX_STORE, { keyPath: "seq", autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("outbox database blocked"));
    });
  const run = async <T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest | void): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(OUTBOX_STORE, mode);
        const req = body(tx.objectStore(OUTBOX_STORE));
        tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error("outbox transaction aborted"));
      });
    } finally {
      db.close();
    }
  };
  return {
    async add(entry) {
      const seq = await run<IDBValidKey>("readwrite", (s) => s.add(entry));
      return { ...entry, seq: Number(seq) };
    },
    async list() {
      const all = await run<OutboxEntry[]>("readonly", (s) => s.getAll());
      return [...all].sort((a, b) => a.seq - b.seq);
    },
    put: (entry) => run<void>("readwrite", (s) => void s.put(entry)),
    async remove(seqs) {
      if (seqs.length === 0) return;
      await run<void>("readwrite", (s) => {
        for (const seq of seqs) s.delete(seq);
      });
    },
  };
}

/** Kept in memory only: before the person is known, or without IndexedDB. */
export class MemoryOutboxStore implements OutboxStore {
  private entries: OutboxEntry[] = [];
  private next = 1;
  async add(entry: NewOutboxEntry): Promise<OutboxEntry> {
    const stored = { ...entry, seq: this.next++ };
    this.entries.push(stored);
    return { ...stored };
  }
  async list(): Promise<OutboxEntry[]> {
    return this.entries.map((e) => ({ ...e }));
  }
  async put(entry: OutboxEntry): Promise<void> {
    this.entries = this.entries.map((e) => (e.seq === entry.seq ? { ...entry } : e));
  }
  async remove(seqs: readonly number[]): Promise<void> {
    const drop = new Set(seqs);
    this.entries = this.entries.filter((e) => !drop.has(e.seq));
  }
}

/**
 * IndexedDB, or memory once IndexedDB has failed (a private window that
 * refuses it, a full disk): changes still go to the server, in order, but
 * do not outlive the tab.
 */
export function withMemoryFallback(primary: OutboxStore): OutboxStore {
  const memory = new MemoryOutboxStore();
  let failed = false;
  const use = async <T>(run: (s: OutboxStore) => Promise<T>): Promise<T> => {
    if (!failed) {
      try {
        return await run(primary);
      } catch {
        failed = true;
      }
    }
    return run(memory);
  };
  return {
    add: (entry) => use((s) => s.add(entry)),
    list: () => use((s) => s.list()),
    put: (entry) => use((s) => s.put(entry)),
    remove: (seqs) => use((s) => s.remove(seqs)),
  };
}

// --- One sender across tabs ----------------------------------------------------------

/** The part of the Web Locks API the outbox uses. */
export interface OutboxLocks {
  /** Run `body` holding the exclusive lock `name`, waiting for it if another holds it. */
  request<T>(name: string, body: () => Promise<T>): Promise<T>;
}

interface LockManagerLike {
  request(name: string, options: { mode: "exclusive" }, callback: () => Promise<unknown>): Promise<unknown>;
}

/** `navigator.locks`, when the browser has it. */
export function webLocks(locks: LockManagerLike | undefined | null): OutboxLocks | null {
  if (!locks || typeof locks.request !== "function") return null;
  return {
    request: <T>(name: string, body: () => Promise<T>) => locks.request(name, { mode: "exclusive" }, body) as Promise<T>,
  };
}

/**
 * Locks within one JavaScript realm: the fallback where the Web Locks API is
 * missing (two tabs may then both send an op; its Idempotency-Key makes the
 * second a replay), and the tests' stand-in for `navigator.locks`.
 */
export class InProcessLocks implements OutboxLocks {
  private readonly tails = new Map<string, Promise<unknown>>();
  request<T>(name: string, body: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(name) ?? Promise.resolve();
    const run = prev.then(body, body);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(name, tail);
    void tail.then(() => {
      if (this.tails.get(name) === tail) this.tails.delete(name);
    });
    return run;
  }
}

// --- The server's answers -----------------------------------------------------------

/** Waits between attempts after a network error or a 5xx: 1, 2, 5, 15, then 30 s. */
export const OUTBOX_BACKOFF_MS = [1000, 2000, 5000, 15000, 30000] as const;

export function backoffMs(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), OUTBOX_BACKOFF_MS.length) - 1;
  return OUTBOX_BACKOFF_MS[i]!;
}

export type OutboxFailure =
  /** No network, or the server failed: the same op again after `ms`. */
  | { kind: "retry"; ms: number; network: boolean }
  /** 429: the same op again after the server's `Retry-After`. */
  | { kind: "wait"; ms: number }
  /** 401: stop until signed in again. */
  | { kind: "unauthenticated" }
  /** The server said no: drop it and roll it back. */
  | { kind: "refused"; status: number; code: string };

interface ErrorShape {
  status?: unknown;
  code?: unknown;
  retryAfterSeconds?: unknown;
  details?: unknown;
}

/** What to do about an error from sending an op that has failed `attempts` times. */
export function classifyOutboxError(err: unknown, attempts: number): OutboxFailure {
  const e = (err ?? {}) as ErrorShape;
  const status = typeof e.status === "number" ? e.status : null;
  const code = typeof e.code === "string" ? e.code : "";
  // No status: fetch threw (offline, DNS, CORS on a dropped connection).
  if (status === null) return { kind: "retry", ms: backoffMs(attempts), network: true };
  if (status === 429 || code === "rate_limited") {
    const details = (e.details ?? {}) as { retryAfterSeconds?: unknown };
    const s =
      typeof e.retryAfterSeconds === "number" && e.retryAfterSeconds > 0
        ? e.retryAfterSeconds
        : typeof details.retryAfterSeconds === "number" && details.retryAfterSeconds > 0
          ? details.retryAfterSeconds
          : null;
    return { kind: "wait", ms: s !== null ? s * 1000 : backoffMs(attempts) };
  }
  if (status === 401) return { kind: "unauthenticated" };
  if (status >= 500 || status === 408) return { kind: "retry", ms: backoffMs(attempts), network: false };
  return { kind: "refused", status, code: code || `http_${status}` };
}

/**
 * The later ops that cannot apply once `failed` was refused: everything about
 * a page whose creation was refused or that the server says is gone (404), a
 * page created under such a page (and, in turn, its own sub-pages), and a
 * move into one. Other refusals (a move that would make a cycle, a rename
 * refused with 409) leave later ops alone.
 *
 * Meetings (KG-10): a meeting whose create was refused, or that the server
 * says is gone (404, 403) — or whose page is dead — takes every later op of
 * that meeting with it. A chunk refused with 409 (the meeting no longer takes
 * audio) takes the later chunks of that meeting, not its Stop or Enhance; any
 * other refused chunk (one too large, one lost from the device) only itself.
 */
export function dependentsOf(failed: OutboxEntry, later: readonly OutboxEntry[], status: number): OutboxEntry[] {
  const dead = new Set<string>();
  const deadMeetings = new Set<string>();
  const closedMeetings = new Set<string>();
  const f = failed.op;
  if (isMeetingOp(f)) {
    // KW-4: an Enhance the workspace turned off says nothing of the meeting.
    const own = f.kind === "meeting.enhance" && status === 403;
    if (!own && (f.kind === "meeting.create" || status === 404 || status === 403)) deadMeetings.add(f.id);
    else if (isChunkOp(f) && status === 409) closedMeetings.add(f.id);
  } else if (f.kind === "page.create" || status === 404) {
    dead.add(f.id);
  }
  if (dead.size === 0 && deadMeetings.size === 0 && closedMeetings.size === 0) return [];
  const out: OutboxEntry[] = [];
  for (const entry of later) {
    const op = entry.op;
    if (isMeetingOp(op)) {
      if (deadMeetings.has(op.id) || dead.has(op.pageId)) {
        out.push(entry);
        deadMeetings.add(op.id);
      } else if (isChunkOp(op) && closedMeetings.has(op.id)) {
        out.push(entry);
      }
      continue;
    }
    if (dead.has(op.id)) {
      out.push(entry);
      continue;
    }
    if ((op.kind === "page.create" || op.kind === "page.move") && op.parentId !== null && dead.has(op.parentId)) {
      out.push(entry);
      if (op.kind === "page.create") dead.add(op.id);
    }
  }
  return out;
}

/** An Enhance found its meeting still recording or transcribing: ask again after this. */
export const ENHANCE_WAIT_MS = 15_000;
/** How many times an Enhance waits for the transcript (an hour at 15 s) before it gives up. */
export const ENHANCE_MAX_WAITS = 240;

/** What to do about an error from sending `entry` (its `attempts` include this one). */
export function classifyEntryError(entry: OutboxEntry, err: unknown, attempts: number): OutboxFailure | { kind: "later"; ms: number } {
  const e = (err ?? {}) as ErrorShape;
  const code = typeof e.code === "string" ? e.code : "";
  const status = typeof e.status === "number" ? e.status : null;
  if (entry.op.kind === "meeting.enhance") {
    // Stage has no LLM key; a model that failed costs a run each try. Neither
    // is an outage the queue should wait out: say so once, go on.
    if (code === "llm_not_configured") return { kind: "refused", status: status ?? 503, code };
    if (code === "enhance_failed") return { kind: "refused", status: status ?? 502, code };
    const details = (e.details ?? {}) as { state?: unknown };
    if (status === 409 && code === "conflict" && (details.state === "transcribing" || details.state === "recording")) {
      if (attempts > ENHANCE_MAX_WAITS) return { kind: "refused", status, code: "transcript_not_ready" };
      return { kind: "later", ms: ENHANCE_WAIT_MS };
    }
  }
  return classifyOutboxError(err, attempts);
}

/** The chunk's bytes are no longer on the device (the browser evicted them). */
export class AudioMissingError extends Error {
  readonly code = "audio_missing";
  readonly status = 410;
  constructor(readonly meetingId: string, readonly seq: number) {
    super("The recorded audio is no longer on this device");
    this.name = "AudioMissingError";
  }
}

/** A meeting op with no meetings client to send it (never in the app). */
class NoMeetingsClientError extends Error {
  readonly code = "unsupported_op";
  readonly status = 400;
}

// --- Sending -------------------------------------------------------------------------

export interface OutboxRequestOptions {
  idempotencyKey: string;
}

/** The SDK's `client.pages`, as far as the outbox uses it. */
export interface OutboxPagesClient {
  create(orgId: string, body: CreatePageRequest, opts: OutboxRequestOptions): Promise<CreatePageResponse>;
  update(orgId: string, pageId: string, body: UpdatePageRequest, opts: OutboxRequestOptions): Promise<UpdatePageResponse>;
  trash(orgId: string, pageId: string, opts: OutboxRequestOptions): Promise<TrashPageResponse>;
  restore(orgId: string, pageId: string, opts: OutboxRequestOptions): Promise<RestorePageResponse>;
  addFavorite(orgId: string, pageId: string, opts: OutboxRequestOptions): Promise<PutFavoriteResponse>;
  removeFavorite(orgId: string, pageId: string, opts: OutboxRequestOptions): Promise<DeleteFavoriteResponse>;
}

/** The SDK's `client.meetings`, as far as the outbox uses it (KG-10). */
export interface OutboxMeetingsClient {
  create(orgId: string, body: CreateMeetingRequest, opts: OutboxRequestOptions): Promise<CreateMeetingResponse>;
  uploadAudio(
    orgId: string,
    meetingId: string,
    seq: number,
    body: Blob | Uint8Array | ArrayBuffer,
    audio: { durationMs: number; contentType: string; activity?: readonly AudioActivity[]; oneSource?: boolean; names?: readonly SpokenName[] },
    opts: OutboxRequestOptions,
  ): Promise<UploadAudioChunkResponse>;
  stop(orgId: string, meetingId: string, opts: OutboxRequestOptions, body?: StopMeetingRequest): Promise<StopMeetingResponse>;
  /** KW-3. */
  confirmRecording(orgId: string, meetingId: string, body: ConfirmRecordingRequest, opts: OutboxRequestOptions): Promise<RecordingCheckResponse>;
  /** KG-12. */
  putDeviceTranscript(
    orgId: string,
    meetingId: string,
    chunkSeq: number,
    body: PutDeviceTranscriptRequest,
    opts: OutboxRequestOptions,
  ): Promise<PutDeviceTranscriptResponse>;
  enhance(orgId: string, meetingId: string, body: EnhanceMeetingRequest, opts: OutboxRequestOptions): Promise<EnhanceMeetingResponse>;
}

/** Where an `audio.upload` op reads its bytes, and drops them once sent. */
export interface OutboxAudioSource {
  get(meetingId: string, seq: number): Promise<{ bytes: ArrayBuffer; contentType: string } | null>;
  remove(meetingId: string, seq: number): Promise<void>;
}

export type OutboxResult =
  | CreatePageResponse
  | UpdatePageResponse
  | TrashPageResponse
  | RestorePageResponse
  | PutFavoriteResponse
  | DeleteFavoriteResponse
  | CreateMeetingResponse
  | UploadAudioChunkResponse
  | PutDeviceTranscriptResponse
  | StopMeetingResponse
  | RecordingCheckResponse
  | EnhanceMeetingResponse;

/** The clients an op may need: pages always; meetings and the audio for KG-10's ops. */
export interface OutboxClients {
  pages: OutboxPagesClient;
  meetings?: OutboxMeetingsClient | undefined;
  audio?: OutboxAudioSource | undefined;
}

/** One op as the request it is. */
export function sendOp(clients: OutboxPagesClient | OutboxClients, orgId: string, entry: OutboxEntry): Promise<OutboxResult> {
  const all: OutboxClients = "pages" in clients ? clients : { pages: clients };
  const op = entry.op;
  if (isMeetingOp(op)) return sendMeetingOp(all, orgId, op, entry.idempotencyKey);
  const client = all.pages;
  const opts = { idempotencyKey: entry.idempotencyKey };
  switch (op.kind) {
    case "page.create": {
      const body: CreatePageRequest = { id: op.id, parentId: op.parentId, title: op.title };
      if (op.afterId !== undefined) body.afterId = op.afterId;
      if (op.teamspaceId !== undefined) body.teamspaceId = op.teamspaceId;
      return client.create(orgId, body, opts);
    }
    case "page.update": {
      const body: UpdatePageRequest = {};
      if (op.title !== undefined) body.title = op.title;
      if (op.icon !== undefined) body.icon = op.icon;
      if (op.cover !== undefined) body.cover = op.cover;
      return client.update(orgId, op.id, body, opts);
    }
    case "page.move": {
      const body: UpdatePageRequest = op.teamspaceId !== undefined ? { teamspaceId: op.teamspaceId } : { parentId: op.parentId };
      if (op.afterId !== undefined) body.afterId = op.afterId;
      if (op.beforeId !== undefined) body.beforeId = op.beforeId;
      return client.update(orgId, op.id, body, opts);
    }
    case "page.trash":
      return client.trash(orgId, op.id, opts);
    case "page.restore":
      return client.restore(orgId, op.id, opts);
    case "favorite.put":
      return client.addFavorite(orgId, op.id, opts);
    case "favorite.delete":
      return client.removeFavorite(orgId, op.id, opts);
  }
}

async function sendMeetingOp(
  clients: OutboxClients,
  orgId: string,
  op: MeetingOutboxOp,
  idempotencyKey: string,
): Promise<OutboxResult> {
  const meetings = clients.meetings;
  if (!meetings) throw new NoMeetingsClientError("No meetings client");
  const opts = { idempotencyKey };
  switch (op.kind) {
    case "meeting.create":
      return meetings.create(
        orgId,
        op.calendarEvent ? { id: op.id, pageId: op.pageId, calendarEvent: op.calendarEvent } : { id: op.id, pageId: op.pageId },
        opts,
      );
    case "audio.upload": {
      const stored = clients.audio ? await clients.audio.get(op.id, op.seq) : null;
      if (!stored) throw new AudioMissingError(op.id, op.seq);
      const result = await meetings.uploadAudio(
        orgId,
        op.id,
        op.seq,
        new Uint8Array(stored.bytes),
        { durationMs: op.durationMs, contentType: op.contentType || stored.contentType, ...(op.activity ? { activity: op.activity } : {}), ...(op.oneSource ? { oneSource: true } : {}), ...(op.names ? { names: op.names } : {}) },
        opts,
      );
      // The server has it: the device need not keep it. A failed delete
      // leaves bytes no op refers to; the next start sweeps them.
      await clients.audio?.remove(op.id, op.seq).catch(() => undefined);
      return result;
    }
    case "transcript.device":
      // KG-12: idempotent per chunk on the server as well as by its key.
      return meetings.putDeviceTranscript(orgId, op.id, op.seq, { durationMs: op.durationMs, segments: op.segments, ...(op.activity ? { activity: op.activity } : {}) }, opts);
    case "meeting.confirm":
      return meetings.confirmRecording(orgId, op.id, { ruleId: op.ruleId, version: op.version }, opts);
    case "meeting.stop":
      return meetings.stop(orgId, op.id, opts, { ...(op.day ? { day: op.day } : {}), ...(op.names ? { names: op.names } : {}) });
    case "meeting.enhance": {
      const body: EnhanceMeetingRequest = {};
      if (op.templateId !== undefined) body.templateId = op.templateId;
      return meetings.enhance(orgId, op.id, body, opts);
    }
  }
}

/** A new meeting id the client chooses (KG-10): a v4 UUID as `mtg_<32 hex>`. */
export function newClientMeetingId(uuid: () => string = () => globalThis.crypto.randomUUID()): string {
  const id = `mtg_${uuid().replace(/-/g, "").toLowerCase()}`;
  if (!isClientMeetingId(id)) throw new Error("crypto.randomUUID did not give a v4 UUID");
  return id;
}

/** A new page id the client chooses (KN-1): a v4 UUID as `pg_<32 hex>`. */
export function newClientPageId(uuid: () => string = () => globalThis.crypto.randomUUID()): string {
  const id = `pg_${uuid().replace(/-/g, "").toLowerCase()}`;
  if (!isClientPageId(id)) throw new Error("crypto.randomUUID did not give a v4 UUID");
  return id;
}

/** What the indicator and the app read. */
export interface OutboxState {
  /** Ops not yet acknowledged, as last read from the store. */
  pending: number;
  /** The pages they touch. */
  pageIds: string[];
  /** The last attempt failed for want of a network. */
  networkError: boolean;
  /** A 401 stopped sending. */
  blocked: boolean;
}

export interface OutboxClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface OutboxOptions {
  orgId: string;
  store: OutboxStore;
  client: OutboxPagesClient;
  /** KG-10: `client.meetings`, for the meeting ops. */
  meetings?: OutboxMeetingsClient;
  /** KG-10: where `audio.upload` reads its bytes (and deletes them once sent). */
  audio?: OutboxAudioSource;
  locks: OutboxLocks;
  lockName: string;
  /** The Idempotency-Key of a new op. */
  newKey?: () => string;
  now?: () => number;
  clock?: OutboxClock;
  /** Whether the browser is online; nothing is attempted while it says no. */
  online?: () => boolean;
  onApplied?: (entry: OutboxEntry, result: OutboxResult) => void;
  /** `failed` was refused; `dropped` are the later ops that went with it. */
  onRefused?: (failed: OutboxEntry, error: unknown, dropped: OutboxEntry[]) => void;
  onState?: (state: OutboxState) => void;
}

/** A page (or, KG-10, a meeting) whose create was refused, as callers waiting on it see it. */
export class PageCreateRefusedError extends Error {
  readonly code = "not_found";
  readonly status = 404;
  constructor(readonly pageId: string) {
    super("The page was not created");
    this.name = "PageCreateRefusedError";
  }
}

/** Waiting on a create while the browser is offline. Looks like a network error to callers. */
export class OutboxOfflineError extends TypeError {
  constructor() {
    super("Offline: the page has not reached the server yet");
    this.name = "TypeError";
  }
}

interface Waiter {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

const realClock: OutboxClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class Outbox {
  private readonly opts: OutboxOptions;
  private readonly clock: OutboxClock;
  private running: Promise<void> | null = null;
  private again = false;
  private disposed = false;
  private blocked = false;
  private networkError = false;
  private sleeping: { handle: unknown; wake: () => void; deferred: boolean } | null = null;
  private readonly creates = new Map<string, Waiter>();
  private inFlightAdds = 0;
  private state: OutboxState = { pending: 0, pageIds: [], networkError: false, blocked: false };
  private lastEntries: OutboxEntry[] = [];

  private markLoaded!: () => void;
  private readonly loaded = new Promise<void>((resolve) => {
    this.markLoaded = resolve;
  });

  constructor(opts: OutboxOptions) {
    this.opts = opts;
    this.clock = opts.clock ?? realClock;
  }

  /** Read what the store holds (ops left by an earlier session or another tab). */
  async load(): Promise<OutboxState> {
    try {
      this.observe(await this.opts.store.list());
      return this.state;
    } finally {
      this.markLoaded();
    }
  }

  /** Resolves once `load` has read the store (or failed to). */
  whenLoaded(): Promise<void> {
    return this.loaded;
  }

  get currentState(): OutboxState {
    return this.state;
  }

  /** The ops waiting, oldest first, as last read from the store. */
  get waiting(): readonly OutboxEntry[] {
    return this.lastEntries;
  }

  /**
   * Store an op and start sending. Resolves once it is on the device (not
   * when the server has it).
   */
  async enqueue(op: OutboxOp, context: OutboxContext = {}, opts: { idempotencyKey?: string } = {}): Promise<OutboxEntry> {
    if (op.kind === "page.create" && !isClientPageId(op.id)) throw new Error(`Not a client page id: ${op.id}`);
    if (op.kind === "meeting.create" && !isClientMeetingId(op.id)) throw new Error(`Not a client meeting id: ${op.id}`);
    this.waiter(createdId(op));
    this.inFlightAdds++;
    let entry: OutboxEntry;
    try {
      entry = await this.opts.store.add({
        op,
        // A chunk whose direct upload failed keeps the key it was sent with,
        // so a send that did arrive is replayed, not repeated (KG-10).
        idempotencyKey: opts.idempotencyKey ?? (this.opts.newKey ?? defaultKey)(),
        createdAt: (this.opts.now ?? Date.now)(),
        attempts: 0,
        lastError: null,
        context,
      });
    } finally {
      this.inFlightAdds--;
    }
    this.observe(await this.opts.store.list());
    if (this.sleeping?.deferred) this.retryNow();
    else void this.flush();
    return entry;
  }

  /** Whether a page's (or a meeting's) create is still waiting to be sent (from this tab's last look). */
  isPendingCreate(pageId: string): boolean {
    return this.creates.has(pageId);
  }

  /** Whether any op of this meeting is still waiting (from this tab's last look). */
  hasPendingMeetingOps(meetingId: string): boolean {
    return this.lastEntries.some((e) => isMeetingOp(e.op) && e.op.id === meetingId);
  }

  /**
   * Resolves at once for a page the server already has, else when its create
   * lands; rejects with `PageCreateRefusedError` if it is refused. Callers
   * that must not wait offline pass `failOffline: true` to be told at once.
   */
  whenCreated(pageId: string, opts: { failOffline?: boolean } = {}): Promise<void> {
    const w = this.creates.get(pageId);
    if (!w) return Promise.resolve();
    if (opts.failOffline && !this.isOnline()) return Promise.reject(new OutboxOfflineError());
    return w.promise;
  }

  /**
   * Send what is waiting, one op at a time, holding the lock. One run at a
   * time in this tab; a call during a run makes it look again at the end.
   */
  flush(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const run = async () => {
      do {
        this.again = false;
        if (this.blocked || !this.isOnline()) {
          if (!this.isOnline()) this.setNetworkError(true);
          break;
        }
        await this.opts.locks.request(this.opts.lockName, () => this.drain());
      } while (this.again && !this.disposed);
    };
    // Cleared after it is set, even when the run ends without awaiting.
    const running: Promise<void> = run().finally(() => {
      if (this.running === running) this.running = null;
    });
    this.running = running;
    return running;
  }

  /** The network is back (or the person asked): stop waiting and send now. */
  retryNow(): void {
    if (this.sleeping) {
      const { handle, wake } = this.sleeping;
      this.clock.clearTimeout(handle);
      wake();
    } else {
      void this.flush();
    }
  }

  /** Signed in again after a 401. */
  resume(): void {
    if (!this.blocked) return;
    this.blocked = false;
    this.emit();
    void this.flush();
  }

  /**
   * Stop. Anyone waiting on a create is let go (the outbox that replaces this
   * one, for the same workspace, answers them again: outbox-runtime.ts).
   */
  dispose(): void {
    this.disposed = true;
    this.markLoaded();
    for (const w of this.creates.values()) w.resolve();
    this.creates.clear();
    if (this.sleeping) {
      this.clock.clearTimeout(this.sleeping.handle);
      this.sleeping.wake();
    }
  }

  // --- internals ---

  private isOnline(): boolean {
    return this.opts.online ? this.opts.online() : true;
  }

  private async drain(): Promise<void> {
    const { store, orgId } = this.opts;
    const clients: OutboxClients = { pages: this.opts.client, meetings: this.opts.meetings, audio: this.opts.audio };
    while (!this.disposed && !this.blocked) {
      const entries = await store.list();
      this.observe(entries);
      if (entries.length === 0) {
        this.setNetworkError(false);
        break;
      }
      if (!this.isOnline()) {
        this.setNetworkError(true);
        break;
      }
      const now = (this.opts.now ?? Date.now)();
      const index = nextReady(entries, now);
      if (index < 0) {
        // Only Enhances waiting for their transcript are left: wait for the first.
        const due = Math.min(...entries.map((e) => e.notBefore ?? now));
        await this.sleep(Math.max(0, due - now), true);
        continue;
      }
      const head = entries[index]!;
      let result: OutboxResult;
      try {
        result = await sendOp(clients, orgId, head);
      } catch (err) {
        const attempts = head.attempts + 1;
        const failure = classifyEntryError(head, err, attempts);
        if (failure.kind === "later") {
          // A new key: the edge stores a 4xx for 24 h under the old one and
          // would answer the same 409 to every try. Nothing ran (it was
          // refused), so the new key cannot make a second Enhance.
          await store.put({
            ...head,
            attempts,
            lastError: describe(err),
            notBefore: now + failure.ms,
            idempotencyKey: (this.opts.newKey ?? defaultKey)(),
          });
          this.setNetworkError(false);
          continue;
        }
        if (failure.kind === "refused") {
          const dropped = dependentsOf(head, entries.slice(index + 1), failure.status);
          await store.remove([head.seq, ...dropped.map((d) => d.seq)]);
          for (const e of [head, ...dropped]) this.settleCreate(e, err);
          await this.releaseAudio([head, ...dropped]);
          this.observe(await store.list());
          this.opts.onRefused?.(head, err, dropped);
          continue;
        }
        if (failure.kind === "unauthenticated") {
          this.blocked = true;
          await store.put({ ...head, attempts, lastError: "unauthenticated" });
          this.emit();
          break;
        }
        await store.put({ ...head, attempts, lastError: describe(err) });
        this.setNetworkError(failure.kind === "retry" && failure.network);
        await this.sleep(failure.ms);
        continue;
      }
      await store.remove([head.seq]);
      this.setNetworkError(false);
      this.settleCreate(head, null);
      this.observe(await store.list());
      this.opts.onApplied?.(head, result);
    }
  }

  /** Delete the bytes of chunks whose ops were dropped: nothing will send them. */
  private async releaseAudio(entries: readonly OutboxEntry[]): Promise<void> {
    const audio = this.opts.audio;
    if (!audio) return;
    for (const { op } of entries) {
      if (op.kind === "audio.upload") await audio.remove(op.id, op.seq).catch(() => undefined);
    }
  }

  /** `deferred`: waiting only on Enhances, so a new op wakes it (a back-off is never cut short by one). */
  private sleep(ms: number, deferred = false): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = () => {
        this.sleeping = null;
        resolve();
      };
      const handle = this.clock.setTimeout(wake, ms);
      this.sleeping = { handle, wake, deferred };
    });
  }

  private waiter(pageId: string | null): void {
    if (!pageId || this.creates.has(pageId)) return;
    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Nobody may be waiting; a refusal must not be an unhandled rejection.
    promise.catch(() => undefined);
    this.creates.set(pageId, { promise, resolve, reject });
  }

  private settleCreate(entry: OutboxEntry, err: unknown): void {
    const id = createdId(entry.op);
    if (!id) return;
    const w = this.creates.get(id);
    if (!w) return;
    this.creates.delete(id);
    if (err === null) w.resolve();
    else w.reject(new PageCreateRefusedError(id));
  }

  /** Bring the waiters and the state in line with what the store holds. */
  private observe(entries: readonly OutboxEntry[]): void {
    const pendingCreates = new Set<string>();
    for (const e of entries) {
      const id = createdId(e.op);
      if (id) {
        pendingCreates.add(id);
        this.waiter(id);
      }
    }
    // Sent by another tab meanwhile. (While this tab is still writing an op,
    // its create may not be in `entries` yet: wait for the next look.)
    if (this.inFlightAdds === 0) {
      for (const [id, w] of [...this.creates]) {
        if (pendingCreates.has(id)) continue;
        this.creates.delete(id);
        w.resolve();
      }
    }
    this.lastEntries = [...entries];
    const pageIds = [...new Set(entries.map((e) => opPageId(e.op)))];
    this.state = { pending: entries.length, pageIds, networkError: this.networkError, blocked: this.blocked };
    this.opts.onState?.(this.state);
  }

  private setNetworkError(value: boolean): void {
    if (this.networkError === value) return;
    this.networkError = value;
    this.emit();
  }

  private emit(): void {
    this.state = { ...this.state, networkError: this.networkError, blocked: this.blocked };
    this.opts.onState?.(this.state);
  }
}

/** The id an op creates (a page, or a meeting), whose waiters `whenCreated` answers. */
function createdId(op: OutboxOp): string | null {
  return op.kind === "page.create" || op.kind === "meeting.create" ? op.id : null;
}

/**
 * The index of the op to send next: the oldest, unless it is an Enhance
 * waiting (`notBefore`) for its transcript. Then the next op that touches
 * neither that meeting nor its page goes first; -1 when none may go yet.
 */
export function nextReady(entries: readonly OutboxEntry[], now: number): number {
  const heldMeetings = new Set<string>();
  const heldPages = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const meetingId = isMeetingOp(e.op) ? e.op.id : null;
    const pageId = opPageId(e.op);
    if ((meetingId && heldMeetings.has(meetingId)) || heldPages.has(pageId)) continue;
    if (e.notBefore !== undefined && e.notBefore > now) {
      if (meetingId) heldMeetings.add(meetingId);
      heldPages.add(pageId);
      continue;
    }
    return i;
  }
  return -1;
}

function defaultKey(): string {
  return `kn-${globalThis.crypto.randomUUID()}`;
}

function describe(err: unknown): string {
  const e = (err ?? {}) as { code?: unknown; status?: unknown; message?: unknown };
  if (typeof e.code === "string") return e.code;
  if (typeof e.status === "number") return `http_${e.status}`;
  return typeof e.message === "string" && e.message ? e.message.slice(0, 200) : "network";
}
