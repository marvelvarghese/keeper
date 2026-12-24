// The meetings facade (KG-2): every meetings-worker route answers through the
// edge with its method, path, query string, actor headers and body intact; the
// routes count in their own `meetings` rate-limit family; a create keeps the
// baseline's Idempotency-Key replay; nothing else under /v1/organizations moves.

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import {
  handleMeetingsRoute,
  isMeetingAudioUpload,
  isMeetingsRoute,
  meetingsRouteFamily,
} from "@api-edge/meetings-facade";
import { handlePreflight } from "@api-edge/cors";
import { isPagesRoute } from "@api-edge/pages-facade";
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
const MEETING = "mtg_abcdef0123456789abcdef0123456789";
const TEMPLATE = "tpl_0123456789abcdef0123456789abcdef";
const FOLLOW_UP = "fup_0123456789abcdef0123456789abcdef";
const BASE = `/v1/organizations/${ORG}`;
const BEARER = "Bearer sps_ses_abc.secret";

// String-aware: a `//` inside a value (an origin such as https://…) is not a
// comment. The other facade suites' line-regex version trips on exactly that.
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

function createFakeFetcher(responseFactory: () => Response = () => okEnvelope()): { fetcher: Fetcher; calls: FetchCall[] } {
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

function kvKeys(kv: FakeKv, prefix: string): string[] {
  return Array.from(kv.store.keys()).filter((key) => key.startsWith(prefix));
}

beforeEach(() => {
  __resetRateLimitMemoryForTest();
});

// ── Which paths are meetings paths ───────────────────────────

describe("isMeetingsRoute", () => {
  it.each([
    `${BASE}/meetings`,
    `${BASE}/meetings/${MEETING}`,
    `${BASE}/meetings/${MEETING}/audio/1`,
    `${BASE}/meetings/${MEETING}/stop`,
    `${BASE}/meetings/${MEETING}/transcript`,
    `${BASE}/meetings/${MEETING}/transcript/device/4`,
    // KV-4
    `${BASE}/meetings/${MEETING}/speakers/them`,
    `${BASE}/meetings/${MEETING}/snapshots`,
    `${BASE}/meetings/${MEETING}/snapshots/snp_1`,
    `${BASE}/meetings/${MEETING}/enhance`,
    `${BASE}/meetings/${MEETING}/enhance-runs`,
    `${BASE}/meeting-templates`,
    `${BASE}/meeting-templates/${TEMPLATE}`,
    `${BASE}/meeting-templates/builtin:general`,
    // KG-25
    `${BASE}/meeting-prefs`,
    `${BASE}/meeting-prefs/events/google%3Aevt_1`,
    // KV-3
    `${BASE}/meeting-vocabulary`,
    `${BASE}/meeting-vocabulary/own`,
    `${BASE}/meeting-vocabulary/workspace`,
    // KV-7
    `${BASE}/meeting-imports`,
    // KG-27
    `${BASE}/meeting-people`,
    `${BASE}/meeting-briefs`,
    `${BASE}/about-me-draft`,
    `${BASE}/meetings/mtg_1/action-items`,
    `${BASE}/todos`,
    // KG-28
    `${BASE}/day`,
    // KG-17
    `${BASE}/meeting-questions`,
    `${BASE}/todos/todo_0123456789abcdef0123456789abcdef`,
    // KX-2
    `${BASE}/follow-ups`,
    `${BASE}/follow-ups/${FOLLOW_UP}`,
    // KX-3
    `${BASE}/follow-ups/${FOLLOW_UP}/send`,
    `${BASE}/follow-ups/${FOLLOW_UP}/settle`,
  ])("matches %s", (path) => {
    expect(isMeetingsRoute(path)).toBe(true);
  });

  it.each([
    `${BASE}/meetings/`,
    `${BASE}/meetings/${MEETING}/`,
    `${BASE}/meetings/${MEETING}/audio`,
    `${BASE}/meetings/${MEETING}/audio/`,
    `${BASE}/meetings/${MEETING}/audio/1/x`,
    `${BASE}/meetings/${MEETING}/speakers`,
    `${BASE}/meetings/${MEETING}/speakers/them/x`,
    `${BASE}/meetings/${MEETING}/snapshots/snp_1/x`,
    `${BASE}/meetings/${MEETING}/transcript/device`,
    `${BASE}/meetings/${MEETING}/transcript/device/`,
    `${BASE}/meetings/${MEETING}/transcript/device/1/x`,
    `${BASE}/meetings/${MEETING}/transcript/live/1`,
    `${BASE}/meetings/${MEETING}/stop/`,
    `${BASE}/meetings/${MEETING}/enhance/`,
    `${BASE}/meetings/${MEETING}/enhance/x`,
    `${BASE}/meetings/${MEETING}/enhance-runs/x`,
    `${BASE}/meetingsx`,
    `${BASE}/meeting-templates/`,
    `${BASE}/meeting-templates/${TEMPLATE}/x`,
    `${BASE}/meeting-prefs/events`,
    `${BASE}/meeting-prefs/other/x`,
    `${BASE}/meeting-imports/x`,
    `${BASE}/meeting-vocabulary/others`,
    `${BASE}/meeting-vocabulary/own/x`,
    `${BASE}/todos/x/y`,
    `${BASE}/day/x`,
    `${BASE}/meeting-questions/x`,
    `${BASE}/follow-ups/${FOLLOW_UP}/send/x`,
    `${BASE}/follow-ups/${FOLLOW_UP}/sent`,
    `${BASE}/meeting-templatesx`,
    `/v1/meeting-templates`,
    `/v1/meetings`,
    `/v1/organizations/meetings`,
    `/v2/organizations/${ORG}/meetings`,
  ])("does not match the unknown path %s", (path) => {
    expect(isMeetingsRoute(path)).toBe(false);
  });

  it("is claimed by no other facade, and is never Solo-suppressed", () => {
    const others = [
      isOrgRoute,
      isProjectRoute,
      isPagesRoute,
      isAuditRoute,
      isConfigRoute,
      isWebhooksRoute,
      isMeteringRoute,
      isBillingRoute,
      isIntegrationsRoute,
      isNotificationsRoute,
    ];
    for (const path of [
      `${BASE}/meetings`,
      `${BASE}/meetings/${MEETING}`,
      `${BASE}/meetings/${MEETING}/audio/0`,
      `${BASE}/meetings/${MEETING}/stop`,
      `${BASE}/meetings/${MEETING}/transcript`,
      `${BASE}/meeting-templates`,
      `${BASE}/meeting-templates/${TEMPLATE}`,
    ]) {
      for (const other of others) expect(other(path)).toBe(false);
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) expect(isSoloSuppressed(path, method)).toBe(false);
    }
  });
});

