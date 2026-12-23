/**
 * The little the app needs to open offline (keeper-offline KN-2): the
 * person's workspaces, their profile, and the records of the pages and tree
 * they opened, kept on the device from TanStack Query's cache, so a reload
 * without a network paints the frame and the page around the document that
 * local-doc.ts keeps. Those queries (workspaces, tree children, page records,
 * favourites, recents) are also what the sidebar, Home and quick find read
 * offline (KN-4); the offline set (offline-set.ts) adds the records of the
 * pages it keeps.
 *
 * Whose cache: the database is per person (`keeper:<usr_id>:query-cache`).
 * Which person a stored bearer token belongs to is remembered in
 * `localStorage` with a tag of the token, written once the profile has loaded
 * for it; a different token (someone else signed in) matches no tag, so
 * nothing of the previous person is restored. Sign-out deletes every
 * `keeper:<usr_id>:*` database and the service worker's data caches
 * (`wipeLocalData`, KN-4).
 *
 * The persister and the pure helpers have no React; IndexedDB is reached only
 * inside the functions that need it.
 */

import { localDbPrefix, type KeyValueStorage } from "./local-doc";
import { clearLocalRegistry, localDataHalted, noteLocalDb, registeredLocalDbs } from "./local-registry";

/** Persisted for at most this long (TanStack's `maxAge`). */
export const OFFLINE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Bumped when the shape of what is stored changes: older stores are dropped. */
export const OFFLINE_CACHE_BUSTER = "kn2-1";

/**
 * Which queries are kept on the device (their keys, src/lib/query-keys.ts).
 * keeper-meetings KG-21: the member's calendar too — their connections, the
 * day's events and which event already has a meeting — so Today's meetings,
 * the "starting now" ask and Take notes work offline (the meeting itself is
 * made through the outbox, KG-10). keeper-chat KH-3: the member's own chats, those
 * opened here, to read offline. KG-32: the list of meetings last seen on
 * Meetings, as the page tree's is. It is the member's own data, in their own
 * per-person database, wiped at sign-out like the rest.
 */
export function isPersistedQueryKey(key: readonly unknown[]): boolean {
  const [head, , kind] = key;
  if (head === "workspaces" || head === "profile") return true;
  if (head === "chats") return true;
  if (head === "calendar") return kind === "accounts" || kind === "events";
  if (head === "meetings" && (kind === "calendar-event" || kind === "all")) return true;
  return head === "pages" && (kind === "page" || kind === "children" || kind === "favorites" || kind === "recents" || kind === "teamspaces");
}

/** An answer the API gave on purpose: what was kept before it is not the person's to read any more, or is gone. */
export function isFinalAnswer(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 429;
}

/**
 * Whether a query is stored now. KG-32: the list of meetings also when asking
 * for more of it, or again, failed on the way: it still holds the last answer.
 */
export function isStoredQuery(q: { queryKey: readonly unknown[]; state: { status: string; data?: unknown; error?: unknown; dataUpdatedAt?: number } }, now = Date.now()): boolean {
  if (!isPersistedQueryKey(q.queryKey)) return false;
  // Writing the store again renews its own age, so each answer's is looked at:
  // a day's events do not stay for good. Not the pages': the offline set's
  // records are made to look old on purpose, so that opening one asks.
  const [head] = q.queryKey;
  if ((head === "calendar" || head === "meetings" || head === "chats") && q.state.dataUpdatedAt !== undefined && now - q.state.dataUpdatedAt > OFFLINE_CACHE_MAX_AGE_MS) return false;
  if (q.state.status === "success") return true;
  return q.queryKey[0] === "meetings" && q.queryKey[2] === "all" && q.state.data !== undefined && !isFinalAnswer(q.state.error);
}

/** A short, non-secret tag of a token: FNV-1a, 32 bits, hex. */
export function tokenTag(token: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const accountKey = (prefix: string): string => `${prefix}.offline-account`;

/** The person this token was last seen to belong to, or null. */
export function readOfflineAccount(storage: KeyValueStorage | null, prefix: string, token: string | null): string | null {
  if (!storage || !token) return null;
  try {
    const raw = storage.getItem(accountKey(prefix));
    const parsed = raw ? (JSON.parse(raw) as { usr?: unknown; tag?: unknown }) : null;
    if (!parsed || typeof parsed.usr !== "string" || parsed.tag !== tokenTag(token)) return null;
    return parsed.usr;
  } catch {
    return null;
  }
}

export function writeOfflineAccount(storage: KeyValueStorage | null, prefix: string, token: string, userId: string): void {
  try {
    storage?.setItem(accountKey(prefix), JSON.stringify({ usr: userId, tag: tokenTag(token) }));
  } catch {
    // Storage refused: the next reload simply restores nothing.
  }
}

export function clearOfflineAccount(storage: KeyValueStorage | null, prefix: string): void {
  try {
    storage?.removeItem(accountKey(prefix));
  } catch {
    /* ignore */
  }
}

/** The database the query cache is kept in for one person. */
export function queryCacheDbName(userId: string): string {
  return `${localDbPrefix(userId)}query-cache`;
}

// --- a one-value IndexedDB store ------------------------------------------------

const STORE = "kv";
const KEY = "tanstack";

function openKv(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (localDataHalted()) {
      reject(new Error("local data halted for sign-out"));
      return;
    }
    noteLocalDb(name);
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("blocked"));
  });
}

