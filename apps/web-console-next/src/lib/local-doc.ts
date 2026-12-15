/**
 * A page's Yjs document kept on the device (keeper-offline KN-2).
 *
 * Each opened page's `Y.Doc` is bound to its own IndexedDB database through
 * `y-indexeddb`, named `keeper:<usr_id>:<org_id>:doc:<pg_id>` (design §2), so
 * every update, the server's and the person's, is on disk as it happens.
 * Beside the updates the database keeps two values:
 *
 *   acked   the state vector of a moment the server held everything in the
 *           document (doc-sync's `onAcknowledged`). What the document has
 *           beyond it is what the server may still lack.
 *   schema  the page's schema version as the server last stated it (KB-1),
 *           so a page opened from the device alone is still read-only when
 *           it was written by a newer app.
 *
 * Opening a page (`openPageDoc`): the device's copy first, then the server's
 * document, merged, and the difference the server lacks handed to doc-sync to
 * send. With no answer from the server the device's copy is opened alone,
 * and what it holds beyond `acked` is sent once the network is back. A page
 * the device has never held is not opened offline: content is never created
 * here (every page's first block comes from the server, or from the
 * deterministic seed for pages made offline, KN-3).
 *
 * Yjs and y-indexeddb only, no DOM beyond IndexedDB: tests run it on
 * fake-indexeddb.
 */

import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { REMOTE_ORIGIN, classifySaveError, isNetworkError, type DocSyncAnswer } from "./doc-sync";
import type { SeededDoc } from "./doc-seed";
import { forgetLocalDb, localDataHalted, noteLocalDb } from "./local-registry";

/** Every local database of one person starts with this. */
export function localDbPrefix(userId: string): string {
  return `keeper:${userId}:`;
}

/** The database holding one page's document on this device. */
export function localDocName(userId: string, orgId: string, pageId: string): string {
  return `${localDbPrefix(userId)}${orgId}:doc:${pageId}`;
}

/** A Yjs update that carries nothing: no structs, no deletions. */
export function isEmptyUpdate(update: Uint8Array): boolean {
  return update.byteLength <= 2;
}

/** Whether the document holds anything at all. */
export function hasContent(doc: Y.Doc): boolean {
  return doc.store.clients.size > 0;
}

/**
 * What `doc` holds beyond `base` (a state vector), or null when nothing. With
 * no base, the whole document.
 */
export function missingUpdate(doc: Y.Doc, base: Uint8Array | null): Uint8Array | null {
  const update = base ? Y.encodeStateAsUpdate(doc, base) : Y.encodeStateAsUpdate(doc);
  return isEmptyUpdate(update) ? null : update;
}

/** The device's copy of one page, as the editor and the sender use it. */
export interface LocalDoc {
  /** Resolves once the stored updates are in the document. */
  readonly whenSynced: Promise<unknown>;
  getAcked(): Promise<Uint8Array | null>;
  setAcked(stateVector: Uint8Array): Promise<void>;
  getSchemaVersion(): Promise<number | null>;
  setSchemaVersion(version: number): Promise<void>;
  /** Stop writing; the stored copy stays. */
  destroy(): Promise<void>;
}

const ACKED_KEY = "acked";
const SCHEMA_KEY = "schema";

/** Every device copy bound in this tab, so sign-out can close them before it deletes them. */
const live = new Set<IndexeddbPersistence>();
/** Set by sign-out (KN-4): from then on nothing more is written to the device. */
let suspended = false;

/** A copy that keeps nothing: after sign-out has begun. */
function detachedLocalDoc(): LocalDoc {
  return {
    whenSynced: Promise.resolve(),
    getAcked: async () => null,
    setAcked: async () => undefined,
    getSchemaVersion: async () => null,
    setSchemaVersion: async () => undefined,
    destroy: async () => undefined,
  };
}

/**
 * Sign-out (KN-4): stop every device copy in this tab and bind no more, so
 * no open connection blocks the databases' deletion and nothing writes one
 * back afterwards.
 */
export async function closeAllLocalDocs(): Promise<void> {
  suspended = true;
  const open = [...live];
  live.clear();
  await Promise.all(open.map((p) => p.destroy().catch(() => undefined)));
}

