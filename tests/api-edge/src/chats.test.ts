// KH-1: the chat at the edge: its routes, its rate families, a question that is
// never kept for replay, and a socket that follows the live transcript's path.
import type { Env } from "@api-edge/env";
import { handleMeetingsRoute, isMeetingsRoute, meetingsRouteFamily } from "@api-edge/meetings-facade";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const BASE = `/v1/organizations/org_${"a".repeat(32)}`;
const CHAT = `${BASE}/chats/chat_${"b".repeat(32)}`;

interface Call { url: string; headers: Headers; body: string }
function env(answer: () => Response): { env: Env; calls: Call[]; kept: Map<string, string> } {
  const calls: Call[] = [];
  const kept = new Map<string, string>();
  const identity = {
    fetch: () => Promise.resolve(Response.json({ data: { actor: { actorType: "user", actorId: "usr_1", email: "a@example.com" }, user: { id: "usr_1", email: "a@example.com" } }, meta: { requestId: "r", cursor: null } })),
  };
  const meetings = {
    async fetch(url: string, init: RequestInit) {
      const request = new Request(url, { ...init, duplex: "half" } as RequestInit);
      calls.push({ url, headers: request.headers, body: await request.text() });
      return answer();
    },
  };
  const kv = {
    get: (key: string) => Promise.resolve(kept.get(key) ?? null),
    put: (key: string, value: string) => (kept.set(key, value), Promise.resolve()),
    delete: (key: string) => (kept.delete(key), Promise.resolve()),
  };
  return { env: { ENVIRONMENT: "test", IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv } as unknown as Env, calls, kept };
}
const request = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Request(`https://api.example.com${path}`, { method, headers: { authorization: "Bearer sps_ses_x.y", "content-type": "application/json", ...headers }, ...(body ? { body } : {}) });

beforeEach(() => __resetRateLimitMemoryForTest());

it("serves the chat's routes and no other under them", () => {
  for (const path of [`${BASE}/chats`, CHAT, `${CHAT}/messages`, `${CHAT}/stop`, `${CHAT}/live`, `${CHAT}/messages/msg_1/proposals/p1/apply`, `${CHAT}/messages/msg_1/proposals/p1/undo`, `${BASE}/chat-prompts`, `${BASE}/chat-prompts/prm_1`]) expect(isMeetingsRoute(path)).toBe(true);
  for (const path of [`${BASE}/chats/`, `${CHAT}/start`, `${CHAT}/forget`, `${CHAT}/messages/x`, `${CHAT}/messages/msg_1/proposals/p1`, `${CHAT}/messages/msg_1/proposals/p1/check`, `${BASE}/chat`, `${BASE}/row-changes`, `${BASE}/chat-prompts/prm_1/run`]) expect(isMeetingsRoute(path)).toBe(false);
});

it("counts a question and a socket in families of their own", () => {
  expect(meetingsRouteFamily(`${CHAT}/messages`, "POST")).toBe("chat_ask");
  expect(meetingsRouteFamily(`${CHAT}/live`, "GET")).toBe("chat_live");
  expect(meetingsRouteFamily(CHAT, "GET")).toBe("meetings");
  expect(meetingsRouteFamily(`${CHAT}/stop`, "POST")).toBe("meetings");
  expect(__rateLimitConfigForTest.chat_ask).toEqual({ identity: { limit: 10, windowSec: 60 }, org: { limit: 100, windowSec: 60 } });
  expect(__rateLimitConfigForTest.chat_live).toEqual({ identity: { limit: 30, windowSec: 60 }, org: { limit: 300, windowSec: 60 } });
});

it("forwards a question with the member's own identity, and keeps no copy", async () => {
  const world = env(() => Response.json({ data: { answer: {} } }, { status: 202 }));
  const send = () =>
    handleMeetingsRoute(
      request("POST", `${CHAT}/messages`, { "idempotency-key": "same-key-0001", "x-actor-subject-id": "usr_other", "x-internal-caller": "mcp-worker" }, JSON.stringify({ text: "private words" })),
      world.env,
      "req_1",
      `${CHAT}/messages`,
    );
  expect((await send()).status).toBe(202);
  expect((await send()).status).toBe(202);
  expect(world.calls).toHaveLength(2);
  expect(world.calls[0]!.headers.get("x-actor-subject-id")).toBe("usr_1");
  expect(world.calls[0]!.headers.get("x-internal-caller")).toBeNull();
  expect(world.calls[0]!.body).toContain("private words");
  expect(JSON.stringify([...world.kept])).not.toContain("private words");
});

it("takes an upgrade only, on the socket, and refuses other methods", async () => {
  const world = env(() => Response.json({}));
  expect((await handleMeetingsRoute(request("GET", `${CHAT}/live`), world.env, "r", `${CHAT}/live`)).status).toBe(426);
  expect((await handleMeetingsRoute(request("PUT", CHAT), world.env, "r", CHAT)).status).toBe(405);
  expect((await handleMeetingsRoute(request("GET", `${CHAT}/messages`), world.env, "r", `${CHAT}/messages`)).status).toBe(405);
  expect(world.calls).toHaveLength(0);
});

it("counts the socket in chat_live and passes on the worker's refusal", async () => {
  const world = env(() => Response.json({ error: { code: "not_found" } }, { status: 404 }));
  const open = () => handleMeetingsRoute(request("GET", `${CHAT}/live`, { upgrade: "websocket", "sec-websocket-protocol": "keeper.v1" }), world.env, "r", `${CHAT}/live`);
  const statuses: number[] = [];
  for (let i = 0; i < 31; i++) statuses.push((await open()).status);
  expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
  expect(statuses[30]).toBe(429);
});
