// KR-4: import jobs at the edge. Starting one streams its zip to pages-worker
// unread, counts in the `files` family and is never replayed; reading and
// canceling are ordinary pages routes.

import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { isImportUpload, isPagesRoute, pagesRouteFamily } from "@api-edge/pages-facade";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const ORG = "org_0123456789abcdef0123456789abcdef";
const IMP = "imp_abcdef0123456789abcdef0123456789";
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

describe("api-edge import routes (KR-4)", () => {
  it("matches the import routes and nothing past them", () => {
    expect(isPagesRoute(`${BASE}/imports`)).toBe(true);
    expect(isPagesRoute(`${BASE}/imports/${IMP}`)).toBe(true);
    expect(isPagesRoute(`${BASE}/imports/${IMP}/cancel`)).toBe(true);
    expect(isPagesRoute(`${BASE}/imports/${IMP}/other`)).toBe(false);
    expect(isImportUpload(`${BASE}/imports`, "POST")).toBe(true);
    expect(isImportUpload(`${BASE}/imports`, "GET")).toBe(false);
    expect(pagesRouteFamily(`${BASE}/imports`, "POST")).toBe("files");
    expect(pagesRouteFamily(`${BASE}/imports`, "GET")).toBe("pages");
    // KR-6: export.
    expect(isPagesRoute(`${BASE}/pages/pg_1/export`)).toBe(true);
    expect(isPagesRoute(`${BASE}/pages/pg_1/export/more`)).toBe(false);
  });

  it("streams the zip unread with its query, name and length, and skips idempotency", async () => {
    const pages = fakeFetcher(() =>
      Response.json({ data: { importJob: { id: IMP } }, meta: { requestId: "req_inner", cursor: null } }, { status: 202 }),
    );
    const putKeys: string[] = [];
    const env = {
      ENVIRONMENT: "stage",
      IDENTITY_WORKER: identity().fetcher,
      PAGES_WORKER: pages.fetcher,
      IDEMPOTENCY_KV: {
        get: async () => null,
        put: async (key: string) => {
          putKeys.push(key);
        },
      } as unknown as KVNamespace,
    } as unknown as Env;
    const req = new Request(`https://api.test${BASE}/imports?source=markdown&parentId=pg_1`, {
      method: "POST",
      headers: {
        authorization: "Bearer sps_ses_abc.secret",
        "content-type": "application/zip",
        "content-length": "4",
        "x-file-name": "Notes.zip",
        "idempotency-key": "idem-import-1",
      },
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array([0x50, 0x4b, 5, 6]));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(202);
    expect(pages.calls[0]!.url).toBe(`https://pages.internal${BASE}/imports?source=markdown&parentId=pg_1`);
    const headers = new Headers(pages.calls[0]!.init.headers as HeadersInit);
    expect(headers.get("content-length")).toBe("4");
    expect(headers.get("x-file-name")).toBe("Notes.zip");
    expect(headers.get("idempotency-key")).toBeNull();
    expect(pages.calls[0]!.init.body).toBe(req.body);
    for (const key of putKeys) expect(key).not.toMatch(/^idem:/);
  });

  it("forwards GET /imports/{id} and POST /imports/{id}/cancel, and refuses other methods", async () => {
    const pages = fakeFetcher(() => Response.json({ data: {}, meta: { requestId: "r", cursor: null } }));
    const env = { ENVIRONMENT: "stage", IDENTITY_WORKER: identity().fetcher, PAGES_WORKER: pages.fetcher } as unknown as Env;
    const auth = { authorization: "Bearer sps_ses_abc.secret" };
    expect((await worker.fetch(new Request(`https://api.test${BASE}/imports/${IMP}`, { headers: auth }), env)).status).toBe(200);
    expect(
      (await worker.fetch(new Request(`https://api.test${BASE}/imports/${IMP}/cancel`, { method: "POST", headers: auth }), env)).status,
    ).toBe(200);
    expect(pages.calls.map((c) => c.init.method)).toEqual(["GET", "POST"]);
    expect(
      (await worker.fetch(new Request(`https://api.test${BASE}/imports/${IMP}`, { method: "DELETE", headers: auth }), env)).status,
    ).toBe(405);
  });
});
