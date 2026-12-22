// KC-2: the live room at the edge. The WebSocket upgrade is dispatched before
// the preflight, checked for its Origin, counted on the client IP, and handed
// to sync-worker whole; sync-worker's Response comes back as the same object,
// never rebuilt (which would drop its socket) and without CORS. The ticket
// route is an ordinary bearer request, never kept for replay.

import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isPagesRoute } from "@api-edge/pages-facade";
import { __rateLimitConfigForTest } from "@api-edge/rate-limit";
import { isRoomSocketRoute, isRoomTicketRoute } from "@api-edge/room-facade";

const ORG = "org_0123456789abcdef0123456789abcdef";
const PAGE = "pg_abcdef0123456789abcdef0123456789";
const ROOM_PATH = `/v1/organizations/${ORG}/pages/${PAGE}/room`;
const TICKET_PATH = `/v1/organizations/${ORG}/pages/${PAGE}/room-ticket`;
const APP_ORIGIN = "http://localhost:3000";

function fakeKv(): { binding: KVNamespace; store: Map<string, string> } {
  const store = new Map<string, string>();
  const binding = {
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    put: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      store.delete(key);
      return Promise.resolve();
    },
  } as unknown as KVNamespace;
  return { binding, store };
}

interface SyncCall {
  input: Request | string;
  init: RequestInit | undefined;
}

/** sync-worker: answers `answer` (by default a 101 sentinel object) and records what it was given. */
function syncWorker(answer?: () => Response): { fetcher: Fetcher; calls: SyncCall[]; sentinel: Response } {
  const calls: SyncCall[] = [];
  const sentinel = { status: 101, webSocket: {}, headers: new Headers() } as unknown as Response;
  const fetcher = {
    fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      calls.push({ input, init });
      return Promise.resolve(answer ? answer() : sentinel);
    },
  } as unknown as Fetcher;
  return { fetcher, calls, sentinel };
}

function identityWorker(): Fetcher & { calls: number } {
  const fetcher = {
    calls: 0,
    fetch(): Promise<Response> {
      fetcher.calls++;
      return Promise.resolve(
        Response.json({
          data: {
            actor: { actorType: "user", actorId: "usr_room", email: "room@test.com" },
            user: { id: "usr_room", email: "room@test.com" },
          },
          meta: { requestId: "req_inner", cursor: null },
        }),
      );
    },
  };
  return fetcher as unknown as Fetcher & { calls: number };
}

function upgrade(origin: string | null, extra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = {
    upgrade: "websocket",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    "sec-websocket-version": "13",
    "cf-connecting-ip": "203.0.113.7",
    ...extra,
  };
  if (origin) headers.origin = origin;
  return new Request(`https://edge.test${ROOM_PATH}?ticket=abc.def`, { headers });
}

describe("the room routes", () => {
  it("match only their own paths, and are not pages-worker routes", () => {
    expect(isRoomSocketRoute(ROOM_PATH)).toBe(true);
    expect(isRoomSocketRoute(`${ROOM_PATH}/x`)).toBe(false);
    expect(isRoomTicketRoute(TICKET_PATH)).toBe(true);
    expect(isPagesRoute(ROOM_PATH)).toBe(false);
    expect(isPagesRoute(TICKET_PATH)).toBe(false);
  });

  it("have their own rate families", () => {
    expect(__rateLimitConfigForTest.pages_room).toEqual({
      identity: { limit: 60, windowSec: 60 },
      org: { limit: 1200, windowSec: 60 },
    });
    expect(__rateLimitConfigForTest.pages_room_socket).toEqual({
      identity: { limit: 120, windowSec: 60 },
      org: { limit: 3000, windowSec: 60 },
    });
  });
});

