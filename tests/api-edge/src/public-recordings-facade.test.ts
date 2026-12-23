// KW-2: a recording's page at the edge: no session, limited by address and token, named, never cached.
import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isMeetingsRoute, handleMeetingsRoute } from "@api-edge/meetings-facade";
import { isPublicRecordingRoute } from "@api-edge/public-recordings-facade";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const TOKEN = "4fZk9Qx2LmP7aB3cD5eF6g";
const PATH = `/v1/public/recordings/${TOKEN}`;
const USER = "usr_0123456789abcdef0123456789abcdef";

interface Call {
  url: string;
  init: RequestInit;
}
function fetcher(respond: (call: Call) => Response): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetcher: {
      fetch(input: string | Request | URL, init?: RequestInit) {
        const call = { url: String(input), init: init ?? {} };
        calls.push(call);
        return Promise.resolve(respond(call));
      },
    } as unknown as Fetcher,
  };
}

function setup(data: unknown = { state: "recording", recorderId: USER, since: "2026-12-23T10:00:00.000Z", heardAt: "2026-12-23T10:05:00.000Z" }, status = 200, user: unknown = { id: USER, displayName: "Ada", email: "ada@x.example" }) {
  const meetings = fetcher(() => Response.json(status === 200 ? { data } : { error: { code: "not_found" } }, { status }));
  const identity = fetcher(() => (user === null ? new Response("down", { status: 500 }) : Response.json({ data: { users: [user] } })));
  const env = { ENVIRONMENT: "stage", MEETINGS_WORKER: meetings.fetcher, IDENTITY_WORKER: identity.fetcher } as unknown as Env;
  const call = (path = PATH, init: RequestInit = {}, ip = "203.0.113.7") =>
    worker.fetch(new Request(`https://api.test${path}`, { ...init, headers: { "cf-connecting-ip": ip, ...(init.headers as Record<string, string>) } }), env);
  return { meetings, identity, call };
}

// The limits refill by the second: on a slow machine a request more would pass.
const realNow = Date.now;
beforeEach(() => {
  __resetRateLimitMemoryForTest();
  const frozen = realNow();
  Date.now = () => frozen;
});
afterEach(() => {
  Date.now = realNow;
});

