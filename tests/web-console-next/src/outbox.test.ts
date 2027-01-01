import "fake-indexeddb/auto";
import * as Y from "yjs";
import { QueryClient } from "@tanstack/query-core";
import type {
  CreatePageRequest,
  GetPageResponse,
  PublicFavorite,
  PublicPage,
  UpdatePageRequest,
} from "@saas/contracts/pages";
import { isClientPageId, PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import {
  InProcessLocks,
  MemoryOutboxStore,
  OUTBOX_BACKOFF_MS,
  Outbox,
  PageCreateRefusedError,
  backoffMs,
  classifyOutboxError,
  dependentsOf,
  idbOutboxStore,
  newClientPageId,
  outboxDbName,
  outboxLockName,
  withMemoryFallback,
  type OutboxClock,
  type OutboxEntry,
  type OutboxOp,
  type OutboxPagesClient,
  type OutboxRequestOptions,
  type OutboxStore,
} from "@web-console-next/lib/outbox";
import { awaitPageCreated, registerOutbox, seedLocalPage } from "@web-console-next/lib/outbox-runtime";
import {
  applyOptimistic,
  cachedChildren,
  localPageRecord,
  reapplyPending,
  refusalMessage,
  settleApplied,
  undoRefused,
  type ChildrenData,
} from "@web-console-next/lib/page-cache";
import { qk } from "@web-console-next/lib/query-keys";
import { bindLocalDoc, localDbPrefix, localDocName, openPageDoc } from "@web-console-next/lib/local-doc";
import { localDatabasesOf } from "@web-console-next/lib/offline-cache";
import { deriveIndicator, SyncStatusStore } from "@web-console-next/lib/sync-status";

// keeper-offline KN-3: the outbox. Ops stored on the device (fake-indexeddb),
// sent one at a time in order under one lock, each with the Idempotency-Key
// made when it was enqueued, through a fake client that answers as told.

const ORG = "org_00000000000000000000000000000001";
const USR = "usr_00000000000000000000000000000001";

// --- helpers ----------------------------------------------------------------------

/** Let IndexedDB (fake-indexeddb runs on real timers) and promises finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 5));
}

class FakeClock implements OutboxClock {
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
  /** The wait now pending, if any. */
  pendingWait(): number | null {
    const first = [...this.timers.values()].sort((a, b) => a.at - b.at)[0];
    return first ? first.at - this.now : null;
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

let dbCounter = 0;
function freshStore(): { store: OutboxStore; name: string } {
  const name = outboxDbName(USR, `${ORG}-${++dbCounter}`);
  return { store: idbOutboxStore(name), name };
}

function httpError(status: number, code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(code), { status, code, details: {}, ...extra });
}

function networkError(): Error {
  return new TypeError("Failed to fetch");
}

let keyCounter = 0;
const newKey = () => `kn-test-${++keyCounter}`;

/** A page as the server answers it. */
function serverPage(id: string, parentId: string | null, title: string, position = "a0"): PublicPage {
  return { ...localPageRecord({ id, orgId: ORG, parentId, title, userId: USR, now: "2026-12-15T00:00:00.000Z" }), position };
}

interface Call {
  method: string;
  pageId: string;
  body: unknown;
  key: string;
}

type Responder = (call: Call) => Promise<unknown> | unknown;

/**
 * The SDK's `client.pages` as the outbox sees it: records every call and
 * answers with `respond` (throwing, or returning an answer; `undefined` falls
 * through), else as a small in-memory server with a page tree would, and
 * replays an answer it already gave for the same Idempotency-Key as the edge
 * does.
 */
class FakeClient implements OutboxPagesClient {
  calls: Call[] = [];
  inFlight = 0;
  maxInFlight = 0;
  respond: Responder | null = null;
  delayMs = 0;
  /** The server's pages, for the default answers. */
  pages = new Map<string, PublicPage>();
  favorites = new Set<string>();
  /** Idempotency keys already answered, as the edge stores them. */
  replays = new Map<string, unknown>();

  private async call(method: string, pageId: string, body: unknown, opts: OutboxRequestOptions): Promise<never> {
    const call = { method, pageId, body, key: opts.idempotencyKey };
    this.calls.push(call);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.replays.has(call.key)) return this.replays.get(call.key) as never;
      const told = this.respond ? await this.respond(call) : undefined;
      const answer = told === undefined ? this.serve(call) : told;
      this.replays.set(call.key, answer);
      return answer as never;
    } finally {
      this.inFlight--;
    }
  }

  serve(call: Call): unknown {
    const body = (call.body ?? {}) as CreatePageRequest & UpdatePageRequest;
    const page = this.pages.get(call.pageId);
    const needParent = (parentId: string | null | undefined) => {
      if (parentId && !this.pages.has(parentId)) throw httpError(404, "not_found");
    };
    switch (call.method) {
      case "create": {
        needParent(body.parentId);
        if (page) return { page };
        const created = serverPage(call.pageId, body.parentId ?? null, body.title ?? "", `a${this.pages.size}`);
        this.pages.set(created.id, created);
        return { page: created };
      }
      case "update": {
        if (!page) throw httpError(404, "not_found");
        if (body.parentId !== undefined) needParent(body.parentId);
        const next = { ...page, ...body } as PublicPage;
        delete (next as { afterId?: unknown }).afterId;
        delete (next as { beforeId?: unknown }).beforeId;
        this.pages.set(page.id, next);
        return { page: next };
      }
      case "trash":
      case "restore":
        if (!page) throw httpError(404, "not_found");
        return { page, trashedCount: 1, restoredCount: 1 };
      case "addFavorite":
        if (!page) throw httpError(404, "not_found");
        this.favorites.add(page.id);
        return { favorite: { page, position: "a0", createdAt: "2026-12-15T00:00:00.000Z" } };
      case "removeFavorite":
        this.favorites.delete(call.pageId);
        return { deleted: true };
    }
    throw new Error(`unexpected ${call.method}`);
  }

  create(_orgId: string, body: CreatePageRequest, opts: OutboxRequestOptions) {
    return this.call("create", body.id ?? "", body, opts);
  }
  update(_orgId: string, pageId: string, body: UpdatePageRequest, opts: OutboxRequestOptions) {
    return this.call("update", pageId, body, opts);
  }
  trash(_orgId: string, pageId: string, opts: OutboxRequestOptions) {
    return this.call("trash", pageId, undefined, opts);
  }
  restore(_orgId: string, pageId: string, opts: OutboxRequestOptions) {
    return this.call("restore", pageId, undefined, opts);
  }
  addFavorite(_orgId: string, pageId: string, opts: OutboxRequestOptions) {
    return this.call("addFavorite", pageId, undefined, opts);
  }
  removeFavorite(_orgId: string, pageId: string, opts: OutboxRequestOptions) {
    return this.call("removeFavorite", pageId, undefined, opts);
  }
}