describe("the WebSocket upgrade", () => {
  it("hands sync-worker the request whole and returns its Response as the same object", async () => {
    const sync = syncWorker();
    const request = upgrade(APP_ORIGIN);
    const response = await worker.fetch(request, { SYNC_WORKER: sync.fetcher, ENVIRONMENT: "test" } as Env);
    expect(response).toBe(sync.sentinel);
    expect(sync.calls).toHaveLength(1);
    expect(sync.calls[0]!.input).toBe(request);
    // No CORS headers were added to it.
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses an origin that is not the app's, before sync-worker is asked", async () => {
    const sync = syncWorker();
    for (const origin of ["https://evil.example", "null", null]) {
      const response = await worker.fetch(upgrade(origin), { SYNC_WORKER: sync.fetcher, ENVIRONMENT: "test" } as Env);
      expect(response.status).toBe(403);
    }
    expect(sync.calls).toHaveLength(0);
  });

  it("on stage, takes the stage app's origin and not prod's", async () => {
    const sync = syncWorker();
    const env = { SYNC_WORKER: sync.fetcher, ENVIRONMENT: "stage" } as Env;
    const stage = await worker.fetch(upgrade("https://keeper-web-console-next-stage.cookpool.workers.dev"), env);
    expect(stage.status).toBe(101);
    const prod = await worker.fetch(upgrade("https://keeper-web-console-next-prod.cookpool.workers.dev"), env);
    expect(prod.status).toBe(403);
  });

  it("answers 426 without an upgrade and 405 to another method, with sync-worker never asked", async () => {
    const sync = syncWorker();
    const env = { SYNC_WORKER: sync.fetcher, ENVIRONMENT: "test" } as Env;
    const plain = await worker.fetch(new Request(`https://edge.test${ROOM_PATH}`, { headers: { origin: APP_ORIGIN } }), env);
    expect(plain.status).toBe(426);
    const post = await worker.fetch(new Request(`https://edge.test${ROOM_PATH}`, { method: "POST", headers: { origin: APP_ORIGIN } }), env);
    expect(post.status).toBe(405);
    expect(sync.calls).toHaveLength(0);
  });

  it("passes sync-worker's refusal through (a bad ticket is its call)", async () => {
    const sync = syncWorker(() => Response.json({ error: { code: "unauthenticated" } }, { status: 401 }));
    const response = await worker.fetch(upgrade(APP_ORIGIN), { SYNC_WORKER: sync.fetcher, ENVIRONMENT: "test" } as Env);
    expect(response.status).toBe(401);
  });

  it("counts each upgrade on the client IP, whatever bearer it carries, and stops the 121st", async () => {
    const kv = fakeKv();
    const sync = syncWorker();
    const env = { SYNC_WORKER: sync.fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" } as Env;
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 121; i++) {
        // A different made-up bearer each time: it must not choose the bucket.
        const response = await worker.fetch(upgrade(APP_ORIGIN, { authorization: `Bearer rotate-${i}` }), env);
        statuses.push(response.status);
      }
      expect(statuses.slice(0, 120).every((s) => s === 101)).toBe(true);
      expect(statuses[120]).toBe(429);
      expect(sync.calls).toHaveLength(120);
    } finally {
      Date.now = realNow;
    }
    const identityKeys = [...kv.store.keys()].filter((k) => k.startsWith("rl:v1:identity:pages_room_socket:"));
    expect(identityKeys).toEqual(["rl:v1:identity:pages_room_socket:anon:pages_room_socket:203.0.113.7"]);
    // No org bucket: the org in the path is not checked yet, so strangers must not fill an org's share.
    expect([...kv.store.keys()].filter((k) => k.startsWith("rl:v1:org:"))).toEqual([]);
  });

  it("strangers upgrading from many IPs do not use up an org's upgrades", async () => {
    const kv = fakeKv();
    const sync = syncWorker();
    const env = { SYNC_WORKER: sync.fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" } as Env;
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      for (let ip = 0; ip < 30; ip++) {
        for (let i = 0; i < 120; i++) {
          await worker.fetch(upgrade(APP_ORIGIN, { "cf-connecting-ip": `198.51.100.${ip}` }), env);
        }
      }
      const member = await worker.fetch(upgrade(APP_ORIGIN, { "cf-connecting-ip": "203.0.113.50" }), env);
      expect(member.status).toBe(101);
    } finally {
      Date.now = realNow;
    }
  });

  it("answers 503 when sync-worker is not bound", async () => {
    const response = await worker.fetch(upgrade(APP_ORIGIN), { ENVIRONMENT: "test" } as Env);
    expect(response.status).toBe(503);
  });
});

