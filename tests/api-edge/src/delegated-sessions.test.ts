// keeper-automation KU-8: at the edge, a session made for an app may do only
// what the clipper needs, and its token is never kept for a replay.
import worker from "@api-edge/index";
import { handleAuthRoute, isAuthRoute } from "@api-edge/auth-facade";
import { resolveActor, type ActorInfo } from "@api-edge/resolve-actor";
import type { ActorCacheStore } from "@api-edge/actor-cache";
import type { Env } from "@api-edge/env";
import { ROUTES } from "@api-edge/pages-facade";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const ORG = `org_${"a".repeat(32)}`;
const BASE = `/v1/organizations/${ORG}`;
const APP = "https://keeper-web-console-next-stage.cookpool.workers.dev";

function setup(delegated = true) {
  const kept = new Map<string, string>();
  const calls: Array<{ worker: string; method: string; path: string; headers: Headers }> = [];
  const stub = (name: string, answer: () => Response) =>
    ({
      fetch: async (url: string, init: RequestInit = {}) => {
        calls.push({ worker: name, method: init.method ?? "GET", path: new URL(url).pathname, headers: new Headers(init.headers) });
        return answer();
      },
    }) as unknown as Fetcher;
  const other = (name: string) => stub(name, () => Response.json({ data: {}, meta: {} }));
  const env = {
    ENVIRONMENT: "stage",
    IDENTITY_WORKER: stub("identity", () =>
      Response.json({ data: { token: "sps_ses_new", actor: { actorType: "user", actorId: "usr_1" }, user: { email: "a@x.io" }, session: { id: "ses_1", ...(delegated ? { delegated: true } : {}) } } }),
    ),
    ...Object.fromEntries(["MEMBERSHIP", "PROJECTS", "PAGES", "EVENTS", "CONFIG", "METERING", "BILLING", "NOTIFICATIONS", "WEBHOOKS", "INTEGRATIONS", "MCP", "MEETINGS"].map((n) => [`${n}_WORKER`, other(n)])),
    IDEMPOTENCY_KV: { get: async (k: string) => kept.get(k) ?? null, put: async (k: string, v: string) => void kept.set(k, v) },
  } as unknown as Env;
  const send = (method: string, path: string, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`https://edge.test${path}`, { method, headers: { authorization: "Bearer sps_ses_x", "content-type": "application/json", ...headers }, ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }) }),
      env,
    );
  return { env, calls, kept, send };
}
beforeEach(() => __resetRateLimitMemoryForTest());
const beyond = (calls: Array<{ worker: string }>) => calls.filter((c) => c.worker !== "identity");

it("lets the clipper list workspaces and page titles, and make a page", async () => {
  const { send, calls } = setup();
  for (const [method, path] of [["GET", "/v1/organizations"], ["GET", `${BASE}/pages?all=1`], ["POST", `${BASE}/pages`]] as const) expect((await send(method, path)).status).toBe(200);
  expect(beyond(calls)).toHaveLength(3);
});