async function kv<T>(name: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openKv(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** The shape TanStack's `PersistQueryClientProvider` asks for. */
export interface OfflinePersister<T> {
  persistClient(client: T): Promise<void>;
  restoreClient(): Promise<T | undefined>;
  removeClient(): Promise<void>;
}

/**
 * A persister that asks, on every call, whose cache this is (`account()`):
 * after a sign-in as someone else it writes to their database, never the
 * previous person's. Writes are throttled to one a second.
 */
export function createOfflinePersister<T>(account: () => string | null, throttleMs = 1000): OfflinePersister<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: { usr: string; client: T } | null = null;
  const write = async () => {
    timer = null;
    const next = latest;
    latest = null;
    if (!next || account() !== next.usr) return;
    try {
      await kv(queryCacheDbName(next.usr), "readwrite", (s) => s.put(next.client, KEY));
    } catch {
      // Quota, private mode: the app works online as before.
    }
  };
  return {
    async persistClient(client) {
      const usr = account();
      if (!usr || typeof indexedDB === "undefined") return;
      latest = { usr, client };
      if (timer === null) timer = setTimeout(() => void write(), throttleMs);
    },
    async restoreClient() {
      const usr = account();
      if (!usr || typeof indexedDB === "undefined") return undefined;
      try {
        const restored = await Promise.race([
          kv<T | undefined>(queryCacheDbName(usr), "readonly", (s) => s.get(KEY)),
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
        ]);
        return account() === usr ? restored : undefined;
      } catch {
        return undefined;
      }
    },
    async removeClient() {
      const usr = account();
      latest = null;
      if (!usr || typeof indexedDB === "undefined") return;
      try {
        await kv(queryCacheDbName(usr), "readwrite", (s) => s.delete(KEY));
      } catch {
        /* ignore */
      }
    },
  };
}

/** Which of these database names belong to the person (all of `keeper:<usr>:*`). */
export function localDatabasesOf(userId: string, names: Iterable<string>): string[] {
  const prefix = localDbPrefix(userId);
  return [...names].filter((n) => n.startsWith(prefix));
}

/** The service worker's caches that hold anything of a person: the cached page documents (KN-2). */
export const SW_DATA_CACHE_PREFIX = "keeper-pages-";

/** The part of `CacheStorage` the wipe uses. */
export interface CacheNames {
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface WipeOptions {
  idb?: IDBFactory | undefined;
  caches?: CacheNames | null | undefined;
  /** Close what this tab has open first (local-doc's `closeAllLocalDocs`). */
  closeOpen?: () => Promise<void>;
}

/** Whether `localStorage` key `key` is something the offline code wrote for the person. */
export function isOfflineStorageKey(key: string, userId: string, prefix: string): boolean {
  return (
    key === `${prefix}.offline-account` ||
    // KG-32: whose meetings the list shows; the next person starts at Mine.
    key === `${prefix}.meetings-show` ||
    key.startsWith(`${prefix}.unsent.${userId}.`) ||
    key.startsWith(`keeper:${userId}:`)
  );
}

/** Every key of a storage that can list them (`Storage`, or anything with `length` and `key()`). */
function storageKeys(storage: KeyValueStorage | null): string[] {
  const s = storage as (KeyValueStorage & { length?: number; key?: (i: number) => string | null }) | null;
  if (!s || typeof s.length !== "number" || typeof s.key !== "function") return [];
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k) keys.push(k);
  }
  return keys;
}

/**
 * Sign-out (KN-4, design §5): delete everything this device kept of the
 * person. Every `keeper:<usr>:*` IndexedDB database (page documents, the
 * outbox, the offline set and unsynced changes, the persisted query cache),
 * found from the registry (local-registry.ts, so Firefox before 126 is
 * covered) and from `indexedDB.databases()` where it exists; the
 * `localStorage` keys the offline code wrote; and the service worker's data
 * caches (`keeper-pages-*`; the static chunk cache holds no one's data and is
 * kept). Best effort throughout: each step runs whatever the others did.
 */
export async function wipeLocalData(
  userId: string | null,
  storage: KeyValueStorage | null,
  prefix: string,
  opts: WipeOptions = {},
): Promise<void> {
  clearOfflineAccount(storage, prefix);
  try {
    await opts.closeOpen?.();
  } catch {
    /* ignore */
  }
  const idb = "idb" in opts ? opts.idb : typeof indexedDB === "undefined" ? undefined : indexedDB;
  if (userId && idb) {
    const names = new Set<string>([queryCacheDbName(userId), ...registeredLocalDbs(userId, storage)]);
    try {
      if (typeof idb.databases === "function") {
        const all = await idb.databases();
        for (const n of localDatabasesOf(userId, all.map((d) => d.name ?? ""))) names.add(n);
      }
    } catch {
      /* the registry alone */
    }
    await Promise.all(
      [...names].map(
        (name) =>
          new Promise<void>((resolve) => {
            try {
              const req = idb.deleteDatabase(name);
              // Blocked: deleted once the last connection closes (the
              // navigation to sign-in closes this tab's).
              req.onsuccess = req.onerror = req.onblocked = () => resolve();
            } catch {
              resolve();
            }
          }),
      ),
    );
  }
  if (userId) {
    try {
      for (const key of storageKeys(storage)) if (isOfflineStorageKey(key, userId, prefix)) storage!.removeItem(key);
    } catch {
      /* ignore */
    }
    clearLocalRegistry(userId, storage);
  }
  const cacheStorage =
    "caches" in opts ? opts.caches : typeof caches === "undefined" ? null : (caches as unknown as CacheNames);
  if (cacheStorage) {
    try {
      const names = await cacheStorage.keys();
      await Promise.all(names.filter((n) => n.startsWith(SW_DATA_CACHE_PREFIX)).map((n) => cacheStorage.delete(n)));
    } catch {
      /* ignore */
    }
  }
}
