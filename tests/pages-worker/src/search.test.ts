// KS-2: GET /search and GET /pages/{id}/backlinks — ranked pages with a
// marker-delimited snippet and the block to open at, never outside the
// caller's workspace whatever the query says; and the pages linking here.

import { SEARCH_MARK_END, SEARCH_MARK_START } from "@saas/contracts/pages";
import { uuidFromPublicId } from "@saas/db/ids";
import { buildMatch, decodeSearchCursor, encodeSearchCursor, searchWords } from "@pages-worker/search";
import { ORG_A, ORG_B, ORG_B_PUBLIC, OUTSIDER, OWNER, VIEWER, createWorld, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(title: string, opts: { actor?: typeof OWNER; org?: string; parentId?: string } = {}): Promise<string> {
  const res = await world.call("POST", "/pages", {
    body: { title, ...(opts.parentId ? { parentId: opts.parentId } : {}) },
    ...(opts.actor ? { actor: opts.actor } : {}),
    ...(opts.org ? { org: opts.org } : {}),
  });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function write(pageId: string, blocks: unknown[], opts: { actor?: typeof OWNER; org?: string } = {}) {
  const res = await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks }, ...opts });
  expect(res.status).toBe(201);
}

async function search(q: string, opts: { actor?: typeof OWNER; org?: string; cursor?: string; headers?: Record<string, string> } = {}) {
  const params = new URLSearchParams({ q, ...(opts.cursor ? { cursor: opts.cursor } : {}) });
  return world.call("GET", `/search?${params}`, {
    ...(opts.actor ? { actor: opts.actor } : {}),
    ...(opts.org ? { org: opts.org } : {}),
    ...(opts.headers ? { headers: opts.headers } : {}),
  });
}

describe("the query", () => {
  test("is rebuilt from quoted words, the last a prefix, fenced by the organization", () => {
    const fence = `org:o${ORG_A.replace(/-/g, "")} AND {title body}:`;
    expect(buildMatch(ORG_A, "quarterly pla")).toBe(`${fence} ("quarterly" "pla"*)`);
    expect(buildMatch(ORG_A, `x OR org:o${ORG_B.replace(/-/g, "")}`)).toBe(`${fence} ("x" "OR" "org:o${ORG_B.replace(/-/g, "")}"*)`);
    expect(buildMatch(ORG_A, `he said "hi" NEAR(a b)`)).toBe(`${fence} ("he" "said" "hi" "NEAR(a" "b)"*)`);
    expect(buildMatch(ORG_A, "  - * ")).toBeNull();
    expect(searchWords("a b c d e f g h i j")).toHaveLength(8);
  });
  test("cursors round-trip and refuse what they did not issue", () => {
    for (const offset of [0, 60, 999, 10_000]) expect(decodeSearchCursor(encodeSearchCursor(offset))).toBe(offset);
    expect(new Set([1, 60, 999, 10_000].map((offset) => encodeSearchCursor(offset).length)).size).toBe(1);
    expect(decodeSearchCursor("nonsense")).toBeNull();
    expect(decodeSearchCursor(btoa(JSON.stringify({ s: -1 })))).toBeNull();
  });
});