describe("the ticket route", () => {
  function ticketRequest(): Request {
    return new Request(`https://edge.test${TICKET_PATH}`, {
      method: "POST",
      headers: {
        authorization: "Bearer sps_ses_room.secret",
        "content-type": "application/json",
        origin: APP_ORIGIN,
        "idempotency-key": "ticket-0001-abcdefgh",
        // Never forwarded: only the edge says who the actor is.
        "x-actor-subject-id": "usr_forged",
        "x-keeper-origin": "room",
      },
      body: JSON.stringify({ schemaVersion: 1 }),
    });
  }

  it("forwards the actor the session resolves to, and the body, to sync-worker", async () => {
    const identity = identityWorker();
    const sync = syncWorker(() => Response.json({ data: { ticket: "t" } }));
    const response = await worker.fetch(ticketRequest(), {
      IDENTITY_WORKER: identity,
      SYNC_WORKER: sync.fetcher,
      ENVIRONMENT: "test",
    } as Env);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    const call = sync.calls[0]!;
    expect(call.input).toBe(`https://sync.internal${TICKET_PATH}`);
    const headers = new Headers(call.init!.headers);
    expect(headers.get("x-actor-subject-id")).toBe("usr_room");
    expect(headers.get("x-actor-subject-type")).toBe("user");
    expect(headers.get("x-keeper-origin")).toBeNull();
    expect(headers.get("authorization")).toBeNull();
    expect(call.init!.body).toBe(JSON.stringify({ schemaVersion: 1 }));
  });

  it("is never kept for replay: the same idempotency key gets a fresh ticket", async () => {
    const kv = fakeKv();
    const identity = identityWorker();
    let n = 0;
    const sync = syncWorker(() => Response.json({ data: { ticket: `t${++n}` } }));
    const env = { IDENTITY_WORKER: identity, SYNC_WORKER: sync.fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" } as Env;
    const first = (await (await worker.fetch(ticketRequest(), env)).json()) as { data: { ticket: string } };
    const second = (await (await worker.fetch(ticketRequest(), env)).json()) as { data: { ticket: string } };
    expect(first.data.ticket).toBe("t1");
    expect(second.data.ticket).toBe("t2");
    expect([...kv.store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
  });

  it("refuses a body past 4 KiB, declared or streamed, before sync-worker is asked", async () => {
    const sync = syncWorker();
    const env = { IDENTITY_WORKER: identityWorker(), SYNC_WORKER: sync.fetcher, ENVIRONMENT: "test" } as Env;
    const big = JSON.stringify({ schemaVersion: 1, pad: "x".repeat(5000) });
    const declared = await worker.fetch(
      new Request(`https://edge.test${TICKET_PATH}`, {
        method: "POST",
        headers: { authorization: "Bearer sps_ses_room.secret", "content-type": "application/json", origin: APP_ORIGIN },
        body: big,
      }),
      env,
    );
    expect(declared.status).toBe(413);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new TextEncoder().encode("x".repeat(1000)));
        controller.close();
      },
    });
    const streamed = await worker.fetch(
      new Request(`https://edge.test${TICKET_PATH}`, {
        method: "POST",
        headers: { authorization: "Bearer sps_ses_room.secret", origin: APP_ORIGIN },
        body: stream,
        duplex: "half",
      } as RequestInit),
      env,
    );
    expect(streamed.status).toBe(413);
    expect(sync.calls).toHaveLength(0);
  });

  it("is 401 without a session, and sync-worker is not asked", async () => {
    const sync = syncWorker();
    const response = await worker.fetch(
      new Request(`https://edge.test${TICKET_PATH}`, { method: "POST", headers: { origin: APP_ORIGIN } }),
      { IDENTITY_WORKER: identityWorker(), SYNC_WORKER: sync.fetcher, ENVIRONMENT: "test" } as Env,
    );
    expect(response.status).toBe(401);
    expect(sync.calls).toHaveLength(0);
  });
});