it("refuses it everything else, before any other worker is asked", async () => {
  const { send, calls } = setup();
  const paths: Array<[string, string]> = [
    ["POST", "/v1/organizations"],
    ["GET", BASE],
    ["GET", `${BASE}/members`],
    ["POST", `${BASE}/invitations`],
    ["POST", `${BASE}/api-keys`],
    ["GET", `${BASE}/webhooks`],
    ["GET", `${BASE}/projects`],
    ["GET", `${BASE}/audit`],
    ["GET", `${BASE}/integrations`],
    ["GET", `${BASE}/billing/summary`],
    ["GET", `${BASE}/meetings`],
  ];
  // Every route of pages, from the edge's own table.
  for (const r of ROUTES as ReadonlyArray<{ pattern: RegExp; methods: Iterable<string> }>) {
    const path = r.pattern.source.replace(/^\^/, "").replace(/\$$/, "").replace(/\\\//g, "/").replace(/\(\?:[^)]*\)\??/g, "").replace(/\(?\[\^\/\]\+\)?/g, "x_1");
    for (const method of r.methods) if (path.startsWith("/v1/") && !/\/organizations\/[^/]+\/pages$/.test(path)) paths.push([method, path]);
  }
  expect(paths.length).toBeGreaterThan(60);
  for (const [method, path] of paths) {
    __resetRateLimitMemoryForTest();
    const { status } = await send(method, path);
    expect([method, path, status >= 400]).toEqual([method, path, true]);
  }
  expect(beyond(calls)).toEqual([]);
});

it("refuses a path spelled another way", async () => {
  const { send, calls } = setup();
  const odd = [`${BASE}/pages/`, `${BASE}//pages`, `${BASE}/pages/%2e%2e/members`, `${BASE}/pages/../members`, `${BASE}/pages%2Fpg_1`, `${BASE}/%70ages`, `${BASE}/pages;x`, "/v1/organizations/", "/v1/organizations/org_1%2Fpages/pages/pg_1", "/V1/organizations"];
  for (const path of odd) {
    __resetRateLimitMemoryForTest();
    for (const method of ["GET", "POST"]) expect([method, path, (await send(method, path)).status >= 400]).toEqual([method, path, true]);
  }
  for (const method of ["HEAD", "PUT", "PATCH", "DELETE"]) expect((await send(method, `${BASE}/pages`)).status).toBeGreaterThanOrEqual(400);
  expect(beyond(calls)).toEqual([]);
});

it("refuses it from the cache as well", async () => {
  const kept = new Map<string, ActorInfo>();
  const cache: ActorCacheStore = { get: async (t) => kept.get(t) ?? null, set: async (t, a) => void kept.set(t, a), evict: async (t) => void kept.delete(t) };
  const { env, calls } = setup();
  const ask = (path: string) => resolveActor(new Request(`https://edge.test${path}`, { headers: { authorization: "Bearer t" } }), env, "r", { cache });
  expect(await ask("/v1/organizations")).toMatchObject({ subjectId: "usr_1", delegated: true });
  expect(await ask(`${BASE}/pages/pg_1`)).toHaveProperty("error");
  expect(calls).toHaveLength(1);
});

it("a sign-in is not held to that list", async () => {
  const { send, calls } = setup(false);
  expect((await send("GET", `${BASE}/pages/pg_1`)).status).toBe(200);
  expect(beyond(calls)).toHaveLength(1);
});

it("one is made from the app only, and its token is not stored for a replay", async () => {
  const { send, calls, kept } = setup(false);
  const path = "/v1/auth/sessions/delegate";
  for (const headers of [{}, { origin: "https://evil.example" }] as Array<Record<string, string>>) expect((await send("POST", path, headers)).status).toBe(403);
  expect(calls).toHaveLength(0);
  const key = { "idempotency-key": "clipper-connect-1" };
  for (let i = 0; i < 2; i++) expect((await send("POST", path, { origin: APP, ...key })).status).toBe(200);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.headers.get("authorization")).toBe("Bearer sps_ses_x");
  // Only the count the rate limit keeps.
  expect([...kept].filter(([k, v]) => !k.startsWith("rl:") || String(v).includes("sps_"))).toEqual([]);
});

it("lists and ends them, by the right method only", async () => {
  const { env, calls } = setup(false);
  const ask = (method: string, path: string) => handleAuthRoute(new Request(`https://edge.test${path}`, { method, headers: { authorization: "Bearer t" } }), env, "r", path);
  const one = `/v1/auth/sessions/ses_${"0".repeat(32)}`;
  expect([isAuthRoute("/v1/auth/sessions"), isAuthRoute(one), isAuthRoute(`${one}/x`)]).toEqual([true, true, false]);
  expect((await ask("GET", "/v1/auth/sessions")).status).toBe(200);
  expect((await ask("DELETE", one)).status).toBe(200);
  expect((await ask("GET", one)).status).toBe(405);
  expect((await ask("DELETE", "/v1/auth/sessions/delegate")).status).toBe(405);
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /v1/auth/sessions", `DELETE ${one}`]);
});