describe("GET /search", () => {
  test("finds a word in the body, title first, with a marked snippet and the block to open at", async () => {
    const inBody = await createPage("Notes");
    await write(inBody, [
      { type: "paragraph", content: "nothing here" },
      { type: "paragraph", content: "the zeppelin launch window" },
    ]);
    const inTitle = await createPage("Zeppelin plan");
    const res = await search("zeppelin");
    expect(res.status).toBe(200);
    const results = res.body.data.results as Array<{ page: { id: string }; snippet: string; blockId: string | null }>;
    expect(results.map((r) => r.page.id)).toEqual([inTitle, inBody]);
    const body = results[1]!;
    expect(body.snippet).toContain(`${SEARCH_MARK_START}zeppelin${SEARCH_MARK_END}`);
    expect(body.snippet).not.toMatch(/</);
    const blocks = (await world.call("GET", `/pages/${inBody}/blocks`)).body.data.blocks as Array<{ id: string; text: string }>;
    expect(body.blockId).toBe(blocks.find((b) => b.text.includes("zeppelin"))!.id);
    expect(results[0]!.blockId).toBeNull();
  });

  test("a one-letter last word does not match the organization token (review)", async () => {
    const page = await createPage("Plain");
    await write(page, [{ type: "paragraph", content: "nothing to see" }]);
    expect((await search("o")).body.data.results).toEqual([]);
    expect((await search("nothing o")).body.data.results).toEqual([]);
  });

  test("opens at the block holding the word, whatever punctuation was typed with it", async () => {
    const page = await createPage("Doc");
    await write(page, [{ type: "paragraph", content: "a" }, { type: "paragraph", content: "the budget." }]);
    const res = await search("budget,");
    const blocks = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{ id: string; text: string }>;
    expect(res.body.data.results[0].blockId).toBe(blocks.find((b) => b.text.includes("budget"))!.id);
  });

  test("matches a prefix of the last word, and finds a word typed a moment ago", async () => {
    const page = await createPage("Log");
    await write(page, [{ type: "paragraph", content: "hippopotamus" }]);
    expect((await search("hippo")).body.data.results).toHaveLength(1);
  });

  test("never leaves the caller's workspace, whatever the query says", async () => {
    const other = await createPage("Secret", { actor: OUTSIDER, org: ORG_B_PUBLIC });
    await write(other, [{ type: "paragraph", content: "classified marmoset" }], { actor: OUTSIDER, org: ORG_B_PUBLIC });
    const mine = await createPage("Mine");
    await write(mine, [{ type: "paragraph", content: "a marmoset too" }]);
    const ids = (q: string) => search(q).then((r) => (r.body.data.results as Array<{ page: { id: string } }>).map((x) => x.page.id));
    expect(await ids("marmoset")).toEqual([mine]);
    expect(await ids(`x OR org:o${ORG_B.replace(/-/g, "")}`)).toEqual([]);
    expect(await ids(`marmoset OR classified`)).toEqual([]);
    expect(await ids(`* org:o${ORG_B.replace(/-/g, "")} classified`)).toEqual([]);
    // The other workspace's owner finds theirs, and not ours.
    const theirs = await search("marmoset", { actor: OUTSIDER, org: ORG_B_PUBLIC });
    expect((theirs.body.data.results as Array<{ page: { id: string } }>).map((x) => x.page.id)).toEqual([other]);
  });

  test("leaves pages in the trash out", async () => {
    const page = await createPage("Gone");
    await write(page, [{ type: "paragraph", content: "axolotl" }]);
    expect((await world.call("DELETE", `/pages/${page}`)).status).toBe(200);
    expect((await search("axolotl")).body.data.results).toEqual([]);
  });

  test("pages 20 at a time with a cursor", async () => {
    for (let i = 0; i < 23; i += 1) {
      const p = await createPage(`Page ${i}`);
      await write(p, [{ type: "paragraph", content: `common word ${i}` }]);
    }
    const first = await search("common");
    expect(first.body.data.results).toHaveLength(20);
    const cursor = first.body.data.nextCursor as string;
    expect(cursor).toEqual(expect.any(String));
    const second = await search("common", { cursor });
    expect(second.body.data.results).toHaveLength(3);
    expect(second.body.data.nextCursor).toBeNull();
    const all = [...first.body.data.results, ...second.body.data.results].map((r: { page: { id: string } }) => r.page.id);
    expect(new Set(all).size).toBe(23);
    for (const cursor of ["bad", encodeSearchCursor(20), `${first.body.data.nextCursor as string}x`]) expect((await search("common", { cursor })).status).toBe(422);
    // Sealed for this workspace's search: it says nothing, and is good nowhere else.
    expect(cursor).toMatch(/^c1\./);
    expect(decodeSearchCursor(cursor)).toBeNull();
    expect((await world.call("GET", `/trash?cursor=${encodeURIComponent(cursor)}`)).status).toBe(422);
  });

  test("an empty query finds nothing; an outsider gets 404; a viewer may search", async () => {
    expect((await search("   ")).body.data).toEqual({ results: [], nextCursor: null });
    expect((await search("x", { actor: OUTSIDER })).status).toBe(404);
    expect((await search("x", { actor: VIEWER })).status).toBe(200);
  });

  test("an agent confined to a page tree finds only pages inside it", async () => {
    const root = await createPage("Root");
    const inside = await createPage("Inside", { parentId: root });
    const outside = await createPage("Outside");
    await write(inside, [{ type: "paragraph", content: "wombat" }]);
    await write(outside, [{ type: "paragraph", content: "wombat" }]);
    const conn = await world.call("POST", "/agent-connections", { body: { name: "Scoped", access: "read", rootPageId: root } });
    expect(conn.status).toBe(201);
    const res = await search("wombat", { headers: { "x-agent-connection-id": conn.body.data.connection.id as string } });
    expect((res.body.data.results as Array<{ page: { id: string } }>).map((r) => r.page.id)).toEqual([inside]);
  });
});