/** For tests: bind copies again after `closeAllLocalDocs`. */
export function resumeLocalDocs(): void {
  suspended = false;
}

/**
 * Delete one page's device copy (Discard in Unsynced changes, eviction from
 * the offline set). Resolves once deleted, or once the browser says it is
 * blocked or failed: the copy is then deleted when its last tab closes it.
 */
export function deleteLocalDoc(name: string, idb: IDBFactory | undefined = globalThis.indexedDB): Promise<void> {
  if (!idb) return Promise.resolve();
  return new Promise((resolve) => {
    const req = idb.deleteDatabase(name);
    req.onsuccess = () => {
      forgetLocalDb(name);
      resolve();
    };
    req.onerror = req.onblocked = () => resolve();
  });
}

/** Bind `doc` to its IndexedDB database. Updates are written as they happen. */
export function bindLocalDoc(name: string, doc: Y.Doc): LocalDoc {
  if (suspended || localDataHalted()) return detachedLocalDoc();
  // Noted first, so sign-out finds it where `indexedDB.databases()` is missing (KN-4).
  noteLocalDb(name);
  const persistence = new IndexeddbPersistence(name, doc);
  live.add(persistence);
  const get = async (key: string): Promise<unknown> => {
    try {
      return await persistence.get(key);
    } catch {
      return null;
    }
  };
  const set = async (key: string, value: unknown): Promise<void> => {
    try {
      await persistence.set(key, value as never);
    } catch {
      // Best effort: a failed write only means more is sent next time.
    }
  };
  return {
    whenSynced: persistence.whenSynced,
    async getAcked() {
      const v = await get(ACKED_KEY);
      return v instanceof Uint8Array ? v : null;
    },
    setAcked: (sv) => set(ACKED_KEY, sv),
    async getSchemaVersion() {
      const v = await get(SCHEMA_KEY);
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    },
    setSchemaVersion: (version) => set(SCHEMA_KEY, version),
    destroy: () => {
      live.delete(persistence);
      return persistence.destroy();
    },
  };
}

/**
 * Whether a failed request means "no server right now" (the device's copy
 * may stand in) rather than an answer about the page (gone, not yours: never
 * open a local copy over that; access stays on the server, design §5).
 */
export function isUnreachable(err: unknown): boolean {
  if (isNetworkError(err)) return true;
  const kind = classifySaveError(err).kind;
  return kind === "backoff" || kind === "wait";
}

export type OpenedDoc =
  | {
      kind: "ready";
      /** Where the content came from: merged with the server, or the device alone. */
      source: "server" | "device";
      /** What the server lacks, for doc-sync to send; null when nothing. */
      pending: Uint8Array | null;
      /** The page's schema version (KB-1), as last known. */
      schemaVersion: number;
    }
  /** No server, and this device has never held the page. */
  | { kind: "unavailable" };

export interface OpenPageDocArgs {
  doc: Y.Doc;
  /** The device's copy; null when there is no place to keep one (not signed in yet, no IndexedDB). */
  local: LocalDoc | null;
  /** The server's document (doc-seed's `loadSeededDoc`). */
  load: () => Promise<SeededDoc>;
  /**
   * With a copy on the device, how long to wait for the server before
   * opening the copy alone. doc-sync catches up afterwards.
   */
  serverWaitMs?: number;
  /** How long IndexedDB may take to answer before the copy is ignored. */
  localWaitMs?: number;
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
}

const SERVER_TIMEOUT = Symbol("server-timeout");

/**
 * Open a page's document: the device's copy, then the server's. Throws what
 * the server said when it answered with an error about the page.
 */
