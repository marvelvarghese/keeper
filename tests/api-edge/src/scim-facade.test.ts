// keeper-teams KT-7: the SCIM door at the edge. A SCIM token opens it and
// nothing else, and nothing else opens it.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { Env } from "@api-edge/env";
import worker from "@api-edge/index";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const ORG = `org_${"a".repeat(32)}`;
const OTHER = `org_${"b".repeat(32)}`;
const TOKEN = `scim_${"c".repeat(64)}`;
const TOKEN_ID = `scim_${"d".repeat(32)}`;
const USERS = `/scim/v2/${ORG}/Users`;

interface Call {
  worker: string;
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

function world(over: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const state = { resolve: () => Response.json({ data: { tokenId: TOKEN_ID, orgId: ORG } }) };
  const binding = (name: string) => ({
    async fetch(input: string | Request, init: RequestInit = {}) {
      const url = new URL(typeof input === "string" ? input : input.url);
      calls.push({ worker: name, method: init.method ?? "GET", path: url.pathname + url.search, headers: new Headers(init.headers), body: init.body ? await new Response(init.body).text() : "" });
      if (url.pathname === "/v1/internal/scim/resolve") return state.resolve();
      return Response.json({ from: name });
    },
  });
  const env = {
    ENVIRONMENT: "test", MCP_ENABLED: "true",
    ...Object.fromEntries(["IDENTITY", "MEMBERSHIP", "PROJECTS", "EVENTS", "CONFIG", "WEBHOOKS", "METERING", "BILLING", "NOTIFICATIONS", "INTEGRATIONS", "PAGES", "MCP", "MEETINGS", "SYNC"].map((n) => [`${n}_WORKER`, binding(n.toLowerCase())])),
    ...over,
  } as unknown as Env;
  const send = (method: string, path: string, { token = TOKEN, headers = {}, body }: { token?: string | null; headers?: Record<string, string>; body?: string } = {}) =>
    worker.fetch(new Request(`https://api.keeper.test${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { body }) }), env);
  return { calls, send, state };
}
beforeEach(() => __resetRateLimitMemoryForTest());

it("asks whose the token is, then sends Users to identity and Groups to membership, as that token and nobody else", async () => {
  const { calls, send } = world();
  const response = await send("POST", `${USERS}?x=1`, { body: `{"userName":"a@b.co"}`, headers: { "content-type": "application/scim+json", "x-actor-subject-id": "usr_1", "x-internal-caller": "pages-worker", "x-scim-base": "https://evil.test", origin: "https://evil.test" } });
  expect(response.status).toBe(200);
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
  await send("PATCH", `/scim/v2/${ORG}/Groups/grp_1`, { body: "{}" });
  expect(calls.map((c) => [c.worker, c.method, c.path])).toEqual([
    ["identity", "POST", "/v1/internal/scim/resolve"],
    ["identity", "POST", `${USERS}?x=1`],
    ["identity", "POST", "/v1/internal/scim/resolve"],
    ["membership", "PATCH", `/scim/v2/${ORG}/Groups/grp_1`],
  ]);
  expect(calls[0]!.body).toBe(JSON.stringify({ token: TOKEN }));
  expect(calls[1]!.body).toBe(`{"userName":"a@b.co"}`);
  expect(Object.fromEntries(["x-actor-subject-id", "x-actor-subject-type", "x-internal-caller", "x-scim-base", "authorization"].map((h) => [h, calls[1]!.headers.get(h)]))).toEqual({
    "x-actor-subject-id": TOKEN_ID, "x-actor-subject-type": "scim", "x-internal-caller": "api-edge", "x-scim-base": `https://api.keeper.test/scim/v2/${ORG}`, authorization: null,
  });
});

it("refuses every other credential on every SCIM route without asking anyone", async () => {
  const { calls, send } = world();
  const routes = ["Users", "Users/usr_1", "Groups", "Groups/grp_1", "ServiceProviderConfig", "ResourceTypes", "Schemas", "Bulk"];
  const others = [`sk_${"e".repeat(64)}`, `sps_ses_${"e".repeat(32)}.secret`, `kpa_${"e".repeat(32)}.secret`, TOKEN_ID, `${TOKEN}0`, TOKEN.toUpperCase(), null];
  for (const route of routes)
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"])
      for (const token of others) {
        const response = await send(method, `/scim/v2/${ORG}/${route}`, { token, ...(method === "GET" ? {} : { body: "{}" }) });
        expect([route, method, token, response.status, response.headers.get("www-authenticate")]).toEqual([route, method, token, 401, "Bearer"]);
      }
  expect(calls).toEqual([]);
});

