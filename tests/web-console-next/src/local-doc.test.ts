import "fake-indexeddb/auto";
import * as Y from "yjs";
import {
  DocSync,
  REMOTE_ORIGIN,
  isNetworkError,
  type DocSyncAnswer,
  type DocSyncClient,
  type DocSyncClock,
  type DocSyncState,
} from "@web-console-next/lib/doc-sync";
import type { SeededDoc } from "@web-console-next/lib/doc-seed";
import {
  UnsentRegistry,
  bindLocalDoc,
  flushLocalDoc,
  hasContent,
  isUnreachable,
  localDbPrefix,
  localDocName,
  missingUpdate,
  openPageDoc,
  type KeyValueStorage,
} from "@web-console-next/lib/local-doc";

// keeper-offline KN-2: a page's document on the device (y-indexeddb on
// fake-indexeddb here), opened before the server's, and the reconnect that
// sends exactly what the server lacks.

const FRAGMENT = "document";

// --- a fake clock for doc-sync ---------------------------------------------------

class FakeClock implements DocSyncClock {
  now = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await settle();
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) {
        if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry;
      }
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
    }
    this.now = end;
    await settle();
  }
}

/** Let IndexedDB (fake-indexeddb runs on real timers) and promises finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 5));
}

// --- a server that merges with Yjs, seeded as pages-worker seeds ------------------

/** One root paragraph block, made with a fixed client id as KN-1's seed is. */
function seedUpdate(): Uint8Array {
  const seed = new Y.Doc();
  seed.clientID = 0;
  const group = new Y.XmlElement("blockGroup");
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", "seed-0123456789ab");
  const paragraph = new Y.XmlElement("paragraph");
  container.insert(0, [paragraph]);
  group.insert(0, [container]);
  seed.getXmlFragment(FRAGMENT).insert(0, [group]);
  return Y.encodeStateAsUpdate(seed);
}

function offlineError(): Error {
  return new TypeError("Failed to fetch");
}

class FakeServer {
  readonly doc = new Y.Doc();
  online = true;
  seq = 1;
  readonly saved: Uint8Array[] = [];
  constructor() {
    Y.applyUpdate(this.doc, seedUpdate());
  }
  private reach(): void {
    if (!this.online) throw offlineError();
  }
  load = async (): Promise<SeededDoc> => {
    this.reach();
    return { state: Y.encodeStateAsUpdate(this.doc), seq: this.seq, schemaVersion: 1 };
  };
  merge(update: Uint8Array, stateVector: Uint8Array): DocSyncAnswer {
    Y.applyUpdate(this.doc, update);
    this.seq += 1;
    return { seq: this.seq, update: Y.encodeStateAsUpdate(this.doc, stateVector) };
  }
  client(): DocSyncClient {
    return {
      save: async ({ update, stateVector }) => {
        this.reach();
        this.saved.push(update);
        return this.merge(update, stateVector);
      },
      pull: async (stateVector) => {
        this.reach();
        return this.merge(new Uint8Array([0, 0]), stateVector);
      },
    };
  }
}

/** The paragraphs' text, in order. */
function texts(doc: Y.Doc): string[] {
  return rootContainers(doc).map((c) => {
    const para = c.get(0) as Y.XmlElement | undefined;
    const t = para?.get(0);
    return t instanceof Y.XmlText ? t.toString() : "";
  });
}

function rootContainers(doc: Y.Doc): Y.XmlElement[] {
  const group = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement | undefined;
  return group ? (group.toArray() as Y.XmlElement[]) : [];
}

/** A new paragraph block at the end, as the editor would add one. */
function addParagraph(doc: Y.Doc, text: string): void {
  const group = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", `b-${doc.clientID}-${group.length}`);
  const para = new Y.XmlElement("paragraph");
  para.insert(0, [new Y.XmlText(text)]);
  container.insert(0, [para]);
  group.insert(group.length, [container]);
}

