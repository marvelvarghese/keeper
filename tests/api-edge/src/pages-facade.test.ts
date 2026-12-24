// The pages facade (KP-4): every pages-worker route answers through the edge
// with its method, path, query string, actor headers and body intact; a
// document save has its own rate-limit family and stays out of the
// idempotency store; nothing else under /v1/organizations/{org} moves.

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import {
  handlePagesRoute,
  isPageDocSave,
  isPagesRoute,
  pagesRouteFamily,
  ROUTES,
} from "@api-edge/pages-facade";
import { isAuditRoute } from "@api-edge/audit-facade";
import { isBillingRoute } from "@api-edge/billing-facade";
import { isConfigRoute } from "@api-edge/config-facade";
import { isIntegrationsRoute } from "@api-edge/integrations-facade";
import { isMeteringRoute } from "@api-edge/metering-facade";
import { isNotificationsRoute } from "@api-edge/notifications-facade";
import { isOrgRoute } from "@api-edge/org-facade";
import { isProjectRoute } from "@api-edge/project-facade";
import { isWebhooksRoute } from "@api-edge/webhooks-facade";
import { isSoloSuppressed } from "@api-edge/solo-mode";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const __dirname = dirname(fileURLToPath(import.meta.url));

const ORG = "org_0123456789abcdef0123456789abcdef";
const PAGE = "pg_abcdef0123456789abcdef0123456789";
const BASE = `/v1/organizations/${ORG}`;
const BEARER = "Bearer sps_ses_abc.secret";
// Longer than the 255 characters an Idempotency-Key may have.
const TOO_LONG_KEY = "k".repeat(300);

