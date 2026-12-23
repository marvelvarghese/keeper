// keeper-teams KT-6: single sign-on through the edge: which Worker answers,
// with whose name, and what the browser gets back.

import type { Env } from "@api-edge/env";
import worker from "@api-edge/index";

const ORG = `org_${"a".repeat(32)}`;
const SSO = `sso_${"b".repeat(32)}`;
const DOM = `dom_${"c".repeat(32)}`;
const USER = `usr_${"d".repeat(32)}`;

interface Call {
  worker: string;
  method: string;
  path: string;
  headers: Headers;
  body: string;
  redirect: unknown;
}

function world(answer: () => Response = () => Response.json({ data: {} })) {
  const calls: Call[] = [];
  const binding = (name: string) => ({
    async fetch(input: string, init: RequestInit & { redirect?: string } = {}) {
      const url = new URL(input);
      if (url.pathname === "/v1/auth/resolve")
        return Response.json({ data: { actor: { actorType: "user", actorId: USER, email: "a@b.co" }, session: { id: "ses_1" }, user: { id: USER } } });
      calls.push({ worker: name, method: init.method ?? "GET", path: url.pathname + url.search, headers: new Headers(init.headers), body: init.body ? await new Response(init.body).text() : "", redirect: init.redirect });
      return answer();
    },
  });
  const env = { ENVIRONMENT: "test", IDENTITY_WORKER: binding("identity"), MEMBERSHIP_WORKER: binding("membership") } as unknown as Env;
  const send = (method: string, path: string, init: RequestInit = {}) =>
    worker.fetch(new Request(`https://api.keeper.test${path}`, { method, redirect: "manual", ...init }), env);
  return { calls, send };
}

describe("signing in through an identity provider", () => {
  it("is limited by address: a made-up token does not start a new count", async () => {
    const { calls, send } = world();
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) statuses.push((await send("GET", `/v1/auth/sso/saml/${SSO}/metadata`, { headers: { authorization: `Bearer rotate-${i}`, "cf-connecting-ip": "203.0.113.77" } })).status);
    expect([statuses[59], statuses[61]]).toEqual([200, 429]);
    expect(calls.length).toBeLessThan(62);
  });

  it("passes the provider's form post on whole, with this browser's cookie and no more", async () => {
    const { calls, send } = world(() => new Response(null, { status: 303, headers: { location: "https://app.keeper.test/auth/callback#token=t", "set-cookie": "sp_sso=; Max-Age=0" } }));
    const response = await send("POST", `/v1/auth/sso/saml/${SSO}/acs`, {
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: "sp_sso=browser", origin: "https://idp.acme.test", "x-actor-subject-id": USER },
      body: "SAMLResponse=PHg%2B&RelayState=r",
    });
    expect([response.status, response.headers.get("location"), response.headers.get("set-cookie")]).toEqual([303, "https://app.keeper.test/auth/callback#token=t", "sp_sso=; Max-Age=0"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ worker: "identity", method: "POST", path: `/v1/auth/sso/saml/${SSO}/acs`, body: "SAMLResponse=PHg%2B&RelayState=r", redirect: "manual" });
    expect([calls[0]!.headers.get("cookie"), calls[0]!.headers.get("content-type"), calls[0]!.headers.get("x-actor-subject-id")]).toEqual(["sp_sso=browser", "application/x-www-form-urlencoded", null]);
  });

  it("knows each step by its path and method, and nothing near them", async () => {
    const { calls, send } = world();
    const steps = [
      ["POST", "/v1/auth/sso/start"],
      ["GET", `/v1/auth/sso/${SSO}/begin?ticket=t`],
      ["GET", `/v1/auth/sso/oidc/${SSO}/callback?code=c&state=s`],
      ["GET", `/v1/auth/sso/saml/${SSO}/metadata`],
      ["GET", "/v1/auth/joinable-workspaces"],
      ["POST", "/v1/auth/joinable-workspaces"],
    ] as const;
    for (const [method, path] of steps) expect((await send(method, path)).status).toBe(200);
    expect(calls.map((c) => [c.method, c.path])).toEqual(steps.map((s) => [...s]));
    for (const [method, path] of [["GET", "/v1/auth/sso/start"], ["POST", `/v1/auth/sso/${SSO}/begin`], ["GET", `/v1/auth/sso/saml/${SSO}/acs`], ["DELETE", "/v1/auth/joinable-workspaces"]]) expect((await send(method!, path!)).status).toBe(405);
    for (const path of ["/v1/auth/sso", `/v1/auth/sso/${SSO}`, "/v1/auth/sso/sso_1/begin", `/v1/auth/sso/ldap/${SSO}/callback`, `/v1/auth/sso/oidc/${SSO}/callback/x`]) expect((await send("GET", path)).status).toBe(404);
    expect(calls).toHaveLength(steps.length);
  });
});

describe("a workspace's domains and connections", () => {
  const auth = { authorization: "Bearer sps_ses_x.y", "content-type": "application/json" };

  it("are identity-worker's, asked for the signed-in person", async () => {
    const { calls, send } = world();
    const base = `/v1/organizations/${ORG}`;
    const routes = [
      ["GET", "/domains"], ["POST", "/domains"], ["PATCH", `/domains/${DOM}`], ["DELETE", `/domains/${DOM}`], ["POST", `/domains/${DOM}/verify`],
      ["GET", "/sso/connections"], ["POST", "/sso/connections"], ["GET", `/sso/connections/${SSO}`], ["PATCH", `/sso/connections/${SSO}`], ["DELETE", `/sso/connections/${SSO}`],
    ] as const;
    for (const [method, path] of routes)
      expect([path, (await send(method, base + path, { headers: { ...auth, "x-actor-subject-id": "usr_forged" }, ...(method === "POST" || method === "PATCH" ? { body: '{"a":1}' } : {}) })).status]).toEqual([path, 200]);
    expect(calls.map((c) => [c.worker, c.method, c.path])).toEqual(routes.map(([method, path]) => ["identity", method, base + path]));
    expect(calls.every((c) => c.headers.get("x-actor-subject-id") === USER && c.headers.get("x-actor-subject-type") === "user")).toBe(true);
    expect(calls.filter((c) => c.method === "POST" || c.method === "PATCH").every((c) => c.body === '{"a":1}')).toBe(true);
  });

  it("need a session and a method they have", async () => {
    const { calls, send } = world();
    expect((await send("GET", `/v1/organizations/${ORG}/domains`)).status).toBe(401);
    expect((await send("PUT", `/v1/organizations/${ORG}/domains`, { headers: auth })).status).toBe(405);
    expect((await send("GET", `/v1/organizations/${ORG}/domains/${DOM}/verify`, { headers: auth })).status).toBe(405);
    expect((await send("GET", `/v1/organizations/${ORG}/sso`, { headers: auth })).status).toBe(404);
    expect(calls).toEqual([]);
  });
});