// ── Forwarding ───────────────────────────────────────────────

const ROUTE_CASES = [
  { name: "create a meeting", method: "POST", path: `${BASE}/meetings`, body: JSON.stringify({ title: "Standup" }) },
  { name: "list meetings", method: "GET", path: `${BASE}/meetings?limit=10&cursor=eyJ2IjoxfQ%3D%3D` },
  { name: "get a meeting", method: "GET", path: `${BASE}/meetings/${MEETING}` },
  { name: "stop a meeting", method: "POST", path: `${BASE}/meetings/${MEETING}/stop` },
  { name: "read a transcript", method: "GET", path: `${BASE}/meetings/${MEETING}/transcript?limit=100` },
  { name: "enhance a meeting", method: "POST", path: `${BASE}/meetings/${MEETING}/enhance`, body: JSON.stringify({ confirm: true }) },
  { name: "list enhance runs", method: "GET", path: `${BASE}/meetings/${MEETING}/enhance-runs` },
  // KG-8.
  {
    name: "enhance with a template",
    method: "POST",
    path: `${BASE}/meetings/${MEETING}/enhance`,
    body: JSON.stringify({ templateId: "builtin:standup" }),
  },
  { name: "set a meeting's template", method: "PATCH", path: `${BASE}/meetings/${MEETING}`, body: JSON.stringify({ templateId: TEMPLATE }) },
  { name: "list templates", method: "GET", path: `${BASE}/meeting-templates` },
  {
    name: "add a template",
    method: "POST",
    path: `${BASE}/meeting-templates`,
    body: JSON.stringify({ name: "Retro", instructions: "## Went well" }),
  },
  { name: "edit a template", method: "PATCH", path: `${BASE}/meeting-templates/${TEMPLATE}`, body: JSON.stringify({ name: "Retro 2" }) },
  { name: "delete a template", method: "DELETE", path: `${BASE}/meeting-templates/${TEMPLATE}` },
  { name: "read a series", method: "GET", path: `${BASE}/meetings/${MEETING}/series` },
  { name: "remember a series", method: "PUT", path: `${BASE}/meetings/${MEETING}/series`, body: "{}" },
  { name: "forget a series", method: "DELETE", path: `${BASE}/meetings/${MEETING}/series` },
  { name: "share a meeting", method: "POST", path: `${BASE}/meetings/${MEETING}/share`, body: JSON.stringify({ transcript: false }) },
  // KX-2.
  { name: "read a follow-up", method: "GET", path: `${BASE}/follow-ups?pageId=pg_1` },
  { name: "write a follow-up", method: "POST", path: `${BASE}/follow-ups`, body: JSON.stringify({ pageId: "pg_1" }) },
  { name: "change a follow-up", method: "PATCH", path: `${BASE}/follow-ups/${FOLLOW_UP}`, body: JSON.stringify({ subject: "Hi" }) },
  { name: "delete a follow-up", method: "DELETE", path: `${BASE}/follow-ups/${FOLLOW_UP}` },
  // KX-3.
  { name: "send a follow-up", method: "POST", path: `${BASE}/follow-ups/${FOLLOW_UP}/send`, body: JSON.stringify({ provider: "google" }) },
  { name: "settle a follow-up", method: "POST", path: `${BASE}/follow-ups/${FOLLOW_UP}/settle`, body: JSON.stringify({ sent: true }) },
] as const;

