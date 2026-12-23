/**
 * The little the app needs to open offline (keeper-offline KN-2): the
 * person's workspaces, their profile, and the records of the pages and tree
 * they opened, kept on the device from TanStack Query's cache, so a reload
 * without a network paints the frame and the page around the document that
 * local-doc.ts keeps. KN-4 widens this into the full persisted cache and the
 * offline set (design §2, §4).
 *
 * Whose cache: the database is per person (`keeper:<usr_id>:query-cache`).
 * Which person a stored bearer token belongs to is remembered in
 * `localStorage` with a tag of the token, written once the profile has loaded
 * for it; a different token (someone else signed in) matches no tag, so
 * nothing of the previous person is restored. Sign-out deletes every
 * `keeper:<usr_id>:*` database (`wipeLocalData`).
 *
 * The persister and the pure helpers have no React; IndexedDB is reached only
 * inside the functions that need it.
 */

import { localDbPrefix, type KeyValueStorage } from "./local-doc";

/** Persisted for at most this long (TanStack's `maxAge`). */
export const OFFLINE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Bumped when the shape of what is stored changes: older stores are dropped. */
export const OFFLINE_CACHE_BUSTER = "kn2-1";

/** Which queries are kept on the device (their keys, src/lib/query-keys.ts). */
export function isPersistedQueryKey(key: readonly unknown[]): boolean {
  const [head, , kind] = key;
  if (head === "workspaces" || head === "profile") return true;
  return head === "pages" && (kind === "page" || kind === "children" || kind === "favorites" || kind === "recents");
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

/**
 * Sign-out: delete every local database of the person (their documents and
 * cached records), and forget which person the token was. Best effort; a
 * browser without `indexedDB.databases()` loses the query cache only.
 */
export async function wipeLocalData(userId: string | null, storage: KeyValueStorage | null, prefix: string): Promise<void> {
  clearOfflineAccount(storage, prefix);
  if (!userId || typeof indexedDB === "undefined") return;
  let names: string[] = [queryCacheDbName(userId)];
  try {
    if (typeof indexedDB.databases === "function") {
      const all = await indexedDB.databases();
      names = localDatabasesOf(userId, all.map((d) => d.name ?? ""));
    }
  } catch {
    /* fall back to the query cache alone */
  }
  await Promise.all(
    names.map(
      (name) =>
        new Promise<void>((resolve) => {
          const req = indexedDB.deleteDatabase(name);
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        }),
    ),
  );
  try {
    for (let i = (storage as Storage | null)?.length ?? 0; i-- > 0; ) {
      const key = (storage as Storage).key(i);
      if (key && key.startsWith(`${prefix}.unsent.${userId}.`)) storage!.removeItem(key);
    }
  } catch {
    /* ignore */
  }
}