interface Harness {
  outbox: Outbox;
  client: FakeClient;
  clock: FakeClock;
  store: OutboxStore;
  net: { online: boolean };
  applied: OutboxEntry[];
  refused: { failed: OutboxEntry; error: unknown; dropped: OutboxEntry[] }[];
}

function harness(over: Partial<{ store: OutboxStore; client: FakeClient; locks: InProcessLocks; clock: FakeClock; online: boolean }> = {}): Harness {
  const client = over.client ?? new FakeClient();
  const clock = over.clock ?? new FakeClock();
  const store = over.store ?? freshStore().store;
  const net = { online: over.online ?? true };
  const applied: OutboxEntry[] = [];
  const refused: Harness["refused"] = [];
  const outbox = new Outbox({
    orgId: ORG,
    store,
    client,
    locks: over.locks ?? new InProcessLocks(),
    lockName: outboxLockName(USR, ORG),
    newKey,
    clock,
    online: () => net.online,
    onApplied: (e) => applied.push(e),
    onRefused: (failed, error, dropped) => refused.push({ failed, error, dropped }),
  });
  return { outbox, client, clock, store, net, applied, refused };
}

const ids = () => newClientPageId();

// --- the pieces ---------------------------------------------------------------------

describe("outbox pieces", () => {
  test("a client page id is a v4 UUID that the server's rule accepts", () => {
    for (let i = 0; i < 50; i++) expect(isClientPageId(newClientPageId())).toBe(true);
    expect(() => newClientPageId(() => "00000000-0000-1000-8000-000000000000")).toThrow();
  });

  test("the database and lock are per person and workspace, inside the sign-out wipe", () => {
    expect(outboxDbName(USR, ORG)).toBe(`keeper:${USR}:${ORG}`);
    expect(outboxLockName(USR, ORG)).toBe(`keeper:outbox:${USR}:${ORG}`);
    expect(outboxDbName(USR, ORG).startsWith(localDbPrefix(USR))).toBe(true);
    expect(localDatabasesOf(USR, [outboxDbName(USR, ORG), outboxDbName("usr_other", ORG)])).toEqual([outboxDbName(USR, ORG)]);
  });

  test("back-off is 1, 2, 5, 15, then 30 s", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(backoffMs)).toEqual([1000, 2000, 5000, 15000, 30000, 30000, 30000]);
    expect(OUTBOX_BACKOFF_MS).toEqual([1000, 2000, 5000, 15000, 30000]);
  });

  test("answers are classified by status", () => {
    expect(classifyOutboxError(networkError(), 1)).toEqual({ kind: "retry", ms: 1000, network: true });
    expect(classifyOutboxError(httpError(503, "internal_error"), 3)).toEqual({ kind: "retry", ms: 5000, network: false });
    expect(classifyOutboxError(httpError(429, "rate_limited", { retryAfterSeconds: 7 }), 1)).toEqual({ kind: "wait", ms: 7000 });
    expect(classifyOutboxError(httpError(401, "unauthenticated"), 1)).toEqual({ kind: "unauthenticated" });
    for (const [status, code] of [
      [404, "not_found"],
      [403, "forbidden"],
      [409, "conflict"],
      [409, "page_in_trash"],
      [422, "validation_failed"],
    ] as const) {
      expect(classifyOutboxError(httpError(status, code), 1)).toEqual({ kind: "refused", status, code });
    }
  });

  test("dependents: a refused create takes its sub-pages (and theirs) and everything about it", () => {
    const [a, b, c, d] = [ids(), ids(), ids(), ids()];
    const e = (seq: number, op: OutboxOp): OutboxEntry => ({ seq, op, idempotencyKey: `k${seq}`, createdAt: 0, attempts: 0, lastError: null, context: {} });
    const failed = e(1, { kind: "page.create", id: a, parentId: null, title: "A" });
    const later = [
      e(2, { kind: "page.create", id: b, parentId: a, title: "B" }),
      e(3, { kind: "page.create", id: c, parentId: b, title: "C" }),
      e(4, { kind: "page.update", id: a, title: "A2" }),
      e(5, { kind: "page.create", id: d, parentId: null, title: "D" }),
      e(6, { kind: "page.move", id: d, parentId: c }),
      e(7, { kind: "favorite.put", id: d }),
    ];
    expect(dependentsOf(failed, later, 404).map((x) => x.seq)).toEqual([2, 3, 4, 6]);
    // A rename refused with 422 leaves later ops alone; a 404 means the page is gone.
    const rename = e(1, { kind: "page.update", id: d, title: "x".repeat(999) });
    expect(dependentsOf(rename, later, 422)).toEqual([]);
    expect(dependentsOf(rename, later, 404).map((x) => x.seq)).toEqual([5, 6, 7]);
  });

  test("the IndexedDB store keeps order and survives a reopen", async () => {
    const { store, name } = freshStore();
    const a = await store.add({ op: { kind: "favorite.put", id: "pg_a" }, idempotencyKey: "k1", createdAt: 1, attempts: 0, lastError: null, context: {} });
    const b = await store.add({ op: { kind: "favorite.delete", id: "pg_a" }, idempotencyKey: "k2", createdAt: 2, attempts: 0, lastError: null, context: {} });
    expect(b.seq).toBeGreaterThan(a.seq);
    await store.put({ ...a, attempts: 3, lastError: "network" });
    const again = idbOutboxStore(name);
    expect((await again.list()).map((x) => [x.idempotencyKey, x.attempts])).toEqual([
      ["k1", 3],
      ["k2", 0],
    ]);
    await again.remove([a.seq]);
    expect((await store.list()).map((x) => x.idempotencyKey)).toEqual(["k2"]);
  });

  test("a store that fails falls back to memory", async () => {
    const broken: OutboxStore = {
      add: () => Promise.reject(new Error("quota")),
      list: () => Promise.reject(new Error("quota")),
      put: () => Promise.reject(new Error("quota")),
      remove: () => Promise.reject(new Error("quota")),
    };
    const store = withMemoryFallback(broken);
    await store.add({ op: { kind: "page.trash", id: "pg_x" }, idempotencyKey: "k", createdAt: 0, attempts: 0, lastError: null, context: {} });
    expect(await store.list()).toHaveLength(1);
  });
});

