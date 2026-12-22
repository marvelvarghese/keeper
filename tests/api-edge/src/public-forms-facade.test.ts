// KA-7: the public form routes at the edge — no session, only api-edge's own
// headers and the client IP forwarded, a 16 KB body cap, and the
// `public_forms` family: 10 a minute per IP and 120 a minute per form.

import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isPublicFormRoute } from "@api-edge/public-forms-facade";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const SLUG = "AbCdEfGhIjKlMnOpQrStUv_-";

interface Call {
  url: string;
  init: RequestInit;
}

function env(): { env: Env; calls: Call[]; identityCalls: number } {
  const calls: Call[] = [];
  const state = { identityCalls: 0 };
  const store = new Map<string, string>();
  const pages = {
    fetch(input: string | Request | URL, init?: RequestInit) {
      calls.push({ url: String(input), init: init ?? {} });
      return Promise.resolve(Response.json({ data: { submitted: true }, meta: { requestId: "r", cursor: null } }, { status: 201 }));
    },
  } as unknown as Fetcher;
  const identity = {
    fetch() {
      state.identityCalls += 1;
      return Promise.resolve(Response.json({ error: { code: "unauthenticated" } }, { status: 401 }));
    },
  } as unknown as Fetcher;
  const kv = {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
  } as unknown as KVNamespace;
  const e = { ENVIRONMENT: "stage", PAGES_WORKER: pages, IDENTITY_WORKER: identity, IDEMPOTENCY_KV: kv } as unknown as Env;
  return {
    env: e,
    calls,
    get identityCalls() {
      return state.identityCalls;
    },
  };
}

function submit(e: Env, ip: string, body: string = JSON.stringify({ answers: { title: "x" } }), slug = SLUG, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request(`https://api.test/v1/public/forms/${slug}/submissions`, {
      method: "POST",
      headers: { "content-type": "application/json", "CF-Connecting-IP": ip, ...headers },
      body,
    }),
    e,
  );
}

beforeEach(() => __resetRateLimitMemoryForTest());

test("the routes, and the family's limits", () => {
  expect(isPublicFormRoute(`/v1/public/forms/${SLUG}`)).toBe(true);
  expect(isPublicFormRoute(`/v1/public/forms/${SLUG}/submissions`)).toBe(true);
  expect(isPublicFormRoute(`/v1/public/pages/x`)).toBe(false);
  expect(__rateLimitConfigForTest.public_forms).toEqual({ identity: { limit: 10, windowSec: 60 }, org: { limit: 120, windowSec: 60 } });
});

test("a submission goes to pages-worker's internal path as api-edge, with no session and no client headers", async () => {
  const t = env();
  const res = await submit(t.env, "203.0.113.9", undefined, SLUG, { authorization: "Bearer sps_ses_x.y", cookie: "s=1", "x-internal-caller": "mcp-worker", "x-actor-subject-id": "usr_evil" });
  expect(res.status).toBe(201);
  expect(t.identityCalls).toBe(0);
  expect(t.calls).toHaveLength(1);
  expect(t.calls[0]!.url).toBe(`https://pages.internal/v1/internal/pages/forms/${SLUG}/submissions`);
  const h = new Headers(t.calls[0]!.init.headers as HeadersInit);
  expect(h.get("x-internal-caller")).toBe("api-edge");
  expect(h.get("x-client-ip")).toBe("203.0.113.9");
  expect(h.get("authorization")).toBeNull();
  expect(h.get("cookie")).toBeNull();
  expect(h.get("x-actor-subject-id")).toBeNull();
  expect(t.calls[0]!.init.body).toBe(JSON.stringify({ answers: { title: "x" } }));
});

test("the eleventh submission in a minute from one address is 429; another address goes on", async () => {
  const t = env();
  for (let i = 0; i < 10; i++) expect((await submit(t.env, "198.51.100.1")).status).toBe(201);
  const eleventh = await submit(t.env, "198.51.100.1");
  expect(eleventh.status).toBe(429);
  expect(eleventh.headers.get("Retry-After")).not.toBeNull();
  expect((await submit(t.env, "198.51.100.2")).status).toBe(201);
});

test("a form takes 120 a minute across addresses", async () => {
  const t = env();
  let ok = 0;
  for (let i = 0; i < 125; i++) if ((await submit(t.env, `192.0.2.${i}`)).status === 201) ok += 1;
  expect(ok).toBe(120);
  // Another form is not held back by it.
  expect((await submit(t.env, "192.0.2.200", undefined, "ZZZZZZZZZZZZZZZZZZZZZZZZ")).status).toBe(201);
});

test("a body over 16 KB is 413, never forwarded; a bad slug or method is refused at the edge", async () => {
  const t = env();
  const big = JSON.stringify({ answers: { title: "x".repeat(17_000) } });
  expect((await submit(t.env, "198.51.100.7", big)).status).toBe(413);
  expect((await submit(t.env, "198.51.100.7", undefined, "short")).status).toBe(404);
  const get = await worker.fetch(new Request(`https://api.test/v1/public/forms/${SLUG}/submissions`, { method: "GET", headers: { "CF-Connecting-IP": "198.51.100.8" } }), t.env);
  expect(get.status).toBe(405);
  expect(t.calls).toHaveLength(0);
});
