import * as Y from "yjs";
import {
  DocSync,
  REMOTE_ORIGIN,
  backoffDelay,
  classifySaveError,
  type DocSyncAnswer,
  type DocSyncClient,
  type DocSyncClock,
  type DocSyncStatus,
} from "@web-console-next/lib/doc-sync";

// --- a fake clock --------------------------------------------------------------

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
  get pendingTimers(): number {
    return this.timers.size;
  }
  /** Move time forward, running every timer that falls due, in order. */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await flushMicrotasks();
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
    await flushMicrotasks();
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

// --- a fake server that merges with Yjs, as pages-worker does -----------------

class FakeServer {
  readonly doc = new Y.Doc();
  seq = 0;
  saves = 0;
  constructor() {
    // Seeded server-side, as every page is: one paragraph the clients share.
    this.doc.getText("t").insert(0, "seed");
    this.seq = 1;
  }
  merge(update: Uint8Array, stateVector: Uint8Array): DocSyncAnswer {
    this.saves += 1;
    const before = Y.encodeStateVector(this.doc);
    Y.applyUpdate(this.doc, update);
    if (!equal(before, Y.encodeStateVector(this.doc))) this.seq += 1;
    return { seq: this.seq, update: Y.encodeStateAsUpdate(this.doc, stateVector) };
  }
  client(): DocSyncClient {
    return {
      save: async ({ update, stateVector }) => this.merge(update, stateVector),
      pull: async (stateVector) => this.merge(new Uint8Array([0, 0]), stateVector),
    };
  }
  /** A tab opening the page: getDoc. */
  open(): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.doc), REMOTE_ORIGIN);
    return doc;
  }
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function err(code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(code), { code, ...extra });
}

/** A client whose answers the test scripts, recording what was sent. */
function scripted(server: FakeServer) {
  const failures: Error[] = [];
  const sent: Uint8Array[] = [];
  const keepalive: boolean[] = [];
  let pulls = 0;
  const client: DocSyncClient = {
    save: async (input, opts) => {
      sent.push(input.update);
      keepalive.push(opts?.keepalive === true);
      const f = failures.shift();
      if (f) throw f;
      return server.merge(input.update, input.stateVector);
    },
    pull: async (sv) => {
      pulls += 1;
      return server.merge(new Uint8Array([0, 0]), sv);
    },
  };
  return { client, failures, sent, keepalive, pulls: () => pulls };
}

function setup(opts: { pullIntervalMs?: number } = {}) {
  const server = new FakeServer();
  const clock = new FakeClock();
  const doc = server.open();
  const s = scripted(server);
  const statuses: DocSyncStatus[] = [];
  const readOnly: string[] = [];
  const sync = new DocSync(doc, s.client, {
    clock,
    pullIntervalMs: opts.pullIntervalMs ?? 0,
    onStatus: (st) => statuses.push(st),
    onReadOnly: (r) => readOnly.push(r),
  });
  const type = (text: string) => doc.getText("t").insert(doc.getText("t").length, text);
  return { server, clock, doc, sync, statuses, readOnly, type, ...s };
}

// --- tests -----------------------------------------------------------------------

describe("backoffDelay", () => {
  it("doubles from 1 s and stops at 30 s", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => backoffDelay(n))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(backoffDelay(0)).toBe(0);
  });
});

describe("classifySaveError", () => {
  it("sorts the server's answers", () => {
    expect(classifySaveError(err("conflict"))).toEqual({ kind: "resend" });
    expect(classifySaveError(err("rate_limited", { retryAfterSeconds: 7 }))).toEqual({ kind: "wait", ms: 7000 });
    expect(classifySaveError(err("rate_limited", { retryAfterSeconds: null }))).toEqual({ kind: "wait", ms: 5000 });
    expect(classifySaveError(err("doc_too_large"))).toEqual({ kind: "too-large" });
    expect(classifySaveError(err("page_in_trash"))).toEqual({ kind: "read-only", reason: "trashed" });
    expect(classifySaveError(err("forbidden"))).toEqual({ kind: "read-only", reason: "forbidden" });
    expect(classifySaveError(err("schema_too_new"))).toEqual({ kind: "read-only", reason: "schema" });
    expect(classifySaveError(err("unauthenticated"))).toEqual({ kind: "stop" });
    expect(classifySaveError(new TypeError("Failed to fetch"))).toEqual({ kind: "backoff" });
    expect(classifySaveError(err("internal_error"))).toEqual({ kind: "backoff" });
  });
});