// --- sending -----------------------------------------------------------------------

describe("outbox sending", () => {
  test("ops are sent one at a time in the order they were made, each removed on 2xx", async () => {
    const h = harness({ online: false });
    const a = ids();
    h.client.pages.set(a, serverPage(a, null, "A"));
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "one" });
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "two" });
    await h.outbox.enqueue({ kind: "favorite.put", id: a });
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "three" });
    expect(h.client.calls).toHaveLength(0);
    expect(h.outbox.currentState).toMatchObject({ pending: 4, pageIds: [a], networkError: true });

    h.net.online = true;
    h.client.delayMs = 5;
    h.outbox.retryNow();
    await h.outbox.flush();
    expect(h.client.calls.map((c) => [c.method, (c.body as { title?: string } | undefined)?.title])).toEqual([
      ["update", "one"],
      ["update", "two"],
      ["addFavorite", undefined],
      ["update", "three"],
    ]);
    expect(h.client.maxInFlight).toBe(1);
    expect(h.client.pages.get(a)?.title).toBe("three");
    expect(await h.store.list()).toEqual([]);
    expect(h.applied).toHaveLength(4);
    expect(h.outbox.currentState).toMatchObject({ pending: 0, networkError: false });
  });

  test("each op keeps the Idempotency-Key made at enqueue across retries", async () => {
    const h = harness();
    const a = ids();
    h.client.pages.set(a, serverPage(a, null, "A"));
    let failures = 2;
    h.client.respond = (call) => {
      if (failures-- > 0) throw networkError();
      return { page: { ...h.client.pages.get(a)!, title: (call.body as { title: string }).title } };
    };
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "renamed" });
    await settle();
    await h.clock.advance(1000);
    await h.clock.advance(2000);
    h.client.respond = null;
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "again" });
    await h.outbox.flush();
    const keys = h.client.calls.map((c) => c.key);
    expect(keys).toHaveLength(4);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(keys[3]).not.toBe(keys[0]);
  });

  test("a lost answer is replayed by its key: the server applies the op once", async () => {
    const h = harness();
    const a = ids();
    // The server creates the page, but the answer never arrives.
    h.client.respond = (call) => {
      h.client.respond = null;
      h.client.replays.set(call.key, h.client.serve(call));
      throw networkError();
    };
    await h.outbox.enqueue({ kind: "page.create", id: a, parentId: null, title: "Trip plan" });
    await settle();
    await h.clock.advance(1000);
    expect(h.client.calls.map((c) => c.method)).toEqual(["create", "create"]);
    expect(h.client.calls[0]!.key).toBe(h.client.calls[1]!.key);
    expect(h.client.pages.size).toBe(1);
    expect(await h.store.list()).toEqual([]);
  });

  test("network errors and 5xx back off 1, 2, 5, 15, 30, 30 s and keep order", async () => {
    const h = harness();
    const a = ids();
    h.client.pages.set(a, serverPage(a, null, "A"));
    const failing = [networkError, networkError, () => httpError(500, "internal_error"), networkError, () => httpError(503, "internal_error"), networkError];
    h.client.respond = (call) => {
      const next = failing.shift();
      if (next) throw next();
      return { page: { ...h.client.pages.get(a)!, title: (call.body as { title?: string }).title ?? "A" } };
    };
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "first" });
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "second" });
    await settle();
    const waits: (number | null)[] = [];
    for (let i = 0; i < 6; i++) {
      waits.push(h.clock.pendingWait());
      await h.clock.advance(h.clock.pendingWait() ?? 0);
    }
    expect(waits).toEqual([1000, 2000, 5000, 15000, 30000, 30000]);
    await settle();
    expect(h.client.calls.map((c) => (c.body as { title: string }).title)).toEqual([
      ...Array(7).fill("first"),
      "second",
    ]);
    expect(await h.store.list()).toEqual([]);
  });

  test("while it backs off from a network error the state says so; `online` sends at once", async () => {
    const h = harness();
    const a = ids();
    h.client.pages.set(a, serverPage(a, null, "A"));
    h.client.respond = () => {
      throw networkError();
    };
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "x" });
    await settle();
    expect(h.outbox.currentState).toMatchObject({ pending: 1, networkError: true });
    const stored = await h.store.list();
    expect(stored[0]).toMatchObject({ attempts: 1, lastError: "Failed to fetch" });
    h.client.respond = null;
    h.outbox.retryNow();
    await settle();
    expect(h.client.calls).toHaveLength(2);
    expect(h.outbox.currentState).toMatchObject({ pending: 0, networkError: false });
  });

  test("429 waits Retry-After before the same op again", async () => {
    const h = harness();
    const a = ids();
    h.client.pages.set(a, serverPage(a, null, "A"));
    let limited = true;
    h.client.respond = () => {
      if (limited) {
        limited = false;
        throw httpError(429, "rate_limited", { retryAfterSeconds: 7 });
      }
      return { page: h.client.pages.get(a) };
    };
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "x" });
    await settle();
    expect(h.clock.pendingWait()).toBe(7000);
    await h.clock.advance(6900);
    expect(h.client.calls).toHaveLength(1);
    await h.clock.advance(100);
    expect(h.client.calls).toHaveLength(2);
    expect(h.client.calls[0]!.key).toBe(h.client.calls[1]!.key);
    expect(await h.store.list()).toEqual([]);
  });

  test("401 stops sending and keeps every op until signed in again", async () => {
    const h = harness();
    const a = ids();
    h.client.pages.set(a, serverPage(a, null, "A"));
    h.client.respond = () => {
      throw httpError(401, "unauthenticated");
    };
    await h.outbox.enqueue({ kind: "page.update", id: a, title: "x" });
    await h.outbox.enqueue({ kind: "favorite.put", id: a });
    await settle();
    await h.clock.advance(60_000);
    expect(h.client.calls).toHaveLength(1);
    expect(h.outbox.currentState).toMatchObject({ pending: 2, blocked: true });
    h.client.respond = null;
    h.outbox.resume();
    await h.outbox.flush();
    expect(h.client.calls.map((c) => c.method)).toEqual(["update", "update", "addFavorite"]);
    expect(h.refused).toEqual([]);
  });

  test.each([
    [404, "not_found"],
    [403, "forbidden"],
    [409, "conflict"],
    [422, "validation_failed"],
  ])("%i drops the refused op and the ops that depend on it, once, and sends the rest", async (status, code) => {
    const h = harness({ online: false });
    const [a, b, c] = [ids(), ids(), ids()];
    await h.outbox.enqueue({ kind: "page.create", id: a, parentId: null, title: "Trip plan" }, { label: "Trip plan" });
    await h.outbox.enqueue({ kind: "page.create", id: b, parentId: a, title: "Day 1" }, { label: "Day 1" });
    await h.outbox.enqueue({ kind: "page.update", id: b, title: "Day one" });
    await h.outbox.enqueue({ kind: "page.create", id: c, parentId: null, title: "Unrelated" });
    const waitA = awaitOn(h.outbox, a);
    const waitB = awaitOn(h.outbox, b);
    const waitC = awaitOn(h.outbox, c);
    h.client.respond = (call) => {
      if (call.pageId === a) throw httpError(status, code);
      return undefined;
    };
    h.net.online = true;
    await h.outbox.flush();
    expect(h.refused).toHaveLength(1);
    expect(h.refused[0]!.failed.op).toMatchObject({ kind: "page.create", id: a });
    expect(h.refused[0]!.dropped.map((d) => d.op.kind)).toEqual(["page.create", "page.update"]);
    expect(refusalMessage(h.refused[0]!.failed, h.refused[0]!.dropped)).toBe("Couldn't create 'Trip plan' or 2 changes after it");
    // The refused op is not retried, under this identity or any other.
    expect(h.client.calls.filter((x) => x.pageId === a)).toHaveLength(1);
    expect(h.client.calls.some((x) => x.pageId === b)).toBe(false);
    expect(h.client.pages.has(c)).toBe(true);
    expect(await h.store.list()).toEqual([]);
    await expect(waitA).resolves.toBeInstanceOf(PageCreateRefusedError);
    await expect(waitB).resolves.toBeInstanceOf(PageCreateRefusedError);
    await expect(waitC).resolves.toBe("created");
  });

  test("two outboxes (two tabs) on one store and one lock never send at once, nor the same op twice", async () => {
    const { name } = freshStore();
    const locks = new InProcessLocks();
    const client = new FakeClient();
    client.delayMs = 15;
    const tab1 = harness({ store: idbOutboxStore(name), locks, client, online: false });
    const tab2 = harness({ store: idbOutboxStore(name), locks, client, online: false });
    const pages = [ids(), ids(), ids(), ids(), ids(), ids()];
    for (let i = 0; i < pages.length; i++) {
      const tab = i % 2 === 0 ? tab1 : tab2;
      await tab.outbox.enqueue({ kind: "page.create", id: pages[i]!, parentId: null, title: `P${i}` });
    }
    tab1.net.online = true;
    tab2.net.online = true;
    await Promise.all([tab1.outbox.flush(), tab2.outbox.flush(), tab1.outbox.flush(), tab2.outbox.flush()]);
    expect(client.maxInFlight).toBe(1);
    expect(client.calls.map((c) => c.pageId)).toEqual(pages);
    expect(new Set(client.calls.map((c) => c.key)).size).toBe(pages.length);
    expect(await idbOutboxStore(name).list()).toEqual([]);
  });

  test("an op left by an earlier session is sent by the next, with its original key", async () => {
    const { name } = freshStore();
    const first = harness({ store: idbOutboxStore(name), online: false });
    const a = ids();
    await first.outbox.enqueue({ kind: "page.create", id: a, parentId: null, title: "Left behind" });
    const key = (await idbOutboxStore(name).list())[0]!.idempotencyKey;
    first.outbox.dispose();

    const next = harness({ store: idbOutboxStore(name) });
    await next.outbox.load();
    expect(next.outbox.isPendingCreate(a)).toBe(true);
    await next.outbox.flush();
    expect(next.client.calls).toEqual([{ method: "create", pageId: a, body: { id: a, parentId: null, title: "Left behind" }, key }]);
    expect(next.outbox.isPendingCreate(a)).toBe(false);
  });

  test("a page id that is not a client id is refused before it is stored", async () => {
    const h = harness();
    await expect(h.outbox.enqueue({ kind: "page.create", id: "pg_nope", parentId: null, title: "" })).rejects.toThrow();
    expect(await h.store.list()).toEqual([]);
  });
});