describe("handleMeetingsRoute forwarding", () => {
  it.each(ROUTE_CASES)("$name: $method $path", async (route) => {
    const { method, path } = route;
    const body = "body" in route ? route.body : undefined;
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher("usr_abc123");
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ forwarded: true }));

    const response = await handleMeetingsRoute(
      makeRequest(method, path, {
        ...(body !== undefined ? { body } : {}),
        headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" },
      }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      pathnameOf(path),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { forwarded: true }, meta: { requestId: "req_inner", cursor: null } });
    expect(identityCalls).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://meetings.internal${path}`);
    expect(calls[0]!.init.method).toBe(method);

    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("x-request-id")).toBe("req_edge_1");
    expect(forwarded.get("x-actor-subject-id")).toBe("usr_abc123");
    expect(forwarded.get("x-actor-subject-type")).toBe("user");
    expect(forwarded.get("x-actor-email")).toBe("user@test.com");
    expect(forwarded.get("traceparent")).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
    expect(forwarded.get("authorization")).toBeNull();
    expect(forwarded.get("x-agent-connection-id")).toBeNull();
    expect(JSON.stringify(calls[0])).not.toContain("sps_ses_abc");

    if (body !== undefined) {
      expect(await new Response(calls[0]!.init.body as BodyInit).text()).toBe(body);
    } else {
      expect(calls[0]!.init.body ?? null).toBeNull();
    }
  });

  it("does not hand on a caller's x-agent-connection-id or actor headers", async () => {
    const { fetcher: identity } = createIdentityFetcher("usr_abc123");
    const { fetcher: meetings, calls } = createFakeFetcher();
    await handleMeetingsRoute(
      makeRequest("GET", `${BASE}/meetings`, {
        headers: {
          "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef",
          "x-actor-subject-id": "usr_forged",
          "x-internal-caller": "meetings-worker",
        },
      }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/meetings`,
    );
    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("x-agent-connection-id")).toBeNull();
    expect(forwarded.get("x-internal-caller")).toBeNull();
    expect(forwarded.get("x-actor-subject-id")).toBe("usr_abc123");
  });

  it("passes meetings-worker's status and error envelope straight through", async () => {
    for (const [status, code] of [
      [201, null],
      [404, "not_found"],
      [409, "page_in_trash"],
      [422, "validation_failed"],
    ] as const) {
      const { fetcher: identity } = createIdentityFetcher();
      const { fetcher: meetings } = createFakeFetcher(() =>
        code
          ? Response.json({ error: { code, message: "m", details: {}, requestId: "req_inner" } }, { status })
          : okEnvelope({ meeting: { id: MEETING } }, status),
      );
      const response = await handleMeetingsRoute(
        makeRequest("POST", `${BASE}/meetings`, { body: "{}" }),
        { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
        "req_edge_1",
        `${BASE}/meetings`,
      );
      expect(response.status).toBe(status);
      const json = (await response.json()) as { error?: { code: string } };
      expect(json.error?.code ?? null).toBe(code);
    }
  });
});

describe("handleMeetingsRoute authentication and failures", () => {
  it.each(ROUTE_CASES)("401 without a bearer token, before anything is forwarded: $method $path", async (route) => {
    const body = "body" in route ? route.body : undefined;
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher();
    const response = await handleMeetingsRoute(
      makeRequest(route.method, route.path, { ...(body !== undefined ? { body } : {}), bearer: null }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      pathnameOf(route.path),
    );
    expect(response.status).toBe(401);
    expect(identityCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("401 when identity-worker rejects the token", async () => {
    const { fetcher: identity } = createIdentityFetcher(null);
    const { fetcher: meetings, calls } = createFakeFetcher();
    const response = await handleMeetingsRoute(
      makeRequest("GET", `${BASE}/meetings`),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/meetings`,
    );
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("503 when a binding is missing or meetings-worker cannot be reached", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings } = createFakeFetcher();
    const request = () => makeRequest("GET", `${BASE}/meetings`);

    const noIdentity = await handleMeetingsRoute(request(), { MEETINGS_WORKER: meetings, ENVIRONMENT: "test" }, "r", `${BASE}/meetings`);
    expect(noIdentity.status).toBe(503);

    const noMeetings = await handleMeetingsRoute(request(), { IDENTITY_WORKER: identity, ENVIRONMENT: "test" }, "r", `${BASE}/meetings`);
    expect(noMeetings.status).toBe(503);
    expect(((await noMeetings.json()) as { error: { message: string } }).error.message).toBe("Meetings service unavailable");

    const unreachable = await handleMeetingsRoute(
      request(),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: createThrowingFetcher(), ENVIRONMENT: "test" },
      "r",
      `${BASE}/meetings`,
    );
    expect(unreachable.status).toBe(503);
  });

  it.each([
    ["PUT", `${BASE}/meetings`],
    ["DELETE", `${BASE}/meetings`],
    ["POST", `${BASE}/meetings/${MEETING}`],
    ["PUT", `${BASE}/meetings/${MEETING}`],
    ["DELETE", `${BASE}/meetings/${MEETING}`],
    ["GET", `${BASE}/meetings/${MEETING}/audio/0`],
    ["POST", `${BASE}/meetings/${MEETING}/audio/0`],
    ["GET", `${BASE}/meetings/${MEETING}/stop`],
    ["POST", `${BASE}/meetings/${MEETING}/transcript`],
  ])("405 for %s %s, without touching identity or meetings", async (method, path) => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher();
    const response = await handleMeetingsRoute(
      makeRequest(method, path),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      path,
    );
    expect(response.status).toBe(405);
    expect(identityCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

// ── Rate limiting ────────────────────────────────────────────

describe("the meetings rate-limit family", () => {
  it("is 120 a minute per token and 1200 per organization", () => {
    expect(__rateLimitConfigForTest.meetings).toEqual({
      identity: { limit: 120, windowSec: 60 },
      org: { limit: 1200, windowSec: 60 },
    });
  });

  it("counts a create in the meetings buckets, not the pages ones", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings } = createFakeFetcher(() => okEnvelope({ meeting: { id: MEETING } }, 201));
    const response = await handleMeetingsRoute(
      makeRequest("POST", `${BASE}/meetings`, { body: "{}" }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/meetings`,
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("X-RateLimit-Limit-identity")).toBe("120");
    expect(response.headers.get("X-RateLimit-Limit-org")).toBe("1200");
    expect(kv.store.has(`rl:v1:org:meetings:${ORG}`)).toBe(true);
    expect(kvKeys(kv, "rl:v1:identity:meetings:bearer:")).toHaveLength(1);
    expect(kvKeys(kv, "rl:v1:org:pages:")).toHaveLength(0);
  });

  it("stops creates at 120 a minute per token", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({}, 201));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      let last: Response | null = null;
      for (let i = 0; i < 121; i++) {
        last = await handleMeetingsRoute(makeRequest("POST", `${BASE}/meetings`, { body: "{}" }), env, "r", `${BASE}/meetings`);
      }
      expect(calls).toHaveLength(120);
      expect(last!.status).toBe(429);
    } finally {
      Date.now = realNow;
    }
  });
});

// ── Templates (KG-8) ─────────────────────────────────────────

describe("meeting templates at the edge", () => {
  it("count in the meetings family", () => {
    for (const method of ["GET", "POST"]) expect(meetingsRouteFamily(`${BASE}/meeting-templates`, method)).toBe("meetings");
    for (const method of ["PATCH", "DELETE"]) {
      expect(meetingsRouteFamily(`${BASE}/meeting-templates/${TEMPLATE}`, method)).toBe("meetings");
    }
    expect(meetingsRouteFamily(`${BASE}/meetings/${MEETING}`, "PATCH")).toBe("meetings");
  });

  it("answers 405 to a method meetings-worker does not serve on them, without forwarding", async () => {
    for (const [method, path] of [
      ["DELETE", `${BASE}/meeting-templates`],
      ["PUT", `${BASE}/meeting-templates`],
      ["GET", `${BASE}/meeting-templates/${TEMPLATE}`],
      ["POST", `${BASE}/meeting-templates/${TEMPLATE}`],
      ["DELETE", `${BASE}/meetings/${MEETING}`],
    ] as const) {
      const { fetcher: identity } = createIdentityFetcher();
      const { fetcher: meetings, calls } = createFakeFetcher();
      const response = await handleMeetingsRoute(
        makeRequest(method, path),
        { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
        "req_edge_1",
        path,
      );
      expect(response.status).toBe(405);
      expect(calls).toHaveLength(0);
    }
  });

  it("counts template writes in the meetings buckets", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings } = createFakeFetcher(() => okEnvelope({ template: { id: TEMPLATE } }, 201));
    const response = await handleMeetingsRoute(
      makeRequest("POST", `${BASE}/meeting-templates`, { body: JSON.stringify({ name: "a", instructions: "b" }) }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" },
      "req_edge_1",
      `${BASE}/meeting-templates`,
    );
    expect(response.status).toBe(201);
    expect(kv.store.has(`rl:v1:org:meetings:${ORG}`)).toBe(true);
    expect(kvKeys(kv, "rl:v1:org:pages:")).toHaveLength(0);
  });

  it("the edge entry forwards GET …/meeting-templates to meetings-worker", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ templates: [] }));
    const { fetcher: pages, calls: pageCalls } = createFakeFetcher();
    const response = await worker.fetch(
      makeRequest("GET", `${BASE}/meeting-templates`),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, PAGES_WORKER: pages, ENVIRONMENT: "test" },
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://meetings.internal${BASE}/meeting-templates`);
    expect(pageCalls).toHaveLength(0);
  });
});

// ── Idempotency ──────────────────────────────────────────────

describe("meetings idempotency", () => {
  it("a create with an Idempotency-Key runs once and is replayed", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ meeting: { id: MEETING } }, 201));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const create = () =>
      handleMeetingsRoute(
        makeRequest("POST", `${BASE}/meetings`, {
          body: JSON.stringify({ title: "Once" }),
          headers: { "idempotency-key": "meeting-0001-abcdefgh" },
        }),
        env,
        "req_edge_1",
        `${BASE}/meetings`,
      );
    const first = await create();
    const second = await create();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("x-saas-replay-source")).toBe("edge-idempotency");
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]!.init.headers as HeadersInit).get("idempotency-key")).toBe("meeting-0001-abcdefgh");
    expect(kvKeys(kv, "idem:")).toHaveLength(1);
  });
});