// String-aware (as in meetings-facade.test.ts): a `//` inside a value, such as
// an https:// origin, is not a comment. The line-regex version this replaced
// cut such a value and kept the whole suite from running.
function stripJsoncComments(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  return out;
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function okEnvelope(data: unknown = {}, status = 200): Response {
  return Response.json({ data, meta: { requestId: "req_inner", cursor: null } }, { status });
}

function createFakeFetcher(
  responseFactory: () => Response = () => okEnvelope(),
): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init: init ?? {} });
      return Promise.resolve(responseFactory());
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function createThrowingFetcher(): Fetcher {
  return {
    fetch(): Promise<Response> {
      return Promise.reject(new Error("network error"));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

/** identity-worker's `/v1/auth/resolve`: a signed-in user, or a refusal. */
function createIdentityFetcher(userId: string | null = "usr_abc123"): { fetcher: Fetcher; calls: FetchCall[] } {
  return createFakeFetcher(() =>
    userId
      ? Response.json({
          data: {
            actor: { actorType: "user", actorId: userId, email: "user@test.com" },
            user: { id: userId, email: "user@test.com", displayName: "Test" },
          },
          meta: { requestId: "req_inner", cursor: null },
        })
      : Response.json({ error: { code: "unauthenticated", message: "no", details: {} } }, { status: 401 }),
  );
}

interface FakeKv {
  binding: KVNamespace;
  store: Map<string, string>;
}

function createFakeKv(): FakeKv {
  const store = new Map<string, string>();
  const binding = {
    get(key: string): Promise<string | null> {
      return Promise.resolve(store.get(key) ?? null);
    },
    put(key: string, value: string): Promise<void> {
      store.set(key, value);
      return Promise.resolve();
    },
    delete(key: string): Promise<void> {
      store.delete(key);
      return Promise.resolve();
    },
  } as unknown as KVNamespace;
  return { binding, store };
}

function makeRequest(
  method: string,
  pathAndQuery: string,
  opts: { body?: string; headers?: Record<string, string>; bearer?: string | null } = {},
): Request {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.bearer !== null) headers.authorization = opts.bearer ?? BEARER;
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = opts.body;
  }
  return new Request(`https://api.example.com${pathAndQuery}`, init);
}

function pathnameOf(pathAndQuery: string): string {
  return pathAndQuery.split("?")[0]!;
}

async function readForwardedBody(init: RequestInit): Promise<string> {
  return new Response(init.body as BodyInit).text();
}

function kvKeys(kv: FakeKv, prefix: string): string[] {
  return Array.from(kv.store.keys()).filter((key) => key.startsWith(prefix));
}

beforeEach(() => {
  __resetRateLimitMemoryForTest();
});

// ── Which paths are pages paths ──────────────────────────────

describe("isPagesRoute", () => {
  it.each([
    `${BASE}/pages`,
    `${BASE}/pages/${PAGE}`,
    `${BASE}/pages/${PAGE}/restore`,
    `${BASE}/pages/${PAGE}/doc`,
    `${BASE}/pages/${PAGE}/blocks`,
    `${BASE}/trash`,
    `${BASE}/favorites`,
    `${BASE}/favorites/${PAGE}`,
    `${BASE}/recents`,
    `${BASE}/teamspaces`,
    `${BASE}/teamspaces/prj_1`,
    `${BASE}/teamspaces/prj_1/join`,
    `${BASE}/synced-blocks`,
    `${BASE}/synced-blocks/syn_0123`,
    `${BASE}/synced-blocks/syn_0123/doc`,
  ])("matches %s", (path) => {
    expect(isPagesRoute(path)).toBe(true);
  });

  it.each([
    `${BASE}/pages/`,
    `${BASE}/pages/${PAGE}/`,
    `${BASE}/pages/${PAGE}/versions/x/y`,
    `${BASE}/pages/${PAGE}/doc/history`,
    `${BASE}/pages/${PAGE}/blocks/blk_1`,
    `${BASE}/pages/${PAGE}/restore/now`,
    `${BASE}/trash/${PAGE}`,
    `${BASE}/favorites/${PAGE}/pin`,
    `${BASE}/recents/${PAGE}`,
    `${BASE}/teamspaces/prj_1/members`,
    `${BASE}/readable-pages`,
    `/v1/internal/pages/teamspaces/recheck`,
    `${BASE}/synced-blocks/syn_0123/doc/x`,
    `${BASE}/synced-blocks/`,
    `${BASE}/pagesx`,
    `/v1/pages`,
    `/v1/organizations/pages`,
    `/v2/organizations/${ORG}/pages`,
  ])("does not match the unknown path %s", (path) => {
    expect(isPagesRoute(path)).toBe(false);
  });

  it("leaves every other organization prefix to its own facade", () => {
    const others: Array<[string, (path: string) => boolean]> = [
      [`/v1/organizations`, isOrgRoute],
      [`${BASE}`, isOrgRoute],
      [`${BASE}/members`, isOrgRoute],
      [`${BASE}/invitations`, isOrgRoute],
      [`${BASE}/api-keys`, isOrgRoute],
      [`${BASE}/projects`, isProjectRoute],
      [`${BASE}/projects/prj_1/environments`, isProjectRoute],
      [`${BASE}/audit`, isAuditRoute],
      [`${BASE}/config/settings`, isConfigRoute],
      [`${BASE}/webhooks/endpoints`, isWebhooksRoute],
      [`${BASE}/usage`, isMeteringRoute],
      [`${BASE}/billing/summary`, isBillingRoute],
      [`${BASE}/integrations`, isIntegrationsRoute],
    ];
    for (const [path, owner] of others) {
      expect(owner(path)).toBe(true);
      expect(isPagesRoute(path)).toBe(false);
    }
  });

  it("is claimed by no other facade, and is never Solo-suppressed", () => {
    const paths = [
      `${BASE}/pages`,
      `${BASE}/pages/${PAGE}`,
      `${BASE}/pages/${PAGE}/restore`,
      `${BASE}/pages/${PAGE}/doc`,
      `${BASE}/pages/${PAGE}/blocks`,
      `${BASE}/trash`,
      `${BASE}/favorites`,
      `${BASE}/favorites/${PAGE}`,
      `${BASE}/recents`,
    ];
    const others = [
      isOrgRoute,
      isProjectRoute,
      isAuditRoute,
      isConfigRoute,
      isWebhooksRoute,
      isMeteringRoute,
      isBillingRoute,
      isIntegrationsRoute,
      isNotificationsRoute,
    ];
    for (const path of paths) {
      for (const other of others) expect(other(path)).toBe(false);
      for (const method of ["GET", "POST", "PATCH", "PUT", "DELETE"]) {
        expect(isSoloSuppressed(path, method)).toBe(false);
      }
    }
  });
});

// ── Forwarding ───────────────────────────────────────────────

interface RouteCase {
  name: string;
  method: string;
  path: string;
  body?: string;
}

const ROUTE_CASES: RouteCase[] = [
  { name: "create a page", method: "POST", path: `${BASE}/pages`, body: JSON.stringify({ title: "Notes", parentId: null }) },
  { name: "list top-level pages", method: "GET", path: `${BASE}/pages?parent=root&limit=25` },
  { name: "list a page's children, from a cursor", method: "GET", path: `${BASE}/pages?parent=${PAGE}&limit=10&cursor=eyJ2IjoxfQ%3D%3D` },
  { name: "get a page", method: "GET", path: `${BASE}/pages/${PAGE}` },
  { name: "update a page", method: "PATCH", path: `${BASE}/pages/${PAGE}`, body: JSON.stringify({ title: "Renamed" }) },
  { name: "trash a page", method: "DELETE", path: `${BASE}/pages/${PAGE}` },
  { name: "restore a page", method: "POST", path: `${BASE}/pages/${PAGE}/restore` },
  { name: "delete a page for good", method: "DELETE", path: `${BASE}/pages/${PAGE}?permanent=1` },
  { name: "read a document", method: "GET", path: `${BASE}/pages/${PAGE}/doc` },
  { name: "save a document", method: "POST", path: `${BASE}/pages/${PAGE}/doc`, body: JSON.stringify({ update: "AAA=", stateVector: "AA==" }) },
  { name: "read the content as Markdown (KU-1)", method: "GET", path: `${BASE}/pages/${PAGE}/content?format=markdown&blockIds=1` },
  { name: "append Markdown (KU-1)", method: "POST", path: `${BASE}/pages/${PAGE}/content`, body: JSON.stringify({ markdown: "# Hi" }) },
  { name: "read the blocks", method: "GET", path: `${BASE}/pages/${PAGE}/blocks` },
  { name: "list the trash", method: "GET", path: `${BASE}/trash?limit=20` },
  { name: "list favorites", method: "GET", path: `${BASE}/favorites` },
  { name: "add a favorite", method: "PUT", path: `${BASE}/favorites/${PAGE}` },
  { name: "remove a favorite", method: "DELETE", path: `${BASE}/favorites/${PAGE}` },
  { name: "list recents", method: "GET", path: `${BASE}/recents?limit=5` },
  { name: "list teamspaces (KT-2)", method: "GET", path: `${BASE}/teamspaces?all=1` },
  { name: "create a teamspace", method: "POST", path: `${BASE}/teamspaces`, body: JSON.stringify({ name: "Design" }) },
  { name: "change a teamspace", method: "PATCH", path: `${BASE}/teamspaces/prj_1`, body: JSON.stringify({ access: "closed" }) },
  { name: "archive a teamspace", method: "POST", path: `${BASE}/teamspaces/prj_1/archive` },
  { name: "bring a teamspace back", method: "POST", path: `${BASE}/teamspaces/prj_1/unarchive` },
  { name: "join a teamspace", method: "POST", path: `${BASE}/teamspaces/prj_1/join` },
  { name: "list agent connections", method: "GET", path: `${BASE}/agent-connections` },
  { name: "create agent connection", method: "POST", path: `${BASE}/agent-connections`, body: JSON.stringify({ name: "Claude", access: "read" }) },
  { name: "revoke agent connection", method: "DELETE", path: `${BASE}/agent-connections/agc_0123456789abcdef0123456789abcdef` },
];

describe("handlePagesRoute forwarding", () => {
  it.each(ROUTE_CASES)("$name: $method $path", async ({ method, path, body }) => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher("usr_abc123");
    const { fetcher: pages, calls } = createFakeFetcher(() => okEnvelope({ forwarded: true }, 200));

    const response = await handlePagesRoute(
      makeRequest(method, path, {
        ...(body !== undefined ? { body } : {}),
        headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" },
      }),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      pathnameOf(path),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { forwarded: true },
      meta: { requestId: "req_inner", cursor: null },
    });

    // The caller was resolved once, with its own bearer token.
    expect(identityCalls).toHaveLength(1);
    expect(identityCalls[0]!.url).toBe("https://identity.internal/v1/auth/resolve");

    // One downstream call: same method, same path, same query string.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://pages.internal${path}`);
    expect(calls[0]!.init.method).toBe(method);

    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("x-request-id")).toBe("req_edge_1");
    expect(forwarded.get("x-actor-subject-id")).toBe("usr_abc123");
    expect(forwarded.get("x-actor-subject-type")).toBe("user");
    expect(forwarded.get("x-actor-email")).toBe("user@test.com");
    expect(forwarded.get("traceparent")).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
    expect(forwarded.get("authorization")).toBeNull();
    expect(JSON.stringify(calls[0])).not.toContain("sps_ses_abc");

    if (body !== undefined) {
      expect(forwarded.get("content-type")).toBe("application/json");
      expect(await readForwardedBody(calls[0]!.init)).toBe(body);
    } else {
      expect(forwarded.get("content-type")).toBeNull();
      expect(calls[0]!.init.body ?? null).toBeNull();
    }
  });

  it("never forwards a client's x-internal-caller (KG-4: pages-worker attributes writes by it)", async () => {
    const path = `${BASE}/pages`;
    const { fetcher: identity } = createIdentityFetcher("usr_abc123");
    const { fetcher: pages, calls } = createFakeFetcher(() => okEnvelope({ page: { id: PAGE } }, 201));
    await handlePagesRoute(
      makeRequest("POST", path, {
        body: JSON.stringify({ title: "Notes" }),
        headers: { "x-internal-caller": "meetings-worker", "x-actor-subject-id": "usr_forged" },
      }),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      path,
    );
    expect(calls).toHaveLength(1);
    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("x-internal-caller")).toBeNull();
    expect(forwarded.get("x-actor-subject-id")).toBe("usr_abc123");
  });

  it("KS-9: forwards the body of the public-link PUT (indexable)", async () => {
    const path = `${BASE}/pages/${PAGE}/public-link`;
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const body = JSON.stringify({ indexable: true });
    await handlePagesRoute(makeRequest("PUT", path, { body }), { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" }, "req_edge_1", path);
    expect(await new Response(calls[0]!.init.body as BodyInit).text()).toBe(body);
  });

  it("KS-7 review: forwards the body of a PUT that carries one (a grant)", async () => {
    const path = `${BASE}/pages/${PAGE}/grants`;
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const body = JSON.stringify({ principal: { email: "g@example.com" }, role: "view" });
    await handlePagesRoute(makeRequest("PUT", path, { body }), { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" }, "req_edge_1", path);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.body).toBeDefined();
    expect(await new Response(calls[0]!.init.body as BodyInit).text()).toBe(body);
  });

  it("KX-6: forwards the body of every PUT that pages-worker reads one of", async () => {
    // Every PUT the edge serves is in one of these; a new one has to be put in the right one.
    const withBody = ["/note-posts", `/pages/${PAGE}/relations/prop_1`, `/pages/${PAGE}/grants`, `/pages/${PAGE}/public-link`, "/knowledge/people"];
    const without = [`/favorites/${PAGE}`, `/pages/${PAGE}/restriction`, `/pages/${PAGE}/template`, "/databases/db_1/views/view_1/form-link"];
    const puts = ROUTES.filter((r) => r.methods.has("PUT"));
    for (const { pattern } of puts) expect([String(pattern), [...withBody, ...without].filter((path) => pattern.test(BASE + path)).length]).toEqual([String(pattern), 1]);
    expect(puts).toHaveLength(withBody.length + without.length);
    const body = JSON.stringify({ any: "thing" });
    for (const path of [...withBody, ...without]) {
      const { fetcher: identity } = createIdentityFetcher();
      const { fetcher: pages, calls } = createFakeFetcher();
      await handlePagesRoute(makeRequest("PUT", BASE + path, { body }), { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" }, "req_edge_1", BASE + path);
      const got = calls[0]!.init.body;
      expect([path, got ? await new Response(got as BodyInit).text() : null]).toEqual([path, withBody.includes(path) ? body : null]);
    }
  });

  it("sends no body on PUT or DELETE even when the caller supplies one", async () => {
    for (const [method, path] of [
      ["PUT", `${BASE}/favorites/${PAGE}`],
      ["DELETE", `${BASE}/favorites/${PAGE}`],
      ["DELETE", `${BASE}/pages/${PAGE}?permanent=1`],
      ["PUT", `${BASE}/pages/${PAGE}/restriction`],
      ["DELETE", `${BASE}/pages/${PAGE}/grants/grt_0123456789abcdef0123456789abcdef`],
    ] as const) {
      const { fetcher: identity } = createIdentityFetcher();
      const { fetcher: pages, calls } = createFakeFetcher();
      await handlePagesRoute(
        makeRequest(method, path, { body: JSON.stringify({ stray: true }) }),
        { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
        "req_edge_1",
        pathnameOf(path),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]!.init.body).toBeUndefined();
    }
  });

  it("forwards a service principal's type unchanged", async () => {
    const identity = createFakeFetcher(() =>
      Response.json({
        data: { actor: { actorType: "service_principal", actorId: "sp_key_1", orgId: ORG } },
        meta: { requestId: "req_inner", cursor: null },
      }),
    );
    const { fetcher: pages, calls } = createFakeFetcher();
    await handlePagesRoute(
      makeRequest("GET", `${BASE}/pages`),
      { IDENTITY_WORKER: identity.fetcher, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/pages`,
    );
    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("x-actor-subject-id")).toBe("sp_key_1");
    expect(forwarded.get("x-actor-subject-type")).toBe("service_principal");
  });

  it("passes pages-worker's status and error envelope straight through", async () => {
    for (const [status, code] of [
      [201, null],
      [404, "not_found"],
      [409, "conflict"],
      [409, "page_in_trash"],
      [413, "doc_too_large"],
      [422, "validation_failed"],
    ] as const) {
      const { fetcher: identity } = createIdentityFetcher();
      const { fetcher: pages } = createFakeFetcher(() =>
        code
          ? Response.json({ error: { code, message: "m", details: {}, requestId: "req_inner" } }, { status })
          : okEnvelope({ page: { id: PAGE } }, status),
      );
      const response = await handlePagesRoute(
        makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }) }),
        { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
        "req_edge_1",
        `${BASE}/pages/${PAGE}/doc`,
      );
      expect(response.status).toBe(status);
      const json = (await response.json()) as { error?: { code: string } };
      expect(json.error?.code ?? null).toBe(code);
    }
  });

  it("appends the edge's phases to the downstream Server-Timing header", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages } = createFakeFetcher(
      () => new Response(JSON.stringify({ data: {} }), { headers: { "Server-Timing": "db;dur=4.2" } }),
    );
    const response = await handlePagesRoute(
      makeRequest("GET", `${BASE}/pages/${PAGE}`),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/pages/${PAGE}`,
    );
    const timing = response.headers.get("Server-Timing") ?? "";
    expect(timing).toContain("db;dur=4.2");
    expect(timing).toContain("edge_auth");
    expect(timing).toContain("edge_downstream");
  });

  it("hands on a 1.7 MB document save without reading or capping it", async () => {
    // pages-worker accepts a JSON body of about 1.66 MB (a 1 MB update in
    // base64 plus a state vector); the edge must not stand in its way.
    const update = "A".repeat(1_700_000);
    const body = JSON.stringify({ update });
    expect(body.length).toBeGreaterThan(1_700_000);

    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher(() => okEnvelope({ seq: 2, update: "AAA=" }));
    const request = makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body });

    const response = await handlePagesRoute(
      request,
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/pages/${PAGE}/doc`,
    );

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    // The very stream that arrived, not a copy: the edge never buffered it.
    expect(calls[0]!.init.body).toBe(request.body);
    expect(request.bodyUsed).toBe(false);
    expect((await readForwardedBody(calls[0]!.init)).length).toBe(body.length);
  });
});

// ── Authentication and failures ──────────────────────────────

describe("handlePagesRoute authentication", () => {
  it.each(ROUTE_CASES)("401 without a bearer token, before anything is forwarded: $method $path", async ({ method, path, body }) => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();

    const response = await handlePagesRoute(
      makeRequest(method, path, { ...(body !== undefined ? { body } : {}), bearer: null }),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      pathnameOf(path),
    );

    expect(response.status).toBe(401);
    const json = (await response.json()) as { error: { code: string; requestId: string } };
    expect(json.error.code).toBe("unauthenticated");
    expect(json.error.requestId).toBe("req_edge_1");
    expect(identityCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("401 when identity-worker rejects the token", async () => {
    const { fetcher: identity } = createIdentityFetcher(null);
    const { fetcher: pages, calls } = createFakeFetcher();
    const response = await handlePagesRoute(
      makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }) }),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/pages/${PAGE}/doc`,
    );
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("503 when a binding is missing or pages-worker cannot be reached", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages } = createFakeFetcher();
    const request = () => makeRequest("GET", `${BASE}/pages`);

    const noIdentity = await handlePagesRoute(request(), { PAGES_WORKER: pages, ENVIRONMENT: "test" }, "req_1", `${BASE}/pages`);
    expect(noIdentity.status).toBe(503);

    const noPages = await handlePagesRoute(request(), { IDENTITY_WORKER: identity, ENVIRONMENT: "test" }, "req_1", `${BASE}/pages`);
    expect(noPages.status).toBe(503);
    expect(((await noPages.json()) as { error: { message: string } }).error.message).toBe("Pages service unavailable");

    const unreachable = await handlePagesRoute(
      request(),
      { IDENTITY_WORKER: identity, PAGES_WORKER: createThrowingFetcher(), ENVIRONMENT: "test" },
      "req_1",
      `${BASE}/pages`,
    );
    expect(unreachable.status).toBe(503);
    expect(((await unreachable.json()) as { error: { code: string } }).error.code).toBe("internal_error");
  });
});

describe("handlePagesRoute method restrictions", () => {
  it.each([
    ["PUT", `${BASE}/pages`],
    ["DELETE", `${BASE}/pages`],
    ["POST", `${BASE}/pages/${PAGE}`],
    ["PUT", `${BASE}/pages/${PAGE}`],
    ["GET", `${BASE}/pages/${PAGE}/restore`],
    ["PATCH", `${BASE}/pages/${PAGE}/doc`],
    ["DELETE", `${BASE}/pages/${PAGE}/doc`],
    ["POST", `${BASE}/pages/${PAGE}/blocks`],
    ["POST", `${BASE}/trash`],
    ["DELETE", `${BASE}/trash`],
    ["POST", `${BASE}/favorites`],
    ["GET", `${BASE}/favorites/${PAGE}`],
    ["POST", `${BASE}/favorites/${PAGE}`],
    ["POST", `${BASE}/recents`],
  ])("405 for %s %s, without touching identity or pages", async (method, path) => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const response = await handlePagesRoute(
      makeRequest(method, path),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      path,
    );
    expect(response.status).toBe(405);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("unsupported");
    expect(identityCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

// ── Rate limiting ────────────────────────────────────────────

describe("pages rate-limit families", () => {
  it("a document save is its own family; every other pages request is `pages`", () => {
    expect(isPageDocSave(`${BASE}/pages/${PAGE}/doc`, "POST")).toBe(true);
    expect(pagesRouteFamily(`${BASE}/pages/${PAGE}/doc`, "POST")).toBe("pages_doc");

    expect(isPageDocSave(`${BASE}/pages/${PAGE}/doc`, "GET")).toBe(false);
    // KB-4: a synced block's document is saved as often as a page's.
    expect(pagesRouteFamily(`${BASE}/synced-blocks/syn_0123/doc`, "POST")).toBe("pages_doc");
    expect(pagesRouteFamily(`${BASE}/synced-blocks/syn_0123/doc`, "GET")).toBe("pages");
    expect(pagesRouteFamily(`${BASE}/synced-blocks`, "POST")).toBe("pages");
    for (const { method, path } of ROUTE_CASES) {
      const pathname = pathnameOf(path);
      if (method === "POST" && pathname.endsWith("/doc")) continue;
      expect(pagesRouteFamily(pathname, method)).toBe("pages");
    }
  });

  it("document saves get 240 a minute per token and 3000 per organization", () => {
    expect(__rateLimitConfigForTest.pages_doc).toEqual({
      identity: { limit: 240, windowSec: 60 },
      org: { limit: 3000, windowSec: 60 },
    });
    // The other pages routes are mostly reads (the tree, Home, opening a
    // page), which share the family's buckets: five times the ordinary caps.
    expect(__rateLimitConfigForTest.pages).toEqual({
      identity: { limit: 300, windowSec: 60 },
      org: { limit: 3000, windowSec: 60 },
    });
  });

  it("counts a document save in the pages_doc buckets and reports their limits", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages } = createFakeFetcher();

    const response = await handlePagesRoute(
      makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }) }),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/pages/${PAGE}/doc`,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-RateLimit-Limit-identity")).toBe("240");
    expect(response.headers.get("X-RateLimit-Limit-org")).toBe("3000");
    expect(response.headers.get("X-RateLimit-Remaining-identity")).toBe("239");
    expect(kv.store.has(`rl:v1:org:pages_doc:${ORG}`)).toBe(true);
    expect(kvKeys(kv, "rl:v1:identity:pages_doc:bearer:")).toHaveLength(1);
    expect(kvKeys(kv, "rl:v1:org:pages:")).toHaveLength(0);
    expect(kvKeys(kv, "rl:v1:identity:pages:")).toHaveLength(0);
  });

  it("counts every other pages write in the pages buckets", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages } = createFakeFetcher();
    const env: Env = { IDENTITY_WORKER: identity, PAGES_WORKER: pages, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };

    const writes: RouteCase[] = ROUTE_CASES.filter(
      ({ method, path }) => method !== "GET" && !(method === "POST" && pathnameOf(path).endsWith("/doc")),
    );
    expect(writes.length).toBeGreaterThanOrEqual(6);
    for (const { method, path, body } of writes) {
      const response = await handlePagesRoute(
        makeRequest(method, path, body !== undefined ? { body } : {}),
        env,
        "req_edge_1",
        pathnameOf(path),
      );
      expect(response.headers.get("X-RateLimit-Limit-identity")).toBe("300");
      expect(response.headers.get("X-RateLimit-Limit-org")).toBe("3000");
    }
    expect(kv.store.has(`rl:v1:org:pages:${ORG}`)).toBe(true);
    expect(kvKeys(kv, "rl:v1:identity:pages:bearer:")).toHaveLength(1);
    expect(kvKeys(kv, "rl:v1:org:pages_doc:")).toHaveLength(0);
  });

  it("reading a document is a `pages` read, not a document save", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages } = createFakeFetcher();
    const response = await handlePagesRoute(
      makeRequest("GET", `${BASE}/pages/${PAGE}/doc`),
      { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/pages/${PAGE}/doc`,
    );
    expect(response.headers.get("X-RateLimit-Limit-identity")).toBe("300");
  });

  it("is not stopped by the pages write cap: 200 saves pass while page updates stop at 300", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const env: Env = { IDENTITY_WORKER: identity, PAGES_WORKER: pages, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };

    // One instant, so no bucket refills while the loops run.
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      // Exhaust the `pages` write bucket with renames.
      let renamed = 0;
      let lastRename: Response | null = null;
      for (let i = 0; i < 301; i++) {
        lastRename = await handlePagesRoute(
          makeRequest("PATCH", `${BASE}/pages/${PAGE}`, { body: JSON.stringify({ title: `t${i}` }) }),
          env,
          "req_edge_1",
          `${BASE}/pages/${PAGE}`,
        );
        if (lastRename.status === 200) renamed++;
      }
      expect(renamed).toBe(300);
      expect(lastRename!.status).toBe(429);
      expect(lastRename!.headers.get("Retry-After")).not.toBeNull();
      expect(((await lastRename!.json()) as { error: { code: string } }).error.code).toBe("rate_limited");

      // The same token, the same organization: document saves are unaffected.
      const before = calls.length;
      for (let i = 0; i < 200; i++) {
        const saved = await handlePagesRoute(
          makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }) }),
          env,
          "req_edge_1",
          `${BASE}/pages/${PAGE}/doc`,
        );
        expect(saved.status).toBe(200);
      }
      expect(calls.length - before).toBe(200);
    } finally {
      Date.now = realNow;
    }
  });

  it("does stop document saves at 240 a minute per token", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const env: Env = { IDENTITY_WORKER: identity, PAGES_WORKER: pages, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };

    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      let last: Response | null = null;
      for (let i = 0; i < 241; i++) {
        last = await handlePagesRoute(
          makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }) }),
          env,
          "req_edge_1",
          `${BASE}/pages/${PAGE}/doc`,
        );
      }
      expect(calls).toHaveLength(240);
      expect(last!.status).toBe(429);
      const json = (await last!.json()) as { error: { code: string; details: { scope: string } } };
      expect(json.error.code).toBe("rate_limited");
      expect(json.error.details.scope).toBe("identity");
    } finally {
      Date.now = realNow;
    }
  });
});