function awaitOn(outbox: Outbox, pageId: string): Promise<unknown> {
  return outbox.whenCreated(pageId).then(
    () => "created",
    (err: unknown) => err,
  );
}

// --- offline, then back -------------------------------------------------------------

describe("offline, then back", () => {
  test("a page, a sub-page, a rename and a move made offline reach the server in order with their client ids", async () => {
    const h = harness({ online: false });
    const existing = ids();
    h.client.pages.set(existing, serverPage(existing, null, "Projects"));
    const page = ids();
    const sub = ids();
    await h.outbox.enqueue({ kind: "page.create", id: page, parentId: null, title: "" });
    await h.outbox.enqueue({ kind: "page.create", id: sub, parentId: page, title: "" });
    await h.outbox.enqueue({ kind: "page.update", id: page, title: "Trip plan" });
    await h.outbox.enqueue({ kind: "page.update", id: sub, title: "Day 1" });
    await h.outbox.enqueue({ kind: "page.move", id: page, parentId: existing });
    expect(h.client.calls).toEqual([]);
    expect(h.outbox.currentState).toMatchObject({ pending: 5, networkError: true });

    h.net.online = true;
    h.outbox.retryNow();
    await h.outbox.flush();
    expect(h.client.calls.map((c) => [c.method, c.pageId])).toEqual([
      ["create", page],
      ["create", sub],
      ["update", page],
      ["update", sub],
      ["update", page],
    ]);
    expect(h.client.calls[0]!.body).toEqual({ id: page, parentId: null, title: "" });
    expect(h.client.calls[1]!.body).toEqual({ id: sub, parentId: page, title: "" });
    expect(h.client.calls[4]!.body).toEqual({ parentId: existing });
    expect(h.client.pages.get(page)).toMatchObject({ title: "Trip plan", parentId: existing });
    expect(h.client.pages.get(sub)).toMatchObject({ title: "Day 1", parentId: page });
    expect(h.refused).toEqual([]);
    expect(await h.store.list()).toEqual([]);
  });

  test("KT-3: a page made in a teamspace and moved to the workspace's own section names the section each time", async () => {
    const h = harness();
    const page = ids();
    await h.outbox.enqueue({ kind: "page.create", id: page, parentId: null, title: "Plan", teamspaceId: "prj_1" });
    await h.outbox.enqueue({ kind: "page.move", id: page, parentId: null, teamspaceId: null, afterId: "pg_x" });
    await h.outbox.enqueue({ kind: "page.move", id: page, parentId: null });
    await h.outbox.flush();
    expect(h.client.calls.map((c) => c.body)).toEqual([
      { id: page, parentId: null, title: "Plan", teamspaceId: "prj_1" },
      { teamspaceId: null, afterId: "pg_x" },
      { parentId: null },
    ]);
  });

  test("a page's record and document wait for its create; offline they are told at once", async () => {
    const h = harness({ online: false });
    const unregister = registerOutbox(ORG, h.outbox);
    try {
      await h.outbox.load();
      const page = ids();
      await h.outbox.enqueue({ kind: "page.create", id: page, parentId: null, title: "" });
      await expect(awaitPageCreated(ORG, page, { failOffline: true })).rejects.toMatchObject({ name: "TypeError" });
      // Not made here: no wait.
      await expect(awaitPageCreated(ORG, ids())).resolves.toBeUndefined();
      let done = false;
      const waiting = awaitPageCreated(ORG, page).then(() => (done = true));
      await settle();
      expect(done).toBe(false);
      h.net.online = true;
      h.outbox.retryNow();
      await waiting;
      expect(done).toBe(true);
      expect(h.client.pages.has(page)).toBe(true);
    } finally {
      unregister();
    }
  });

  test("a page created offline gets the deterministic seed; its offline text survives and merges into one root", async () => {
    const { seedUpdateForPage, seedBlockIdForPage } = await import("@saas/blocks/seed");
    const page = ids();
    const org = `${ORG}-seed`;
    expect(await seedLocalPage(USR, org, page)).toBe(true);
    // Seeding twice writes nothing more.
    expect(await seedLocalPage(USR, org, page)).toBe(false);

    // Opened offline: the device copy alone, with the seed's root block.
    const doc = new Y.Doc();
    const local = bindLocalDoc(localDocName(USR, org, page), doc);
    const opened = await openPageDoc({ doc, local, load: () => Promise.reject(networkError()) });
    expect(opened).toMatchObject({ kind: "ready", source: "device" });
    const xml = doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString();
    expect(xml).toContain(seedBlockIdForPage(page));
    // The member writes offline, in the seed paragraph.
    const text = new Y.XmlText("written on the train");
    const paragraph = findFirst(doc.getXmlFragment(PAGE_DOC_FRAGMENT), "paragraph");
    expect(paragraph).not.toBeNull();
    paragraph!.insert(0, [text]);
    await settle();
    await local.destroy();
    doc.destroy();

    // A reload: the text is still on the device.
    const again = new Y.Doc();
    const local2 = bindLocalDoc(localDocName(USR, org, page), again);
    await local2.whenSynced;
    expect(again.getXmlFragment(PAGE_DOC_FRAGMENT).toString()).toContain("written on the train");
    const pending = Y.encodeStateAsUpdate(again);
    await local2.destroy();

    // The server seeded the same page when the create landed: same bytes, so
    // the device's whole document merges as one root, not two.
    const server = new Y.Doc();
    Y.applyUpdate(server, seedUpdateForPage(page));
    Y.applyUpdate(server, pending);
    const merged = server.getXmlFragment(PAGE_DOC_FRAGMENT);
    expect(merged.length).toBe(1);
    const serialized = merged.toString();
    expect(serialized.split(seedBlockIdForPage(page)).length - 1).toBe(1);
    expect(serialized).toContain("written on the train");
    // And the device's seed is byte-identical to the server's.
    const deviceOnly = new Y.Doc();
    const local3 = bindLocalDoc(localDocName(USR, `${org}-2`, page), deviceOnly);
    await local3.whenSynced;
    await local3.destroy();
    await seedLocalPage(USR, `${org}-2`, page);
    const reread = new Y.Doc();
    const local4 = bindLocalDoc(localDocName(USR, `${org}-2`, page), reread);
    await local4.whenSynced;
    expect(Buffer.from(Y.encodeStateAsUpdate(reread))).toEqual(Buffer.from(seedUpdateForPage(page)));
    await local4.destroy();
  });
});