export async function openPageDoc(args: OpenPageDocArgs): Promise<OpenedDoc> {
  const { doc, local, load } = args;
  const timers = args.timers ?? {
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const within = <T>(p: Promise<T>, ms: number | undefined): Promise<T | typeof SERVER_TIMEOUT> => {
    if (ms === undefined || ms <= 0) return p;
    let handle: unknown;
    const timeout = new Promise<typeof SERVER_TIMEOUT>((resolve) => {
      handle = timers.setTimeout(() => resolve(SERVER_TIMEOUT), ms);
    });
    return Promise.race([p, timeout]).finally(() => timers.clearTimeout(handle));
  };

  let device: LocalDoc | null = local;
  if (device) {
    const synced = await within(
      device.whenSynced.then(
        () => true,
        () => false,
      ),
      args.localWaitMs ?? 3000,
    );
    if (synced !== true) device = null; // IndexedDB unusable here: the server alone.
  }
  const hadLocal = device !== null && hasContent(doc);

  const fromServer = load();
  let server: SeededDoc | typeof SERVER_TIMEOUT;
  try {
    server = await within(fromServer, hadLocal ? args.serverWaitMs : undefined);
  } catch (err) {
    if (!isUnreachable(err)) throw err;
    if (!device || !hadLocal) return { kind: "unavailable" };
    return openFromDevice(doc, device);
  }
  if (server === SERVER_TIMEOUT) {
    // Slow, not refused: the device's copy now; the late answer is dropped
    // and doc-sync's first exchange brings what it held.
    fromServer.catch(() => undefined);
    return openFromDevice(doc, device!);
  }

  const serverVector = Y.encodeStateVectorFromUpdate(server.state);
  Y.applyUpdate(doc, server.state, REMOTE_ORIGIN);
  const schemaVersion = server.schemaVersion ?? 1;
  const pending = hadLocal ? missingUpdate(doc, serverVector) : null;
  if (device) {
    await device.setSchemaVersion(schemaVersion);
    // Nothing beyond the server's: everything here is acknowledged.
    if (!pending) await device.setAcked(Y.encodeStateVector(doc));
  }
  return { kind: "ready", source: "server", pending, schemaVersion };
}

async function openFromDevice(doc: Y.Doc, device: LocalDoc): Promise<OpenedDoc> {
  const acked = await device.getAcked();
  const schemaVersion = (await device.getSchemaVersion()) ?? 1;
  return { kind: "ready", source: "device", pending: missingUpdate(doc, acked), schemaVersion };
}

/**
 * Send what a page's device copy holds beyond what the server acknowledged,
 * without an editor: a page left while offline (the registry below lists
 * them). Applies the server's answer to the copy. Throws what the save threw.
 */
export async function flushLocalDoc(args: {
  doc: Y.Doc;
  local: LocalDoc;
  save: (update: Uint8Array, stateVector: Uint8Array) => Promise<DocSyncAnswer>;
}): Promise<"sent" | "nothing"> {
  const { doc, local, save } = args;
  await local.whenSynced;
  if (!hasContent(doc)) return "nothing";
  const pending = missingUpdate(doc, await local.getAcked());
  if (!pending) return "nothing";
  const answer = await save(pending, Y.encodeStateVector(doc));
  if (!isEmptyUpdate(answer.update)) Y.applyUpdate(doc, answer.update, REMOTE_ORIGIN);
  await local.setAcked(Y.encodeStateVector(doc));
  return "sent";
}

/** The part of `localStorage` the registry uses. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The pages of one person and workspace whose device copy holds changes the
 * server has not acknowledged: added while a page has edits waiting, removed
 * when the server acknowledges them. A page left while offline stays listed,
 * and the app sends it when the network is back (`flushLocalDoc`).
 */
export class UnsentRegistry {
  constructor(
    private readonly storage: KeyValueStorage | null,
    private readonly key: string,
  ) {}

  static keyFor(prefix: string, userId: string, orgId: string): string {
    return `${prefix}.unsent.${userId}.${orgId}`;
  }

  list(): string[] {
    try {
      const raw = this.storage?.getItem(this.key);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  }

  add(pageId: string): void {
    const ids = this.list();
    if (ids.includes(pageId)) return;
    this.write([...ids, pageId]);
  }

  remove(pageId: string): void {
    const ids = this.list();
    if (!ids.includes(pageId)) return;
    this.write(ids.filter((id) => id !== pageId));
  }

  private write(ids: string[]): void {
    try {
      if (ids.length === 0) this.storage?.removeItem(this.key);
      else this.storage?.setItem(this.key, JSON.stringify(ids));
    } catch {
      // Storage full or refused: the page is sent when it is next opened.
    }
  }
}
