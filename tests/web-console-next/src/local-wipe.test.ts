import "fake-indexeddb/auto";
import * as Y from "yjs";
import {
  bindLocalDoc,
  closeAllLocalDocs,
  deleteLocalDoc,
  localDocName,
  resumeLocalDocs,
  type KeyValueStorage,
} from "@web-console-next/lib/local-doc";
import {
  createOfflinePersister,
  isOfflineStorageKey,
  queryCacheDbName,
  readOfflineAccount,
  SW_DATA_CACHE_PREFIX,
  wipeLocalData,
  writeOfflineAccount,
  type CacheNames,
} from "@web-console-next/lib/offline-cache";
import {
  clearLocalRegistry,
  forgetLocalDb,
  localRegistryKey,
  noteLocalDb,
  ownerOfLocalDb,
  registeredLocalDbs,
  haltLocalData,
  resumeLocalDataForTests,
} from "@web-console-next/lib/local-registry";
import { idbOfflineStore, offlineDbName, recordOpened } from "@web-console-next/lib/offline-store";
import { idbOutboxStore, outboxDbName } from "@web-console-next/lib/outbox";

// keeper-offline KN-4: sign-out removes everything the device kept of the
// person, in every browser, and a second account sees nothing of the first.

/** A Storage-like Map: length and key() too, as the wipe walks keys. */
class MemoryStorage implements KeyValueStorage {
  readonly data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
}

const storage = new MemoryStorage();
// The registry's default storage is window.localStorage.
(globalThis as unknown as { window: { localStorage: MemoryStorage } }).window = { localStorage: storage };

const PREFIX = "keeper.next";

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 5));
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? "");
}

/** IndexedDB as Firefox before 126 has it: no `databases()`. */
function withoutDatabases(): IDBFactory {
  return {
    open: indexedDB.open.bind(indexedDB),
    deleteDatabase: indexedDB.deleteDatabase.bind(indexedDB),
    cmp: indexedDB.cmp.bind(indexedDB),
  } as unknown as IDBFactory;
}

class FakeCaches implements CacheNames {
  names = new Set<string>();
  async keys() {
    return [...this.names];
  }
  async delete(name: string) {
    return this.names.delete(name);
  }
}

/** Everything a person leaves on the device: documents, outbox, offline set, query cache. */
async function leaveData(userId: string, orgId: string): Promise<string[]> {
  for (const pageId of ["pg_1", "pg_2"]) {
    const doc = new Y.Doc();
    const local = bindLocalDoc(localDocName(userId, orgId, pageId), doc);
    await local.whenSynced;
    doc.getText("t").insert(0, `${userId} wrote this`);
    await settle();
    await local.destroy();
  }
  const outbox = idbOutboxStore(outboxDbName(userId, orgId));
  await outbox.add({
    op: { kind: "favorite.put", id: "pg_1" },
    idempotencyKey: "k",
    createdAt: 0,
    attempts: 0,
    lastError: null,
    context: {},
  });
  await recordOpened(idbOfflineStore(offlineDbName(userId, orgId)), "pg_1", 1);
  const persister = createOfflinePersister<{ n: number }>(() => userId, 0);
  await persister.persistClient({ n: 1 });
  await settle();
  storage.setItem(`${PREFIX}.unsent.${userId}.${orgId}`, JSON.stringify(["pg_2"]));
  return [
    localDocName(userId, orgId, "pg_1"),
    localDocName(userId, orgId, "pg_2"),
    outboxDbName(userId, orgId),
    offlineDbName(userId, orgId),
    queryCacheDbName(userId),
  ];
}

