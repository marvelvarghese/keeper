// `client.pages` (KP-4): for every method, the request it sends (method, path,
// query, body) and what it makes of the response; the bytes ⇄ base64 helpers;
// and the typed errors a caller branches on.

import { describe, expect, it, vi } from "vitest";

import { Keeper, base64ToBytes, bytesToBase64, type RequestOptions } from "../index.js";
import {
  ConflictError,
  DocTooLargeError,
  FileTooLargeError,
  KeeperError,
  NotFoundError,
  PageCycleError,
  PageInTrashError,
  RateLimitError,
  SchemaTooNewError,
  UnauthenticatedError,
  UnsupportedMediaError,
  ValidationError,
} from "../errors.js";

const ORG = "org_0123456789abcdef0123456789abcdef";
const PAGE = "pg_abcdef0123456789abcdef0123456789";
const OTHER = "pg_11111111111111111111111111111111";
const BASE = `https://api.test/v1/organizations/${ORG}`;

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function captureFetch(response: Response): { fetch: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fn: typeof fetch = vi.fn(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response.clone();
  });
  return { fetch: fn, calls };
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

function ok<T>(data: T, cursor: string | null = null, status = 200): Response {
  return jsonResponse({ data, meta: { requestId: "req_test", cursor } }, { status });
}

function failure(
  code: string,
  status: number,
  details: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  return jsonResponse(
    { error: { code, message: `synthetic ${code}`, details, requestId: "req_err" } },
    { status, headers },
  );
}

function client(fetchImpl: typeof fetch): Keeper {
  return new Keeper({
    baseUrl: "https://api.test",
    auth: { kind: "bearer", token: "sps_ses_abc.secret" },
    fetch: fetchImpl,
  });
}

function headersOf(call: CapturedCall): Headers {
  return new Headers(call.init.headers as HeadersInit);
}

