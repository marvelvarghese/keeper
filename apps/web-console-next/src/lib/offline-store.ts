/**
 * Where the offline set and the unsynced changes are kept (keeper-offline
 * KN-4, design §2): one IndexedDB database per person and workspace,
 * `keeper:<usr_id>:<org_id>:offline`, with two stores:
 *
 *   offline-set   one record per page this device keeps available offline:
 *                 when it was last opened here, whether its document is on
 *                 the device, its size, and the page's `updatedAt` when it
 *                 was last fetched
 *   unsynced      one record per page whose device copy holds edits the
 *                 server refused (design §5), kept for export
 *
 * A database of its own rather than more stores in the outbox's
 * `keeper:<usr>:<org>`: adding stores there means a version bump, and a tab
 * still running the previous build would then fail to open its outbox.
 *
 * A connection is opened for each call and closed after it, so sign-out's
 * `deleteDatabase` is never blocked by an idle tab. In memory where IndexedDB
 * is missing (tests inject fake-indexeddb).
 */

import { localDataHalted, noteLocalDb } from "./local-registry";

export interface OfflineSetEntry {
  pageId: string;
  /** When the page was last opened on this device (ms), or null. */
  openedAt: number | null;
  /** Whether the page's document is on the device. */
  held: boolean;
  /** The document's size on the device (its encoded state, bytes); 0 when unknown. */
  bytes: number;
  /** When the document was last fetched from the server (ms), or null. */
  syncedAt: number | null;
  /** The page record's `updatedAt` at that fetch. */
  pageUpdatedAt: string | null;
}

export type UnsyncedReason = "forbidden" | "not_found" | "trashed" | "schema" | "too_large" | "create_refused";

export interface UnsyncedEntry {
  pageId: string;
  /** The page's title as this device last knew it. */
  title: string;
  reason: UnsyncedReason;
  /** When the refusal happened (ms). */
  at: number;
}

export interface OfflineStore {
  listEntries(): Promise<OfflineSetEntry[]>;
  getEntry(pageId: string): Promise<OfflineSetEntry | null>;
  putEntry(entry: OfflineSetEntry): Promise<void>;
  deleteEntry(pageId: string): Promise<void>;
  listUnsynced(): Promise<UnsyncedEntry[]>;
  putUnsynced(entry: UnsyncedEntry): Promise<void>;
  deleteUnsynced(pageId: string): Promise<void>;
}

export const OFFLINE_SET_STORE = "offline-set";
export const UNSYNCED_STORE = "unsynced";
const VERSION = 1;

/** The database of one person's offline set and unsynced changes in one workspace. */
export function offlineDbName(userId: string, orgId: string): string {
  return `keeper:${userId}:${orgId}:offline`;
}

export function idbOfflineStore(dbName: string, idb: IDBFactory = globalThis.indexedDB): OfflineStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      if (localDataHalted()) {
        reject(new Error("local data halted for sign-out"));
        return;
      }
      noteLocalDb(dbName);
      const req = idb.open(dbName, VERSION);
      req.onupgradeneeded = () => {
        for (const name of [OFFLINE_SET_STORE, UNSYNCED_STORE]) {
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: "pageId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("offline database blocked"));
    });
  const run = async <T>(store: string, mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = body(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    listEntries: () => run<OfflineSetEntry[]>(OFFLINE_SET_STORE, "readonly", (s) => s.getAll()),
    getEntry: async (pageId) => (await run<OfflineSetEntry | undefined>(OFFLINE_SET_STORE, "readonly", (s) => s.get(pageId))) ?? null,
    putEntry: async (entry) => void (await run(OFFLINE_SET_STORE, "readwrite", (s) => s.put(entry))),
    deleteEntry: async (pageId) => void (await run(OFFLINE_SET_STORE, "readwrite", (s) => s.delete(pageId))),
    listUnsynced: () => run<UnsyncedEntry[]>(UNSYNCED_STORE, "readonly", (s) => s.getAll()),
    putUnsynced: async (entry) => void (await run(UNSYNCED_STORE, "readwrite", (s) => s.put(entry))),
    deleteUnsynced: async (pageId) => void (await run(UNSYNCED_STORE, "readwrite", (s) => s.delete(pageId))),
  };
}

/** The same in memory: where IndexedDB is refused, and in tests. */
export function memoryOfflineStore(): OfflineStore {
  const entries = new Map<string, OfflineSetEntry>();
  const unsynced = new Map<string, UnsyncedEntry>();
  return {
    listEntries: async () => [...entries.values()].map((e) => ({ ...e })),
    getEntry: async (id) => (entries.has(id) ? { ...entries.get(id)! } : null),
    putEntry: async (e) => void entries.set(e.pageId, { ...e }),
    deleteEntry: async (id) => void entries.delete(id),
    listUnsynced: async () => [...unsynced.values()].map((e) => ({ ...e })),
    putUnsynced: async (e) => void unsynced.set(e.pageId, { ...e }),
    deleteUnsynced: async (id) => void unsynced.delete(id),
  };
}

/** Record that a page was opened on this device and its document is held. */
export async function recordOpened(store: OfflineStore, pageId: string, now: number): Promise<void> {
  const cur = await store.getEntry(pageId);
  await store.putEntry({
    pageId,
    openedAt: now,
    held: true,
    bytes: cur?.bytes ?? 0,
    syncedAt: cur?.syncedAt ?? null,
    pageUpdatedAt: cur?.pageUpdatedAt ?? null,
  });
}
