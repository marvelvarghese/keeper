import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isPublicFileContentRoute } from "@api-edge/files-facade";
import { isPageFileUpload, isPagesRoute, pagesRouteFamily } from "@api-edge/pages-facade";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const ORG = "org_0123456789abcdef0123456789abcdef";
const PAGE = "pg_abcdef0123456789abcdef0123456789";
const FILE = "file_11111111111111111111111111111111";
const BASE = `/v1/organizations/${ORG}`;
const BEARER = "Bearer sps_ses_abc.secret";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function createFakeFetcher(
  responseFactory: () => Response = () =>
    Response.json({ data: {}, meta: { requestId: "req_inner", cursor: null } }),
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

function createIdentityFetcher(): { fetcher: Fetcher; calls: FetchCall[] } {
  return createFakeFetcher(() =>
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

describe("api-edge file, seed and link-preview routes (KF-3)", () => {
  it("matches upload, file, seed, link-preview and public content routes", () => {
    expect(isPagesRoute(`${BASE}/pages/${PAGE}/files`)).toBe(true);
    expect(isPagesRoute(`${BASE}/pages/${PAGE}/seed`)).toBe(true);
    expect(isPagesRoute(`${BASE}/files/${FILE}`)).toBe(true);
    expect(isPagesRoute(`${BASE}/link-previews`)).toBe(true);
    expect(isPublicFileContentRoute(`/v1/files/${FILE}/content`)).toBe(true);
    expect(isPublicFileContentRoute(`/v1/files/${FILE}/other`)).toBe(false);

    expect(isPageFileUpload(`${BASE}/pages/${PAGE}/files`, "POST")).toBe(true);
    expect(pagesRouteFamily(`${BASE}/pages/${PAGE}/files`, "POST")).toBe("files");
    expect(pagesRouteFamily(`${BASE}/files/${FILE}`, "GET")).toBe("pages");
    expect(pagesRouteFamily(`${BASE}/pages/${PAGE}/seed`, "POST")).toBe("pages");
    expect(pagesRouteFamily(`${BASE}/link-previews`, "POST")).toBe("pages");

    expect(__rateLimitConfigForTest.files).toEqual({
      identity: { limit: 30, windowSec: 60 },
      org: { limit: 300, windowSec: 60 },
    });
    expect(__rateLimitConfigForTest.files_read.identity).toEqual({ limit: 600, windowSec: 60 });
  });

  it("streams upload body unread, forwards x-file-name and content-length, and skips idempotency", async () => {
    const identity = createIdentityFetcher();
    const pages = createFakeFetcher(() =>
      Response.json({ data: { file: { id: FILE } }, meta: { requestId: "req_inner", cursor: null } }, { status: 201 }),
    );
    const putKeys: string[] = [];
    const env = {
      ENVIRONMENT: "stage",
      IDENTITY_WORKER: identity.fetcher,
      PAGES_WORKER: pages.fetcher,
      IDEMPOTENCY_KV: {
        get: async () => null,
        put: async (key: string) => {
          putKeys.push(key);
        },
      } as unknown as KVNamespace,
    } as unknown as Env;

    const bodyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([10, 20, 30]));
        controller.close();
      },
    });

    const req = new Request(`https://api.test${BASE}/pages/${PAGE}/files`, {
      method: "POST",
      headers: {
        authorization: BEARER,
        "content-type": "image/png",
        "content-length": "3",
        "x-file-name": "pic%201.png",
        "idempotency-key": "idem-upload-1",
      },
      body: bodyStream,
      duplex: "half",
    } as RequestInit);

    const res = await worker.fetch(req, env);
    expect(res.status).toBe(201);
    expect(pages.calls).toHaveLength(1);
    const forwardedHeaders = new Headers(pages.calls[0]!.init.headers as HeadersInit);
    expect(forwardedHeaders.get("content-type")).toBe("image/png");
    expect(forwardedHeaders.get("content-length")).toBe("3");
    expect(forwardedHeaders.get("x-file-name")).toBe("pic%201.png");
    expect(forwardedHeaders.get("idempotency-key")).toBeNull();
    expect(forwardedHeaders.get("x-actor-subject-id")).toBe("usr_abc123");
    expect(pages.calls[0]!.init.body).toBe(req.body);
    // Idempotency store was NOT written for uploads (only rate-limit KV keys if any)
    for (const key of putKeys) {
      expect(key).not.toMatch(/^idem:/);
    }
  });

  it("allows x-file-name in CORS preflight", async () => {
    const env = { ENVIRONMENT: "stage" } as unknown as Env;
    const res = await worker.fetch(
      new Request(`https://api.test${BASE}/pages/${PAGE}/files`, {
        method: "OPTIONS",
        headers: { origin: "http://localhost:3000" },
      }),
      env,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("x-file-name");
  });

  it("serves GET /v1/files/{id}/content without a session, forwarding Range and limiting by IP", async () => {
    const identity = createIdentityFetcher();
    const pages = createFakeFetcher(
      () =>
        new Response("2345", {
          status: 206,
          headers: {
            "content-type": "image/png",
            "content-range": "bytes 2-5/16",
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox",
          },
        }),
    );
    const env = {
      ENVIRONMENT: "stage",
      IDENTITY_WORKER: identity.fetcher,
      PAGES_WORKER: pages.fetcher,
    } as unknown as Env;

    const req = new Request(`https://api.test/v1/files/${FILE}/content?exp=9999999999&sig=valid`, {
      method: "GET",
      headers: {
        range: "bytes=2-5",
        "if-none-match": '"etag-1"',
        authorization: "Bearer should-not-be-forwarded",
        "x-actor-subject-id": "usr_spoof",
        "cf-connecting-ip": "203.0.113.10",
      },
    });

    const res = await worker.fetch(req, env);
    expect(res.status).toBe(206);
    expect(await res.text()).toBe("2345");
    expect(res.headers.get("content-range")).toBe("bytes 2-5/16");
    expect(res.headers.get("x-ratelimit-limit-identity")).toBe("600");
    expect(res.headers.get("x-ratelimit-remaining-identity")).toBe("599");

    // Never called IDENTITY_WORKER
    expect(identity.calls).toHaveLength(0);
    // Forwarded Range & If-None-Match, stripped Authorization & spoofed x-actor-*
    expect(pages.calls).toHaveLength(1);
    expect(pages.calls[0]!.url).toBe(`https://pages.internal/v1/files/${FILE}/content?exp=9999999999&sig=valid`);
    const fwd = new Headers(pages.calls[0]!.init.headers as HeadersInit);
    expect(fwd.get("range")).toBe("bytes=2-5");
    expect(fwd.get("if-none-match")).toBe('"etag-1"');
    expect(fwd.get("authorization")).toBeNull();
    expect(fwd.get("x-actor-subject-id")).toBeNull();

    // A second request from the SAME IP with a DIFFERENT Authorization header still hits the SAME IP bucket (598)
    const req2 = new Request(`https://api.test/v1/files/${FILE}/content?exp=9999999999&sig=valid`, {
      method: "GET",
      headers: {
        authorization: "Bearer rotated-token-attempt",
        "cf-connecting-ip": "203.0.113.10",
      },
    });
    const res2 = await worker.fetch(req2, env);
    expect(res2.headers.get("x-ratelimit-remaining-identity")).toBe("598");

    // POST to content route -> 405
    const postRes = await worker.fetch(
      new Request(`https://api.test/v1/files/${FILE}/content?exp=9999999999&sig=valid`, { method: "POST" }),
      env,
    );
    expect(postRes.status).toBe(405);
  });

  it("forwards GET /files/{id}, POST /pages/{id}/seed and POST /link-previews", async () => {
    const identity = createIdentityFetcher();
    const pages = createFakeFetcher();
    const env = {
      ENVIRONMENT: "stage",
      IDENTITY_WORKER: identity.fetcher,
      PAGES_WORKER: pages.fetcher,
    } as unknown as Env;

    const r1 = await worker.fetch(
      new Request(`https://api.test${BASE}/files/${FILE}`, {
        method: "GET",
        headers: { authorization: BEARER },
      }),
      env,
    );
    expect(r1.status).toBe(200);

    const r2 = await worker.fetch(
      new Request(`https://api.test${BASE}/pages/${PAGE}/seed`, {
        method: "POST",
        headers: { authorization: BEARER },
      }),
      env,
    );
    expect(r2.status).toBe(200);

    const r3 = await worker.fetch(
      new Request(`https://api.test${BASE}/link-previews`, {
        method: "POST",
        headers: { authorization: BEARER, "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.com" }),
      }),
      env,
    );
    expect(r3.status).toBe(200);
    expect(pages.calls).toHaveLength(3);
  });
});