/** A device: a tab with the page open, its copy on "disk", its autosave loop. */
async function openDevice(name: string, server: FakeServer, clock: FakeClock) {
  const doc = new Y.Doc();
  const local = bindLocalDoc(name, doc);
  const opened = await openPageDoc({ doc, local, load: server.load });
  const states: DocSyncState[] = [];
  let sync: DocSync | null = null;
  if (opened.kind === "ready") {
    sync = new DocSync(doc, server.client(), {
      clock,
      pullIntervalMs: 0,
      onSyncState: (s) => states.push(s),
      onAcknowledged: (sv) => void local.setAcked(sv),
    });
    if (opened.pending) sync.queueUpdate(opened.pending);
  }
  return {
    doc,
    local,
    opened,
    sync,
    states,
    /** Close the tab: the loop stops, the copy stays on the device. */
    async close() {
      sync?.dispose();
      await settle();
      await local.destroy();
      doc.destroy();
    },
  };
}

let dbCounter = 0;
function freshName(): string {
  dbCounter += 1;
  return localDocName("usr_1", "org_1", `pg_${dbCounter}`);
}

// --- tests -----------------------------------------------------------------------

describe("names and helpers", () => {
  it("names one database per person, workspace and page", () => {
    expect(localDocName("usr_a", "org_b", "pg_c")).toBe("keeper:usr_a:org_b:doc:pg_c");
    expect(localDocName("usr_a", "org_b", "pg_c").startsWith(localDbPrefix("usr_a"))).toBe(true);
  });

  it("tells an empty difference from a real one", () => {
    const doc = new Y.Doc();
    expect(missingUpdate(doc, null)).toBeNull();
    doc.getText("t").insert(0, "x");
    const sv = Y.encodeStateVector(doc);
    expect(missingUpdate(doc, sv)).toBeNull();
    doc.getText("t").insert(1, "y");
    expect(missingUpdate(doc, sv)).not.toBeNull();
  });

  it("knows no-network from an answer", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(Object.assign(new Error("x"), { code: "internal_error", status: 500 }))).toBe(false);
    expect(isUnreachable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isUnreachable(Object.assign(new Error("x"), { code: "internal_error" }))).toBe(true);
    expect(isUnreachable(Object.assign(new Error("x"), { code: "rate_limited" }))).toBe(true);
    expect(isUnreachable(Object.assign(new Error("x"), { code: "not_found" }))).toBe(false);
    expect(isUnreachable(Object.assign(new Error("x"), { code: "forbidden" }))).toBe(false);
  });
});

