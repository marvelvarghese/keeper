import "fake-indexeddb/auto";
import * as Y from "yjs";
import {
  DocSync,
  type DocSyncClient,
  type DocSyncClock,
  type DocSyncState,
} from "@web-console-next/lib/doc-sync";
import { bindLocalDoc, localDocName, type KeyValueStorage } from "@web-console-next/lib/local-doc";
import {
  OFFLINE_CACHE_MAX_AGE_MS,
  createOfflinePersister,
  isOfflineStorageKey,
  isPersistedQueryKey,
  isStoredQuery,
  localDatabasesOf,
  queryCacheDbName,
  readOfflineAccount,
  tokenTag,
  wipeLocalData,
  writeOfflineAccount,
} from "@web-console-next/lib/offline-cache";
import { qk } from "@web-console-next/lib/query-keys";
import { pageIdFromPath, workspaceSlugFromPath } from "@web-console-next/lib/routes";
import { shouldRegisterServiceWorker } from "@web-console-next/lib/sw-register";

// keeper-offline KN-2: what the app keeps so it opens offline, whose it is,
// and that sign-out removes it; plus doc-sync's offline additions.

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 5));
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? "");
}

describe("what is kept on the device", () => {
  it("keeps the frame's and the opened pages' records, nothing else", () => {
    expect(isPersistedQueryKey(qk.workspaces())).toBe(true);
    expect(isPersistedQueryKey(qk.profile())).toBe(true);
    expect(isPersistedQueryKey(qk.chat("org_1", "chat_1"))).toBe(true);
    expect(isPersistedQueryKey(qk.page("org_1", "pg_1"))).toBe(true);
    expect(isPersistedQueryKey(qk.pageChildren("org_1", null))).toBe(true);
    expect(isPersistedQueryKey(qk.favorites("org_1"))).toBe(true);
    expect(isPersistedQueryKey(qk.recents("org_1"))).toBe(true);
    expect(isPersistedQueryKey(qk.trash("org_1"))).toBe(false);
    expect(isPersistedQueryKey(qk.members("org_1"))).toBe(false);
    expect(isPersistedQueryKey(qk.invitationPreview("a".repeat(64)))).toBe(false);
    expect(isPersistedQueryKey(qk.transcript("org_1", "mtg_1"))).toBe(false);
    // KG-21: the member's calendar, so Today and the ask work offline.
    expect(isPersistedQueryKey(qk.calendarAccounts("org_1"))).toBe(true);
    expect(isPersistedQueryKey(qk.calendarEvents("org_1", "2026-12-16"))).toBe(true);
    expect(isPersistedQueryKey(qk.meetingByCalendarEvent("org_1", "google:e1"))).toBe(true);
    expect(isPersistedQueryKey(qk.meetings("org_1"))).toBe(false);
    // KG-32: the list of meetings last seen, but no search.
    expect(isPersistedQueryKey(qk.allMeetings("org_1", "mine"))).toBe(true);
    expect(isPersistedQueryKey(qk.meetingSearch("org_1", "plan"))).toBe(false);
    expect(isPersistedQueryKey(qk.meetingTemplates("org_1"))).toBe(false);
    expect(OFFLINE_CACHE_MAX_AGE_MS).toBe(7 * 24 * 3600 * 1000);
  });

  it("keeps the list of meetings through a failure on the way, and drops it when the server says no (KG-32)", () => {
    const stored = (queryKey: readonly unknown[], error: unknown, hasData = true) => isStoredQuery({ queryKey, state: { status: error ? "error" : "success", data: hasData ? {} : undefined, error } });
    const list = qk.allMeetings("org_1", "mine");
    expect(stored(list, null)).toBe(true);
    for (const error of [new Error("network"), { status: 503 }, { status: 429 }]) expect(stored(list, error)).toBe(true);
    for (const error of [{ status: 401 }, { status: 404 }]) expect(stored(list, error)).toBe(false);
    expect(stored(list, new Error("network"), false)).toBe(false);
    // Seven days from its answer, however often the store is written; the pages' rule is their own.
    const aged = (queryKey: readonly unknown[], days: number) => isStoredQuery({ queryKey, state: { status: "success", data: {}, dataUpdatedAt: 1e12 } }, 1e12 + days * 86_400_000);
    for (const queryKey of [list, qk.calendarEvents("org_1", "2026-12-16"), qk.chats("org_1")]) expect([aged(queryKey, 6), aged(queryKey, 8)]).toEqual([true, false]);
    expect(aged(qk.page("org_1", "pg_1"), 60)).toBe(true);
    // Everything else as before.
    expect(stored(qk.page("org_1", "pg_1"), { status: 503 })).toBe(false);
    expect(isOfflineStorageKey("keeper.next.meetings-show", "usr_a", "keeper.next")).toBe(true);
  });

  it("restores a person's cache only for the token it was seen with", () => {
    const store = memory();
    expect(readOfflineAccount(store, "keeper.next", "tok-a")).toBeNull();
    writeOfflineAccount(store, "keeper.next", "tok-a", "usr_a");
    expect(readOfflineAccount(store, "keeper.next", "tok-a")).toBe("usr_a");
    // Someone else signed in on this browser: nothing of usr_a.
    expect(readOfflineAccount(store, "keeper.next", "tok-b")).toBeNull();
    expect(readOfflineAccount(store, "keeper.next", null)).toBeNull();
    // The token itself is never stored there.
    expect([...store.data.values()].join("")).not.toContain("tok-a");
    expect(tokenTag("tok-a")).toMatch(/^[0-9a-f]{8}$/);
    expect(tokenTag("tok-a")).not.toBe(tokenTag("tok-b"));
  });

  it("persists to the current person's database, and restores nobody else's", async () => {
    let account: string | null = "usr_p";
    const persister = createOfflinePersister<{ n: number }>(() => account, 0);
    await persister.persistClient({ n: 1 });
    await settle();
    expect(await persister.restoreClient()).toEqual({ n: 1 });
    expect(await databaseNames()).toContain(queryCacheDbName("usr_p"));

    // Signed in as someone else: a write meant for usr_p is dropped, and the
    // restore is the new person's (none yet).
    await persister.persistClient({ n: 2 });
    account = "usr_q";
    await settle();
    expect(await persister.restoreClient()).toBeUndefined();
    account = "usr_p";
    expect(await persister.restoreClient()).toEqual({ n: 1 });
    account = null;
    expect(await persister.restoreClient()).toBeUndefined();
  });

  it("sign-out deletes every database of the person and only theirs", async () => {
    const store = memory();
    writeOfflineAccount(store, "keeper.next", "tok", "usr_w");
    store.setItem("keeper.next.unsent.usr_w.org_1", JSON.stringify(["pg_1"]));
    const keep = localDocName("usr_other", "org_1", "pg_1");
    for (const name of [localDocName("usr_w", "org_1", "pg_1"), localDocName("usr_w", "org_2", "pg_2"), keep]) {
      const doc = new Y.Doc();
      const local = bindLocalDoc(name, doc);
      await local.whenSynced;
      doc.getText("t").insert(0, "x");
      await settle();
      await local.destroy();
    }
    const persister = createOfflinePersister<{ n: number }>(() => "usr_w", 0);
    await persister.persistClient({ n: 1 });
    await settle();
    expect(localDatabasesOf("usr_w", await databaseNames())).toHaveLength(3);

    // Storage here is a Map, not a Storage: the unsent list is cleared by key below.
    await wipeLocalData("usr_w", store, "keeper.next");
    const left = await databaseNames();
    expect(localDatabasesOf("usr_w", left)).toEqual([]);
    expect(left).toContain(keep);
    expect(readOfflineAccount(store, "keeper.next", "tok")).toBeNull();
  });

  it("lists a person's databases by prefix, not by substring", () => {
    expect(
      localDatabasesOf("usr_1", ["keeper:usr_1:query-cache", "keeper:usr_10:query-cache", "keeper:usr_1:o:doc:p", "x"]),
    ).toEqual(["keeper:usr_1:query-cache", "keeper:usr_1:o:doc:p"]);
  });
});

