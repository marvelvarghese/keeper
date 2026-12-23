import "fake-indexeddb/auto";
import { QueryClient } from "@tanstack/query-core";
import type { GetPageResponse, PublicPage } from "@saas/contracts/pages";
import {
  OFFLINE_SET_MAX_BYTES,
  OFFLINE_SET_MAX_PAGES,
  OFFLINE_SET_WINDOW_MS,
  OfflineSetRunner,
  docsToFetch,
  selectOfflineSet,
  type CandidatePage,
  type OfflineSetDeps,
  type Timers,
} from "@web-console-next/lib/offline-set";
import {
  idbOfflineStore,
  memoryOfflineStore,
  offlineDbName,
  recordOpened,
  type OfflineSetEntry,
  type OfflineStore,
} from "@web-console-next/lib/offline-store";
import { breadcrumbFrom, seedPageRecords } from "@web-console-next/lib/page-cache";
import { qk } from "@web-console-next/lib/query-keys";

// keeper-offline KN-4: which pages are kept offline, how they are fetched in
// the background, and what is let go.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-15T12:00:00Z");

function entry(pageId: string, over: Partial<OfflineSetEntry> = {}): OfflineSetEntry {
  return { pageId, openedAt: null, held: true, bytes: 0, syncedAt: NOW - DAY, pageUpdatedAt: "2026-12-01T00:00:00.000Z", ...over };
}

const recent = (pageId: string, daysAgo: number): CandidatePage => ({
  pageId,
  updatedAt: "2026-12-01T00:00:00.000Z",
  visitedAt: NOW - daysAgo * DAY,
});
const fav = (pageId: string): CandidatePage => ({ pageId, updatedAt: "2026-12-01T00:00:00.000Z" });

describe("the offline set: selection", () => {
  it("holds pages opened in 14 days and favourites, and lets older ones go", () => {
    const s = selectOfflineSet({
      now: NOW,
      entries: [entry("pg_old", { openedAt: NOW - 20 * DAY }), entry("pg_here", { openedAt: NOW - 2 * DAY })],
      recents: [recent("pg_elsewhere", 3), recent("pg_stale", 15)],
      favorites: [fav("pg_fav")],
      unsent: new Set(),
    });
    expect(s.keep).toEqual(["pg_fav", "pg_here", "pg_elsewhere"]);
    expect(s.evict).toEqual(["pg_old"]);
    expect(OFFLINE_SET_WINDOW_MS).toBe(14 * DAY);
  });

  it("uses the later of this device's open and the server's visit", () => {
    const s = selectOfflineSet({
      now: NOW,
      entries: [entry("pg_a", { openedAt: NOW - 30 * DAY })],
      recents: [recent("pg_a", 1)],
      favorites: [],
      unsent: new Set(),
    });
    expect(s.keep).toEqual(["pg_a"]);
    expect(s.evict).toEqual([]);
  });

  it("caps at 200 pages, evicting the least recently opened", () => {
    expect(OFFLINE_SET_MAX_PAGES).toBe(200);
    const entries = Array.from({ length: 205 }, (_, i) => entry(`pg_${String(i).padStart(3, "0")}`, { openedAt: NOW - i * 60_000 }));
    const s = selectOfflineSet({ now: NOW, entries, recents: [], favorites: [], unsent: new Set() });
    expect(s.keep).toHaveLength(200);
    expect(s.evict).toEqual(["pg_200", "pg_201", "pg_202", "pg_203", "pg_204"]);
  });

  it("caps at 50 MB of documents", () => {
    expect(OFFLINE_SET_MAX_BYTES).toBe(50 * 1024 * 1024);
    const mb = 1024 * 1024;
    const s = selectOfflineSet({
      now: NOW,
      entries: [
        entry("pg_new", { openedAt: NOW - 1000, bytes: 30 * mb }),
        entry("pg_mid", { openedAt: NOW - 2000, bytes: 30 * mb }),
        entry("pg_small", { openedAt: NOW - 3000, bytes: 10 * mb }),
      ],
      recents: [],
      favorites: [],
      unsent: new Set(),
    });
    // The second 30 MB would pass the cap; the smaller, older one still fits.
    expect(s.keep).toEqual(["pg_new", "pg_small"]);
    expect(s.evict).toEqual(["pg_mid"]);
  });

  it("never evicts a page with unsent changes, nor one open in an editor", () => {
    const entries = [
      entry("pg_unsent", { openedAt: NOW - 90 * DAY, bytes: 10 }),
      entry("pg_open", { openedAt: NOW - 90 * DAY }),
      entry("pg_a", { openedAt: NOW - DAY }),
      entry("pg_b", { openedAt: NOW - 2 * DAY }),
    ];
    const s = selectOfflineSet({
      now: NOW,
      entries,
      recents: [],
      favorites: [],
      unsent: new Set(["pg_unsent"]),
      open: new Set(["pg_open"]),
      maxPages: 2, // the unsent page counts towards it
    });
    expect(s.keep).toContain("pg_unsent");
    expect(s.evict).toEqual(["pg_b"]);
    expect(s.evict).not.toContain("pg_unsent");
    expect(s.evict).not.toContain("pg_open");
  });

  it("ranks favourites before other recent pages under the cap", () => {
    const s = selectOfflineSet({
      now: NOW,
      entries: [entry("pg_recent", { openedAt: NOW })],
      recents: [],
      favorites: [fav("pg_fav")],
      unsent: new Set(),
      maxPages: 1,
    });
    expect(s.keep).toEqual(["pg_fav"]);
    expect(s.evict).toEqual(["pg_recent"]);
  });

  it("fetches documents missing, never fetched, or changed since", () => {
    const list = docsToFetch({
      keep: ["pg_missing", "pg_fresh", "pg_changed", "pg_unfetched", "pg_unsent", "pg_open"],
      entries: [
        entry("pg_fresh"),
        entry("pg_changed"),
        entry("pg_unfetched", { syncedAt: null }),
        entry("pg_unsent"),
        entry("pg_open", { held: false }),
      ],
      updatedAt: new Map([
        ["pg_fresh", "2026-12-01T00:00:00.000Z"],
        ["pg_changed", "2026-12-10T00:00:00.000Z"],
      ]),
      unsent: new Set(["pg_unsent"]),
      open: new Set(["pg_open"]),
    });
    expect(list).toEqual(["pg_missing", "pg_changed", "pg_unfetched"]);
  });
});