function bodyOf(call: CapturedCall): unknown {
  return JSON.parse(String(call.init.body));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function page(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    orgId: ORG,
    parentId: null,
    kind: "page",
    databaseId: null,
    title: "Notes",
    icon: null,
    cover: null,
    position: "a0",
    createdBy: "usr_1",
    updatedBy: "usr_1",
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
    trashedAt: null,
    trashedRoot: null,
    hasChildren: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

describe("PagesClient — the tree", () => {
  it("create POSTs the body and returns the page", async () => {
    const { fetch, calls } = captureFetch(ok({ page: page(PAGE) }, null, 201));
    const result = await client(fetch).pages.create(
      ORG,
      { title: "Notes", parentId: OTHER, afterId: PAGE, icon: "📓" },
      { idempotencyKey: "create-1" },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/pages`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(bodyOf(calls[0]!)).toEqual({ title: "Notes", parentId: OTHER, afterId: PAGE, icon: "📓" });
    expect(headersOf(calls[0]!).get("content-type")).toBe("application/json");
    expect(headersOf(calls[0]!).get("authorization")).toBe("Bearer sps_ses_abc.secret");
    expect(headersOf(calls[0]!).get("idempotency-key")).toBe("create-1");
    expect(result.page.id).toBe(PAGE);
    expect(result.page.title).toBe("Notes");
  });

  it("create passes a client-chosen id through, and resolves a replay's 200 like a 201 (KN-1)", async () => {
    const CLIENT_ID = "pg_0123456789ab4def8123456789abcdef";
    const { fetch, calls } = captureFetch(ok({ page: page(CLIENT_ID, { title: "Offline" }) }, null, 200));
    const result = await client(fetch).pages.create(
      ORG,
      { id: CLIENT_ID, title: "Offline", parentId: OTHER },
      { idempotencyKey: "create-offline-1" },
    );
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.url).toBe(`${BASE}/pages`);
    expect(bodyOf(calls[0]!)).toEqual({ id: CLIENT_ID, title: "Offline", parentId: OTHER });
    expect(headersOf(calls[0]!).get("idempotency-key")).toBe("create-offline-1");
    expect(result.page.id).toBe(CLIENT_ID);
  });

  it("create with a clashing client id rejects with ConflictError", async () => {
    const { fetch } = captureFetch(failure("conflict", 409));
    await expect(
      client(fetch).pages.create(ORG, { id: "pg_0123456789ab4def8123456789abcdef", title: "x" }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("create with no arguments sends an empty object (an untitled top-level page)", async () => {
    const { fetch, calls } = captureFetch(ok({ page: page(PAGE, { title: "" }) }, null, 201));
    await client(fetch).pages.create(ORG);
    expect(calls[0]!.init.method).toBe("POST");
    expect(bodyOf(calls[0]!)).toEqual({});
    expect(headersOf(calls[0]!).get("idempotency-key")).toBeNull();
  });

  it("list with no query asks for the top level and returns the cursor", async () => {
    const { fetch, calls } = captureFetch(ok({ pages: [page(PAGE), page(OTHER)] }, "cursor_2"));
    const result = await client(fetch).pages.list(ORG);

    expect(calls[0]!.url).toBe(`${BASE}/pages`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(result.pages.map((p) => p.id)).toEqual([PAGE, OTHER]);
    expect(result.nextCursor).toBe("cursor_2");
  });

  it("list threads parent, limit and cursor into the query string", async () => {
    const { fetch, calls } = captureFetch(ok({ pages: [] }));
    const result = await client(fetch).pages.list(ORG, { parent: PAGE, limit: 25, cursor: "eyJ2IjoxfQ==" });

    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe(`/v1/organizations/${ORG}/pages`);
    expect(url.searchParams.get("parent")).toBe(PAGE);
    expect(url.searchParams.get("limit")).toBe("25");
    expect(url.searchParams.get("cursor")).toBe("eyJ2IjoxfQ==");
    expect(result).toEqual({ pages: [], nextCursor: null });
  });

  it("list sends parent=root for null and for \"root\"", async () => {
    for (const parent of [null, "root"]) {
      const { fetch, calls } = captureFetch(ok({ pages: [] }));
      await client(fetch).pages.list(ORG, { parent });
      expect(calls[0]!.url).toBe(`${BASE}/pages?parent=root`);
    }
  });

  it("get returns the page and its breadcrumb", async () => {
    const breadcrumb = [{ id: OTHER, title: "Parent", icon: null }];
    const { fetch, calls } = captureFetch(ok({ page: page(PAGE, { parentId: OTHER }), breadcrumb }));
    const result = await client(fetch).pages.get(ORG, PAGE);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(result.page.parentId).toBe(OTHER);
    expect(result.breadcrumb).toEqual(breadcrumb);
  });

  it("update PATCHes only what the caller passed", async () => {
    const { fetch, calls } = captureFetch(ok({ page: page(PAGE, { title: "Renamed" }) }));
    const result = await client(fetch).pages.update(ORG, PAGE, { title: "Renamed", parentId: null, beforeId: OTHER });

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}`);
    expect(calls[0]!.init.method).toBe("PATCH");
    expect(bodyOf(calls[0]!)).toEqual({ title: "Renamed", parentId: null, beforeId: OTHER });
    expect(result.page.title).toBe("Renamed");
  });

  it("trash DELETEs the page, with no query and no body", async () => {
    const { fetch, calls } = captureFetch(
      ok({ page: page(PAGE, { trashedAt: "2026-12-10T11:00:00.000Z", trashedRoot: PAGE }), trashedCount: 3 }),
    );
    const result = await client(fetch).pages.trash(ORG, PAGE);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}`);
    expect(calls[0]!.init.method).toBe("DELETE");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(result.trashedCount).toBe(3);
    expect(result.page.trashedRoot).toBe(PAGE);
  });

  it("restore POSTs to /restore with no body", async () => {
    const { fetch, calls } = captureFetch(ok({ page: page(PAGE), restoredCount: 3 }));
    const result = await client(fetch).pages.restore(ORG, PAGE);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/restore`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(headersOf(calls[0]!).get("content-type")).toBeNull();
    expect(result.restoredCount).toBe(3);
  });

  it("purge DELETEs with ?permanent=1", async () => {
    const { fetch, calls } = captureFetch(ok({ id: PAGE, purgedCount: 3 }));
    const result = await client(fetch).pages.purge(ORG, PAGE);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}?permanent=1`);
    expect(calls[0]!.init.method).toBe("DELETE");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(result).toEqual({ id: PAGE, purgedCount: 3 });
  });

  it("listTrash reads /trash and returns the cursor", async () => {
    const { fetch, calls } = captureFetch(ok({ pages: [page(PAGE, { trashedRoot: PAGE })] }, "cursor_t"));
    const result = await client(fetch).pages.listTrash(ORG, { limit: 20, cursor: "abc" });

    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe(`/v1/organizations/${ORG}/trash`);
    expect(url.searchParams.get("limit")).toBe("20");
    expect(url.searchParams.get("cursor")).toBe("abc");
    expect(calls[0]!.init.method).toBe("GET");
    expect(result.pages).toHaveLength(1);
    expect(result.nextCursor).toBe("cursor_t");
  });

  it("listTrash with no query sends no query string", async () => {
    const { fetch, calls } = captureFetch(ok({ pages: [] }));
    const result = await client(fetch).pages.listTrash(ORG);
    expect(calls[0]!.url).toBe(`${BASE}/trash`);
    expect(result).toEqual({ pages: [], nextCursor: null });
  });

  it("escapes ids in the path", async () => {
    const { fetch, calls } = captureFetch(ok({ page: page(PAGE), breadcrumb: [] }));
    await client(fetch).pages.get("org/1", "pg 1?x");
    expect(calls[0]!.url).toBe("https://api.test/v1/organizations/org%2F1/pages/pg%201%3Fx");
  });
});

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

describe("PagesClient — the document", () => {
  const STATE = new Uint8Array([1, 2, 3, 250, 251, 252, 0, 255]);
  const UPDATE = new Uint8Array([9, 8, 7, 0, 128, 200]);
  const VECTOR = new Uint8Array([1, 42, 7]);
  const DIFF = new Uint8Array([5, 5, 5, 5]);

  it("getDoc returns the state as bytes", async () => {
    const { fetch, calls } = captureFetch(ok({ state: bytesToBase64(STATE), seq: 4 }));
    const result = await client(fetch).pages.getDoc(ORG, PAGE);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/doc`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(result.seq).toBe(4);
    expect(result.state).toBeInstanceOf(Uint8Array);
    expect(Array.from(result.state)).toEqual(Array.from(STATE));
  });

  it("getDocRaw keeps the wire shape", async () => {
    const { fetch, calls } = captureFetch(ok({ state: "AQID", seq: 1 }));
    const result = await client(fetch).pages.getDocRaw(ORG, PAGE);
    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/doc`);
    expect(result).toEqual({ state: "AQID", seq: 1 });
  });

  it("saveDoc sends base64 and returns the missing diff as bytes", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 7, update: bytesToBase64(DIFF) }));
    const result = await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE, stateVector: VECTOR });

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/doc`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(headersOf(calls[0]!).get("content-type")).toBe("application/json");
    expect(bodyOf(calls[0]!)).toEqual({
      update: bytesToBase64(UPDATE),
      stateVector: bytesToBase64(VECTOR),
    });
    expect(result.seq).toBe(7);
    expect(result.update).toBeInstanceOf(Uint8Array);
    expect(Array.from(result.update)).toEqual(Array.from(DIFF));
  });

  it("saveDoc leaves stateVector out when the caller has none", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 2, update: bytesToBase64(STATE) }));
    await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE });
    expect(bodyOf(calls[0]!)).toEqual({ update: bytesToBase64(UPDATE) });
  });

  it("getDoc returns the document's schema version, and 1 from a server that sends none (KB-1)", async () => {
    const withVersion = captureFetch(ok({ state: bytesToBase64(STATE), seq: 4, schemaVersion: 3 }));
    expect((await client(withVersion.fetch).pages.getDoc(ORG, PAGE)).schemaVersion).toBe(3);
    const without = captureFetch(ok({ state: bytesToBase64(STATE), seq: 4 }));
    expect((await client(without.fetch).pages.getDoc(ORG, PAGE)).schemaVersion).toBe(1);
  });

  it("saveDoc and pullDoc send the app's schema version when given (KB-1)", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 2, update: "AAA=" }));
    await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE, schemaVersion: 2 });
    expect(bodyOf(calls[0]!)).toEqual({ update: bytesToBase64(UPDATE), schemaVersion: 2 });
    await client(fetch).pages.pullDoc(ORG, PAGE, VECTOR, {}, 2);
    expect(bodyOf(calls[1]!)).toEqual({ update: "AAA=", stateVector: bytesToBase64(VECTOR), schemaVersion: 2 });
  });

  it("a 409 schema_too_new is a SchemaTooNewError with the page's version, not a ConflictError", async () => {
    const { fetch } = captureFetch(failure("schema_too_new", 409, { schemaVersion: 2, clientSchemaVersion: 1 }));
    const err = await client(fetch)
      .pages.saveDoc(ORG, PAGE, { update: UPDATE, schemaVersion: 1 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SchemaTooNewError);
    expect(err).not.toBeInstanceOf(ConflictError);
    expect((err as SchemaTooNewError).code).toBe("schema_too_new");
    expect((err as SchemaTooNewError).schemaVersion).toBe(2);
  });

  it("saveDoc never sends an Idempotency-Key, even when one is forced in", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 2, update: "AAA=" }));
    const controller = new AbortController();
    // The options type itself has no idempotencyKey; a caller that reuses a
    // general RequestOptions object can still hand one in.
    const forced: RequestOptions = {
      idempotencyKey: "save-1",
      requestId: "req_mine",
      signal: controller.signal,
      headers: { "x-extra": "1" },
    };
    await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE }, forced);

    const headers = headersOf(calls[0]!);
    expect(headers.get("idempotency-key")).toBeNull();
    expect(headers.get("x-request-id")).toBe("req_mine");
    expect(headers.get("x-extra")).toBe("1");
    expect(calls[0]!.init.signal).toBe(controller.signal);
  });

  it("saveDoc passes keepalive through, also beside a forced Idempotency-Key", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 2, update: "AAA=" }));
    await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE }, { keepalive: true });
    expect(calls[0]!.init.keepalive).toBe(true);

    const forced: RequestOptions = { idempotencyKey: "save-1", keepalive: true };
    await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE }, forced);
    expect(calls[1]!.init.keepalive).toBe(true);
    expect(headersOf(calls[1]!).get("idempotency-key")).toBeNull();
  });

  it("a request without keepalive does not set it", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 2, update: "AAA=" }));
    await client(fetch).pages.saveDoc(ORG, PAGE, { update: UPDATE });
    expect(calls[0]!.init.keepalive).toBeUndefined();
  });

  it("saveDocRaw sends and returns base64 untouched", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 3, update: "BQUFBQ==" }));
    const result = await client(fetch).pages.saveDocRaw(ORG, PAGE, { update: "CQgH", stateVector: "ASoH" });
    expect(calls[0]!.init.method).toBe("POST");
    expect(bodyOf(calls[0]!)).toEqual({ update: "CQgH", stateVector: "ASoH" });
    expect(result).toEqual({ seq: 3, update: "BQUFBQ==" });
  });

  it("pullDoc saves an empty Yjs update with the caller's state vector", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 9, update: bytesToBase64(DIFF) }));
    const result = await client(fetch).pages.pullDoc(ORG, PAGE, VECTOR);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/doc`);
    expect(calls[0]!.init.method).toBe("POST");
    // [0, 0] is Y.encodeStateAsUpdate(new Y.Doc()).
    expect(bodyOf(calls[0]!)).toEqual({ update: "AAA=", stateVector: bytesToBase64(VECTOR) });
    expect(result.seq).toBe(9);
    expect(Array.from(result.update)).toEqual(Array.from(DIFF));
  });

  it("pullDoc without a state vector asks for the whole document", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 9, update: bytesToBase64(STATE) }));
    await client(fetch).pages.pullDoc(ORG, PAGE);
    expect(bodyOf(calls[0]!)).toEqual({ update: "AAA=" });
  });

  it("carries a megabyte of document both ways", async () => {
    const big = new Uint8Array(1_048_576);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) % 256;
    const { fetch, calls } = captureFetch(ok({ seq: 2, update: bytesToBase64(big) }));

    const result = await client(fetch).pages.saveDoc(ORG, PAGE, { update: big });

    const sent = bodyOf(calls[0]!) as { update: string };
    expect(sent.update.length).toBe(1_398_104);
    expect(sameBytes(base64ToBytes(sent.update), big)).toBe(true);
    expect(sameBytes(result.update, big)).toBe(true);
  });

  it("getBlocks returns the projection and its seq", async () => {
    const blocks = [
      { id: "b1", parentId: null, position: 0, depth: 0, type: "heading", props: { level: 1 }, text: "Title" },
      { id: "b2", parentId: "b1", position: 1, depth: 1, type: "paragraph", props: {}, text: "Body" },
    ];
    const { fetch, calls } = captureFetch(ok({ blocks, seq: 5 }));
    const result = await client(fetch).pages.getBlocks(ORG, PAGE);

    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/blocks`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(result).toEqual({ blocks, seq: 5 });
  });
});