// ── Through the Worker entry ─────────────────────────────────

describe("the edge entry dispatches meetings routes", () => {
  const ORIGIN = "http://localhost:3000";

  it("forwards a meetings request and decorates the answer with CORS headers", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ meetings: [], nextCursor: null }));
    const { fetcher: pages, calls: pageCalls } = createFakeFetcher();
    const response = await worker.fetch(
      makeRequest("GET", `${BASE}/meetings?limit=5`, { headers: { origin: ORIGIN } }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, PAGES_WORKER: pages, ENVIRONMENT: "test" },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://meetings.internal${BASE}/meetings?limit=5`);
    expect(pageCalls).toHaveLength(0);
  });

  it.each([`${BASE}/meetings/${MEETING}/audio`, `${BASE}/meetings/${MEETING}/enhance/x`])(
    "404s the unknown path %s at the edge",
    async (path) => {
      const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
      const { fetcher: meetings, calls } = createFakeFetcher();
      const response = await worker.fetch(makeRequest("GET", path), {
        IDENTITY_WORKER: identity,
        MEETINGS_WORKER: meetings,
        ENVIRONMENT: "test",
      });
      expect(response.status).toBe(404);
      expect(identityCalls).toHaveLength(0);
      expect(calls).toHaveLength(0);
    },
  );

  it("rejects kpa_ agent tokens with 401 without calling identity-worker", async () => {
    const { fetcher: identity, calls: identityCalls } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher();
    const token = "kpa_0123456789abcdef0123456789abcdef.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
    const res = await worker.fetch(makeRequest("GET", `${BASE}/meetings`, { bearer: `Bearer ${token}` }), {
      IDENTITY_WORKER: identity,
      MEETINGS_WORKER: meetings,
      ENVIRONMENT: "test",
    });
    expect(res.status).toBe(401);
    expect(identityCalls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

// ── The binding ──────────────────────────────────────────────

describe("MEETINGS_WORKER binding", () => {
  // The rendered config (gitignored): run `pnpm --filter @saas/api-edge
  // wire:fixture` first, as the other facade suites require.
  const config = JSON.parse(
    stripJsoncComments(readFileSync(resolve(__dirname, "../../../apps/api-edge/wrangler.jsonc"), "utf-8")),
  ) as { env: Record<string, { services?: Array<{ binding: string; service: string }> }> };

  it.each(["stage", "prod"])("%s binds MEETINGS_WORKER to that environment's meetings-worker", (name) => {
    const bindings = (config.env[name]?.services ?? []).filter((s) => s.binding === "MEETINGS_WORKER");
    expect(bindings).toEqual([{ binding: "MEETINGS_WORKER", service: `keeper-meetings-worker-${name}` }]);
  });
});

// ── Audio chunks (KG-3) ──────────────────────────────────────

const AUDIO_PATH = `${BASE}/meetings/${MEETING}/audio/7`;

function audioRequest(bytes: Uint8Array, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.example.com${AUDIO_PATH}`, {
    method: "PUT",
    headers: {
      authorization: BEARER,
      "content-type": "audio/webm;codecs=opus",
      "x-audio-duration-ms": "30000",
      "x-meeting-names": "%5B%5D",
      ...headers,
    },
    body: bytes,
  });
}

describe("meetings audio upload at the edge", () => {
  it("is an upload only as PUT on …/audio/{seq}, and counts in meetings_audio", () => {
    expect(isMeetingAudioUpload(AUDIO_PATH, "PUT")).toBe(true);
    expect(isMeetingAudioUpload(AUDIO_PATH, "POST")).toBe(false);
    expect(isMeetingAudioUpload(`${BASE}/meetings/${MEETING}/stop`, "PUT")).toBe(false);
    expect(meetingsRouteFamily(AUDIO_PATH, "PUT")).toBe("meetings_audio");
    expect(meetingsRouteFamily(`${BASE}/meetings/${MEETING}/stop`, "POST")).toBe("meetings");
    expect(meetingsRouteFamily(`${BASE}/meetings/${MEETING}/transcript`, "GET")).toBe("meetings");
  });

  it("streams the binary body through unread, with its type and duration headers", async () => {
    const bytes = new Uint8Array(256 * 1024).map((_, i) => i % 251);
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ chunk: { seq: 7 } }, 201));
    const response = await handleMeetingsRoute(
      audioRequest(bytes),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      AUDIO_PATH,
    );
    expect(response.status).toBe(201);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://meetings.internal${AUDIO_PATH}`);
    expect(calls[0]!.init.method).toBe("PUT");
    // A stream, not a buffered copy.
    expect(calls[0]!.init.body).toBeInstanceOf(ReadableStream);
    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("content-type")).toBe("audio/webm;codecs=opus");
    expect(forwarded.get("x-audio-duration-ms")).toBe("30000");
    expect(forwarded.get("x-meeting-names")).toBe("%5B%5D");
    expect(forwarded.get("x-actor-subject-id")).toBe("usr_abc123");
    const received = new Uint8Array(await new Response(calls[0]!.init.body as BodyInit).arrayBuffer());
    expect(received).toEqual(bytes);
  });

  it("forwards a slide (KY-1) with its moment, unread, counted in the meetings family", async () => {
    const path = `${BASE}/meetings/${MEETING}/snapshots`;
    expect(meetingsRouteFamily(path, "POST")).toBe("meetings");
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ snapshot: { id: "snp_1" } }, 201));
    const env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" };
    const request = makeRequest("POST", `${path}?atMs=5000&hash=aa`, { body: "RIFF" });
    request.headers.set("content-type", "image/webp");
    expect((await handleMeetingsRoute(request, env, "req_slide", path)).status).toBe(201);
    expect(calls[0]!.url).toBe(`https://meetings.internal${path}?atMs=5000&hash=aa`);
    expect((calls[0]!.init.headers as Headers).get("content-type")).toBe("image/webp");
    expect(await new Response(calls[0]!.init.body as BodyInit).text()).toBe("RIFF");
    expect((await handleMeetingsRoute(makeRequest("GET", `${path}/snp_1`), env, "req_slide2", `${path}/snp_1`)).status).toBe(405);
  });

  it("forwards a device transcript (KG-12) as JSON, counted in the meetings family", async () => {
    const path = `${BASE}/meetings/${MEETING}/transcript/device/7`;
    expect(isMeetingAudioUpload(path, "PUT")).toBe(false);
    expect(meetingsRouteFamily(path, "PUT")).toBe("meetings");
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ chunk: { seq: 7 } }, 201));
    const body = JSON.stringify({ durationMs: 30000, segments: [{ startMs: 0, endMs: 900, text: "hi" }] });
    const response = await handleMeetingsRoute(
      makeRequest("PUT", path, { body }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_dev",
      path,
    );
    expect(response.status).toBe(201);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://meetings.internal${path}`);
    expect(await new Response(calls[0]!.init.body as BodyInit).text()).toBe(body);
    const other = await handleMeetingsRoute(
      makeRequest("POST", path),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_dev2",
      path,
    );
    expect(other.status).toBe(405);
  });

  it("the meetings_audio family is 10 a minute per token and 600 per organization", () => {
    expect(__rateLimitConfigForTest.meetings_audio).toEqual({
      identity: { limit: 10, windowSec: 60 },
      org: { limit: 600, windowSec: 60 },
    });
  });

  it("counts uploads in the meetings_audio buckets and stops them at 10 a minute per token", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({}, 201));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      const first = await handleMeetingsRoute(audioRequest(new Uint8Array(8)), env, "r", AUDIO_PATH);
      expect(first.headers.get("X-RateLimit-Limit-identity")).toBe("10");
      expect(first.headers.get("X-RateLimit-Limit-org")).toBe("600");
      expect(kv.store.has(`rl:v1:org:meetings_audio:${ORG}`)).toBe(true);
      expect(kvKeys(kv, "rl:v1:org:meetings:")).toHaveLength(0);
      let last: Response = first;
      for (let i = 1; i < 11; i++) {
        last = await handleMeetingsRoute(audioRequest(new Uint8Array(8)), env, "r", AUDIO_PATH);
      }
      expect(calls).toHaveLength(10);
      expect(last.status).toBe(429);
      // Other meetings routes have their own buckets and still answer.
      const stop = await handleMeetingsRoute(
        makeRequest("POST", `${BASE}/meetings/${MEETING}/stop`),
        env,
        "r",
        `${BASE}/meetings/${MEETING}/stop`,
      );
      expect(stop.status).toBe(201);
    } finally {
      Date.now = realNow;
    }
  });

  it("an upload with an Idempotency-Key is forwarded once and its answer replayed", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ chunk: { seq: 7 } }, 201));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const send = () =>
      handleMeetingsRoute(audioRequest(new Uint8Array(16), { "idempotency-key": "chunk-0007-abcdefghij" }), env, "r", AUDIO_PATH);
    const first = await send();
    const second = await send();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("x-saas-replay-source")).toBe("edge-idempotency");
    expect(calls).toHaveLength(1);
    expect(await second.json()).toEqual({ data: { chunk: { seq: 7 } }, meta: { requestId: "req_inner", cursor: null } });
  });

  it.each(["x-audio-duration-ms", "x-meeting-names"])("the preflight lets the app send %s", (header) => {
    const preflight = handlePreflight(
      new Request(`https://api.example.com${AUDIO_PATH}`, {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:3000",
          "access-control-request-method": "PUT",
          "access-control-request-headers": header,
        },
      }),
      { ENVIRONMENT: "test" },
    );
    expect(preflight?.headers.get("access-control-allow-headers")).toContain(header);
    expect(preflight?.headers.get("access-control-allow-methods")).toContain("PUT");
  });

  it("the edge entry forwards an upload to meetings-worker", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({}, 201));
    const response = await worker.fetch(audioRequest(new Uint8Array(4)), {
      IDENTITY_WORKER: identity,
      MEETINGS_WORKER: meetings,
      ENVIRONMENT: "test",
    });
    expect(response.status).toBe(201);
    expect(calls).toHaveLength(1);
  });
});