describe("openPageDoc", () => {
  it("opens from the server the first time and keeps a copy", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const name = freshName();
    const a = await openDevice(name, server, clock);
    expect(a.opened).toEqual({ kind: "ready", source: "server", pending: null, schemaVersion: 1 });
    expect(rootContainers(a.doc)).toHaveLength(1);
    await a.close();

    // The copy is on the device: offline, the page still opens.
    server.online = false;
    const b = await openDevice(name, server, clock);
    expect(b.opened).toMatchObject({ kind: "ready", source: "device", pending: null });
    expect(rootContainers(b.doc)).toHaveLength(1);
    await b.close();
  });

  it("does not open offline a page this device has never held", async () => {
    const server = new FakeServer();
    server.online = false;
    const a = await openDevice(freshName(), server, new FakeClock());
    expect(a.opened).toEqual({ kind: "unavailable" });
    expect(hasContent(a.doc)).toBe(false);
    await a.close();
  });

  it("never opens the copy over an answer about the page", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const name = freshName();
    await (await openDevice(name, server, clock)).close();
    const doc = new Y.Doc();
    const local = bindLocalDoc(name, doc);
    await expect(
      openPageDoc({
        doc,
        local,
        load: async () => {
          throw Object.assign(new Error("gone"), { code: "not_found", status: 404 });
        },
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    await local.destroy();
  });

  it("keeps the page's schema version, so a newer page stays read-only offline (KB-1)", async () => {
    const server = new FakeServer();
    const name = freshName();
    const doc = new Y.Doc();
    const local = bindLocalDoc(name, doc);
    const opened = await openPageDoc({
      doc,
      local,
      load: async () => ({ ...(await server.load()), schemaVersion: 9 }),
    });
    expect(opened).toMatchObject({ schemaVersion: 9 });
    await local.destroy();
    server.online = false;
    const again = new Y.Doc();
    const local2 = bindLocalDoc(name, again);
    expect(await openPageDoc({ doc: again, local: local2, load: server.load })).toMatchObject({
      source: "device",
      schemaVersion: 9,
    });
    await local2.destroy();
  });

  it("opens the copy alone when the server is slow", async () => {
    const server = new FakeServer();
    const name = freshName();
    await (await openDevice(name, server, new FakeClock())).close();
    const doc = new Y.Doc();
    const local = bindLocalDoc(name, doc);
    const timer: { fire: (() => void) | null } = { fire: null };
    const opened = openPageDoc({
      doc,
      local,
      load: () => new Promise<SeededDoc>(() => {}), // never answers
      serverWaitMs: 4000,
      timers: {
        setTimeout: (fn) => {
          timer.fire = fn;
          return 1;
        },
        clearTimeout: () => {},
      },
    });
    await settle();
    expect(timer.fire).not.toBeNull();
    timer.fire!();
    expect(await opened).toMatchObject({ kind: "ready", source: "device" });
    await local.destroy();
  });
});

describe("offline edits", () => {
  it("survive a reload, and reconnect sends exactly what the server lacks", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const name = freshName();

    // Online: open, type, saved and acknowledged.
    const a = await openDevice(name, server, clock);
    addParagraph(a.doc, "online");
    await clock.advance(1000);
    expect(texts(server.doc)).toEqual(["", "online"]);

    // Offline: type more; the saves fail and the loop says so.
    server.online = false;
    addParagraph(a.doc, "offline one");
    await clock.advance(1000);
    expect(a.sync!.offline).toBe(true);
    expect(a.states.at(-1)).toEqual({ pending: 1, networkError: true });
    await a.close();

    // Reload, still offline: the edits come back from the device.
    const b = await openDevice(name, server, clock);
    expect(b.opened).toMatchObject({ kind: "ready", source: "device" });
    expect(texts(b.doc)).toEqual(["", "online", "offline one"]);
    addParagraph(b.doc, "offline two");
    await clock.advance(1000);
    await b.close();

    // Someone else wrote meanwhile.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(server.doc));
    server.online = true;
    addParagraph(other, "elsewhere");
    server.merge(Y.encodeStateAsUpdate(other, Y.encodeStateVector(server.doc)), new Uint8Array([0]));
    const serverBefore = Y.encodeStateVector(server.doc);
    const before = server.saved.length;

    // Reconnect: open online. What is sent is exactly the offline edits.
    const c = await openDevice(name, server, clock);
    expect(c.opened).toMatchObject({ kind: "ready", source: "server" });
    const pending = (c.opened as { pending: Uint8Array | null }).pending!;
    expect(pending).not.toBeNull();
    const meta = Y.parseUpdateMeta(pending);
    const serverHad = Y.decodeStateVector(serverBefore);
    // Only the device's own client ids, starting where the server stopped.
    for (const [client, from] of meta.from) {
      expect(serverHad.get(client) ?? 0).toBe(from);
    }
    expect([...meta.from.keys()].every((cid) => cid !== 0)).toBe(true);
    await clock.advance(0);
    expect(server.saved.length).toBe(before + 1);
    expect(server.saved[before]).toEqual(pending);

    // Both sides now hold both sets of edits, and one root.
    expect(texts(server.doc).sort()).toEqual(["", "elsewhere", "offline one", "offline two", "online"].sort());
    expect(texts(c.doc).sort()).toEqual(texts(server.doc).sort());
    expect(rootContainers(c.doc).filter((x) => x.getAttribute("id") === "seed-0123456789ab")).toHaveLength(1);
    await c.close();

    // Nothing more to send next time: the copy is acknowledged.
    const d = await openDevice(name, server, clock);
    expect(d.opened).toMatchObject({ pending: null });
    await d.close();
  });

  it("sends a closed page's offline edits from the device alone (flushLocalDoc)", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const name = freshName();
    const a = await openDevice(name, server, clock);
    server.online = false;
    addParagraph(a.doc, "left offline");
    await clock.advance(1000);
    await a.close();

    server.online = true;
    const doc = new Y.Doc();
    const local = bindLocalDoc(name, doc);
    const result = await flushLocalDoc({
      doc,
      local,
      save: async (update, sv) => server.client().save({ update, stateVector: sv }),
    });
    expect(result).toBe("sent");
    expect(texts(server.doc)).toEqual(["", "left offline"]);
    expect(await flushLocalDoc({ doc, local, save: async () => Promise.reject(new Error("not called")) })).toBe(
      "nothing",
    );
    await local.destroy();
  });

  it("two devices editing offline converge, with one root block", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const nameA = localDocName("usr_a", "org_1", "pg_shared");
    const nameB = localDocName("usr_b", "org_1", "pg_shared");

    // Both opened the page online once.
    const a1 = await openDevice(nameA, server, clock);
    const b1 = await openDevice(nameB, server, clock);
    await a1.close();
    await b1.close();

    // Offline, each reloads and writes.
    server.online = false;
    const a = await openDevice(nameA, server, clock);
    const b = await openDevice(nameB, server, clock);
    expect(a.opened).toMatchObject({ source: "device" });
    expect(b.opened).toMatchObject({ source: "device" });
    addParagraph(a.doc, "from A");
    addParagraph(b.doc, "from B");
    await clock.advance(1000);

    // Back online: each loop sends on `online`, and pulls what the other sent.
    server.online = true;
    a.sync!.retryNow();
    await clock.advance(0);
    b.sync!.retryNow();
    await clock.advance(0);
    await a.sync!.refresh();
    await settle();

    const want = ["", "from A", "from B"];
    expect(texts(server.doc).sort()).toEqual(want);
    expect(texts(a.doc).sort()).toEqual(want);
    expect(texts(b.doc).sort()).toEqual(want);
    // The seed block is the same Yjs item on both devices: it is there once.
    for (const doc of [server.doc, a.doc, b.doc]) {
      expect(doc.getXmlFragment(FRAGMENT).length).toBe(1);
      expect(rootContainers(doc).filter((x) => x.getAttribute("id") === "seed-0123456789ab")).toHaveLength(1);
    }
    await a.close();
    await b.close();
  });

  it("does not resend what came from the server", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const name = freshName();
    const a = await openDevice(name, server, clock);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(server.doc));
    addParagraph(other, "theirs");
    server.merge(Y.encodeStateAsUpdate(other), new Uint8Array([0]));
    await a.sync!.refresh();
    expect(texts(a.doc)).toEqual(["", "theirs"]);
    await clock.advance(5000);
    expect(server.saved).toHaveLength(0);
    await a.close();
    const again = await openDevice(name, server, clock);
    expect(again.opened).toMatchObject({ pending: null });
    await again.close();
    // REMOTE_ORIGIN marks what doc-sync never queues.
    expect(typeof REMOTE_ORIGIN).toBe("symbol");
  });
});

describe("UnsentRegistry", () => {
  function memory(): KeyValueStorage & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  }

  it("lists pages once, per person and workspace, and forgets them when sent", () => {
    const store = memory();
    const key = UnsentRegistry.keyFor("keeper.next", "usr_1", "org_1");
    expect(key).toBe("keeper.next.unsent.usr_1.org_1");
    const r = new UnsentRegistry(store, key);
    r.add("pg_a");
    r.add("pg_a");
    r.add("pg_b");
    expect(r.list()).toEqual(["pg_a", "pg_b"]);
    r.remove("pg_a");
    expect(new UnsentRegistry(store, key).list()).toEqual(["pg_b"]);
    r.remove("pg_b");
    expect(store.data.has(key)).toBe(false);
  });

  it("survives garbage in storage", () => {
    const store = memory();
    store.setItem("k", "{not json");
    expect(new UnsentRegistry(store, "k").list()).toEqual([]);
    store.setItem("k", JSON.stringify(["pg_a", 3, null]));
    expect(new UnsentRegistry(store, "k").list()).toEqual(["pg_a"]);
    expect(new UnsentRegistry(null, "k").list()).toEqual([]);
  });
});