describe("ids from the address (risk KN-B)", () => {
  it("reads the workspace and the page from the address bar", () => {
    expect(workspaceSlugFromPath("/w/acme/p/pg_1")).toBe("acme");
    expect(workspaceSlugFromPath("/w/acme%20co/home")).toBe("acme co");
    expect(workspaceSlugFromPath("/login")).toBeNull();
    expect(pageIdFromPath("/w/acme/p/pg_1")).toBe("pg_1");
  });
});

describe("service worker registration", () => {
  it("happens in production builds only", () => {
    expect(shouldRegisterServiceWorker("production", true)).toBe(true);
    expect(shouldRegisterServiceWorker("development", true)).toBe(false);
    expect(shouldRegisterServiceWorker("production", false)).toBe(false);
    expect(shouldRegisterServiceWorker(undefined, true)).toBe(false);
  });
});

describe("DocSync offline additions", () => {
  class Clock implements DocSyncClock {
    timers = new Map<number, () => void>();
    next = 1;
    setTimeout(fn: () => void): unknown {
      const id = this.next++;
      this.timers.set(id, fn);
      return id;
    }
    clearTimeout(h: unknown): void {
      this.timers.delete(h as number);
    }
    async runAll(): Promise<void> {
      for (let i = 0; i < 5 && this.timers.size > 0; i++) {
        const fns = [...this.timers.values()];
        this.timers.clear();
        for (const fn of fns) fn();
        await settle();
      }
    }
  }

  function setup() {
    const server = new Y.Doc();
    server.getText("t").insert(0, "seed");
    let online = false;
    const sent: Uint8Array[] = [];
    const client: DocSyncClient = {
      save: async ({ update, stateVector }) => {
        if (!online) throw new TypeError("Failed to fetch");
        sent.push(update);
        Y.applyUpdate(server, update);
        return { seq: 1, update: Y.encodeStateAsUpdate(server, stateVector) };
      },
      pull: async (sv) => {
        if (!online) throw new TypeError("Failed to fetch");
        return { seq: 1, update: Y.encodeStateAsUpdate(server, sv) };
      },
    };
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    const clock = new Clock();
    const states: DocSyncState[] = [];
    const acks: Uint8Array[] = [];
    const sync = new DocSync(doc, client, {
      clock,
      pullIntervalMs: 0,
      onSyncState: (s) => states.push(s),
      onAcknowledged: (sv) => acks.push(sv),
    });
    return { server, doc, sync, clock, states, acks, sent, setOnline: (v: boolean) => (online = v) };
  }

  it("sends an earlier session's edits handed in with queueUpdate", async () => {
    const server = new Y.Doc();
    server.getText("t").insert(0, "seed");
    const serverVector = Y.encodeStateVector(server);
    // The device's copy: the server's document plus an edit never sent.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    doc.getText("t").insert(4, "!");
    const sent: Uint8Array[] = [];
    const acks: Uint8Array[] = [];
    const clock = new Clock();
    const sync = new DocSync(
      doc,
      {
        save: async ({ update, stateVector }) => {
          sent.push(update);
          Y.applyUpdate(server, update);
          return { seq: 2, update: Y.encodeStateAsUpdate(server, stateVector) };
        },
        pull: async (sv) => ({ seq: 2, update: Y.encodeStateAsUpdate(server, sv) }),
      },
      { clock, pullIntervalMs: 0, onAcknowledged: (sv) => acks.push(sv) },
    );
    expect(sync.pending).toBe(0); // loaded before the loop: not queued by it
    sync.queueUpdate(new Uint8Array([0, 0])); // nothing: ignored
    expect(sync.pending).toBe(0);
    sync.queueUpdate(Y.encodeStateAsUpdate(doc, serverVector));
    expect(sync.pending).toBe(1);
    await clock.runAll();
    expect(sent).toHaveLength(1);
    expect(server.getText("t").toString()).toBe("seed!");
    expect(acks).toEqual([Y.encodeStateVector(doc)]);
  });

  it("reports no-network, and sends at once on retryNow", async () => {
    const t = setup();
    t.doc.getText("t").insert(0, "a");
    await t.clock.runAll(); // the save timer, then a failed save, then a back-off timer
    expect(t.sync.offline).toBe(true);
    expect(t.states).toContainEqual({ pending: 1, networkError: true });
    t.clock.timers.clear(); // the back-off would wait; the browser says online
    t.setOnline(true);
    t.sync.retryNow();
    await t.clock.runAll();
    expect(t.sent).toHaveLength(1);
    expect(t.sync.offline).toBe(false);
    expect(t.server.getText("t").toString()).toBe("aseed");
    expect(t.states.at(-1)).toEqual({ pending: 0, networkError: false });
    expect(t.acks).toHaveLength(1);
  });

  it("acknowledges after a pull with nothing waiting", async () => {
    const t = setup();
    t.setOnline(true);
    await t.sync.refresh();
    expect(t.acks).toHaveLength(1);
    expect(t.acks[0]).toEqual(Y.encodeStateVector(t.doc));
  });
});