// ── Enhance (KG-4) ───────────────────────────────────────────

const ENHANCE_PATH = `${BASE}/meetings/${MEETING}/enhance`;

describe("meetings Enhance at the edge", () => {
  it("counts POST …/enhance in meetings_enhance, and the runs list in meetings", () => {
    expect(meetingsRouteFamily(ENHANCE_PATH, "POST")).toBe("meetings_enhance");
    expect(meetingsRouteFamily(`${BASE}/meetings/${MEETING}/enhance-runs`, "GET")).toBe("meetings");
  });

  it("counts a question across meetings with Enhance, and never stores or replays its answer (KG-17)", async () => {
    const path = `${BASE}/meeting-questions`;
    expect(meetingsRouteFamily(path, "POST")).toBe("meetings_enhance");
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ answer: "secret", sources: [] }));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    for (let i = 0; i < 2; i++) {
      const res = await handleMeetingsRoute(makeRequest("POST", path, { body: "{}", headers: { "idempotency-key": "same-key" } }), env, "r", path);
      expect(res.status).toBe(200);
    }
    expect(calls).toHaveLength(2);
    expect([...kv.store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
    expect((await handleMeetingsRoute(makeRequest("GET", path), env, "r", path)).status).toBe(405);
  });

  it("counts writing a follow-up with Enhance, and never stores or replays a member's draft (KX-2)", async () => {
    const path = `${BASE}/follow-ups`;
    expect(meetingsRouteFamily(path, "POST")).toBe("meetings_enhance");
    expect(meetingsRouteFamily(path, "GET")).toBe("meetings");
    expect(meetingsRouteFamily(`${path}/${FOLLOW_UP}`, "PATCH")).toBe("meetings");
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({ draft: { body: "secret" } }));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    for (const [method, to] of [["POST", path], ["POST", path], ["PATCH", `${path}/${FOLLOW_UP}`]] as const) {
      expect((await handleMeetingsRoute(makeRequest(method, to, { body: "{}", headers: { "idempotency-key": "same-key" } }), env, "r", to)).status).toBe(200);
    }
    expect(calls).toHaveLength(3);
    expect([...kv.store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
  });

  it("has no route to pages-worker's readable-pages, which is between Workers only (KG-17)", async () => {
    const res = await worker.fetch(makeRequest("POST", `${BASE}/readable-pages`, { body: "{}" }), { ENVIRONMENT: "test" } as Env);
    expect(res.status).toBe(404);
  });

  it("the meetings_enhance family is 10 a minute per token and 100 per organization", () => {
    expect(__rateLimitConfigForTest.meetings_enhance).toEqual({
      identity: { limit: 10, windowSec: 60 },
      org: { limit: 100, windowSec: 60 },
    });
  });

  it("answers 405 to GET …/enhance and POST …/enhance-runs", async () => {
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher();
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" };
    expect((await handleMeetingsRoute(makeRequest("GET", ENHANCE_PATH), env, "r", ENHANCE_PATH)).status).toBe(405);
    const runs = `${BASE}/meetings/${MEETING}/enhance-runs`;
    expect((await handleMeetingsRoute(makeRequest("POST", runs), env, "r", runs)).status).toBe(405);
    expect(calls).toHaveLength(0);
  });

  it("stops Enhance at 10 a minute per token while other meetings routes still answer", async () => {
    const kv = createFakeKv();
    const { fetcher: identity } = createIdentityFetcher();
    const { fetcher: meetings, calls } = createFakeFetcher(() => okEnvelope({}));
    const env: Env = { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      let last: Response | null = null;
      for (let i = 0; i < 11; i++) {
        last = await handleMeetingsRoute(makeRequest("POST", ENHANCE_PATH, { body: "{}" }), env, "r", ENHANCE_PATH);
        if (i === 0) {
          expect(last.headers.get("X-RateLimit-Limit-identity")).toBe("10");
          expect(kv.store.has(`rl:v1:org:meetings_enhance:${ORG}`)).toBe(true);
        }
      }
      expect(calls).toHaveLength(10);
      expect(last!.status).toBe(429);
      const get = await handleMeetingsRoute(
        makeRequest("GET", `${BASE}/meetings/${MEETING}`),
        env,
        "r",
        `${BASE}/meetings/${MEETING}`,
      );
      expect(get.status).toBe(200);
    } finally {
      Date.now = realNow;
    }
  });

  it("never forwards a client's x-internal-caller, so an outside request is never attributed as meetings-worker", async () => {
    const { fetcher: identity } = createIdentityFetcher("usr_abc123");
    const { fetcher: meetings, calls } = createFakeFetcher();
    await handleMeetingsRoute(
      makeRequest("POST", ENHANCE_PATH, { body: "{}", headers: { "x-internal-caller": "meetings-worker" } }),
      { IDENTITY_WORKER: identity, MEETINGS_WORKER: meetings, ENVIRONMENT: "test" },
      "req_edge_1",
      ENHANCE_PATH,
    );
    const forwarded = new Headers(calls[0]!.init.headers as HeadersInit);
    expect(forwarded.get("x-internal-caller")).toBeNull();
  });
});