// ---------------------------------------------------------------------------
// Favorites and recents
// ---------------------------------------------------------------------------

describe("PagesClient — favorites and recents", () => {
  const favorite = { page: page(PAGE), position: "a0", createdAt: "2026-12-10T10:00:00.000Z" };

  it("listFavorites reads /favorites", async () => {
    const { fetch, calls } = captureFetch(ok({ favorites: [favorite] }));
    const result = await client(fetch).pages.listFavorites(ORG);
    expect(calls[0]!.url).toBe(`${BASE}/favorites`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(result.favorites).toEqual([favorite]);
  });

  it("addFavorite PUTs with no body and no content-type", async () => {
    const { fetch, calls } = captureFetch(ok({ favorite }));
    const result = await client(fetch).pages.addFavorite(ORG, PAGE);
    expect(calls[0]!.url).toBe(`${BASE}/favorites/${PAGE}`);
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(headersOf(calls[0]!).get("content-type")).toBeNull();
    expect(result.favorite.position).toBe("a0");
  });

  it("removeFavorite DELETEs and reports whether anything was removed", async () => {
    const { fetch, calls } = captureFetch(ok({ pageId: PAGE, removed: false }));
    const result = await client(fetch).pages.removeFavorite(ORG, PAGE);
    expect(calls[0]!.url).toBe(`${BASE}/favorites/${PAGE}`);
    expect(calls[0]!.init.method).toBe("DELETE");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(result).toEqual({ pageId: PAGE, removed: false });
  });

  it("listRecents reads /recents, with limit when given", async () => {
    const recent = { page: page(PAGE), visitedAt: "2026-12-10T12:00:00.000Z" };
    const { fetch, calls } = captureFetch(ok({ recents: [recent] }));
    const pages = client(fetch).pages;

    const bare = await pages.listRecents(ORG);
    const limited = await pages.listRecents(ORG, { limit: 5 });

    expect(calls[0]!.url).toBe(`${BASE}/recents`);
    expect(calls[1]!.url).toBe(`${BASE}/recents?limit=5`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(bare.recents).toEqual([recent]);
    expect(limited.recents).toEqual([recent]);
  });
});

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

describe("PagesClient — typed errors", () => {
  const UPDATE = new Uint8Array([1, 2, 3]);

  it("saveDoc surfaces 409 conflict as ConflictError (send it again)", async () => {
    const { fetch } = captureFetch(failure("conflict", 409));
    const error = await client(fetch)
      .pages.saveDoc(ORG, PAGE, { update: UPDATE })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictError);
    expect(error).not.toBeInstanceOf(PageInTrashError);
    expect((error as ConflictError).code).toBe("conflict");
    expect((error as ConflictError).status).toBe(409);
    expect((error as ConflictError).requestId).toBe("req_err");
  });

  it("saveDoc surfaces 413 doc_too_large as DocTooLargeError with the limit", async () => {
    const { fetch } = captureFetch(failure("doc_too_large", 413, { maxBytes: 1_048_576 }));
    const error = await client(fetch)
      .pages.saveDoc(ORG, PAGE, { update: UPDATE })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DocTooLargeError);
    expect(error).toBeInstanceOf(KeeperError);
    expect(error).not.toBeInstanceOf(ConflictError);
    expect((error as DocTooLargeError).code).toBe("doc_too_large");
    expect((error as DocTooLargeError).status).toBe(413);
    expect((error as DocTooLargeError).maxBytes).toBe(1_048_576);
    expect((error as DocTooLargeError).name).toBe("DocTooLargeError");
  });

  it("DocTooLargeError.maxBytes is null when the server does not state it", async () => {
    const { fetch } = captureFetch(failure("doc_too_large", 413));
    const error = await client(fetch)
      .pages.saveDoc(ORG, PAGE, { update: UPDATE })
      .catch((e: unknown) => e);
    expect((error as DocTooLargeError).maxBytes).toBeNull();
  });

  it("a write to a trashed page is PageInTrashError, never a ConflictError", async () => {
    const { fetch } = captureFetch(failure("page_in_trash", 409));
    const error = await client(fetch)
      .pages.saveDoc(ORG, PAGE, { update: UPDATE })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PageInTrashError);
    expect(error).not.toBeInstanceOf(ConflictError);
    expect((error as PageInTrashError).status).toBe(409);
    expect((error as PageInTrashError).trashedRoot).toBeNull();
  });

  it("restore names the page to restore instead", async () => {
    const { fetch } = captureFetch(failure("page_in_trash", 409, { trashedRoot: OTHER }));
    await expect(client(fetch).pages.restore(ORG, PAGE)).rejects.toMatchObject({
      name: "PageInTrashError",
      code: "page_in_trash",
      trashedRoot: OTHER,
    });
  });

  it("a missing page and a denied one are the same NotFoundError", async () => {
    const { fetch } = captureFetch(failure("not_found", 404));
    const error = await client(fetch).pages.get(ORG, PAGE).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).code).toBe("not_found");
  });

  it("a move under a descendant is PageCycleError", async () => {
    const { fetch } = captureFetch(failure("page_cycle", 409));
    const error = await client(fetch)
      .pages.update(ORG, PAGE, { parentId: OTHER })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PageCycleError);
    expect(error).not.toBeInstanceOf(ConflictError);
    expect((error as PageCycleError).status).toBe(409);
  });

  it("purging a page that is not in the trash is a plain ConflictError", async () => {
    const { fetch } = captureFetch(failure("conflict", 409));
    await expect(client(fetch).pages.purge(ORG, PAGE)).rejects.toBeInstanceOf(ConflictError);
  });

  it("validation failures carry the fields", async () => {
    const { fetch } = captureFetch(
      failure("validation_failed", 422, { fields: { update: ["Must be a base64 Yjs update"] } }),
    );
    const error = await client(fetch)
      .pages.saveDocRaw(ORG, PAGE, { update: "!!" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fields).toEqual({ update: ["Must be a base64 Yjs update"] });
  });

  it("a rate-limited save reports when to send again", async () => {
    const { fetch } = captureFetch(
      failure(
        "rate_limited",
        429,
        { scope: "identity", retryAfterSeconds: 1 },
        { "retry-after": "1", "x-ratelimit-limit-identity": "240", "x-ratelimit-remaining-identity": "0" },
      ),
    );
    const error = await client(fetch)
      .pages.saveDoc(ORG, PAGE, { update: UPDATE })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterSeconds).toBe(1);
    expect((error as RateLimitError).scope).toBe("identity");
    expect((error as RateLimitError).identityWindow?.limit).toBe(240);
  });

  it("an expired session is UnauthenticatedError on every kind of call", async () => {
    const { fetch } = captureFetch(failure("unauthenticated", 401));
    const pages = client(fetch).pages;
    await expect(pages.list(ORG)).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(pages.getDoc(ORG, PAGE)).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(pages.addFavorite(ORG, PAGE)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it("getDoc rejects a state that is not base64", async () => {
    const { fetch } = captureFetch(ok({ state: "not base64 !!!", seq: 1 }));
    await expect(client(fetch).pages.getDoc(ORG, PAGE)).rejects.toBeInstanceOf(TypeError);
  });
});

// ---------------------------------------------------------------------------
// base64
// ---------------------------------------------------------------------------

describe("bytesToBase64 / base64ToBytes", () => {
  it("round-trips every byte value", () => {
    const all = new Uint8Array(256);
    for (let i = 0; i < 256; i++) all[i] = i;
    const encoded = bytesToBase64(all);
    expect(encoded).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(base64ToBytes(encoded)).toEqual(all);
  });

  it("matches the standard alphabet with padding", () => {
    expect(bytesToBase64(new Uint8Array([]))).toBe("");
    expect(bytesToBase64(new Uint8Array([0, 0]))).toBe("AAA=");
    expect(bytesToBase64(new Uint8Array([251, 255]))).toBe("+/8=");
    expect(bytesToBase64(new TextEncoder().encode("keeper"))).toBe("a2VlcGVy");
    expect(Array.from(base64ToBytes("+/8="))).toEqual([251, 255]);
    expect(base64ToBytes("")).toEqual(new Uint8Array([]));
  });

  it("encodes a subarray view, not its whole buffer", () => {
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9]);
    expect(bytesToBase64(backing.subarray(2, 5))).toBe("AQID");
  });

  it("throws a TypeError on input that is not base64", () => {
    expect(() => base64ToBytes("not base64 !!!")).toThrow(TypeError);
  });
});