// ── Idempotency ──────────────────────────────────────────────

describe("pages idempotency", () => {
  it("a document save neither needs nor uses an Idempotency-Key", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    let seq = 1;
    const { fetcher: pages, calls } = createFakeFetcher(() => okEnvelope({ seq: ++seq, update: "AAA=" }));
    const env: Env = { IDENTITY_WORKER: identity, PAGES_WORKER: pages, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const save = (headers: Record<string, string>) =>
      handlePagesRoute(
        makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }), headers }),
        env,
        "req_edge_1",
        `${BASE}/pages/${PAGE}/doc`,
      );

    // No key at all: straight through.
    expect((await save({})).status).toBe(200);

    // The same key twice: both reach pages-worker, nothing is replayed.
    const first = await save({ "idempotency-key": "save-0001-abcdefgh" });
    const second = await save({ "idempotency-key": "save-0001-abcdefgh" });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers.get("x-saas-replay-source")).toBeNull();
    expect(((await first.json()) as { data: { seq: number } }).data.seq).toBe(3);
    expect(((await second.json()) as { data: { seq: number } }).data.seq).toBe(4);

    // A key the replay store would refuse as malformed is simply ignored.
    expect((await save({ "idempotency-key": TOO_LONG_KEY })).status).toBe(200);

    expect(calls).toHaveLength(4);
    // The header is not handed on, and nothing was written to the replay store.
    for (const call of calls) {
      expect(new Headers(call.init.headers as HeadersInit).get("idempotency-key")).toBeNull();
    }
    expect(kvKeys(kv, "idem:")).toHaveLength(0);
  });

  it("other pages writes keep the baseline replay: one execution per key", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher(() => okEnvelope({ page: { id: PAGE } }, 201));
    const env: Env = { IDENTITY_WORKER: identity, PAGES_WORKER: pages, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const create = () =>
      handlePagesRoute(
        makeRequest("POST", `${BASE}/pages`, {
          body: JSON.stringify({ title: "Once" }),
          headers: { "idempotency-key": "create-0001-abcdefgh" },
        }),
        env,
        "req_edge_1",
        `${BASE}/pages`,
      );

    const first = await create();
    const second = await create();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("x-saas-replay-source")).toBe("edge-idempotency");
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]!.init.headers as HeadersInit).get("idempotency-key")).toBe("create-0001-abcdefgh");
    expect(kvKeys(kv, "idem:")).toHaveLength(1);

    // And a malformed key is still refused there.
    const malformed = await handlePagesRoute(
      makeRequest("POST", `${BASE}/pages`, { body: "{}", headers: { "idempotency-key": TOO_LONG_KEY } }),
      env,
      "req_edge_1",
      `${BASE}/pages`,
    );
    expect(malformed.status).toBe(400);
  });
});