it("a SCIM token is refused by every other route, and nobody is asked who it is", async () => {
  const doc = parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "docs/api/openapi.yaml"), "utf8")) as { paths: Record<string, Record<string, unknown>> };
  const sample = (path: string) =>
    path.replace(/\{([^}]+)\}/g, (_, name: string) => (/^org/i.test(name) ? ORG : /project|teamspace/i.test(name) ? `prj_${"1".repeat(32)}` : /group/i.test(name) ? `grp_${"1".repeat(32)}` : /user|person/i.test(name) ? `usr_${"1".repeat(32)}` : "x_1"));
  const documented = Object.entries(doc.paths).flatMap(([path, item]) => Object.keys(item).filter((v) => ["get", "post", "put", "patch", "delete"].includes(v)).map((v) => [v.toUpperCase(), sample(path)] as const));
  const org = `/v1/organizations/${ORG}`;
  // One or more of each facade's that the document leaves out.
  const others = [
    ["GET", "/v1/organizations"], ["GET", org], ["GET", `${org}/members`], ["POST", `${org}/invitations`], ["GET", `${org}/api-keys`], ["POST", `${org}/api-keys`],
    ["GET", `${org}/scim/tokens`], ["POST", `${org}/scim/tokens`], ["DELETE", `${org}/scim/tokens/${TOKEN_ID}`], ["GET", `${org}/domains`], ["GET", `${org}/sso/connections`], ["GET", `${org}/groups`],
    ["GET", `${org}/projects`], ["GET", `${org}/audit`], ["GET", `${org}/config/settings`], ["GET", `${org}/webhooks/endpoints`], ["GET", `${org}/meetings`], ["GET", `${org}/inbox`], ["GET", `${org}/pages/pg_1/doc`],
    ["GET", `${org}/billing/summary`], ["GET", "/v1/shared-with-me"], ["GET", "/v1/agent-connect/x"],
  ] as const;
  expect(documented.length).toBeGreaterThan(40);
  const { calls, send } = world();
  for (const [method, path] of [...documented, ...others]) {
    // The document needs no token. /v1/auth/… is passed to identity-worker, which knows only
    // sessions and API keys: tests/identity-worker/src/scim.test.ts asks it for real.
    if (path === "/v1/openapi.json" || path.startsWith("/v1/auth/")) continue;
    __resetRateLimitMemoryForTest();
    const { status } = await send(method, path, method === "GET" ? {} : { body: "{}", headers: { "content-type": "application/json" } });
    expect([method, path, status]).toEqual([method, path, 401]);
  }
  expect(calls).toEqual([]);
});

it("does not say whether another workspace is there", async () => {
  const { calls, send } = world();
  for (const path of [`/scim/v2/${OTHER}/Users`, `/scim/v2/nope/Users`, `/scim/v2/${ORG}/Bulk`, "/scim/v2", "/scim/v1/Users"]) {
    const response = await send("GET", path);
    expect([path, response.status, ((await response.json()) as { schemas: string[] }).schemas]).toEqual([path, 404, ["urn:ietf:params:scim:api:messages:2.0:Error"]]);
  }
  expect(calls.every((c) => c.path === "/v1/internal/scim/resolve")).toBe(true);
});

it("an unknown token is 401, and an outage 503, not the other way round", async () => {
  const { send, state } = world();
  state.resolve = () => new Response("{}", { status: 404 });
  expect((await send("GET", USERS)).status).toBe(401);
  state.resolve = () => new Response("{}", { status: 503 });
  expect((await send("GET", USERS)).status).toBe(503);
  state.resolve = () => {
    throw new Error("down");
  };
  expect((await send("GET", USERS)).status).toBe(503);
});

it("counts made-up tokens by address, and a real one's requests on its own", async () => {
  // The limits refill as time passes, and a slow run would earn a request back.
  const real = Date.now;
  const stopped = real();
  Date.now = () => stopped;
  try {
    const { calls, send } = world();
    const headers = { "cf-connecting-ip": "203.0.113.5" };
    let last = 0;
    for (let i = 0; i < 1201; i++) last = (await send("GET", USERS, { token: `made-up-${i}`, headers })).status;
    expect(last).toBe(429);
    expect(calls).toEqual([]);
    const other = { "cf-connecting-ip": "203.0.113.6" };
    const statuses: number[] = [];
    for (let i = 0; i < 301; i++) statuses.push((await send("GET", USERS, { headers: other })).status);
    expect([statuses[299], statuses[300]]).toEqual([200, 429]);
    const limited = await send("GET", USERS, { headers: other });
    expect([limited.headers.get("content-type"), Number(limited.headers.get("retry-after")) > 0]).toEqual(["application/scim+json", true]);
  } finally {
    Date.now = real;
  }
});

it("is not there in Solo, and has no preflight", async () => {
  const solo = world({ SOLO_MODE: "true" });
  expect((await solo.send("GET", USERS)).status).toBe(404);
  expect((await solo.send("GET", `/v1/organizations/${ORG}/scim/tokens`)).status).toBe(404);
  expect(solo.calls).toEqual([]);
  expect((await world().send("OPTIONS", USERS, { token: null })).status).toBe(401);
});