describe("the page of a recording (KW-2)", () => {
  it("puts the name in the place of the id, and is kept and indexed nowhere", async () => {
    const { call } = setup();
    const res = await call();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).data).toEqual({ state: "recording", recorder: "Ada", since: "2026-12-23T10:00:00.000Z", heardAt: "2026-12-23T10:05:00.000Z" });
    // KY-1: that slides are kept is passed on; nothing else is.
    const kept = setup({ state: "recording", recorderId: USER, since: "s", heardAt: "h", pictures: true, title: "Secret" });
    expect(((await (await kept.call()).json()) as { data: unknown }).data).toEqual({ state: "recording", recorder: "Ada", since: "s", heardAt: "h", pictures: true });
    for (const secret of [USER, "ada@x.example"]) expect(text).not.toContain(secret);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("never falls back to an email address: no name, or nobody to ask, is null", async () => {
    for (const user of [{ id: USER, displayName: null, email: "ada@x.example" }, { id: USER, displayName: "ada@x.example" }, null]) {
      const res = await setup(undefined, 200, user).call();
      expect(((await res.json()) as { data: { recorder: unknown } }).data.recorder).toBeNull();
    }
  });

  it("sends nothing of the caller on: no session, cookie, actor or body", async () => {
    const { meetings, identity, call } = setup({ state: "stopped" });
    const res = await call(`${PATH}/stop`, {
      method: "POST",
      body: "x=1",
      headers: { authorization: "Bearer sps_ses_abc.secret", cookie: "a=b", "x-actor-subject-id": USER, "x-internal-caller": "mcp-worker" },
    });
    expect(res.status).toBe(200);
    expect(identity.calls).toHaveLength(0);
    expect(meetings.calls).toHaveLength(1);
    const { url, init } = meetings.calls[0]!;
    expect(url).toBe(`https://meetings.internal${PATH}/stop`);
    expect(init.body).toBeUndefined();
    expect([...new Headers(init.headers as HeadersInit).keys()].sort()).toEqual(["x-internal-caller", "x-request-id"]);
    expect(new Headers(init.headers as HeadersInit).get("x-internal-caller")).toBe("api-edge");
  });

  it("a malformed token or the wrong method never reaches the worker", async () => {
    const { meetings, call } = setup();
    expect((await call(`${PATH}x`)).status).toBe(404);
    expect((await call(`${PATH}/transcript`)).status).toBe(404);
    expect((await call(`${PATH}/stop`)).status).toBe(405);
    expect((await call(PATH, { method: "POST" })).status).toBe(405);
    expect(meetings.calls).toHaveLength(0);
    expect((await setup(undefined, 404).call()).status).toBe(404);
  });

  it("is limited by address, whatever token or bearer comes with it, and by token", async () => {
    expect(__rateLimitConfigForTest.public_recording.identity).toEqual({ limit: 30, windowSec: 60 });
    expect(__rateLimitConfigForTest.public_recording_token.identity).toEqual({ limit: 120, windowSec: 60 });
    const { call } = setup();
    for (let i = 0; i < 30; i += 1) expect((await call(PATH, { headers: { authorization: `Bearer t${i}` } })).status).toBe(200);
    const denied = await call(PATH.replace("4fZ", "5fZ"), { headers: { authorization: "Bearer other" } });
    expect(denied.status).toBe(429);
    expect(denied.headers.get("cache-control")).toBe("no-store");

    __resetRateLimitMemoryForTest();
    for (let i = 0; i < 120; i += 1) expect((await call(PATH, {}, `198.51.100.${i}`)).status).toBe(200);
    expect((await call(PATH, {}, "198.51.100.200")).status).toBe(429);
    expect((await call(PATH.replace("4fZ", "5fZ"), {}, "198.51.100.201")).status).toBe(200);
  });

  it("nobody can use up Stop for the others: not from one address, not by asking for what is no route, not by reading", async () => {
    const state = new Map<string, string>();
    const kv = { get: (key: string) => Promise.resolve(state.get(key) ?? null), put: (key: string, value: string) => (state.set(key, value), Promise.resolve()) };
    const meetings = fetcher(() => Response.json({ data: { state: "stopped" } }));
    const env = { ENVIRONMENT: "stage", IDEMPOTENCY_KV: kv, MEETINGS_WORKER: meetings.fetcher } as unknown as Env;
    const send = async (path: string, method: string, ip: string) => (await worker.fetch(new Request(`https://api.test${path}`, { method, headers: { "cf-connecting-ip": ip } }), env)).status;
    for (let i = 0; i < 130; i += 1) expect(await send(PATH, "POST", "1.1.1.1")).toBe(405);
    expect(await send(`${PATH}/stop`, "POST", "1.1.1.1")).toBe(200);
    for (let i = 0; i < 160; i += 1) await send(`${PATH}/stop`, "POST", "1.1.1.1");
    expect(await send(`${PATH}/stop`, "POST", "1.1.1.1")).toBe(429);
    for (let i = 0; i < 40; i += 1) await send(PATH, "GET", "3.3.3.3");
    expect(await send(PATH, "GET", "3.3.3.3")).toBe(429);
    expect(await send(PATH, "GET", "2.2.2.2")).toBe(200);
    expect(await send(`${PATH}/stop`, "POST", "2.2.2.2")).toBe(200);
  });

  it("the member's route is a meetings route, and its token is stored for no replay", async () => {
    const path = "/v1/organizations/org_1/meetings/mtg_1/participant-link";
    expect(isMeetingsRoute(path)).toBe(true);
    expect(isPublicRecordingRoute(path)).toBe(false);
    const stored: string[] = [];
    const kv = { get: () => Promise.resolve(null), put: (key: string) => (stored.push(key), Promise.resolve()) };
    const meetings = fetcher(() => Response.json({ data: { token: TOKEN } }, { status: 201 }));
    const identity = fetcher(() => Response.json({ data: { actor: { actorType: "user", actorId: USER, email: "a@b.c" }, user: { id: USER, email: "a@b.c", displayName: "A" } } }));
    const env = { ENVIRONMENT: "test", IDEMPOTENCY_KV: kv, MEETINGS_WORKER: meetings.fetcher, IDENTITY_WORKER: identity.fetcher } as unknown as Env;
    const res = await handleMeetingsRoute(
      new Request(`https://api.test${path}`, { method: "POST", headers: { authorization: "Bearer x", "idempotency-key": "k1" } }),
      env,
      "req_1",
      path,
    );
    expect(res.status).toBe(201);
    expect(stored.filter((key) => key.startsWith("idem:"))).toEqual([]);
  });
});