// ── Through the Worker entry ─────────────────────────────────

describe("the edge entry dispatches pages routes", () => {
  const ORIGIN = "http://localhost:3000";

  function env(pages: Fetcher, identity: Fetcher, extra: Partial<Env> = {}): Env {
    return { IDENTITY_WORKER: identity, PAGES_WORKER: pages, ENVIRONMENT: "test", ...extra };
  }

  it("forwards a pages request and decorates the answer with CORS headers", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher(() => okEnvelope({ pages: [] }));
    const response = await worker.fetch(
      makeRequest("GET", `${BASE}/pages?parent=root`, { headers: { origin: ORIGIN, "x-request-id": "req_from_caller" } }),
      env(pages, identity),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://pages.internal${BASE}/pages?parent=root`);
    expect(new Headers(calls[0]!.init.headers as HeadersInit).get("x-request-id")).toBe("req_from_caller");
  });

  it("answers the editor's preflight for PATCH, PUT and DELETE", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const response = await worker.fetch(
      new Request(`https://api.example.com${BASE}/favorites/${PAGE}`, {
        method: "OPTIONS",
        headers: { origin: ORIGIN, "access-control-request-method": "PUT" },
      }),
      env(pages, identity),
    );
    expect(response.status).toBe(204);
    const allowed = response.headers.get("access-control-allow-methods") ?? "";
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) expect(allowed).toContain(method);
    expect(calls).toHaveLength(0);
  });

  it.each([
    `${BASE}/pages/${PAGE}/versions/x/y`,
    `${BASE}/pages/${PAGE}/doc/history`,
    `${BASE}/trash/${PAGE}`,
    `${BASE}/favorites/${PAGE}/pin`,
    `${BASE}/recents/${PAGE}`,
  ])("404s the unknown path %s at the edge", async (path) => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const response = await worker.fetch(makeRequest("GET", path), env(pages, identity));
    expect(response.status).toBe(404);
    const json = (await response.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("not_found");
    expect(json.error.message).toBe(`Route not found: ${path}`);
    expect(identityCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("serves pages in the Solo profile too", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const response = await worker.fetch(
      makeRequest("POST", `${BASE}/pages/${PAGE}/doc`, { body: JSON.stringify({ update: "AAA=" }) }),
      env(pages, identity, { SOLO_MODE: "true" }),
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("does not send other organization routes to pages-worker", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const { fetcher: membership, calls: membershipCalls } = createFakeFetcher();
    const { fetcher: projects, calls: projectsCalls } = createFakeFetcher();
    const all = env(pages, identity, { MEMBERSHIP_WORKER: membership, PROJECTS_WORKER: projects });

    await worker.fetch(makeRequest("GET", `${BASE}`), all);
    await worker.fetch(makeRequest("GET", `${BASE}/members`), all);
    await worker.fetch(makeRequest("GET", `${BASE}/projects`), all);

    expect(calls).toHaveLength(0);
    expect(membershipCalls).toHaveLength(2);
    expect(projectsCalls).toHaveLength(1);
  });

  it("rejects kpa_ agent tokens with 401 on /v1/organizations routes without calling identity-worker", async () => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: pages, calls: pageCalls } = createFakeFetcher();
    const token = "kpa_0123456789abcdef0123456789abcdef.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";

    for (const path of [`${BASE}/pages`, `${BASE}/agent-connections`]) {
      const res = await worker.fetch(
        makeRequest("GET", path, { bearer: `Bearer ${token}` }),
        env(pages, identity),
      );
      expect(res.status).toBe(401);
    }

    expect(identityCalls).toHaveLength(0);
    expect(pageCalls).toHaveLength(0);
  });

  it("does not expose /v1/internal/pages/agent-connections/resolve at api-edge", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: pages, calls } = createFakeFetcher();
    const res = await worker.fetch(
      makeRequest("POST", "/v1/internal/pages/agent-connections/resolve", {
        body: JSON.stringify({ token: "kpa_test" }),
      }),
      env(pages, identity),
    );
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("never caches or replays POST /agent-connections in IDEMPOTENCY_KV (plaintext token protection)", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    let seq = 0;
    const { fetcher: pages, calls } = createFakeFetcher(() => {
      seq += 1;
      return okEnvelope({ connection: { id: `agc_${seq}` }, token: `kpa_secret_${seq}` }, 201);
    });
    const testEnv = env(pages, identity, { IDEMPOTENCY_KV: kv.binding });

    const req1 = makeRequest("POST", `${BASE}/agent-connections`, {
      body: JSON.stringify({ name: "Claude", access: "write" }),
      headers: { "idempotency-key": "idem-agent-1" },
    });
    const res1 = await worker.fetch(req1, testEnv);
    expect(res1.status).toBe(201);
    expect(kvKeys(kv, "idem:")).toHaveLength(0);

    // A second call with the same Idempotency-Key (even unauthenticated) must NOT replay the cached token.
    const unauthReq = makeRequest("POST", `${BASE}/agent-connections`, {
      body: JSON.stringify({ name: "Claude", access: "write" }),
      headers: { "idempotency-key": "idem-agent-1" },
      bearer: null,
    });
    const res2 = await worker.fetch(unauthReq, testEnv);
    expect(res2.status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(kvKeys(kv, "idem:")).toHaveLength(0);
  });
});