describe("DocSync", () => {
  it("gathers edits for a second, then sends them as one merged update", async () => {
    const t = setup();
    t.type("a");
    t.type("b");
    t.type("c");
    expect(t.sync.pending).toBe(3);
    await t.clock.advance(999);
    expect(t.sent).toHaveLength(0);
    await t.clock.advance(1);
    expect(t.sent).toHaveLength(1);
    expect(t.sync.pending).toBe(0);
    expect(t.server.doc.getText("t").toString()).toBe("seedabc");
    expect(t.statuses).toEqual(["saving", "saved"]);
  });

  it("never sends back what came from the server", async () => {
    const t = setup();
    const other = t.server.open();
    other.getText("t").insert(0, "x");
    Y.applyUpdate(t.doc, Y.encodeStateAsUpdate(other), REMOTE_ORIGIN);
    await t.clock.advance(5000);
    expect(t.sent).toHaveLength(0);
    expect(t.sync.pending).toBe(0);
  });

  it("applies what others wrote from the save's answer, without re-queueing it", async () => {
    const t = setup();
    const other = t.server.open();
    other.getText("t").insert(0, "B:");
    t.server.merge(Y.encodeStateAsUpdate(other), Y.encodeStateVector(other));
    t.type("!");
    await t.clock.advance(1000);
    expect(t.doc.getText("t").toString()).toBe("B:seed!");
    expect(t.sync.pending).toBe(0);
    await t.clock.advance(5000);
    expect(t.sent).toHaveLength(1);
  });

  it("clears only what a save carried; an edit made meanwhile goes next", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const doc = server.open();
    let release!: () => void;
    const sent: Uint8Array[] = [];
    const client: DocSyncClient = {
      save: async ({ update, stateVector }) => {
        sent.push(update);
        if (sent.length === 1) await new Promise<void>((r) => (release = r));
        return server.merge(update, stateVector);
      },
      pull: async (sv) => server.merge(new Uint8Array([0, 0]), sv),
    };
    const sync = new DocSync(doc, client, { clock, pullIntervalMs: 0 });
    doc.getText("t").insert(4, "1");
    await clock.advance(1000);
    expect(sent).toHaveLength(1);
    doc.getText("t").insert(5, "2"); // while the first save is in flight
    expect(sync.pending).toBe(2);
    release();
    await flushMicrotasks();
    expect(sync.pending).toBe(1);
    await clock.advance(1000);
    expect(sent).toHaveLength(2);
    expect(sync.pending).toBe(0);
    expect(server.doc.getText("t").toString()).toBe("seed12");
  });

  it("sends a conflict straight back", async () => {
    const t = setup();
    t.failures.push(err("conflict"));
    t.type("x");
    await t.clock.advance(1000);
    expect(t.sent).toHaveLength(2);
    expect(t.server.doc.getText("t").toString()).toBe("seedx");
    expect(t.sync.currentStatus).toBe("saved");
  });

  it("waits out a rate limit for as long as the server says", async () => {
    const t = setup();
    t.failures.push(err("rate_limited", { retryAfterSeconds: 12 }));
    t.type("x");
    await t.clock.advance(1000);
    expect(t.sent).toHaveLength(1);
    expect(t.sync.currentStatus).toBe("retrying");
    t.type("y"); // more typing does not jump the wait
    await t.clock.advance(11_999);
    expect(t.sent).toHaveLength(1);
    await t.clock.advance(1);
    expect(t.sent).toHaveLength(2);
    expect(t.server.doc.getText("t").toString()).toBe("seedxy");
  });

  it("backs off 1 s, 2 s, 4 s on network errors and keeps the queue", async () => {
    const t = setup();
    t.failures.push(new TypeError("Failed to fetch"), new TypeError("Failed to fetch"), new TypeError("Failed to fetch"));
    t.type("x");
    await t.clock.advance(1000); // first attempt
    expect(t.sent).toHaveLength(1);
    await t.clock.advance(1000); // +1 s
    expect(t.sent).toHaveLength(2);
    await t.clock.advance(1999);
    expect(t.sent).toHaveLength(2);
    await t.clock.advance(1); // +2 s
    expect(t.sent).toHaveLength(3);
    await t.clock.advance(4000); // +4 s, and it lands
    expect(t.sent).toHaveLength(4);
    expect(t.sync.pending).toBe(0);
    expect(t.server.doc.getText("t").toString()).toBe("seedx");
    expect(t.statuses).toEqual(["saving", "retrying", "saved"]);
  });

  it("caps the back-off at 30 s", async () => {
    const t = setup();
    for (let i = 0; i < 8; i++) t.failures.push(new TypeError("offline"));
    t.type("x");
    await t.clock.advance(1000);
    await t.clock.advance(1000 + 2000 + 4000 + 8000 + 16000 + 30000);
    expect(t.sent).toHaveLength(7);
    await t.clock.advance(29_999);
    expect(t.sent).toHaveLength(7);
    await t.clock.advance(1);
    expect(t.sent).toHaveLength(8);
  });

  it("stops saving when the document is too large, and says so once", async () => {
    const t = setup();
    t.failures.push(err("doc_too_large"));
    t.type("x");
    await t.clock.advance(1000);
    t.type("y");
    await t.clock.advance(60_000);
    expect(t.sent).toHaveLength(1);
    expect(t.statuses).toEqual(["saving", "too-large"]);
    expect(t.clock.pendingTimers).toBe(0);
  });

  it("turns read-only when the page is in the trash", async () => {
    const t = setup();
    t.failures.push(err("page_in_trash"));
    t.type("x");
    await t.clock.advance(1000);
    expect(t.readOnly).toEqual(["trashed"]);
    expect(t.sync.currentStatus).toBe("read-only");
  });

  it("turns read-only, keeping the edit unsent, when the page is too new for this app (KB-1)", async () => {
    const t = setup();
    t.failures.push(err("schema_too_new", { schemaVersion: 2 }));
    t.type("x");
    await t.clock.advance(1000);
    expect(t.readOnly).toEqual(["schema"]);
    expect(t.sync.currentStatus).toBe("read-only");
    expect(t.server.doc.getText("t").toString()).toBe("seed");
    // Halted: nothing more is sent, even when more is typed or the page is left.
    t.type("y");
    await t.sync.flush({ keepalive: true });
    await t.clock.advance(60_000);
    expect(t.sent).toHaveLength(1);
  });

  it("flushes at once, with keepalive, when the page is left", async () => {
    const t = setup();
    t.type("x");
    await t.sync.flush({ keepalive: true });
    expect(t.sent).toHaveLength(1);
    expect(t.keepalive).toEqual([true]);
    expect(t.server.doc.getText("t").toString()).toBe("seedx");
    await t.clock.advance(5000);
    expect(t.sent).toHaveLength(1);
  });

  it("pulls every 10 s while idle and visible, and not while hidden", async () => {
    const t = setup({ pullIntervalMs: 10_000 });
    await t.clock.advance(10_000);
    expect(t.pulls()).toBe(1);
    t.sync.setVisible(false);
    await t.clock.advance(60_000);
    expect(t.pulls()).toBe(1);
    t.sync.setVisible(true);
    await t.clock.advance(10_000);
    expect(t.pulls()).toBe(2);
  });

  it("stops every timer when disposed", async () => {
    const t = setup({ pullIntervalMs: 10_000 });
    t.type("x");
    t.sync.dispose();
    expect(t.clock.pendingTimers).toBe(0);
    t.type("y");
    expect(t.sync.pending).toBe(1);
  });
});