function findFirst(node: Y.XmlFragment | Y.XmlElement, name: string): Y.XmlElement | null {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement) {
      if (child.nodeName === name) return child;
      const inner = findFirst(child, name);
      if (inner) return inner;
    }
  }
  return null;
}

// --- the cache: optimistic, kept over refetches, rolled back ------------------------

describe("the optimistic cache", () => {
  function childrenData(pages: PublicPage[]): ChildrenData {
    return { pages: [{ pages, nextCursor: null }], pageParams: [undefined] };
  }

  function setup() {
    const qc = new QueryClient();
    const a = serverPage(ids(), null, "Alpha", "a0");
    const b = serverPage(ids(), null, "Beta", "a1");
    qc.setQueryData(qk.pageChildren(ORG, null), childrenData([a, b]));
    qc.setQueryData(qk.pageChildren(ORG, a.id), childrenData([]));
    qc.setQueryData<GetPageResponse>(qk.page(ORG, a.id), { page: a, breadcrumb: [] });
    qc.setQueryData<PublicFavorite[]>(qk.favorites(ORG), []);
    return { qc, a, b };
  }

  const entry = (op: OutboxOp, context = {}): OutboxEntry => ({ seq: 1, op, idempotencyKey: "k", createdAt: 0, attempts: 0, lastError: null, context });

  test("a create shows at once, under its parent, with a record to open", () => {
    const { qc, a } = setup();
    const id = ids();
    const page = localPageRecord({ id, orgId: ORG, parentId: a.id, title: "", userId: USR, now: "now" });
    applyOptimistic(qc, ORG, { kind: "page.create", id, parentId: a.id, title: "" }, { page });
    expect(cachedChildren(qc, ORG, a.id)?.map((p) => p.id)).toEqual([id]);
    expect(qc.getQueryData<GetPageResponse>(qk.page(ORG, id))).toEqual({ page, breadcrumb: [{ id: a.id, title: "Alpha", icon: null }] });
    expect(qc.getQueryData<GetPageResponse>(qk.page(ORG, a.id))?.page.hasChildren).toBe(true);
  });

  test("ops still waiting are laid over a refetch that does not hold them yet", () => {
    const { qc, a, b } = setup();
    const id = ids();
    const ops: OutboxEntry[] = [
      entry({ kind: "page.create", id, parentId: null, title: "New" }),
      entry({ kind: "page.update", id: b.id, title: "Beta renamed" }),
      entry({ kind: "page.move", id: a.id, parentId: b.id }),
    ];
    reapplyPending(qc, ORG, ops);
    // The server's answer, without any of it:
    qc.setQueryData(qk.pageChildren(ORG, null), childrenData([a, b]));
    reapplyPending(qc, ORG, ops);
    reapplyPending(qc, ORG, ops); // idempotent
    expect(cachedChildren(qc, ORG, null)?.map((p) => [p.id, p.title])).toEqual([
      [b.id, "Beta renamed"],
      [id, "New"],
    ]);
  });

  test("a refused rename gets its old title back; a refused create leaves the tree", () => {
    const { qc, a } = setup();
    applyOptimistic(qc, ORG, { kind: "page.update", id: a.id, title: "Typo" });
    expect(qc.getQueryData<GetPageResponse>(qk.page(ORG, a.id))?.page.title).toBe("Typo");
    undoRefused(qc, ORG, [entry({ kind: "page.update", id: a.id, title: "Typo" }, { before: { title: "Alpha" } })]);
    expect(qc.getQueryData<GetPageResponse>(qk.page(ORG, a.id))?.page.title).toBe("Alpha");
    expect(cachedChildren(qc, ORG, null)?.find((p) => p.id === a.id)?.title).toBe("Alpha");

    const id = ids();
    const op: OutboxOp = { kind: "page.create", id, parentId: a.id, title: "" };
    applyOptimistic(qc, ORG, op);
    applyOptimistic(qc, ORG, { kind: "favorite.put", id });
    undoRefused(qc, ORG, [entry(op), entry({ kind: "favorite.put", id })]);
    expect(cachedChildren(qc, ORG, a.id)).toEqual([]);
    expect(qc.getQueryData(qk.page(ORG, id))).toBeUndefined();
    expect(qc.getQueryData<PublicFavorite[]>(qk.favorites(ORG))).toEqual([]);
  });

  test("a page made, given a sub-page and moved offline stays where it was moved, over every refetch", () => {
    const { qc, a } = setup();
    const empty = serverPage(ids(), null, "Empty", "a2"); // hasChildren false, its list never loaded
    qc.setQueryData(qk.pageChildren(ORG, null), childrenData([a, empty]));
    const page = ids();
    const sub = ids();
    const ops: OutboxEntry[] = [
      entry({ kind: "page.create", id: page, parentId: null, title: "Trip plan" }),
      entry({ kind: "page.create", id: sub, parentId: page, title: "Day 1" }),
      entry({ kind: "page.move", id: page, parentId: empty.id }),
    ];
    for (const e of ops) applyOptimistic(qc, ORG, e.op);
    const picture = () => [
      cachedChildren(qc, ORG, null)?.map((p) => p.title),
      cachedChildren(qc, ORG, empty.id)?.map((p) => p.title),
      cachedChildren(qc, ORG, page)?.map((p) => p.title),
    ];
    const expected = [["Alpha", "Empty"], ["Trip plan"], ["Day 1"]];
    expect(picture()).toEqual(expected);
    // The server's root list (without any of it), then everything re-laid.
    qc.setQueryData(qk.pageChildren(ORG, null), childrenData([a, empty]));
    reapplyPending(qc, ORG, ops);
    expect(picture()).toEqual(expected);
    // The create's answer lands: the move still waits, so it stays moved.
    settleApplied(qc, ORG, ops[0]!.op, { page: serverPage(page, null, "Trip plan", "a3") });
    reapplyPending(qc, ORG, ops.slice(1));
    expect(picture()).toEqual(expected);
    // The move's answer: where the server put it, and nowhere else.
    settleApplied(qc, ORG, ops[2]!.op, { page: serverPage(page, empty.id, "Trip plan", "a0") });
    expect(picture()).toEqual(expected);
  });

  test("a refused move goes back where it was", () => {
    const { qc, a, b } = setup();
    applyOptimistic(qc, ORG, { kind: "page.move", id: b.id, parentId: a.id });
    expect(cachedChildren(qc, ORG, null)?.map((p) => p.id)).toEqual([a.id]);
    expect(cachedChildren(qc, ORG, a.id)?.map((p) => p.id)).toEqual([b.id]);
    undoRefused(qc, ORG, [entry({ kind: "page.move", id: b.id, parentId: a.id }, { before: { parentId: null } })]);
    expect(cachedChildren(qc, ORG, a.id)).toEqual([]);
    expect(cachedChildren(qc, ORG, null)?.map((p) => p.id)).toContain(b.id);
  });

  test("All pages is asked again once the server has a page in the trash, back or moved, and not before", () => {
    const { qc, a, b } = setup();
    const library = qk.library(ORG, "edited", false, "all");
    const ops: OutboxOp[] = [
      { kind: "page.trash", id: b.id },
      { kind: "page.restore", id: b.id },
      { kind: "page.move", id: b.id, parentId: a.id },
    ];
    for (const op of ops) {
      qc.setQueryData(library, { pages: [], pageParams: [] });
      applyOptimistic(qc, ORG, op);
      expect(qc.getQueryState(library)?.isInvalidated).toBe(false);
      settleApplied(qc, ORG, op, { page: serverPage(b.id, op.kind === "page.move" ? a.id : null, "Beta", "a2") });
      expect(qc.getQueryState(library)?.isInvalidated).toBe(true);
    }
  });

  describe("sections (KT-3)", () => {
    const T1 = "prj_1";
    const T2 = "prj_2";
    const inSection = (page: PublicPage, teamspaceId: string | null): PublicPage => ({ ...page, teamspaceId });
    const titles = (qc: QueryClient, parent: string | null, teamspaceId: string | null = null) => cachedChildren(qc, ORG, parent, teamspaceId)?.map((p) => p.title);

    /** Alpha (with Inside) and Beta in the workspace's own; Theirs in T1; T2 empty. */
    function sections() {
      const { qc, a, b } = setup();
      const inside = serverPage(ids(), a.id, "Inside");
      const theirs = inSection(serverPage(ids(), null, "Theirs"), T1);
      qc.setQueryData(qk.pageChildren(ORG, a.id), childrenData([inside]));
      qc.setQueryData(qk.pageChildren(ORG, null, T1), childrenData([theirs]));
      qc.setQueryData(qk.pageChildren(ORG, null, T2), childrenData([]));
      return { qc, a, b, inside, theirs };
    }

    test("a page made in a teamspace shows there only, and a page under it is in it too", () => {
      const { qc } = sections();
      const id = ids();
      const sub = ids();
      applyOptimistic(qc, ORG, { kind: "page.create", id, parentId: null, title: "Plan", teamspaceId: T2 });
      applyOptimistic(qc, ORG, { kind: "page.create", id: sub, parentId: id, title: "Part" });
      expect(titles(qc, null, T2)).toEqual(["Plan"]);
      expect(titles(qc, null)).toEqual(["Alpha", "Beta"]);
      expect(titles(qc, null, T1)).toEqual(["Theirs"]);
      expect(cachedChildren(qc, ORG, id)?.[0]?.teamspaceId).toBe(T2);
      settleApplied(qc, ORG, { kind: "page.create", id, parentId: null, title: "Plan", teamspaceId: T2 }, { page: inSection(serverPage(id, null, "Plan", "a5"), T2) });
      expect(titles(qc, null, T2)).toEqual(["Plan"]);
      expect(titles(qc, null)).toEqual(["Alpha", "Beta"]);
    });

    test("a move to a section takes the page and what is inside it, survives a refetch, and settles once", () => {
      const { qc, a, b, inside } = sections();
      const op: OutboxOp = { kind: "page.move", id: a.id, parentId: null, teamspaceId: T1 };
      const check = () => {
        expect(titles(qc, null)).toEqual(["Beta"]);
        expect(titles(qc, null, T1)).toEqual(["Theirs", "Alpha"]);
        expect(cachedChildren(qc, ORG, null, T1)?.map((p) => p.teamspaceId)).toEqual([T1, T1]);
        expect(cachedChildren(qc, ORG, a.id)?.map((p) => [p.id, p.teamspaceId])).toEqual([[inside.id, T1]]);
      };
      applyOptimistic(qc, ORG, op);
      check();
      qc.setQueryData(qk.pageChildren(ORG, null), childrenData([a, b]));
      reapplyPending(qc, ORG, [entry(op)]);
      check();
      settleApplied(qc, ORG, op, { page: inSection(serverPage(a.id, null, "Alpha", "a9"), T1) });
      check();
    });

    test("a refused move between sections goes back, with what is inside it", () => {
      const { qc, a } = sections();
      const op: OutboxOp = { kind: "page.move", id: a.id, parentId: null, teamspaceId: T1 };
      applyOptimistic(qc, ORG, op);
      undoRefused(qc, ORG, [entry(op, { before: { parentId: null, teamspaceId: null } })]);
      expect(titles(qc, null)?.sort()).toEqual(["Alpha", "Beta"]);
      expect(titles(qc, null, T1)).toEqual(["Theirs"]);
      expect(cachedChildren(qc, ORG, a.id)?.map((p) => p.teamspaceId)).toEqual([null]);
    });

    test("a page put under one of another section takes that section; a trashed one leaves its own", () => {
      const { qc, b, theirs } = sections();
      applyOptimistic(qc, ORG, { kind: "page.move", id: b.id, parentId: theirs.id });
      expect(titles(qc, null)).toEqual(["Alpha"]);
      expect(titles(qc, theirs.id)).toEqual(["Beta"]);
      expect(cachedChildren(qc, ORG, theirs.id)?.[0]?.teamspaceId).toBe(T1);
      applyOptimistic(qc, ORG, { kind: "page.trash", id: theirs.id });
      expect(titles(qc, null, T1)).toEqual([]);
      expect(titles(qc, null)).toEqual(["Alpha"]);
    });
  });

  test("the server's answer to a create replaces the local record", () => {
    const { qc } = setup();
    const id = ids();
    applyOptimistic(qc, ORG, { kind: "page.create", id, parentId: null, title: "" });
    const fromServer = serverPage(id, null, "", "a2");
    settleApplied(qc, ORG, { kind: "page.create", id, parentId: null, title: "" }, { page: fromServer });
    expect(cachedChildren(qc, ORG, null)?.find((p) => p.id === id)?.position).toBe("a2");
    expect(qc.getQueryData<GetPageResponse>(qk.page(ORG, id))?.page.position).toBe("a2");
  });

  test("one toast names what did not apply", () => {
    const e = (op: OutboxOp) => entry(op, { label: "Trip plan" });
    expect(refusalMessage(e({ kind: "page.move", id: "pg_x", parentId: null }), [])).toBe("Couldn't move 'Trip plan'");
    expect(refusalMessage(e({ kind: "page.update", id: "pg_x", title: "y" }), [])).toBe("Couldn't rename 'Trip plan'");
    expect(refusalMessage(e({ kind: "page.update", id: "pg_x", icon: "x" }), [])).toBe("Couldn't change 'Trip plan'");
    expect(refusalMessage(e({ kind: "page.trash", id: "pg_x" }), [e({ kind: "favorite.put", id: "pg_x" })])).toBe(
      "Couldn't move 'Trip plan' to the trash or 1 change after it",
    );
    expect(refusalMessage(entry({ kind: "favorite.put", id: "pg_x" }), [])).toBe("Couldn't add a page to favorites");
  });
});

