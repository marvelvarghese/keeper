/**
 * The app's one offline store, unsynced list and "held pages" list per
 * person and workspace (keeper-offline KN-4), shared by the frame's
 * background task, the page editor, doc-sync's refusals, the outbox's
 * refusals, the sidebar and Settings.
 */

import { deleteLocalDoc, localDocName } from "./local-doc";
import { idbOfflineStore, memoryOfflineStore, offlineDbName, recordOpened, type OfflineStore } from "./offline-store";
import { UnsyncedList } from "./unsynced";

const key = (userId: string, orgId: string) => `${userId}\u0000${orgId}`;

const stores = new Map<string, OfflineStore>();
const lists = new Map<string, UnsyncedList>();
const helds = new Map<string, HeldPages>();

export function offlineStoreFor(userId: string, orgId: string): OfflineStore {
  const k = key(userId, orgId);
  let store = stores.get(k);
  if (!store) {
    store = typeof indexedDB === "undefined" ? memoryOfflineStore() : idbOfflineStore(offlineDbName(userId, orgId));
    stores.set(k, store);
  }
  return store;
}

/** Delete a page's device copy and its offline-set record. */
export async function forgetLocalPage(userId: string, orgId: string, pageId: string): Promise<void> {
  await deleteLocalDoc(localDocName(userId, orgId, pageId));
  await offlineStoreFor(userId, orgId)
    .deleteEntry(pageId)
    .catch(() => undefined);
  void heldPagesFor(userId, orgId).refresh();
}

export function unsyncedListFor(userId: string, orgId: string): UnsyncedList {
  const k = key(userId, orgId);
  let list = lists.get(k);
  if (!list) {
    list = new UnsyncedList(offlineStoreFor(userId, orgId), (pageId) => forgetLocalPage(userId, orgId, pageId));
    lists.set(k, list);
    void list.load();
  }
  return list;
}

/** The pages whose document is on this device, for the sidebar's faint rows offline. */
export class HeldPages {
  private ids: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();
  constructor(private readonly store: OfflineStore) {}

  async refresh(): Promise<void> {
    try {
      const entries = await this.store.listEntries();
      this.ids = new Set(entries.filter((e) => e.held).map((e) => e.pageId));
      for (const l of [...this.listeners]) l();
    } catch {
      /* keep what we had */
    }
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getSnapshot = (): ReadonlySet<string> => this.ids;
}

export function heldPagesFor(userId: string, orgId: string): HeldPages {
  const k = key(userId, orgId);
  let held = helds.get(k);
  if (!held) {
    held = new HeldPages(offlineStoreFor(userId, orgId));
    helds.set(k, held);
    void held.refresh();
  }
  return held;
}

/** A page was opened on this device and its document is held (the editor, a page made here). */
export async function noteOpened(userId: string, orgId: string, pageId: string, now = Date.now()): Promise<void> {
  try {
    await recordOpened(offlineStoreFor(userId, orgId), pageId, now);
    void heldPagesFor(userId, orgId).refresh();
  } catch {
    // IndexedDB refused: the page is simply not part of the offline set.
  }
}

/** Sign-out: forget every instance (their databases are being deleted). */
export function resetOfflineRuntime(): void {
  stores.clear();
  lists.clear();
  helds.clear();
}