describe("the registry of local databases", () => {
  afterEach(() => {
    clearLocalRegistry("usr_r", storage);
    storage.data.clear();
  });

  it("notes every keeper:<usr>:* name once, under the person", () => {
    noteLocalDb("keeper:usr_r:org_1:doc:pg_1", storage);
    noteLocalDb("keeper:usr_r:org_1:doc:pg_1", storage);
    noteLocalDb("keeper:usr_r:query-cache", storage);
    noteLocalDb("not-ours", storage);
    expect(registeredLocalDbs("usr_r", storage)).toEqual(["keeper:usr_r:org_1:doc:pg_1", "keeper:usr_r:query-cache"]);
    expect(storage.getItem(localRegistryKey("usr_r"))).not.toBeNull();
    expect(ownerOfLocalDb("keeper:usr_r:x")).toBe("usr_r");
    expect(ownerOfLocalDb("other")).toBeNull();
    forgetLocalDb("keeper:usr_r:query-cache", storage);
    expect(registeredLocalDbs("usr_r", storage)).toEqual(["keeper:usr_r:org_1:doc:pg_1"]);
  });

  it("is written by every way the app opens a database", async () => {
    const names = await leaveData("usr_n", "org_1");
    expect(registeredLocalDbs("usr_n", storage).sort()).toEqual([...names].sort());
    await wipeLocalData("usr_n", storage, PREFIX, { caches: null });
  });
});

describe("sign-out wipes the device (KN-4)", () => {
  afterEach(() => {
    resumeLocalDocs();
    storage.data.clear();
  });

  it("deletes every database, key and data cache of the person, without indexedDB.databases()", async () => {
    writeOfflineAccount(storage, PREFIX, "tok-a", "usr_a");
    const mine = await leaveData("usr_a", "org_1");
    const theirs = await leaveData("usr_b", "org_1");
    for (const name of [...mine, ...theirs]) expect(await databaseNames()).toContain(name);
    storage.setItem(`${PREFIX}.token`, "tok-a");
    storage.setItem(`${PREFIX}.theme`, "dark");
    const caches = new FakeCaches();
    caches.names = new Set([`${SW_DATA_CACHE_PREFIX}b1`, "keeper-static-b1", "other"]);

    // A page still open in this tab: closed first, so nothing blocks the delete.
    const open = new Y.Doc();
    const openLocal = bindLocalDoc(localDocName("usr_a", "org_1", "pg_open"), open);
    await openLocal.whenSynced;
    open.getText("t").insert(0, "still open");
    await settle();

    await wipeLocalData("usr_a", storage, PREFIX, { idb: withoutDatabases(), caches, closeOpen: closeAllLocalDocs });
    await settle();

    const left = await databaseNames();
    for (const name of [...mine, localDocName("usr_a", "org_1", "pg_open")]) expect(left).not.toContain(name);
    expect(left.filter((n) => n.startsWith("keeper:usr_a:"))).toEqual([]);
    // The other person's data is theirs: untouched.
    for (const name of theirs) expect(left).toContain(name);

    expect(readOfflineAccount(storage, PREFIX, "tok-a")).toBeNull();
    expect([...storage.data.keys()].filter((k) => k.includes("usr_a"))).toEqual([]);
    expect(storage.getItem(`${PREFIX}.unsent.usr_b.org_1`)).not.toBeNull();
    expect(registeredLocalDbs("usr_b", storage).length).toBe(theirs.length);
    expect(storage.getItem(`${PREFIX}.theme`)).toBe("dark"); // not the offline code's
    expect([...caches.names].sort()).toEqual(["keeper-static-b1", "other"]);

    // Nothing is written back after the wipe.
    const late = new Y.Doc();
    const lateLocal = bindLocalDoc(localDocName("usr_a", "org_1", "pg_late"), late);
    late.getText("t").insert(0, "x");
    await settle();
    await lateLocal.destroy();
    expect((await databaseNames()).filter((n) => n.startsWith("keeper:usr_a:"))).toEqual([]);

    await wipeLocalData("usr_b", storage, PREFIX, { caches: null });
  });

  it("knows which keys are the offline code's", () => {
    expect(isOfflineStorageKey(`${PREFIX}.offline-account`, "usr_a", PREFIX)).toBe(true);
    expect(isOfflineStorageKey(`${PREFIX}.unsent.usr_a.org_1`, "usr_a", PREFIX)).toBe(true);
    expect(isOfflineStorageKey("keeper:usr_a:databases", "usr_a", PREFIX)).toBe(true);
    expect(isOfflineStorageKey(`${PREFIX}.unsent.usr_ab.org_1`, "usr_a", PREFIX)).toBe(false);
    expect(isOfflineStorageKey("keeper:usr_ab:databases", "usr_a", PREFIX)).toBe(false);
    expect(isOfflineStorageKey(`${PREFIX}.token`, "usr_a", PREFIX)).toBe(false);
  });

  it("deletes one page's copy for Discard and eviction", async () => {
    const name = localDocName("usr_d", "org_1", "pg_1");
    const doc = new Y.Doc();
    const local = bindLocalDoc(name, doc);
    await local.whenSynced;
    doc.getText("t").insert(0, "x");
    await settle();
    await local.destroy();
    expect(registeredLocalDbs("usr_d", storage)).toEqual([name]);
    await deleteLocalDoc(name);
    expect(await databaseNames()).not.toContain(name);
    expect(registeredLocalDbs("usr_d", storage)).toEqual([]);
  });
});

