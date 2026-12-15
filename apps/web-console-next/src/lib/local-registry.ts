/**
 * The list of a person's local databases (keeper-offline KN-4, design §5).
 *
 * Sign-out deletes every `keeper:<usr_id>:*` IndexedDB database. Where
 * `indexedDB.databases()` exists the browser can say which those are; Firefox
 * before 126 cannot. So every database the app opens for a person is noted
 * here first, in `localStorage` under `keeper:<usr_id>:databases` (the same
 * per-person namespace as the databases themselves), and the wipe deletes
 * the union of this list and whatever the browser reports.
 *
 * Plain TypeScript; the storage is injected (tests pass a Map-backed one).
 */

import type { KeyValueStorage } from "./local-doc";

const NAME_RE = /^keeper:([^:]+):/;

/** The person a local database name belongs to, or null for a name outside the scheme. */
export function ownerOfLocalDb(name: string): string | null {
  return NAME_RE.exec(name)?.[1] ?? null;
}

/** Where one person's list of databases is kept. */
export function localRegistryKey(userId: string): string {
  return `keeper:${userId}:databases`;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Names already written in this tab, so a page opened twice costs no second write. */
const noted = new Set<string>();

function read(storage: KeyValueStorage, key: string): string[] {
  try {
    const raw = storage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Sign-out's gate (KN-4 fix): once set, no `keeper:<usr>:*` database is opened
 * or noted again in this page. Without it a runner (the outbox, the offline
 * set) could reopen — and so recreate — a database between the wipe and the
 * navigation to sign-in. The navigation reloads the page, which clears it.
 */
let halted = false;

export function haltLocalData(): void {
  halted = true;
}

export function localDataHalted(): boolean {
  return halted;
}

/** For tests. */
export function resumeLocalDataForTests(): void {
  halted = false;
}

/**
 * Note that the database `name` is about to be created or opened. Call it
 * before `indexedDB.open` (or y-indexeddb's persistence) for every
 * `keeper:<usr>:*` database. Best effort: a refused write leaves the wipe to
 * `indexedDB.databases()`.
 */
export function noteLocalDb(name: string, storage: KeyValueStorage | null = defaultStorage()): void {
  if (halted) return;
  const owner = ownerOfLocalDb(name);
  if (!owner || !storage) return;
  const key = localRegistryKey(owner);
  const memo = `${key}\u0000${name}`;
  if (noted.has(memo)) return;
  const names = read(storage, key);
  if (!names.includes(name)) {
    try {
      storage.setItem(key, JSON.stringify([...names, name]));
    } catch {
      return; // not noted: try again next time
    }
  }
  noted.add(memo);
}

/** Take a name off the list (its database was deleted on purpose). */
export function forgetLocalDb(name: string, storage: KeyValueStorage | null = defaultStorage()): void {
  const owner = ownerOfLocalDb(name);
  if (!owner || !storage) return;
  const key = localRegistryKey(owner);
  noted.delete(`${key}\u0000${name}`);
  const names = read(storage, key);
  if (!names.includes(name)) return;
  try {
    const rest = names.filter((n) => n !== name);
    if (rest.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(rest));
  } catch {
    /* ignore */
  }
}

/** Every database noted for the person. */
export function registeredLocalDbs(userId: string, storage: KeyValueStorage | null = defaultStorage()): string[] {
  if (!storage) return [];
  const prefix = `keeper:${userId}:`;
  return read(storage, localRegistryKey(userId)).filter((n) => n.startsWith(prefix));
}

/** Drop the person's list (after the wipe), here and in this tab's memory. */
export function clearLocalRegistry(userId: string, storage: KeyValueStorage | null = defaultStorage()): void {
  const key = localRegistryKey(userId);
  for (const memo of [...noted]) if (memo.startsWith(`${key}\u0000`)) noted.delete(memo);
  try {
    storage?.removeItem(key);
  } catch {
    /* ignore */
  }
}
