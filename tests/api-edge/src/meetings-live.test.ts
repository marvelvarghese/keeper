// The live transcript's socket at the edge (KG-6, risk KG-J): the bearer
// token arrives as a `Sec-WebSocket-Protocol` entry, is resolved like the
// header, and never crosses to meetings-worker or back to the client; the
// upgrade skips idempotency and counts once in `meetings_live`; the edge
// relays the socket and closes it when the token is revoked.

import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isMeetingsRoute, meetingsRouteFamily, handleMeetingsRoute } from "@api-edge/meetings-facade";
import { handleMeetingLive, LIVE_REVALIDATE_MS, parseLiveProtocols, type LiveRelayRuntime } from "@api-edge/meetings-live";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const ORG = "org_0123456789abcdef0123456789abcdef";
const MEETING = "mtg_abcdef0123456789abcdef0123456789";
const LIVE_PATH = `/v1/organizations/${ORG}/meetings/${MEETING}/live`;
const TOKEN = "sps_ses_live.secretpart";

// ── Fakes ────────────────────────────────────────────────────

type Listener = (event: { data?: unknown; code?: number; reason?: string }) => void;

class FakeSocket {
  accepted = false;
  sent: unknown[] = [];
  closed: { code: number; reason: string } | null = null;
  private listeners = new Map<string, Listener[]>();
  accept(): void {
    this.accepted = true;
  }
  send(data: unknown): void {
    if (this.closed) throw new Error("closed");
    this.sent.push(data);
  }
  close(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = { code, reason };
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, event: { data?: unknown; code?: number; reason?: string } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

interface TestRelay extends LiveRelayRuntime {
  client: FakeSocket;
  server: FakeSocket;
  checks: Array<{ ms: number; fn: () => void; stopped: boolean }>;
}

function testRelay(): TestRelay {
  const relay: TestRelay = {
    client: new FakeSocket(),
    server: new FakeSocket(),
    checks: [],
    pair: () => ({ client: relay.client as unknown as WebSocket, server: relay.server as unknown as WebSocket }),
    upgrade: (client, protocol) =>
      ({
        status: 101,
        webSocket: client,
        headers: new Headers(protocol ? { "sec-websocket-protocol": protocol } : {}),
      }) as unknown as Response,
    every(ms, fn) {
      const check = { ms, fn, stopped: false };
      relay.checks.push(check);
      return () => {
        check.stopped = true;
      };
    },
  };
  return relay;
}

interface Call {
  url: string;
  init: RequestInit;
}

/** identity-worker: answers the actor, or 401/503 when told to. */
function identityWorker(): { fetcher: Fetcher; calls: Call[]; mode: { status: 200 | 401 | 503 } } {
  const calls: Call[] = [];
  const mode = { status: 200 as 200 | 401 | 503 };
  const fetcher = {
    fetch(input: string, init?: RequestInit): Promise<Response> {
      calls.push({ url: input, init: init ?? {} });
      if (mode.status !== 200) {
        return Promise.resolve(Response.json({ error: { code: "x", message: "x", details: {} } }, { status: mode.status }));
      }
      return Promise.resolve(
        Response.json({
          data: {
            actor: { actorType: "user", actorId: "usr_live", email: "live@test.com" },
            user: { id: "usr_live", email: "live@test.com" },
          },
          meta: { requestId: "req_inner", cursor: null },
        }),
      );
    },
  } as unknown as Fetcher;
  return { fetcher, calls, mode };
}

/** meetings-worker: a 101 carrying `upstream`, or the response given. */
function meetingsWorker(answer?: () => Response): { fetcher: Fetcher; calls: Call[]; upstream: FakeSocket } {
  const calls: Call[] = [];
  const upstream = new FakeSocket();
  const fetcher = {
    fetch(input: string, init?: RequestInit): Promise<Response> {
      calls.push({ url: input, init: init ?? {} });
      if (answer) return Promise.resolve(answer());
      return Promise.resolve({
        status: 101,
        webSocket: upstream,
        headers: new Headers({ "sec-websocket-protocol": "keeper.v1" }),
      } as unknown as Response);
    },
  } as unknown as Fetcher;
  return { fetcher, calls, upstream };
}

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

function liveRequest(
  opts: { protocol?: string | null; upgrade?: boolean; headers?: Record<string, string>; query?: string } = {},
): Request {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.upgrade !== false) headers.upgrade = "websocket";
  const protocol = opts.protocol === undefined ? `keeper.v1, bearer.${TOKEN}` : opts.protocol;
  if (protocol !== null) headers["sec-websocket-protocol"] = protocol;
  return new Request(`https://api.example.com${LIVE_PATH}${opts.query ?? ""}`, { method: "GET", headers });
}

/** Let queued promise work run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  __resetRateLimitMemoryForTest();
});

// ── Routing and the family ───────────────────────────────────

describe("the live route", () => {
  it("is a meetings route counted in meetings_live, 10 a minute per token and 200 per organization", () => {
    expect(isMeetingsRoute(LIVE_PATH)).toBe(true);
    expect(isMeetingsRoute(`${LIVE_PATH}/`)).toBe(false);
    expect(isMeetingsRoute(`${LIVE_PATH}/x`)).toBe(false);
    expect(meetingsRouteFamily(LIVE_PATH, "GET")).toBe("meetings_live");
    expect(__rateLimitConfigForTest.meetings_live).toEqual({
      identity: { limit: 10, windowSec: 60 },
      org: { limit: 200, windowSec: 60 },
    });
  });

  it("parses the offered subprotocols and the token among them", () => {
    expect(parseLiveProtocols(`keeper.v1, bearer.${TOKEN}`)).toEqual({ offered: ["keeper.v1", `bearer.${TOKEN}`], token: TOKEN });
    expect(parseLiveProtocols("keeper.v1")).toEqual({ offered: ["keeper.v1"], token: null });
    expect(parseLiveProtocols("bearer.")).toEqual({ offered: ["bearer."], token: null });
    expect(parseLiveProtocols(null)).toEqual({ offered: [], token: null });
  });
});

// ── Authentication ───────────────────────────────────────────

describe("authenticating the upgrade", () => {
  it("accepts the token from Sec-WebSocket-Protocol and forwards the upgrade without it", async () => {
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const relay = testRelay();
    const response = await handleMeetingLive(
      liveRequest({ query: "?role=viewer", headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" } }),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" },
      "req_live_1",
      LIVE_PATH,
      relay,
    );

    expect(response.status).toBe(101);
    expect((response as unknown as { webSocket: unknown }).webSocket).toBe(relay.client);
    // The accepted protocol is keeper.v1 alone: never the token.
    expect(response.headers.get("sec-websocket-protocol")).toBe("keeper.v1");

    // Resolved exactly as the header would be.
    expect(identity.calls).toHaveLength(1);
    expect(new Headers(identity.calls[0]!.init.headers as HeadersInit).get("authorization")).toBe(`Bearer ${TOKEN}`);

    expect(meetings.calls).toHaveLength(1);
    const call = meetings.calls[0]!;
    expect(call.url).toBe(`https://meetings.internal${LIVE_PATH}?role=viewer`);
    expect(call.init.method).toBe("GET");
    const forwarded = new Headers(call.init.headers as HeadersInit);
    expect(forwarded.get("upgrade")).toBe("websocket");
    expect(forwarded.get("sec-websocket-protocol")).toBe("keeper.v1");
    expect(forwarded.get("x-actor-subject-id")).toBe("usr_live");
    expect(forwarded.get("x-actor-subject-type")).toBe("user");
    expect(forwarded.get("x-request-id")).toBe("req_live_1");
    expect(forwarded.get("traceparent")).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
    expect(forwarded.get("authorization")).toBeNull();
    const everything = JSON.stringify([...forwarded.entries()]) + call.url;
    expect(everything).not.toContain("secretpart");
    expect(everything).not.toContain("bearer.");
  });

  it("accepts an Authorization header from a client that can set one", async () => {
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const response = await handleMeetingLive(
      liveRequest({ protocol: null, headers: { authorization: `Bearer ${TOKEN}` } }),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" },
      "r",
      LIVE_PATH,
      testRelay(),
    );
    expect(response.status).toBe(101);
    // Nothing was offered, so nothing is accepted.
    expect(response.headers.get("sec-websocket-protocol")).toBeNull();
    expect(new Headers(meetings.calls[0]!.init.headers as HeadersInit).get("sec-websocket-protocol")).toBeNull();
  });

  it.each([
    ["no subprotocols", null],
    ["keeper.v1 alone", "keeper.v1"],
    ["an empty bearer entry", "keeper.v1, bearer."],
  ])("401 with %s, before identity or meetings-worker is called", async (_name, protocol) => {
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const response = await handleMeetingLive(
      liveRequest({ protocol }),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" },
      "r",
      LIVE_PATH,
      testRelay(),
    );
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("unauthenticated");
    expect(identity.calls).toHaveLength(0);
    expect(meetings.calls).toHaveLength(0);
  });

  it("401 for a token identity refuses, and for an agent token, before any upgrade", async () => {
    const identity = identityWorker();
    identity.mode.status = 401;
    const meetings = meetingsWorker();
    const env: Env = { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" };
    const refused = await handleMeetingLive(liveRequest(), env, "r", LIVE_PATH, testRelay());
    expect(refused.status).toBe(401);
    const agent = await handleMeetingLive(
      liveRequest({ protocol: "keeper.v1, bearer.kpa_agenttoken" }),
      env,
      "r",
      LIVE_PATH,
      testRelay(),
    );
    expect(agent.status).toBe(401);
    expect(identity.calls).toHaveLength(1);
    expect(meetings.calls).toHaveLength(0);
  });

  it("426 without Upgrade: websocket", async () => {
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const response = await handleMeetingLive(
      liveRequest({ upgrade: false }),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" },
      "r",
      LIVE_PATH,
      testRelay(),
    );
    expect(response.status).toBe(426);
    expect(identity.calls).toHaveLength(0);
  });

  it("passes meetings-worker's refusal through, with no socket", async () => {
    const identity = identityWorker();
    const meetings = meetingsWorker(() =>
      Response.json({ error: { code: "conflict", message: "m", details: { state: "ready" } } }, { status: 409 }),
    );
    const response = await handleMeetingLive(
      liveRequest(),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" },
      "r",
      LIVE_PATH,
      testRelay(),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("conflict");
  });

  it("through the Worker entry: 401 without a token, before anything is forwarded", async () => {
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const response = await worker.fetch(liveRequest({ protocol: "keeper.v1" }), {
      IDENTITY_WORKER: identity.fetcher,
      MEETINGS_WORKER: meetings.fetcher,
      ENVIRONMENT: "test",
    } as Env);
    expect(response.status).toBe(401);
    expect(identity.calls).toHaveLength(0);
    expect(meetings.calls).toHaveLength(0);
  });
});

// ── Idempotency and the rate limit ───────────────────────────

describe("the upgrade's gate", () => {
  it("skips idempotency: a key (even a malformed one) is neither checked nor stored", async () => {
    const kv = fakeKv();
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const env: Env = { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    for (const key of ["live-0001-abcdefgh", "!"]) {
      const response = await handleMeetingLive(
        liveRequest({ headers: { "idempotency-key": key } }),
        env,
        "r",
        LIVE_PATH,
        testRelay(),
      );
      expect(response.status).toBe(101);
    }
    expect([...kv.store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
    expect(meetings.calls).toHaveLength(2);
  });

  it("counts each upgrade once in meetings_live, keyed on the subprotocol's token, and stops the eleventh", async () => {
    const kv = fakeKv();
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const env: Env = { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        const response = await handleMeetingLive(liveRequest(), env, "r", LIVE_PATH, testRelay());
        statuses.push(response.status);
      }
      expect(statuses.slice(0, 10)).toEqual(Array(10).fill(101));
      expect(statuses[10]).toBe(429);
      // The eleventh was refused before identity or meetings-worker was asked.
      expect(identity.calls).toHaveLength(10);
      expect(meetings.calls).toHaveLength(10);
    } finally {
      Date.now = realNow;
    }
    expect(kv.store.has(`rl:v1:org:meetings_live:${ORG}`)).toBe(true);
    const identityKeys = [...kv.store.keys()].filter((k) => k.startsWith("rl:v1:identity:meetings_live:bearer:"));
    expect(identityKeys).toHaveLength(1);
    expect([...kv.store.keys()].filter((k) => k.startsWith("rl:v1:org:meetings:"))).toEqual([]);
    expect(JSON.stringify([...kv.store.keys()])).not.toContain("secretpart");
  });

  it("is dispatched by the meetings facade without the replay store", async () => {
    const kv = fakeKv();
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const response = await handleMeetingsRoute(
      liveRequest({ protocol: "keeper.v1" }),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" },
      "r",
      LIVE_PATH,
    );
    expect(response.status).toBe(401);
    expect([...kv.store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
  });
});

// ── The relay ────────────────────────────────────────────────

describe("the relay", () => {
  async function open(): Promise<{ relay: TestRelay; upstream: FakeSocket; identity: ReturnType<typeof identityWorker> }> {
    const identity = identityWorker();
    const meetings = meetingsWorker();
    const relay = testRelay();
    const response = await handleMeetingLive(
      liveRequest(),
      { IDENTITY_WORKER: identity.fetcher, MEETINGS_WORKER: meetings.fetcher, ENVIRONMENT: "test" },
      "r",
      LIVE_PATH,
      relay,
    );
    expect(response.status).toBe(101);
    return { relay, upstream: meetings.upstream, identity };
  }

  it("carries frames both ways and closes both ends together", async () => {
    const { relay, upstream } = await open();
    expect(relay.server.accepted).toBe(true);
    expect(upstream.accepted).toBe(true);
    const frame = new ArrayBuffer(8000);
    relay.server.emit("message", { data: frame });
    relay.server.emit("message", { data: '{"type":"stop"}' });
    upstream.emit("message", { data: '{"type":"ready","role":"writer","clockMs":0}' });
    expect(upstream.sent).toEqual([frame, '{"type":"stop"}']);
    expect(relay.server.sent).toEqual(['{"type":"ready","role":"writer","clockMs":0}']);

    upstream.emit("close", { code: 4000, reason: "stopped" });
    expect(relay.server.closed).toEqual({ code: 4000, reason: "stopped" });
    expect(relay.checks[0]!.stopped).toBe(true);
  });

  it("a client that drops (1006) closes the upstream with a sendable code", async () => {
    const { relay, upstream } = await open();
    relay.server.emit("close", { code: 1006, reason: "" });
    expect(upstream.closed).toEqual({ code: 1000, reason: "" });
  });

  it("checks the token every minute, past the actor cache, and closes with token_revoked once it is refused", async () => {
    const { relay, upstream, identity } = await open();
    expect(relay.checks).toHaveLength(1);
    expect(relay.checks[0]!.ms).toBe(LIVE_REVALIDATE_MS);

    relay.checks[0]!.fn();
    await settle();
    expect(identity.calls).toHaveLength(2);
    expect(relay.server.closed).toBeNull();

    // An identity outage is not a revocation.
    identity.mode.status = 503;
    relay.checks[0]!.fn();
    await settle();
    expect(relay.server.closed).toBeNull();

    identity.mode.status = 401;
    relay.checks[0]!.fn();
    await settle();
    expect(relay.server.sent.at(-1)).toBe('{"type":"closed","reason":"token_revoked"}');
    expect(relay.server.closed).toEqual({ code: 4401, reason: "token_revoked" });
    expect(upstream.closed).toEqual({ code: 4401, reason: "token_revoked" });
    expect(relay.checks[0]!.stopped).toBe(true);
  });
});