describe("the offline set: its store", () => {
  it("keeps entries per person and workspace in IndexedDB", async () => {
    expect(offlineDbName("usr_a", "org_1")).toBe("keeper:usr_a:org_1:offline");
    const store = idbOfflineStore(offlineDbName("usr_a", "org_1"));
    await recordOpened(store, "pg_1", NOW);
    await store.putEntry(entry("pg_2", { bytes: 42 }));
    await recordOpened(store, "pg_2", NOW + 1);
    const list = (await store.listEntries()).sort((a, b) => a.pageId.localeCompare(b.pageId));
    expect(list.map((e) => [e.pageId, e.openedAt, e.held, e.bytes])).toEqual([
      ["pg_1", NOW, true, 0],
      ["pg_2", NOW + 1, true, 42],
    ]);
    await store.deleteEntry("pg_1");
    expect((await store.listEntries()).map((e) => e.pageId)).toEqual(["pg_2"]);
    // Another person's database is another database.
    expect(await idbOfflineStore(offlineDbName("usr_b", "org_1")).listEntries()).toEqual([]);
  });
});

// --- The background task ------------------------------------------------------------

/** Timers driven by hand; promises (and the memory store) settle between steps. */
class FakeTimers implements Timers {
  now = 0;
  private next = 1;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.pending.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await flush();
      const due = [...this.pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
    }
    this.now = end;
    await flush();
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

type FetchImpl = (pageId: string) => Promise<{ bytes: number }>;

interface Harness {
  deps: OfflineSetDeps;
  store: OfflineStore;
  fetched: string[];
  deleted: string[];
  state: { online: boolean; saveData: boolean; unsent: Set<string>; open: Set<string> };
  setFetch(impl: FetchImpl): void;
  timers: FakeTimers;
}

function harness(over: Partial<OfflineSetDeps> = {}): Harness {
  const store = memoryOfflineStore();
  const fetched: string[] = [];
  const deleted: string[] = [];
  const state = { online: true, saveData: false, unsent: new Set<string>(), open: new Set<string>() };
  let impl: FetchImpl = async (pageId) => {
    fetched.push(pageId);
    return { bytes: 100 };
  };
  const timers = new FakeTimers();
  const deps: OfflineSetDeps = {
    store,
    candidates: async () => ({ recents: [recent("pg_r1", 1), recent("pg_r2", 2)], favorites: [fav("pg_f")] }),
    fetchDoc: (pageId) => impl(pageId),
    deleteDoc: async (pageId) => void deleted.push(pageId),
    unsent: () => state.unsent,
    open: () => state.open,
    online: () => state.online,
    saveData: () => state.saveData,
    whenIdle: () => Promise.resolve(),
    now: () => NOW,
    timers,
    settleMs: 5_000,
    intervalMs: 600_000,
    ...over,
  };
  return { deps, store, fetched, deleted, state, timers, setFetch: (f) => (impl = f) };
}

describe("the offline set: background fetching", () => {
  it("waits for the app to settle, then fetches one document at a time", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const h = harness();
    h.setFetch(async (pageId) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight--;
      h.fetched.push(pageId);
      return { bytes: 100 };
    });
    const runner = new OfflineSetRunner(h.deps);
    runner.start();
    await h.timers.advance(4_999);
    expect(h.fetched).toEqual([]);
    await h.timers.advance(1);
    expect(h.fetched).toEqual(["pg_f", "pg_r1", "pg_r2"]);
    expect(maxInFlight).toBe(1);
    const stored = await h.store.listEntries();
    expect(stored.every((e) => e.held && e.bytes === 100 && e.syncedAt === NOW)).toBe(true);

    // Nothing changed: the next pass, an interval later, fetches nothing.
    await h.timers.advance(600_000);
    expect(h.fetched).toHaveLength(3);
    runner.dispose();
  });