describe("two tabs on one page, through a server that merges with Yjs", () => {
  it("both keep both edits", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const a = server.open();
    const b = server.open();
    const syncA = new DocSync(a, server.client(), { clock, pullIntervalMs: 10_000 });
    const syncB = new DocSync(b, server.client(), { clock, pullIntervalMs: 10_000 });

    a.getText("t").insert(0, "A ");
    b.getText("t").insert(4, " B");
    await clock.advance(1000); // both save; each learns what the other had sent
    await clock.advance(10_000); // and the idle pull brings the rest

    const expected = server.doc.getText("t").toString();
    expect(expected).toContain("A ");
    expect(expected).toContain(" B");
    expect(a.getText("t").toString()).toBe(expected);
    expect(b.getText("t").toString()).toBe(expected);
    expect(syncA.pending + syncB.pending).toBe(0);

    // A reload: a fresh tab reads the same document.
    expect(server.open().getText("t").toString()).toBe(expected);
    syncA.dispose();
    syncB.dispose();
  });
});

describe("refresh (KG-5: Enhance wrote to the page on the server)", () => {
  /** Another writer (Enhance, through pages-worker) adds to the server's document. */
  function serverWrites(server: FakeServer, text: string) {
    const other = server.open();
    other.getText("t").insert(other.getText("t").length, text);
    server.merge(Y.encodeStateAsUpdate(other), Y.encodeStateVector(server.doc));
  }

  it("pulls at once, without waiting for the interval, and sends nothing back", async () => {
    const { server, doc, sync, pulls, sent } = setup({ pullIntervalMs: 10_000 });
    serverWrites(server, " + enhanced");
    await sync.refresh();
    expect(pulls()).toBe(1);
    expect(doc.getText("t").toString()).toBe("seed + enhanced");
    expect(sent).toHaveLength(0);
    expect(sync.pending).toBe(0);
    sync.dispose();
  });

  it("pulls while hidden and while edits are waiting, and keeps both", async () => {
    const { server, doc, sync, clock, type, pulls } = setup();
    sync.setVisible(false);
    type(" mine");
    serverWrites(server, " theirs");
    await sync.refresh();
    expect(pulls()).toBe(1);
    expect(doc.getText("t").toString()).toContain("theirs");
    expect(doc.getText("t").toString()).toContain("mine");
    // The local edit still goes out as usual.
    await clock.advance(1000);
    expect(server.doc.getText("t").toString()).toContain("mine");
    sync.dispose();
  });

  it("does nothing once disposed", async () => {
    const { sync, pulls } = setup();
    sync.dispose();
    await sync.refresh();
    expect(pulls()).toBe(0);
  });
});
