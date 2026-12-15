/**
 * Recorded audio waiting on this device (keeper-meetings KG-10, design §10).
 *
 * A chunk recorded while the device is offline (or whose upload failed for
 * want of a network) is kept here until the outbox's `audio.upload` op for it
 * gets a 2xx, then deleted. One IndexedDB database per person and workspace,
 * `keeper:<usr>:<org>:audio`, with two stores keyed by `[meetingId, seq]` —
 * `chunks` (the bytes) and `meta` (size and duration: what the usage check and
 * the sweep read, so they never load audio). Its own database, not a store in
 * the outbox's (a version bump there strands tabs on an older build, KN-4).
 *
 *   - Opened through `noteLocalDb` first, and never once sign-out has halted
 *     local data (`localDataHalted`), so the wipe always finds it and nothing
 *     recreates it after (STATE.md §7, KN-4).
 *   - A connection per call, closed after it, so sign-out's `deleteDatabase`
 *     is never blocked by an idle tab.
 *   - Bytes are stored as an ArrayBuffer, not a Blob: every engine clones an
 *     ArrayBuffer into IndexedDB (older Safari did not store Blobs).
 *   - Bounded: at most `AUDIO_CAP_BYTES` (500 MB) or `AUDIO_CAP_MS` (6 h) of
 *     audio waits on a device; the recorder is told before it would exceed it.
 *
 * Plain TypeScript; IndexedDB is injected (tests use fake-indexeddb).
 */

import { localDataHalted, noteLocalDb } from "../local-registry";

/** One chunk as it waits on the device. */
export interface StoredAudioChunk {
  meetingId: string;
  seq: number;
  bytes: ArrayBuffer;
  durationMs: number;
  contentType: string;
  createdAt: number;
}

/** A chunk without its bytes. */
export interface AudioChunkMeta {
  meetingId: string;
  seq: number;
  size: number;
  durationMs: number;
  contentType: string;
  createdAt: number;
}

export interface AudioUsage {
  /** Chunks waiting. */
  count: number;
  bytes: number;
  durationMs: number;
}

export interface AudioStore {
  put(chunk: StoredAudioChunk): Promise<void>;
  get(meetingId: string, seq: number): Promise<StoredAudioChunk | null>;
  remove(meetingId: string, seq: number): Promise<void>;
  /** What waits, in total. */
  usage(): Promise<AudioUsage>;
  /** Every chunk, without its bytes. */
  list(): Promise<AudioChunkMeta[]>;
}

/** The most audio kept on a device: 500 MB … */
export const AUDIO_CAP_BYTES = 500 * 1024 * 1024;
/** … or six hours, whichever comes first. */
export const AUDIO_CAP_MS = 6 * 60 * 60 * 1000;

export interface AudioCaps {
  bytes: number;
  ms: number;
}

export const DEFAULT_AUDIO_CAPS: AudioCaps = { bytes: AUDIO_CAP_BYTES, ms: AUDIO_CAP_MS };

/** The device holds as much audio as it may: the chunk is not kept. */
export class AudioStoreFullError extends Error {
  readonly code = "device_full";
  constructor() {
    super("This device holds as much recorded audio as it may");
    this.name = "AudioStoreFullError";
  }
}

/** Whether a chunk of `bytes` and `durationMs` fits beside what `usage` holds. */
export function hasRoomFor(usage: AudioUsage, chunk: { bytes: number; durationMs: number }, caps = DEFAULT_AUDIO_CAPS): boolean {
  return usage.bytes + chunk.bytes <= caps.bytes && usage.durationMs + chunk.durationMs <= caps.ms;
}

/** `keeper:<usr>:<org>:audio` */
export function audioDbName(userId: string, orgId: string): string {
  return `keeper:${userId}:${orgId}:audio`;
}

/** The bytes, by `[meetingId, seq]`. */
export const AUDIO_STORE = "chunks";
/** What each chunk is, without its bytes, by the same key. */
export const AUDIO_META_STORE = "meta";
const AUDIO_DB_VERSION = 1;

