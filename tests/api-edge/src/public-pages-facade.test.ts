// KS-9: the public page route at the edge — no session, IP rate limit, noindex.
import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isPagesRoute } from "@api-edge/pages-facade";
import { isPublicPageRoute } from "@api-edge/public-pages-facade";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const SLUG = "4fZk9Qx2LmP7aB3cD5eF6g";
const PAGE = "pg_abcdef0123456789abcdef0123456789";
const ORG = "org_0123456789abcdef0123456789abcdef";

interface Call {
  url: string;
  init: RequestInit;
}

function fetcher(respond: () => Response): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetcher: {
      fetch(input: string | Request | URL, init?: RequestInit) {
        calls.push({ url: String(input), init: init ?? {} });
        return Promise.resolve(respond());
      },
    } as unknown as Fetcher,
  };
}

function setup(status = 200) {
  const pages = fetcher(() => Response.json({ data: { slug: SLUG }, meta: { requestId: "r", cursor: null } }, { status }));
  const identity = fetcher(() => Response.json({ error: "should not be called" }, { status: 500 }));
  const env = { ENVIRONMENT: "stage", PAGES_WORKER: pages.fetcher, IDENTITY_WORKER: identity.fetcher } as unknown as Env;
  const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    worker.fetch(new Request(`https://api.test${path}`, { method, headers: { "cf-connecting-ip": "203.0.113.7", ...headers } }), env);
  return { pages, identity, get };
}

beforeEach(() => __resetRateLimitMemoryForTest());

describe("the public page route (KS-9)", () => {
  it("matches only the public prefix; the member's public-link route is a pages route", () => {
    expect(isPublicPageRoute(`/v1/public/pages/${SLUG}`)).toBe(true);
    expect(isPublicPageRoute(`/v1/public/pages/${SLUG}/${PAGE}`)).toBe(true);
    expect(isPublicPageRoute(`/v1/files/x/content`)).toBe(false);
    expect(isPagesRoute(`/v1/organizations/${ORG}/pages/${PAGE}/public-link`)).toBe(true);
    expect(__rateLimitConfigForTest.public_page.identity).toEqual({ limit: 60, windowSec: 60 });
  });

  it("answers without a session and forwards no credential or actor header", async () => {
    const { pages, identity, get } = setup();
    const res = await get(`/v1/public/pages/${SLUG}/${PAGE}`, {
      authorization: "Bearer sps_ses_abc.secret",
      cookie: "session=x",
      "x-actor-subject-id": "usr_forged",
      "x-internal-caller": "meetings-worker",
    });
    expect(res.status).toBe(200);
    expect(identity.calls).toHaveLength(0);
    expect(pages.calls).toHaveLength(1);
    expect(pages.calls[0]!.url).toBe(`https://pages.internal/v1/public/pages/${SLUG}/${PAGE}`);
    const forwarded = new Headers(pages.calls[0]!.init.headers as HeadersInit);
    for (const name of ["authorization", "cookie", "x-actor-subject-id", "x-actor-subject-type", "x-actor-email", "x-internal-caller"]) {
      expect([name, forwarded.get(name)]).toEqual([name, null]);
    }
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=60");
  });

  it("the 61st request in a minute from one address gets 429; another address is unaffected", async () => {
    const { get } = setup();
    for (let i = 0; i < 60; i += 1) expect((await get(`/v1/public/pages/${SLUG}`)).status).toBe(200);
    const limited = await get(`/v1/public/pages/${SLUG}`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-robots-tag")).toBe("noindex");
    // Rotating bearer tokens does not escape the IP's bucket.
    expect((await get(`/v1/public/pages/${SLUG}`, { authorization: "Bearer other" })).status).toBe(429);
    expect((await get(`/v1/public/pages/${SLUG}`, { "cf-connecting-ip": "198.51.100.9" })).status).toBe(200);
  });

  it("a malformed path is 404 and a write is 405, both noindex, without reaching pages-worker", async () => {
    const { pages, get } = setup();
    for (const path of [`/v1/public/pages/${SLUG}/${PAGE}/more`, `/v1/public/pages/a%2Fb`, `/v1/public/pages/`]) {
      const res = await get(path);
      expect([path, res.status, res.headers.get("x-robots-tag")]).toEqual([path, 404, "noindex"]);
    }
    const post = await get(`/v1/public/pages/${SLUG}`, {}, "POST");
    expect(post.status).toBe(405);
    expect(pages.calls).toHaveLength(0);
  });

  it("pages-worker's 404 passes through with noindex", async () => {
    const { get } = setup(404);
    const res = await get(`/v1/public/pages/${SLUG}`);
    expect(res.status).toBe(404);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });
});

describe("KS-9 review", () => {
  it("a 429 and a 5xx are never cacheable; a 200 is kept by the edge only", async () => {
    const { get } = setup(503);
    const failed = await get(`/v1/public/pages/${SLUG}`);
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    for (let i = 0; i < 59; i += 1) await get(`/v1/public/pages/${SLUG}`);
    const limited = await get(`/v1/public/pages/${SLUG}`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
  });

  it("a copy served from the edge's cache does not tell the browser to keep it", async () => {
    const store = new Map<string, Response>();
    const cache = {
      match: async (req: Request) => store.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => void store.set(req.url, res),
    };
    (globalThis as { caches?: unknown }).caches = { default: cache };
    try {
      const { pages, get } = setup();
      await get(`/v1/public/pages/${SLUG}`);
      const hit = await get(`/v1/public/pages/${SLUG}`);
      expect(pages.calls).toHaveLength(1);
      expect(hit.status).toBe(200);
      expect(hit.headers.get("cache-control")).not.toMatch(/(^|[ ,])max-age=60/);
    } finally {
      delete (globalThis as { caches?: unknown }).caches;
    }
  });

  it("a sub-page id that is not a page id never reaches pages-worker", async () => {
    const { pages, get } = setup();
    for (const sub of ["pg_short", "anything", `pg_${"A".repeat(32)}`]) {
      expect((await get(`/v1/public/pages/${SLUG}/${sub}`)).status).toBe(404);
    }
    expect((await get(`/v1/public/pages/short`)).status).toBe(404);
    expect(pages.calls).toHaveLength(0);
  });
});