// ── The binding ──────────────────────────────────────────────

describe("PAGES_WORKER binding", () => {
  // The rendered config (gitignored): run `pnpm --filter @saas/api-edge
  // wire:fixture` first, as the other facade suites require.
  const config = JSON.parse(
    stripJsoncComments(readFileSync(resolve(__dirname, "../../../apps/api-edge/wrangler.jsonc"), "utf-8")),
  ) as { env: Record<string, { services?: Array<{ binding: string; service: string }> }> };

  it.each(["stage", "prod"])("%s binds PAGES_WORKER to that environment's pages-worker", (name) => {
    const bindings = (config.env[name]?.services ?? []).filter((s) => s.binding === "PAGES_WORKER");
    expect(bindings).toEqual([{ binding: "PAGES_WORKER", service: `keeper-pages-worker-${name}` }]);
  });

  it("dev, which never deploys, binds no services at all", () => {
    expect(config.env.dev?.services).toBeUndefined();
  });
});

// KC-4: a page's history goes to pages-worker unchanged.
describe("history routes (KC-4)", () => {
  const base = "/v1/organizations/org_0123456789abcdef0123456789abcdef/pages/pg_abcdef0123456789abcdef0123456789";
  it("are pages routes", () => {
    expect(isPagesRoute(`${base}/versions`)).toBe(true);
    expect(isPagesRoute(`${base}/versions/ver_0123456789abcdef0123456789abcdef`)).toBe(true);
    expect(isPagesRoute(`${base}/versions/ver_0123456789abcdef0123456789abcdef/restore`)).toBe(true);
    expect(isPagesRoute(`${base}/versions/ver_x/restore/x`)).toBe(false);
  });
});