// ---------------------------------------------------------------------------
// Files, seed guard and link previews (KF-3)
// ---------------------------------------------------------------------------

describe("PagesClient — files, seed and link previews", () => {
  const FILE_ID = "file_0123456789abcdef0123456789abcdef";

  it("uploadFile sends raw bytes with content-type, content-length and URI-encoded x-file-name", async () => {
    const publicFile = {
      id: FILE_ID,
      orgId: ORG,
      pageId: PAGE,
      name: "hello world.png",
      mime: "image/png",
      size: 4,
      kind: "image",
      url: `keeper://file/${FILE_ID}`,
      createdBy: "usr_1",
      createdAt: "2026-12-10T10:00:00.000Z",
    };
    const { fetch, calls } = captureFetch(ok({ file: publicFile }, null, 201));
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const res = await client(fetch).pages.uploadFile(ORG, PAGE, bytes, {
      name: "hello world.png",
      mime: "image/png",
    });

    expect(res.file).toEqual(publicFile);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/files`);
    expect(calls[0]!.init.method).toBe("POST");
    const h = headersOf(calls[0]!);
    expect(h.get("content-type")).toBe("image/png");
    expect(h.get("content-length")).toBe("4");
    expect(h.get("x-file-name")).toBe("hello%20world.png");
    expect(h.get("idempotency-key")).toBeNull();
  });

  it("uploadFile maps 413 file_too_large and 415 unsupported_media to typed errors", async () => {
    const { fetch: fetchTooLarge } = captureFetch(
      failure("file_too_large", 413, { maxBytes: 52_428_800 }),
    );
    const err1 = await client(fetchTooLarge)
      .pages.uploadFile(ORG, PAGE, new Uint8Array([1]), { mime: "image/png" })
      .catch((e: unknown) => e);
    expect(err1).toBeInstanceOf(FileTooLargeError);
    expect((err1 as FileTooLargeError).maxBytes).toBe(52_428_800);

    const { fetch: fetchBadMime } = captureFetch(failure("unsupported_media", 415));
    await expect(
      client(fetchBadMime).pages.uploadFile(ORG, PAGE, new Uint8Array([1])),
    ).rejects.toBeInstanceOf(UnsupportedMediaError);
  });

  it("getFile GETs /files/:fileId and returns downloadUrl and expiresAt", async () => {
    const payload = {
      file: {
        id: FILE_ID,
        orgId: ORG,
        pageId: PAGE,
        name: "pic.png",
        mime: "image/png",
        size: 10,
        kind: "image",
        url: `keeper://file/${FILE_ID}`,
        createdBy: "usr_1",
        createdAt: "2026-12-10T10:00:00.000Z",
      },
      downloadUrl: `https://api.test/v1/files/${FILE_ID}/content?exp=9999999999&sig=abc`,
      expiresAt: "2026-12-10T11:00:00.000Z",
    };
    const { fetch, calls } = captureFetch(ok(payload));
    const res = await client(fetch).pages.getFile(ORG, FILE_ID);
    expect(res).toEqual(payload);
    expect(calls[0]!.url).toBe(`${BASE}/files/${FILE_ID}`);
    expect(calls[0]!.init.method).toBe("GET");
  });

  it("seed POSTs /pages/:pageId/seed and returns seq", async () => {
    const { fetch, calls } = captureFetch(ok({ seq: 1 }));
    const res = await client(fetch).pages.seed(ORG, PAGE);
    expect(res).toEqual({ seq: 1 });
    expect(calls[0]!.url).toBe(`${BASE}/pages/${PAGE}/seed`);
    expect(calls[0]!.init.method).toBe("POST");
  });

  it("linkPreview POSTs /link-previews with url", async () => {
    const preview = {
      url: "https://example.com",
      title: "Example",
      description: "Desc",
      siteName: "Example",
    };
    const { fetch, calls } = captureFetch(ok({ preview }));
    const res = await client(fetch).pages.linkPreview(ORG, "https://example.com");
    expect(res).toEqual({ preview });
    expect(calls[0]!.url).toBe(`${BASE}/link-previews`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(bodyOf(calls[0]!)).toEqual({ url: "https://example.com" });
  });
});
