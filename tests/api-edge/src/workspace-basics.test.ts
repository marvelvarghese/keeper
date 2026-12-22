/**
 * KP-6 — the edge's part of the workspace basics: PATCH an organization,
 * members by name (composed from identity-worker), the invitation preview
 * route and its rate limit, and the app origin an invitation email links to.
 */
import worker from "@api-edge/index";
import { handleOrgRoute, isOrgRoute, INVITATION_PREVIEW_PATH } from "@api-edge/org-facade";
import { resolveAppOrigin } from "@api-edge/app-origin";
import { withMemberNames } from "@api-edge/member-names";
import { __rateLimitConfigForTest } from "@api-edge/rate-limit";
import { isSoloSuppressed } from "@api-edge/solo-mode";
import type { Env } from "@api-edge/env";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}

async function record(input: string | Request | URL, init?: RequestInit): Promise<Call> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  let body: string | null = null;
  if (typeof init?.body === "string") body = init.body;
  else if (init?.body) body = await new Response(init.body as BodyInit).text();
  return { url, method: init?.method ?? "GET", headers: new Headers(init?.headers as HeadersInit), body };
}

const USERS: Record<string, { email: string; displayName: string | null }> = {
  usr_ada: { email: "ada@example.com", displayName: "Ada Lovelace" },
  usr_bo: { email: "bo@example.com", displayName: null },
};

/** identity-worker: resolves any bearer to `usr_ada`, and answers the internal lookup. */
function identity(opts: { lookup?: "ok" | "fail" | "throw" | "garbage" } = {}) {
  const calls: Call[] = [];
  const fetcher = {
    async fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const call = await record(input, init);
      calls.push(call);
      if (call.url.includes("/v1/auth/resolve")) {
        return Response.json({
          data: {
            actor: { actorType: "user", actorId: "usr_ada", email: "ada@example.com" },
            session: { id: "ses_abc", expiresAt: "2027-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" },
            user: { id: "usr_ada", email: "ada@example.com", displayName: "Ada Lovelace" },
          },
          meta: { requestId: "req_inner", cursor: null },
        });
      }
      if (call.url.endsWith("/v1/internal/identity/users/lookup")) {
        if (opts.lookup === "throw") throw new Error("identity down");
        if (opts.lookup === "fail") return Response.json({ error: { code: "internal_error" } }, { status: 500 });
        if (opts.lookup === "garbage") return new Response("<html>", { status: 200 });
        const ids = (JSON.parse(call.body ?? "{}") as { userIds: string[] }).userIds;
        return Response.json({
          data: { users: ids.filter((id) => USERS[id]).map((id) => ({ id, ...USERS[id]! })) },
          meta: { requestId: "req_inner", cursor: null },
        });
      }
      return Response.json({ error: { code: "not_found" } }, { status: 404 });
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls, lookups: () => calls.filter((c) => c.url.includes("/users/lookup")) };
}