// --- the indicator -----------------------------------------------------------------

describe("the indicator counts the outbox", () => {
  test("waiting ops make it 'sending'; their network failure makes it 'offline'", () => {
    const base = { online: true, docs: new Map(), unsent: new Set<string>() };
    expect(deriveIndicator(base)).toEqual({ state: "idle" });
    expect(deriveIndicator({ ...base, outbox: { pageIds: ["pg_a", "pg_b"], networkError: false } })).toEqual({ state: "sending", pages: 2 });
    expect(deriveIndicator({ ...base, unsent: new Set(["pg_a"]), outbox: { pageIds: ["pg_a"], networkError: true } })).toEqual({
      state: "offline",
      pages: 1,
    });
    const store = new SyncStatusStore(true);
    store.setOutbox({ pageIds: ["pg_a"], networkError: false });
    expect(store.getSnapshot()).toEqual({ state: "sending", pages: 1 });
    store.setOutbox({ pageIds: [], networkError: false });
    expect(store.getSnapshot()).toEqual({ state: "idle" });
  });

  test("back online with nothing waiting, it clears", async () => {
    const h = harness({ online: false });
    await h.outbox.flush();
    expect(h.outbox.currentState.networkError).toBe(true);
    h.net.online = true;
    h.outbox.retryNow();
    await h.outbox.flush();
    expect(h.outbox.currentState).toMatchObject({ pending: 0, networkError: false });
  });

  test("an outbox's state feeds it", async () => {
    const store = new SyncStatusStore(true);
    const client = new FakeClient();
    const outbox = new Outbox({
      orgId: ORG,
      store: new MemoryOutboxStore(),
      client,
      locks: new InProcessLocks(),
      lockName: "l",
      online: () => false,
      onState: (s) => store.setOutbox(s),
    });
    await outbox.enqueue({ kind: "favorite.put", id: "pg_a" });
    expect(store.getSnapshot()).toEqual({ state: "offline", pages: 1 });
  });
});