// KC-6: comments go to pages-worker unchanged.
describe("comment routes (KC-6)", () => {
  const base = "/v1/organizations/org_0123456789abcdef0123456789abcdef/pages/pg_abcdef0123456789abcdef0123456789";
  it("are pages routes", () => {
    expect(isPagesRoute(`${base}/comments`)).toBe(true);
    expect(isPagesRoute(`${base}/comments/cmt_0123456789abcdef0123456789abcdef`)).toBe(true);
    expect(isPagesRoute(`${base}/comments/cmt_x/y`)).toBe(false);
  });
});

// KC-9: the inbox goes to pages-worker unchanged.
describe("inbox routes (KC-9)", () => {
  const org = "/v1/organizations/org_0123456789abcdef0123456789abcdef";
  it("are pages routes", () => {
    expect(isPagesRoute(`${org}/inbox`)).toBe(true);
    expect(isPagesRoute(`${org}/inbox/read-all`)).toBe(true);
    expect(isPagesRoute(`${org}/inbox/inb_0123456789abcdef0123456789abcdef`)).toBe(true);
    expect(isPagesRoute(`${org}/inbox/x/y`)).toBe(false);
  });
});

// KD-4: databases go to pages-worker unchanged; anything else under them is unknown.
describe("database routes (KD-4)", () => {
  const org = "/v1/organizations/org_0123456789abcdef0123456789abcdef";
  const db = `${org}/databases/pg_abcdef0123456789abcdef0123456789`;
  it("are pages routes", () => {
    for (const path of [db, `${db}/properties`, `${db}/views`, `${db}/properties/prop_1`, `${db}/views/view_1`, `${db}/rows`, `${db}/query`, `${db}/aggregate`, `${org}/pages/pg_1/values`, `${org}/my-tasks`]) {
      expect(isPagesRoute(path)).toBe(true);
    }
  });
  it("anchored: other paths under them are not", () => {
    for (const path of [`${org}/databases`, `${db}/rows/x`, `${db}/query/x`, `${db}/aggregate/x`, `${db}/other`, `${db}/properties/x/y`, `${org}/my-tasks/x`]) {
      expect(isPagesRoute(path)).toBe(false);
    }
  });
});

