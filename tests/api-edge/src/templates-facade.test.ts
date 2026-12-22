// KR-7: templates at the edge. Marking, listing and using a template are
// ordinary pages routes, forwarded to pages-worker unchanged; nothing past
// them matches.

import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isPagesRoute, pagesRouteFamily } from "@api-edge/pages-facade";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const ORG = "org_0123456789abcdef0123456789abcdef";
const PG = "pg_abcdef0123456789abcdef0123456789";
const BASE = `/v1/organizations/${ORG}`;

interface FetchCall {
  url: string;
  init: RequestInit;
}

function fakeFetcher(make: () => Response): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetcher: {
      fetch(input: string | Request | URL, init?: RequestInit) {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calls.push({ url, init: init ?? {} });
        return Promise.resolve(make());
      },
      connect() {
        throw new Error("not implemented");
      },
    } as unknown as Fetcher,
  };
}

function identity() {
  return fakeFetcher(() =>
    Response.json({
      data: {
        actor: { actorType: "user", actorId: "usr_abc123", email: "user@test.com" },
        user: { id: "usr_abc123", email: "user@test.com", displayName: "Test" },
      },
      meta: { requestId: "req_inner", cursor: null },
    }),
  );
}

beforeEach(() => {
  __resetRateLimitMemoryForTest();
});

describe("api-edge template routes (KR-7)", () => {
  it("matches the template routes and nothing past them", () => {
    expect(isPagesRoute(`${BASE}/pages/${PG}/template`)).toBe(true);
    expect(isPagesRoute(`${BASE}/templates`)).toBe(true);
    expect(isPagesRoute(`${BASE}/templates/${PG}/use`)).toBe(true);
    expect(isPagesRoute(`${BASE}/templates/${PG}`)).toBe(false);
    expect(isPagesRoute(`${BASE}/templates/${PG}/use/again`)).toBe(false);
    expect(isPagesRoute(`${BASE}/pages/${PG}/template/x`)).toBe(false);
    expect(pagesRouteFamily(`${BASE}/templates/${PG}/use`, "POST")).toBe("pages");
  });

  it("forwards mark, unmark, list and use with their bodies, and refuses other methods", async () => {
    const pages = fakeFetcher(() => Response.json({ data: {}, meta: { requestId: "r", cursor: null } }));
    const env = { ENVIRONMENT: "stage", IDENTITY_WORKER: identity().fetcher, PAGES_WORKER: pages.fetcher } as unknown as Env;
    const auth = { authorization: "Bearer sps_ses_abc.secret" };
    const call = (path: string, method: string, body?: unknown) =>
      worker.fetch(
        new Request(`https://api.test${BASE}${path}`, {
          method,
          headers: { ...auth, ...(body ? { "content-type": "application/json" } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );
    expect((await call(`/pages/${PG}/template`, "PUT")).status).toBe(200);
    expect((await call(`/pages/${PG}/template`, "DELETE")).status).toBe(200);
    expect((await call(`/templates`, "GET")).status).toBe(200);
    expect((await call(`/templates/${PG}/use`, "POST", { parentId: PG, title: "Copy" })).status).toBe(200);
    expect(pages.calls.map((c) => [c.init.method, new URL(c.url).pathname])).toEqual([
      ["PUT", `${BASE}/pages/${PG}/template`],
      ["DELETE", `${BASE}/pages/${PG}/template`],
      ["GET", `${BASE}/templates`],
      ["POST", `${BASE}/templates/${PG}/use`],
    ]);
    const forwarded = pages.calls[3]!.init.body;
    const text = typeof forwarded === "string" ? forwarded : await new Response(forwarded as BodyInit).text();
    expect(JSON.parse(text)).toEqual({ parentId: PG, title: "Copy" });

    expect((await call(`/templates`, "POST", {})).status).toBe(405);
    expect((await call(`/templates/${PG}/use`, "GET")).status).toBe(405);
    expect((await call(`/pages/${PG}/template`, "POST", {})).status).toBe(405);
  });
});