export function idbAudioStore(dbName: string, idb: IDBFactory = globalThis.indexedDB): AudioStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      if (localDataHalted()) {
        reject(new Error("local data halted for sign-out"));
        return;
      }
      // Noted for sign-out's wipe where `indexedDB.databases()` is missing (KN-4).
      noteLocalDb(dbName);
      const req = idb.open(dbName, AUDIO_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE, { keyPath: ["meetingId", "seq"] });
        if (!db.objectStoreNames.contains(AUDIO_META_STORE)) {
          db.createObjectStore(AUDIO_META_STORE, { keyPath: ["meetingId", "seq"] });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("audio database blocked"));
    });
  const run = async <T>(names: string[], mode: IDBTransactionMode, body: (tx: IDBTransaction) => IDBRequest | void): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(names, mode);
        const req = body(tx);
        tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error("audio transaction aborted"));
      });
    } finally {
      db.close();
    }
  };
  const both = [AUDIO_STORE, AUDIO_META_STORE];
  const list = () => run<AudioChunkMeta[]>([AUDIO_META_STORE], "readonly", (tx) => tx.objectStore(AUDIO_META_STORE).getAll());
  return {
    put: (chunk) =>
      run<void>(both, "readwrite", (tx) => {
        tx.objectStore(AUDIO_STORE).put(chunk);
        tx.objectStore(AUDIO_META_STORE).put(metaOf(chunk));
      }),
    async get(meetingId, seq) {
      const found = await run<StoredAudioChunk | undefined>([AUDIO_STORE], "readonly", (tx) =>
        tx.objectStore(AUDIO_STORE).get([meetingId, seq]),
      );
      return found ?? null;
    },
    remove: (meetingId, seq) =>
      run<void>(both, "readwrite", (tx) => {
        tx.objectStore(AUDIO_STORE).delete([meetingId, seq]);
        tx.objectStore(AUDIO_META_STORE).delete([meetingId, seq]);
      }),
    async usage() {
      return usageOf(await list());
    },
    list,
  };
}

function metaOf(c: StoredAudioChunk): AudioChunkMeta {
  return {
    meetingId: c.meetingId,
    seq: c.seq,
    size: c.bytes.byteLength,
    durationMs: c.durationMs,
    contentType: c.contentType,
    createdAt: c.createdAt,
  };
}

function usageOf(chunks: readonly AudioChunkMeta[]): AudioUsage {
  let bytes = 0;
  let durationMs = 0;
  for (const c of chunks) {
    bytes += c.size;
    durationMs += c.durationMs;
  }
  return { count: chunks.length, bytes, durationMs };
}

/** In memory: before the person is known, without IndexedDB, and in tests. */
export class MemoryAudioStore implements AudioStore {
  private readonly chunks = new Map<string, StoredAudioChunk>();
  private key(meetingId: string, seq: number): string {
    return `${meetingId}\u0000${seq}`;
  }
  async put(chunk: StoredAudioChunk): Promise<void> {
    this.chunks.set(this.key(chunk.meetingId, chunk.seq), chunk);
  }
  async get(meetingId: string, seq: number): Promise<StoredAudioChunk | null> {
    return this.chunks.get(this.key(meetingId, seq)) ?? null;
  }
  async remove(meetingId: string, seq: number): Promise<void> {
    this.chunks.delete(this.key(meetingId, seq));
  }
  async usage(): Promise<AudioUsage> {
    return usageOf(await this.list());
  }
  async list(): Promise<AudioChunkMeta[]> {
    return [...this.chunks.values()].map(metaOf);
  }
}

/**
 * Keep a chunk, if the device has room for it; else `AudioStoreFullError`.
 * Two chunks written at once may together pass the cap by one chunk: the cap
 * bounds a device's disk; it is not an exact quota.
 */
export async function keepChunk(store: AudioStore, chunk: StoredAudioChunk, caps = DEFAULT_AUDIO_CAPS): Promise<void> {
  const usage = await store.usage();
  if (!hasRoomFor(usage, { bytes: chunk.bytes.byteLength, durationMs: chunk.durationMs }, caps)) {
    throw new AudioStoreFullError();
  }
  await store.put(chunk);
}

/** Chunks older than this that no op will send are swept (a delete after a 2xx failed). */
export const ORPHAN_AGE_MS = 10 * 60 * 1000;

/**
 * Delete the chunks no waiting `audio.upload` refers to and that are older
 * than `ORPHAN_AGE_MS` (a younger one may be a recording's chunk between its
 * write here and its op's). Returns how many went.
 */
export async function sweepOrphans(
  store: AudioStore,
  waiting: ReadonlyArray<{ meetingId: string; seq: number }>,
  now: number,
): Promise<number> {
  const wanted = new Set(waiting.map((w) => `${w.meetingId}\u0000${w.seq}`));
  let swept = 0;
  for (const meta of await store.list()) {
    if (wanted.has(`${meta.meetingId}\u0000${meta.seq}`)) continue;
    if (now - meta.createdAt < ORPHAN_AGE_MS) continue;
    await store.remove(meta.meetingId, meta.seq);
    swept += 1;
  }
  return swept;
}

const stores = new Map<string, AudioStore>();

/**
 * The person's audio store for a workspace: IndexedDB when there is a person
 * and IndexedDB; else memory (a chunk then does not outlive the tab).
 */
export function audioStoreFor(userId: string | null | undefined, orgId: string): AudioStore {
  const k = `${userId ?? ""}\u0000${orgId}`;
  let store = stores.get(k);
  if (!store) {
    store = userId && typeof indexedDB !== "undefined" ? idbAudioStore(audioDbName(userId, orgId)) : new MemoryAudioStore();
    stores.set(k, store);
  }
  return store;
}

/** Sign-out: forget every instance (their databases are being deleted). */
export function resetAudioStores(): void {
  stores.clear();
}