  it("waits for idleness before each fetch", async () => {
    const waits: Array<() => void> = [];
    const h = harness({ whenIdle: () => new Promise<void>((r) => waits.push(r)) });
    const run = new OfflineSetRunner(h.deps).runOnce();
    await flush();
    expect(h.fetched).toEqual([]);
    expect(waits).toHaveLength(1);
    waits.shift()!();
    await flush();
    expect(h.fetched).toEqual(["pg_f"]);
    for (let i = 0; i < 2; i++) {
      waits.shift()!();
      await flush();
    }
    expect(await run).toBe("done");
    expect(h.fetched).toEqual(["pg_f", "pg_r1", "pg_r2"]);
  });

  it("pauses offline and on saveData, and resumes on a poke", async () => {
    const h = harness();
    h.state.online = false;
    const runner = new OfflineSetRunner(h.deps);
    expect(await runner.runOnce()).toBe("paused");
    h.state.online = true;
    h.state.saveData = true;
    expect(await runner.runOnce()).toBe("paused");
    expect(h.fetched).toEqual([]);
    h.state.saveData = false;
    runner.poke();
    await h.timers.advance(5_000);
    expect(h.fetched).toHaveLength(3);
    runner.dispose();
  });

  it("stops a pass when the network goes mid-way", async () => {
    const h = harness();
    h.setFetch(async (pageId) => {
      if (pageId === "pg_r1") throw new TypeError("Failed to fetch");
      h.fetched.push(pageId);
      return { bytes: 1 };
    });
    expect(await new OfflineSetRunner(h.deps).runOnce()).toBe("paused");
    expect(h.fetched).toEqual(["pg_f"]);
  });

  it("waits out Retry-After on a 429", async () => {
    const h = harness();
    let limited = true;
    h.setFetch(async (pageId) => {
      if (limited) {
        limited = false;
        throw Object.assign(new Error("slow down"), { code: "rate_limited", status: 429, retryAfterSeconds: 30 });
      }
      h.fetched.push(pageId);
      return { bytes: 1 };
    });
    const runner = new OfflineSetRunner(h.deps);
    expect(await runner.runOnce()).toBe("rate-limited");
    expect(h.fetched).toEqual([]);
    await h.timers.advance(29_999);
    expect(h.fetched).toEqual([]);
    await h.timers.advance(1);
    expect(h.fetched).toEqual(["pg_f", "pg_r1", "pg_r2"]);
    runner.dispose();
  });