// KA-2: a row's relation links answer through the edge; nothing else under them.
describe("relation routes (KA-2)", () => {
  const org = "/v1/organizations/org_0123456789abcdef0123456789abcdef";
  const rel = `${org}/pages/pg_abcdef0123456789abcdef0123456789/relations/prop_0123456789abcdef0123456789abcdef`;
  it("are pages routes", () => {
    expect(isPagesRoute(rel)).toBe(true);
  });
  it("anchored: other paths under them are not", () => {
    for (const path of [`${org}/pages/pg_1/relations`, `${rel}/x`, `${org}/pages/pg_1/relations/`]) {
      expect(isPagesRoute(path)).toBe(false);
    }
  });
});

// KA-3: the formula check answers through the edge, and only it.
describe("formula check route (KA-3)", () => {
  const org = "/v1/organizations/org_0123456789abcdef0123456789abcdef";
  it("is a pages route, anchored", () => {
    expect(isPagesRoute(`${org}/formulas/check`)).toBe(true);
    for (const path of [`${org}/formulas`, `${org}/formulas/check/x`, `${org}/formulas/other`]) expect(isPagesRoute(path)).toBe(false);
  });
});

// KS-2: search and backlinks answer through the edge; nothing else under them.
describe("search and backlinks routes (KS-2)", () => {
  const org = "/v1/organizations/org_0123456789abcdef0123456789abcdef";
  it("are pages routes", () => {
    expect(isPagesRoute(`${org}/search`)).toBe(true);
    expect(isPagesRoute(`${org}/pages/pg_1/backlinks`)).toBe(true);
  });
  it("anchored: other paths under them are not", () => {
    for (const path of [`${org}/search/x`, `${org}/pages/pg_1/backlinks/x`, `${org}/searches`]) {
      expect(isPagesRoute(path)).toBe(false);
    }
  });
});

// KS-7: sharing routes through the edge, anchored.
describe("sharing routes (KS-7)", () => {
  const org = "/v1/organizations/org_0123456789abcdef0123456789abcdef";
  it("are pages routes", () => {
    for (const path of [
      `${org}/pages/pg_1/access`,
      `${org}/pages/pg_1/grants`,
      `${org}/pages/pg_1/grants/grt_1`,
      `${org}/pages/pg_1/restriction`,
      `${org}/pages/pg_1/access/reclaim`,
      `${org}/shared`,
      `${org}/guests`,
      `${org}/guests/a%40b.co`,
      `${org}/restricted-pages`,
      "/v1/shared-with-me",
    ]) {
      expect(isPagesRoute(path)).toBe(true);
    }
  });
  it("anchored: other paths under them are not", () => {
    for (const path of [`${org}/pages/pg_1/grants/grt_1/x`, `${org}/guests/a/b`, "/v1/shared-with-me/x", `${org}/shared/x`]) {
      expect(isPagesRoute(path)).toBe(false);
    }
  });
});