describe("sign-out halts local writes before the wipe (KN-4 fix)", () => {
  afterEach(() => {
    resumeLocalDataForTests();
    resumeLocalDocs();
    storage.data.clear();
  });

  // On stage the outbox and offline-set databases and the registry key were
  // back after sign-out: a runner wrote between the wipe and the navigation.
  it("a runner writing after the halt can neither recreate a database nor re-register it", async () => {
    writeOfflineAccount(storage, PREFIX, "tok-h", "usr_h");
    const names = await leaveData("usr_h", "org_1");
    haltLocalData();
    await wipeLocalData("usr_h", storage, PREFIX, { closeOpen: closeAllLocalDocs, caches: null });
    // The runners keep going after the wipe, as they did on stage.
    const outbox = idbOutboxStore(outboxDbName("usr_h", "org_1"));
    await expect(
      outbox.add({ op: { kind: "favorite.put", id: "pg_1" }, idempotencyKey: "late", createdAt: 0, attempts: 0, lastError: null, context: {} }),
    ).rejects.toThrow(/halted/);
    await expect(recordOpened(idbOfflineStore(offlineDbName("usr_h", "org_1")), "pg_1", 2)).rejects.toThrow(/halted/);
    const late = bindLocalDoc(localDocName("usr_h", "org_1", "pg_9"), new Y.Doc());
    await late.destroy();
    noteLocalDb(localDocName("usr_h", "org_1", "pg_9"));
    await settle();
    const left = await databaseNames();
    for (const name of names) expect(left).not.toContain(name);
    expect(left).not.toContain(localDocName("usr_h", "org_1", "pg_9"));
    expect(storage.getItem(localRegistryKey("usr_h"))).toBeNull();
  });
});

describe("a second account in the same browser (KN-4)", () => {
  it("shares no database name, registry or key with the first", () => {
    const a = ["usr_a", "org_1"] as const;
    const b = ["usr_b", "org_1"] as const;
    const namesA = [localDocName(...a, "pg_1"), outboxDbName(...a), offlineDbName(...a), queryCacheDbName(a[0])];
    const namesB = [localDocName(...b, "pg_1"), outboxDbName(...b), offlineDbName(...b), queryCacheDbName(b[0])];
    for (const n of namesA) {
      expect(n.startsWith("keeper:usr_a:")).toBe(true);
      expect(namesB).not.toContain(n);
    }
    expect(localRegistryKey("usr_a")).not.toBe(localRegistryKey("usr_b"));
  });

  it("restores nothing of the first person for the second's token", async () => {
    writeOfflineAccount(storage, PREFIX, "tok-a", "usr_a");
    expect(readOfflineAccount(storage, PREFIX, "tok-b")).toBeNull();
    const persister = createOfflinePersister<{ n: number }>(() => readOfflineAccount(storage, PREFIX, "tok-b"), 0);
    expect(await persister.restoreClient()).toBeUndefined();
    storage.data.clear();
  });
});