describe("GET /pages/{id}/backlinks", () => {
  test("lists the live pages of the workspace that link to the page", async () => {
    const target = await createPage("Target");
    const a = await createPage("A");
    const b = await createPage("B");
    const gone = await createPage("Gone");
    await write(a, [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: target } }] }]);
    await write(b, [{ type: "paragraph", content: [{ type: "link", href: `/w/acme/p/${target}`, content: "see" }] }]);
    await write(gone, [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: target } }] }]);
    expect((await world.call("DELETE", `/pages/${gone}`)).status).toBe(200);
    const res = await world.call("GET", `/pages/${target}/backlinks`);
    expect(res.status).toBe(200);
    expect((res.body.data.pages as Array<{ id: string }>).map((p) => p.id).sort()).toEqual([a, b].sort());
    expect((await world.call("GET", `/pages/${a}/backlinks`)).body.data.pages).toEqual([]);
  });

  test("answers 404 to an outsider and for a page of another workspace", async () => {
    const target = await createPage("Target");
    expect((await world.call("GET", `/pages/${target}/backlinks`, { actor: OUTSIDER })).status).toBe(404);
    const theirs = await createPage("Theirs", { actor: OUTSIDER, org: ORG_B_PUBLIC });
    expect((await world.call("GET", `/pages/${theirs}/backlinks`, { actor: OWNER })).status).toBe(404);
  });
});

describe("GET /search?only=meetings (KG-32)", () => {
  type Hit = { page: { id: string; title: string }; snippet: string };
  const find = async (q: string, actor = OWNER) => {
    const res = await world.call("GET", `/search?${new URLSearchParams({ q, only: "meetings" })}`, { actor });
    expect(res.status).toBe(200);
    return res.body.data as { results: Hit[]; nextCursor: string | null };
  };
  const found = async (q: string, actor = OWNER) => (await find(q, actor)).results.map((r) => r.page.title);
  const uuid = (pageId: string) => uuidFromPublicId(pageId, "pg")!;
  function hold(pageId: string, org = ORG_A) {
    world.database.db
      .prepare(`INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, created_at, updated_at) VALUES (?, ?, ?, 'ready', ?, '2026-12-01', '2026-12-01')`)
      .run(crypto.randomUUID(), org, uuid(pageId), OWNER.subjectId);
  }
  function restrict(pageId: string) {
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-01')`).run(uuid(pageId), ORG_A, OWNER.subjectId);
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'full', ?, '2026-12-01', '2026-12-01')`)
      .run(crypto.randomUUID(), ORG_A, uuid(pageId), OWNER.subjectId, OWNER.subjectId);
  }

  test("finds a meeting by its title and its notes, and no other page", async () => {
    const byTitle = await createPage("Zeppelin review");
    const byNotes = await createPage("Tuesday");
    await write(byNotes, [{ type: "paragraph", content: "the zeppelin launch window" }]);
    await createPage("Zeppelin plan");
    [byTitle, byNotes].forEach((id) => hold(id));
    expect(await found("zeppelin")).toEqual(["Zeppelin review", "Tuesday"]);
    expect((await search("zeppelin")).body.data.results).toHaveLength(3);
  });

  test("finds one however many ordinary pages match better", async () => {
    const meeting = await createPage("Tuesday");
    await write(meeting, [{ type: "paragraph", content: "we also spoke of the zeppelin at some length and of much else besides" }]);
    hold(meeting);
    for (let i = 0; i < 65; i++) await createPage("Zeppelin");
    expect(await found("zeppelin")).toEqual(["Tuesday"]);
  });

  test("answers the same whether hidden meetings match or not, and never with a cursor", async () => {
    for (let i = 0; i < 25; i++) hold(await createPage(`Zeppelin open ${i}`));
    const open = await find("zeppelin", VIEWER);
    expect([open.results.length, open.nextCursor]).toEqual([20, null]);

    const few = await createPage("Airship");
    hold(few);
    const before = await find("airship", VIEWER);
    expect([before.results.length, before.nextCursor]).toEqual([1, null]);
    for (let i = 0; i < 70; i++) {
      const id = await createPage("Airship");
      hold(id);
      restrict(id);
    }
    const after = await find("airship", VIEWER);
    expect([after.results.map((r) => r.page.id), after.nextCursor]).toEqual([[few], null]);
  });

  test("refuses another value, and a cursor", async () => {
    for (const query of ["only=pages", "only=", `only=meetings&cursor=${encodeSearchCursor(20)}`]) {
      expect([query, (await world.call("GET", `/search?q=x&${query}`)).status]).toEqual([query, 422]);
    }
  });
});