function membership(respond: (call: Call) => Response = () => Response.json({ data: {}, meta: { requestId: "r", cursor: null } })) {
  const calls: Call[] = [];
  const fetcher = {
    async fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const call = await record(input, init);
      calls.push(call);
      return respond(call);
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

const AUTH = { authorization: "Bearer sps_ses_abc.secret" };
const ORG = "org_" + "ab".repeat(16);

function member(id: string, subjectId: string, subjectType = "user") {
  return { id, subjectType, subjectId, status: "active", joinedAt: "2026-01-01T00:00:00.000Z", roles: [{ role: "viewer", scopeKind: "organization" }] };
}

function membersPage(members: unknown[], cursor: string | null = null): Response {
  return new Response(JSON.stringify({ data: { members }, meta: { requestId: "req_m", cursor } }), {
    status: 200,
    headers: { "content-type": "application/json", "server-timing": "db;dur=3" },
  });
}

type MembersJson = {
  data: { members: Array<{ id: string; subjectId: string; displayName: string | null; email: string | null; roles: unknown[] }> };
  meta: { requestId: string; cursor: string | null };
};

// ── PATCH /v1/organizations/{org} ───────────────────────────────────────────

describe("PATCH /v1/organizations/{org} through the edge", () => {
  it("forwards the rename, with the actor and the body, to membership-worker", async () => {
    const id = identity();
    const m = membership();
    const res = await handleOrgRoute(
      new Request(`https://api.example.com/v1/organizations/${ORG}`, {
        method: "PATCH",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ name: "Acme & Sons" }),
      }),
      { IDENTITY_WORKER: id.fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_test",
      `/v1/organizations/${ORG}`,
    );
    expect(res.status).toBe(200);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.method).toBe("PATCH");
    expect(m.calls[0]!.url).toBe(`https://membership.internal/v1/organizations/${ORG}`);
    expect(m.calls[0]!.headers.get("x-actor-subject-id")).toBe("usr_ada");
    expect(m.calls[0]!.headers.get("authorization")).toBeNull();
    expect(JSON.parse(m.calls[0]!.body!)).toEqual({ name: "Acme & Sons" });
  });

  it("needs a session", async () => {
    const m = membership();
    const res = await handleOrgRoute(
      new Request(`https://api.example.com/v1/organizations/${ORG}`, { method: "PATCH", body: "{}" }),
      { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_test",
      `/v1/organizations/${ORG}`,
    );
    expect(res.status).toBe(401);
    expect(m.calls).toHaveLength(0);
  });

  it.each(["PUT", "DELETE", "POST"])("still refuses %s on an organization", async (method) => {
    const m = membership();
    const res = await handleOrgRoute(
      new Request(`https://api.example.com/v1/organizations/${ORG}`, { method, headers: AUTH }),
      { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_test",
      `/v1/organizations/${ORG}`,
    );
    expect(res.status).toBe(405);
    expect(m.calls).toHaveLength(0);
  });
});

// ── Members by name ─────────────────────────────────────────────────────────

describe("GET …/members is answered with names", () => {
  async function list(m: ReturnType<typeof membership>, id = identity(), search = "") {
    const res = await handleOrgRoute(
      new Request(`https://api.example.com/v1/organizations/${ORG}/members${search}`, { headers: AUTH }),
      { IDENTITY_WORKER: id.fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_test",
      `/v1/organizations/${ORG}/members`,
    );
    return { res, id };
  }

  it("adds each member's display name and email from identity-worker", async () => {
    const m = membership(() => membersPage([member("mem_1", "usr_ada"), member("mem_2", "usr_bo")], "next-page"));
    const { res, id } = await list(m);
    expect(res.status).toBe(200);
    const json = (await res.json()) as MembersJson;
    expect(json.data.members).toEqual([
      { ...member("mem_1", "usr_ada"), displayName: "Ada Lovelace", email: "ada@example.com" },
      { ...member("mem_2", "usr_bo"), displayName: null, email: "bo@example.com" },
    ]);
    // The envelope is membership's own: the cursor and request id survive.
    expect(json.meta).toEqual({ requestId: "req_m", cursor: "next-page" });
    expect(res.headers.get("content-type")).toContain("application/json");

    const lookups = id.lookups();
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.method).toBe("POST");
    expect(lookups[0]!.url).toBe("https://identity.internal/v1/internal/identity/users/lookup");
    expect(lookups[0]!.headers.get("x-internal-caller")).toBe("api-edge");
    expect(lookups[0]!.headers.get("authorization")).toBeNull();
    expect(JSON.parse(lookups[0]!.body!)).toEqual({ userIds: ["usr_ada", "usr_bo"] });
  });

  it("passes limit and cursor through to membership-worker", async () => {
    const m = membership(() => membersPage([]));
    await list(m, identity(), "?limit=100&cursor=abc");
    expect(m.calls[0]!.url).toBe(`https://membership.internal/v1/organizations/${ORG}/members?limit=100&cursor=abc`);
  });

  it("gives a service principal, and a user identity does not know, null names", async () => {
    const m = membership(() => membersPage([member("mem_1", "sp_robot", "service_principal"), member("mem_2", "usr_gone")]));
    const { res, id } = await list(m);
    const json = (await res.json()) as MembersJson;
    expect(json.data.members.map((x) => [x.displayName, x.email])).toEqual([
      [null, null],
      [null, null],
    ]);
    // Only users are asked about.
    expect(JSON.parse(id.lookups()[0]!.body!)).toEqual({ userIds: ["usr_gone"] });
  });

  it("asks identity nothing for an empty page", async () => {
    const { res, id } = await list(membership(() => membersPage([])));
    expect(((await res.json()) as MembersJson).data.members).toEqual([]);
    expect(id.lookups()).toHaveLength(0);
  });

  it.each(["fail", "throw", "garbage"] as const)("still returns the list, unnamed, when the lookup would %s", async (lookup) => {
    const m = membership(() => membersPage([member("mem_1", "usr_ada")]));
    const { res } = await list(m, identity({ lookup }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as MembersJson;
    expect(json.data.members).toEqual([{ ...member("mem_1", "usr_ada"), displayName: null, email: null }]);
  });

  it("names nobody when membership-worker refuses the caller: the lookup is never made", async () => {
    const refusal = { error: { code: "not_found", message: "Organization not found", details: {}, requestId: "req_m" } };
    const m = membership(() => Response.json(refusal, { status: 404 }));
    const { res, id } = await list(m);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(refusal);
    expect(id.lookups()).toHaveLength(0);
  });

  it("does not look names up for a member change, only for the list", async () => {
    const id = identity();
    const m = membership(() => Response.json({ data: { member: member("mem_1", "usr_bo") }, meta: { requestId: "r", cursor: null } }));
    await handleOrgRoute(
      new Request(`https://api.example.com/v1/organizations/${ORG}/members/mem_1`, {
        method: "PATCH",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ role: "admin" }),
      }),
      { IDENTITY_WORKER: id.fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_test",
      `/v1/organizations/${ORG}/members/mem_1`,
    );
    expect(id.lookups()).toHaveLength(0);
  });

  it("asks in pages of 100 when membership returns more users than one lookup takes", async () => {
    const calls: string[][] = [];
    const fetcher = {
      async fetch(_url: string, init: RequestInit) {
        const ids = (JSON.parse(String(init.body)) as { userIds: string[] }).userIds;
        calls.push(ids);
        return Response.json({ data: { users: ids.map((id) => ({ id, email: `${id}@x.co`, displayName: id })) } });
      },
    } as unknown as Fetcher;
    const many = Array.from({ length: 130 }, (_, i) => member(`mem_${i}`, `usr_${i}`));
    const res = await withMemberNames(membersPage(many), fetcher, "req_test");
    const json = (await res.json()) as MembersJson;
    expect(calls.map((c) => c.length)).toEqual([100, 30]);
    expect(json.data.members[129]!.email).toBe("usr_129@x.co");
  });

  it("leaves a 200 that is not a members envelope alone", async () => {
    const res = await withMemberNames(new Response("not json", { status: 200 }), identity().fetcher, "req_test");
    expect(await res.text()).toBe("not json");
  });
});

// ── Internal routes stay internal ───────────────────────────────────────────

describe("the edge routes nothing under /v1/internal", () => {
  it.each(["GET", "POST"])("answers %s on identity's users lookup with 404 and calls no worker", async (method) => {
    const id = identity();
    const m = membership();
    const env = { IDENTITY_WORKER: id.fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" } as Env;
    const res = await worker.fetch(
      new Request("https://api.example.com/v1/internal/identity/users/lookup", {
        method,
        headers: { ...AUTH, "x-internal-caller": "api-edge", "content-type": "application/json" },
        ...(method === "POST" ? { body: JSON.stringify({ userIds: ["usr_ada"] }) } : {}),
      }),
      env,
    );
    expect(res.status).toBe(404);
    expect(id.calls).toHaveLength(0);
    expect(m.calls).toHaveLength(0);
  });

  it("is not an org route", () => {
    expect(isOrgRoute("/v1/internal/identity/users/lookup")).toBe(false);
    expect(isOrgRoute("/v1/internal/membership/authorization-context")).toBe(false);
  });
});

// ── The invitation preview ──────────────────────────────────────────────────

describe("POST /v1/invitations/preview through the edge", () => {
  const TOKEN = "ab".repeat(32);
  const path = INVITATION_PREVIEW_PATH;

  function post(headers: Record<string, string> = AUTH): Request {
    return new Request(`https://api.example.com${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN }),
    });
  }

  it("is an org route at /v1/invitations/preview", () => {
    expect(path).toBe("/v1/invitations/preview");
    expect(isOrgRoute(path)).toBe(true);
    expect(isOrgRoute("/v1/invitations")).toBe(false);
    expect(isOrgRoute("/v1/invitations/preview/x")).toBe(false);
  });

  it("forwards the token in the body and who is asking, to membership-worker", async () => {
    const id = identity();
    const m = membership();
    const res = await handleOrgRoute(post(), { IDENTITY_WORKER: id.fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" }, "req_test", path);
    expect(res.status).toBe(200);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.url).toBe("https://membership.internal/v1/invitations/preview");
    expect(m.calls[0]!.url).not.toContain(TOKEN);
    expect(JSON.parse(m.calls[0]!.body!)).toEqual({ token: TOKEN });
    expect(m.calls[0]!.headers.get("x-actor-subject-id")).toBe("usr_ada");
    expect(m.calls[0]!.headers.get("x-actor-email")).toBe("ada@example.com");
  });

  it("needs a session: nobody signed out can ask", async () => {
    const m = membership();
    const res = await handleOrgRoute(post({}), { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" }, "req_test", path);
    expect(res.status).toBe(401);
    expect(m.calls).toHaveLength(0);
  });

  it("is POST only", async () => {
    const m = membership();
    const res = await handleOrgRoute(
      new Request(`https://api.example.com${path}`, { headers: AUTH }),
      { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_test",
      path,
    );
    expect(res.status).toBe(405);
    expect(m.calls).toHaveLength(0);
  });

  it("returns membership-worker's 404 as it is, whatever the reason", async () => {
    const refusal = { error: { code: "not_found", message: "Invitation not found", details: {}, requestId: "req_m" } };
    const m = membership(() => Response.json(refusal, { status: 404 }));
    const res = await handleOrgRoute(post(), { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" }, "req_test", path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(refusal);
  });

  it("has its own rate-limit family, as tight as sign-in", () => {
    expect(__rateLimitConfigForTest.invitation.identity).toEqual({ limit: 10, windowSec: 60 });
    expect(__rateLimitConfigForTest.invitation.identity).toEqual(__rateLimitConfigForTest.auth.identity);
    // The existing families are untouched.
    expect(__rateLimitConfigForTest.org.identity).toEqual({ limit: 60, windowSec: 60 });
  });

  it("is hidden with the rest of invitations under the Solo profile", () => {
    expect(isSoloSuppressed(path, "POST")).toBe(true);
  });
});

// ── Where an invitation email links to ──────────────────────────────────────

describe("resolveAppOrigin", () => {
  const STAGE_APP = "https://keeper-web-console-next-stage.cookpool.workers.dev";
  const PROD_APP = "https://keeper-web-console-next-prod.cookpool.workers.dev";
  const DEV_APP = "https://keeper-web-console-next-dev.cookpool.workers.dev";

  function from(origin: string | null): Request {
    return new Request("https://api.example.com/x", { headers: origin ? { origin } : {} });
  }
  function env(environment: string, domain = ""): Env {
    return { ENVIRONMENT: environment, CONSOLE_CUSTOM_DOMAIN: domain } as Env;
  }

  it("is the app's own origin when the request came from the app", () => {
    expect(resolveAppOrigin(from(STAGE_APP), env("stage"))).toBe(STAGE_APP);
    expect(resolveAppOrigin(from(PROD_APP), env("prod"))).toBe(PROD_APP);
  });

  it("is the custom domain when the invitation was sent from it", () => {
    expect(resolveAppOrigin(from("https://keeper.example.org"), env("prod", "keeper.example.org"))).toBe("https://keeper.example.org");
  });

  it("links back to an extra origin (memorize.work) when the invitation was sent from it", () => {
    const prod = { ...env("prod"), CONSOLE_EXTRA_ORIGINS: "https://memorize.work" } as Env;
    expect(resolveAppOrigin(from("https://memorize.work"), prod)).toBe("https://memorize.work");
    // With no (or a foreign) Origin, an API key or agent invite links to the first extra origin.
    expect(resolveAppOrigin(from("https://evil.example"), prod)).toBe("https://memorize.work");
    expect(resolveAppOrigin(from(null), prod)).toBe("https://memorize.work");
  });

  it("falls back to the environment's console origin with no Origin (an API key, a script)", () => {
    expect(resolveAppOrigin(from(null), env("stage"))).toBe(STAGE_APP);
    expect(resolveAppOrigin(from(null), env("prod"))).toBe(PROD_APP);
  });

  it("prefers the console's custom domain, when one is set, with no Origin", () => {
    expect(resolveAppOrigin(from(null), env("prod", "keeper.app"))).toBe("https://keeper.app");
    expect(resolveAppOrigin(from(null), env("stage", "stage.keeper.app"))).toBe("https://stage.keeper.app");
    // An origin CORS refuses is treated like none.
    expect(resolveAppOrigin(from("https://evil.example.com"), env("prod", "keeper.app"))).toBe("https://keeper.app");
  });

  it("treats the template's reserved placeholder domain as no custom domain", () => {
    expect(resolveAppOrigin(from(null), env("prod", "prod.keeper.example.com"))).toBe(PROD_APP);
    expect(resolveAppOrigin(from(null), env("stage", "stage.keeper.example.com"))).toBe(STAGE_APP);
    expect(resolveAppOrigin(from(null), env("prod", "keeper.test"))).toBe(PROD_APP);
    expect(resolveAppOrigin(from(null), env("prod", "  "))).toBe(PROD_APP);
  });

  it("ignores an origin the CORS allow-list does not accept", () => {
    expect(resolveAppOrigin(from("https://evil.example.com"), env("prod"))).toBe(PROD_APP);
    // One environment's app is not another's.
    expect(resolveAppOrigin(from(STAGE_APP), env("prod"))).toBe(PROD_APP);
    expect(resolveAppOrigin(from(`${PROD_APP}.evil.example.com`), env("prod"))).toBe(PROD_APP);
  });

  it.each(["http://localhost:3001", "https://localhost:3001", "http://127.0.0.1:3001"])(
    "never mails a link to %s from a deployed dev, stage or prod",
    (origin) => {
      expect(resolveAppOrigin(from(origin), env("dev"))).toBe(DEV_APP);
      expect(resolveAppOrigin(from(origin), env("stage"))).toBe(STAGE_APP);
      expect(resolveAppOrigin(from(origin), env("prod"))).toBe(PROD_APP);
      expect(resolveAppOrigin(from(origin), env("prod", "keeper.app"))).toBe("https://keeper.app");
    },
  );

  it("links to a local app from a local API, and knows no origin without one", () => {
    expect(resolveAppOrigin(from("http://localhost:3001"), env("local"))).toBe("http://localhost:3001");
    expect(resolveAppOrigin(from(null), env("local"))).toBeNull();
    expect(resolveAppOrigin(from(null), env("test"))).toBeNull();
  });
});

describe("the app origin on POST …/invitations", () => {
  const STAGE_APP = "https://keeper-web-console-next-stage.cookpool.workers.dev";

  async function send(method: string, pathname: string, headers: Record<string, string>) {
    const m = membership();
    await handleOrgRoute(
      new Request(`https://api.example.com${pathname}`, {
        method,
        headers: { ...AUTH, "content-type": "application/json", ...headers },
        ...(method === "GET" ? {} : { body: JSON.stringify({ email: "bo@example.com", role: "viewer" }) }),
      }),
      { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "stage" },
      "req_test",
      pathname,
    );
    return m.calls[0]!.headers.get("x-app-origin");
  }

  it("tells membership-worker where the app that sent it is", async () => {
    expect(await send("POST", `/v1/organizations/${ORG}/invitations`, { origin: STAGE_APP })).toBe(STAGE_APP);
  });

  it("does not let a client choose it", async () => {
    expect(
      await send("POST", `/v1/organizations/${ORG}/invitations`, { "x-app-origin": "https://evil.example.com" }),
    ).toBe(STAGE_APP);
    expect(
      await send("POST", `/v1/organizations/${ORG}/invitations`, { origin: "https://evil.example.com", "x-app-origin": "https://evil.example.com" }),
    ).toBe(STAGE_APP);
  });

  it("sets it on no other route, and passes no client value along", async () => {
    const spoof = { origin: STAGE_APP, "x-app-origin": "https://evil.example.com" };
    expect(await send("GET", `/v1/organizations/${ORG}/invitations`, spoof)).toBeNull();
    expect(await send("POST", `/v1/organizations/${ORG}/invitations/accept`, spoof)).toBeNull();
    expect(await send("PATCH", `/v1/organizations/${ORG}`, spoof)).toBeNull();
    expect(await send("POST", "/v1/invitations/preview", spoof)).toBeNull();
  });
});

describe("a teamspace's people (keeper-teams KT-1)", () => {
  const PRJ = `prj_${"c".repeat(32)}`;
  const USR = `usr_${"a".repeat(32)}`;
  const BASE = `/v1/organizations/${ORG}/projects/${PRJ}/members`;
  const send = (m: ReturnType<typeof membership>, method: string, path: string, body?: unknown) =>
    handleOrgRoute(
      new Request(`https://api.example.com${path}`, { method, headers: { ...AUTH, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
      { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
      "req_1",
      path,
    );

  it("goes to membership-worker, and only on whole ids", () => {
    expect(isOrgRoute(BASE)).toBe(true);
    expect(isOrgRoute(`${BASE}/${USR}`)).toBe(true);
    expect(isOrgRoute(`${BASE}/${USR}/x`)).toBe(false);
    expect(isOrgRoute(`/v1/organizations/${ORG}/projects/nope/members`)).toBe(false);
    expect(isOrgRoute(`/v1/internal/membership/project-members`)).toBe(false);
  });

  it("lists them with names", async () => {
    const m = membership(() => membersPage([{ subjectType: "user", subjectId: "usr_ada", role: "project_admin", via: "direct", joinedAt: "x" }]));
    const res = await send(m, "GET", BASE);
    expect(((await res.json()) as MembersJson).data.members[0]).toMatchObject({ role: "project_admin", displayName: "Ada Lovelace", email: "ada@example.com" });
  });

  it("forwards PUT with its body and DELETE without one", async () => {
    const m = membership();
    await send(m, "PUT", `${BASE}/${USR}`, { role: "project_viewer" });
    await send(m, "DELETE", `${BASE}/${USR}`);
    expect(m.calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["PUT", `https://membership.internal${BASE}/${USR}`, `{"role":"project_viewer"}`],
      ["DELETE", `https://membership.internal${BASE}/${USR}`, null],
    ]);
    expect((await send(m, "POST", BASE, {})).status).toBe(405);
    expect((await send(m, "PATCH", `${BASE}/${USR}`, {})).status).toBe(405);
  });
});

describe("groups (keeper-teams KT-4)", () => {
  const GRP = `grp_${"d".repeat(32)}`;
  const USR = `usr_${"a".repeat(32)}`;
  const BASE = `/v1/organizations/${ORG}/groups`;
  const IN_TEAMSPACE = `/v1/organizations/${ORG}/projects/prj_${"c".repeat(32)}/groups/${GRP}`;
  const send = async (m: ReturnType<typeof membership>, method: string, path: string, body?: unknown) =>
    (
      await handleOrgRoute(
        new Request(`https://api.example.com${path}`, { method, headers: { ...AUTH, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
        { IDENTITY_WORKER: identity().fetcher, MEMBERSHIP_WORKER: m.fetcher, ENVIRONMENT: "test" },
        "req_1",
        path,
      )
    ).status;

  it("go to membership-worker by their own methods, and only on whole ids", async () => {
    const m = membership();
    const routes: Array<[string, string[]]> = [
      [BASE, ["GET", "POST"]],
      [`${BASE}/${GRP}`, ["GET", "PATCH", "DELETE"]],
      [`${BASE}/${GRP}/members/${USR}`, ["PUT", "DELETE"]],
      [IN_TEAMSPACE, ["PUT", "DELETE"]],
    ];
    for (const [path, methods] of routes) {
      expect(isOrgRoute(path)).toBe(true);
      for (const method of ["GET", "POST", "PATCH", "PUT", "DELETE"]) {
        const status = await send(m, method, path, method === "GET" || method === "DELETE" ? undefined : { a: 1 });
        expect([path, method, status === 405]).toEqual([path, method, !methods.includes(method)]);
      }
    }
    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual(routes.flatMap(([path, methods]) => ["GET", "POST", "PATCH", "PUT", "DELETE"].filter((x) => methods.includes(x)).map((x) => `${x} https://membership.internal${path}`)));
    expect(m.calls.find((c) => c.method === "PATCH")!.body).toBe(`{"a":1}`);
    for (const path of [`${BASE}/nope`, `${BASE}/${GRP}/members/nope`, `${BASE}/${GRP}/x`, "/v1/internal/membership/groups/lookup"]) expect(isOrgRoute(path)).toBe(false);
  });
});
