import {
  SyncStatusStore,
  deriveIndicator,
  idleIndicator,
  indicatorLabel,
  type SyncIndicator,
} from "@web-console-next/lib/sync-status";

// keeper-offline KN-2: the top bar's indicator — offline, sending, or nothing.

describe("deriveIndicator", () => {
  const docs = (entries: Array<[string, number, boolean]>) =>
    new Map(entries.map(([id, pending, networkError]) => [id, { pending, networkError }]));

  it("shows nothing when everything is on the server", () => {
    expect(deriveIndicator({ online: true, docs: docs([["pg_a", 0, false]]), unsent: new Set() })).toEqual({
      state: "idle",
    });
  });

  it("is sending while changes wait, counting pages not updates", () => {
    expect(deriveIndicator({ online: true, docs: docs([["pg_a", 5, false]]), unsent: new Set() })).toEqual({
      state: "sending",
      pages: 1,
    });
    // A page open and listed as unsent counts once; a closed unsent page counts too.
    expect(
      deriveIndicator({ online: true, docs: docs([["pg_a", 2, false]]), unsent: new Set(["pg_a", "pg_b"]) }),
    ).toEqual({ state: "sending", pages: 2 });
  });

  it("is offline when the browser says so, or a request found no network", () => {
    expect(deriveIndicator({ online: false, docs: docs([]), unsent: new Set() })).toEqual({
      state: "offline",
      pages: 0,
    });
    expect(deriveIndicator({ online: true, docs: docs([["pg_a", 1, true]]), unsent: new Set() })).toEqual({
      state: "offline",
      pages: 1,
    });
  });
});

describe("indicatorLabel", () => {
  it("says what is waiting", () => {
    expect(indicatorLabel({ state: "idle" })).toBe("");
    expect(indicatorLabel({ state: "offline", pages: 0 })).toBe("Offline. Changes are kept on this device.");
    expect(indicatorLabel({ state: "offline", pages: 1 })).toBe(
      "Offline. Changes to 1 page are waiting to be sent.",
    );
    expect(indicatorLabel({ state: "sending", pages: 3 })).toBe(
      "Sending… Changes to 3 pages are waiting to be sent.",
    );
  });
});

describe("SyncStatusStore", () => {
  it("walks idle → sending → offline → sending → idle, telling subscribers only of changes", () => {
    const store = new SyncStatusStore(true);
    const seen: SyncIndicator[] = [];
    const off = store.subscribe(() => seen.push(store.getSnapshot()));
    expect(store.getSnapshot()).toEqual({ state: "idle" });

    store.setDoc("pg_a", { pending: 0, networkError: false });
    expect(seen).toHaveLength(0); // still idle: no notification

    store.setDoc("pg_a", { pending: 1, networkError: false });
    store.setDoc("pg_a", { pending: 3, networkError: false }); // same page count: no notification
    store.setOnline(false);
    store.setOnline(false);
    store.setOnline(true);
    store.setDoc("pg_a", { pending: 3, networkError: true }); // a save found no network
    store.setDoc("pg_a", { pending: 0, networkError: false }); // acknowledged
    expect(seen).toEqual([
      { state: "sending", pages: 1 },
      { state: "offline", pages: 1 },
      { state: "sending", pages: 1 },
      { state: "offline", pages: 1 },
      { state: "idle" },
    ]);
    expect(store.hasDoc("pg_a")).toBe(true);

    // A page closed with changes left on the device still counts.
    store.setDoc("pg_b", { pending: 1, networkError: false });
    store.setUnsent(["pg_b"]);
    store.removeDoc("pg_b");
    expect(store.getSnapshot()).toEqual({ state: "sending", pages: 1 });
    store.setUnsent([]);
    expect(store.getSnapshot()).toEqual({ state: "idle" });
    expect(store.hasDoc("pg_b")).toBe(false);

    off();
    store.setOnline(false);
    expect(seen.at(-1)).toEqual({ state: "idle" });
  });

  it("keeps the snapshot's identity while nothing changes (useSyncExternalStore)", () => {
    const store = new SyncStatusStore(false);
    const first = store.getSnapshot();
    store.setOnline(false);
    expect(store.getSnapshot()).toBe(first);
    expect(idleIndicator()).toBe(idleIndicator());
  });
});