  it("lets go of a page the server says is gone or not the person's", async () => {
    const h = harness();
    await h.store.putEntry(entry("pg_r1", { syncedAt: null }));
    h.setFetch(async (pageId) => {
      if (pageId === "pg_r1") throw Object.assign(new Error("gone"), { code: "not_found", status: 404 });
      h.fetched.push(pageId);
      return { bytes: 1 };
    });
    expect(await new OfflineSetRunner(h.deps).runOnce()).toBe("done");
    expect(h.deleted).toEqual(["pg_r1"]);
    expect((await h.store.listEntries()).map((e) => e.pageId).sort()).toEqual(["pg_f", "pg_r2"]);
  });

  it("never fetches over, nor evicts, a page with unsent changes or open in an editor", async () => {
    const h = harness({ maxPages: 3 });
    h.state.unsent = new Set(["pg_r1"]);
    h.state.open = new Set(["pg_r2"]);
    await h.store.putEntry(entry("pg_r1", { openedAt: NOW - 90 * DAY }));
    await h.store.putEntry(entry("pg_r2", { openedAt: NOW - 90 * DAY }));
    expect(await new OfflineSetRunner(h.deps).runOnce()).toBe("done");
    expect(h.fetched).toEqual(["pg_f"]);
    expect(h.deleted).toEqual([]);
  });

  it("evicts beyond the cap once sizes are known", async () => {
    const h = harness({ maxBytes: 150 });
    expect(await new OfflineSetRunner(h.deps).runOnce()).toBe("done");
    // Three documents of 100 bytes: only the favourite fits under 150.
    expect(h.deleted.sort()).toEqual(["pg_r1", "pg_r2"]);
    expect((await h.store.listEntries()).map((e) => e.pageId)).toEqual(["pg_f"]);
  });
});

describe("the offline set: page records without a visit", () => {
  const page = (id: string, parentId: string | null, title = id): PublicPage => ({
    id,
    orgId: "org_1",
    parentId,
    kind: "page",
    databaseId: null,
    title,
    icon: null,
    cover: null,
    position: "a0",
    createdBy: "usr_a",
    updatedBy: "usr_a",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    trashedAt: null,
    trashedRoot: null,
    hasChildren: false,
  });

  it("builds a breadcrumb from known records, or says it can't", () => {
    const byId = new Map([
      ["pg_root", page("pg_root", null, "Root")],
      ["pg_mid", page("pg_mid", "pg_root", "Mid")],
    ]);
    expect(breadcrumbFrom(page("pg_leaf", "pg_mid"), byId)).toEqual([
      { id: "pg_root", title: "Root", icon: null },
      { id: "pg_mid", title: "Mid", icon: null },
    ]);
    expect(breadcrumbFrom(page("pg_x", "pg_unknown"), byId)).toBeNull();
    expect(breadcrumbFrom(page("pg_top", null), byId)).toEqual([]);
  });

  it("seeds stale records for pages the cache lacks, and leaves the rest", () => {
    const qc = new QueryClient();
    const existing: GetPageResponse = { page: page("pg_have", null, "Kept"), breadcrumb: [] };
    qc.setQueryData(qk.page("org_1", "pg_have"), existing);
    const n = seedPageRecords(qc, "org_1", [page("pg_root", null, "Root"), page("pg_child", "pg_root"), page("pg_have", null, "New")]);
    expect(n).toBe(2);
    expect(qc.getQueryData(qk.page("org_1", "pg_have"))).toBe(existing);
    const child = qc.getQueryData<GetPageResponse>(qk.page("org_1", "pg_child"))!;
    expect(child.breadcrumb).toEqual([{ id: "pg_root", title: "Root", icon: null }]);
    // Stale at once: opening the page online asks the server (and records the visit).
    const state = qc.getQueryCache().find({ queryKey: qk.page("org_1", "pg_child") })!.state;
    expect(state.status).toBe("success");
    expect(state.dataUpdatedAt).toBe(0);
  });
});
