// KS-6: three leak tests that guard the access function's callers in CI.
// Each restricts a page through the real route (KS-7), then asks every way
// in, as someone it was not shared with, and expects to learn nothing.
//
//   tree    — tree, all pages, title search, breadcrumbs, recents,
//             favourites, trash and backlinks
//   search  — a word only in the restricted page, by title, body and FTS
//             syntax
//   MCP     — the requests list_pages, search, get_page and query_database
//             send (apps/mcp-worker/src/pages-client.ts), with an agent
//             connection, outside access and outside the connection's root

import { BUILDER, ORG_B_PUBLIC, OUTSIDER, OWNER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
let rechecks: string[];
beforeEach(() => {
  world = createWorld();
  // The room re-check after a restriction (KS-5) answers like the sync worker.
  rechecks = [];
  world.env.SYNC_WORKER = {
    fetch: async (input: string) => {
      if (String(input).endsWith("/recheck")) rechecks.push(new URL(input).pathname);
      return Response.json({ ok: true });
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

async function createPage(title: string, opts: { parentId?: string; kind?: string; actor?: Actor } = {}): Promise<string> {
  const res = await world.call("POST", "/pages", {
    body: { title, ...(opts.parentId ? { parentId: opts.parentId } : {}), ...(opts.kind ? { kind: opts.kind } : {}) },
    ...(opts.actor ? { actor: opts.actor } : {}),
  });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function write(pageId: string, content: unknown): Promise<void> {
  const res = await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks: [{ type: "paragraph", content }] } });
  expect(res.status).toBe(201);
}

async function restrict(pageId: string): Promise<void> {
  expect((await world.call("PUT", `/pages/${pageId}/restriction`)).status).toBe(200);
}

const ids = (pages: Array<{ id: string }> | undefined) => (pages ?? []).map((p) => p.id);
const flat = (value: unknown) => JSON.stringify(value);

describe("KS-6 leak test: the tree", () => {
  test("a restricted page is absent from another member's tree, breadcrumbs, recents, favourites, trash and backlinks", async () => {
    const parent = await createPage("Parent");
    const secret = await createPage("Secret Quokkaplan", { parentId: parent });
    const below = await createPage("Below", { parentId: secret });
    const linker = await createPage("Linker");
    await write(linker, [{ type: "pageLink", props: { pageId: parent } }]);
    await write(secret, [{ type: "pageLink", props: { pageId: parent } }]);
    // The member opened and starred it while it was open to the workspace.
    expect((await world.call("GET", `/pages/${secret}`, { actor: BUILDER })).status).toBe(200);
    expect((await world.call("PUT", `/favorites/${secret}`, { actor: BUILDER })).status).toBeLessThan(300);
    await restrict(secret);

    const asMember = (path: string) => world.call("GET", path, { actor: BUILDER });

    // Tree: the parent's children, the top level, All pages.
    expect(ids((await asMember(`/pages?parent=${parent}`)).body.data.pages)).toEqual([]);
    expect(ids((await asMember("/pages")).body.data.pages)).not.toContain(secret);
    expect(ids((await asMember("/pages?all=1")).body.data.pages)).not.toEqual(expect.arrayContaining([secret]));
    expect(ids((await asMember("/pages?all=1")).body.data.pages)).not.toContain(below);
    expect((await asMember(`/pages?parent=${secret}`)).status).toBe(404);
    // Title search.
    expect(ids((await asMember("/pages?q=Quokka")).body.data.pages)).toEqual([]);
    // The page and the one under it: not found, not forbidden.
    expect((await asMember(`/pages/${secret}`)).status).toBe(404);
    expect((await asMember(`/pages/${below}`)).status).toBe(404);
    // Recents and favourites written before the restriction.
    expect(flat((await asMember("/recents")).body.data)).not.toContain(secret);
    expect(flat((await asMember("/favorites")).body.data)).not.toContain(secret);
    // Backlinks: the parent's list leaves the restricted linker out.
    expect(ids((await asMember(`/pages/${parent}/backlinks`)).body.data.pages)).toEqual([linker]);
    expect((await asMember(`/pages/${secret}/backlinks`)).status).toBe(404);

    // Breadcrumbs: a page below it shared with the member names nothing above it.
    expect((await world.call("PUT", `/pages/${below}/grants`, { body: { principal: { userId: BUILDER.subjectId }, role: "view" } })).status).toBe(200);
    const opened = await asMember(`/pages/${below}`);
    expect(opened.status).toBe(200);
    expect(flat(opened.body.data.breadcrumb)).not.toContain(secret);
    expect(flat(opened.body.data)).not.toContain("Quokkaplan");

    // Trash: once trashed, the member's trash does not show it or its title.
    expect((await world.call("DELETE", `/pages/${secret}`)).status).toBe(200);
    const trash = (await asMember("/trash")).body.data;
    expect(flat(trash)).not.toContain(secret);
    expect(flat(trash)).not.toContain("Quokkaplan");

    // The control: the owner, who restricted it, still sees it in the trash.
    expect(flat((await world.call("GET", "/trash")).body.data)).toContain(secret);
  });
});

describe("KS-6 leak test: search", () => {
  // Words that appear nowhere but in the restricted page.
  const TITLE_WORD = "Quokkaplan";
  const BODY_WORD = "zebracornium";

  let secret: string;
  beforeEach(async () => {
    const open = await createPage("Open notes");
    await write(open, "nothing to see");
    secret = await createPage(`${TITLE_WORD} review`);
    await write(secret, `the ${BODY_WORD} figures`);
    await restrict(secret);
  });

  const QUERIES = [
    TITLE_WORD,
    BODY_WORD,
    "zebra",
    "Quokk",
    `${BODY_WORD}*`,
    `"${BODY_WORD}"`,
    `title:${TITLE_WORD}`,
    `body:${BODY_WORD}`,
    `{title body}:${BODY_WORD}`,
    `${BODY_WORD} OR nothing`,
    `nothing OR ${BODY_WORD}`,
    `NEAR(${BODY_WORD} figures)`,
    `^${BODY_WORD}`,
    `${BODY_WORD} NOT x`,
    `org:* ${BODY_WORD}`,
    `"${BODY_WORD}" OR org:*`,
    `${BODY_WORD.toUpperCase()}`,
    `zébracornium`,
  ];

  test.each(QUERIES)("another member finds nothing for %j", async (q) => {
    const res = await world.call("GET", `/search?q=${encodeURIComponent(q)}`, { actor: BUILDER });
    expect(res.status).toBe(200);
    expect(flat(res.body.data)).not.toContain(secret);
    expect(flat(res.body.data)).not.toMatch(/quokkaplan|zebracornium/i);
    const titles = await world.call("GET", `/pages?q=${encodeURIComponent(q)}`, { actor: BUILDER });
    expect(flat(titles.body.data ?? {})).not.toContain(secret);
  });

  test("the owner, who holds full there, finds it (the words are searchable at all)", async () => {
    for (const q of [TITLE_WORD, BODY_WORD, "zebra"]) {
      const res = await world.call("GET", `/search?q=${encodeURIComponent(q)}`);
      expect([q, ids(res.body.data.results.map((r: { page: { id: string } }) => r.page))]).toEqual([q, [secret]]);
    }
  });

  test("someone in another workspace finds nothing, through any query", async () => {
    for (const q of QUERIES) {
      const res = await world.call("GET", `/search?q=${encodeURIComponent(q)}`, { actor: OUTSIDER, org: ORG_B_PUBLIC });
      expect(flat(res.body.data ?? {})).not.toContain(secret);
    }
  });
});

describe("KS-6 leak test: MCP", () => {
  /** A connection of `actor`, created as mcp-worker's connect flow does. */
  async function connect(actor: Actor, body: Record<string, unknown>): Promise<string> {
    const res = await world.call("POST", "/agent-connections", { actor, body: { name: "Agent", ...body } });
    expect(res.status).toBe(201);
    return res.body.data.connection.id as string;
  }

  /** The requests mcp-worker's four tools send, for a page and a database. */
  async function asTools(actor: Actor, connection: string, opts: { parent?: string; page: string; database: string; word: string }) {
    const headers = { "x-agent-connection-id": connection };
    const call = (method: string, path: string, body?: unknown) => world.call(method, path, { actor, headers, ...(body === undefined ? {} : { body }) });
    return {
      listTop: await call("GET", "/pages"),
      listParent: opts.parent ? await call("GET", `/pages?parent=${opts.parent}`) : null,
      searchFull: await call("GET", `/search?q=${encodeURIComponent(opts.word)}`),
      searchTitle: await call("GET", `/pages?q=${encodeURIComponent(opts.word)}&limit=20`),
      getPage: await call("GET", `/pages/${opts.page}`),
      getContent: await call("GET", `/pages/${opts.page}/content`),
      query: await call("POST", `/databases/${opts.database}/query`, {}),
    };
  }

  test("a member's connection sees nothing of a page restricted from the member", async () => {
    const parent = await createPage("Parent");
    const secret = await createPage("Hiddenword plans", { parentId: parent });
    await write(secret, "hiddenword body");
    const database = await createPage("Hiddenword table", { parentId: secret, kind: "database" });
    expect((await world.call("POST", `/databases/${database}/rows`, { body: { title: "Row hiddenword" } })).status).toBe(201);
    const connection = await connect(BUILDER, { access: "write" });
    // The control: before the restriction the connection opens and finds it.
    const before = await asTools(BUILDER, connection, { parent, page: secret, database, word: "hiddenword" });
    expect([before.getPage.status, before.query.status, before.searchFull.body.data.results.length > 0]).toEqual([200, 200, true]);
    await restrict(secret);

    const got = await asTools(BUILDER, connection, { parent, page: secret, database, word: "hiddenword" });
    expect(ids(got.listTop.body.data.pages)).not.toContain(secret);
    expect(ids(got.listParent!.body.data.pages)).toEqual([]);
    expect(got.searchFull.body.data.results).toEqual([]);
    expect(ids(got.searchTitle.body.data.pages)).toEqual([]);
    expect([got.getPage.status, got.getContent.status, got.query.status]).toEqual([404, 404, 404]);
    expect(flat(got)).not.toMatch(/hiddenword/i);
  });

  test("a connection confined to a root sees nothing outside it, though its member could", async () => {
    const root = await createPage("Agent root");
    const inside = await createPage("Inside", { parentId: root });
    const elsewhere = await createPage("Elsewhere outword");
    await write(elsewhere, "outword body");
    const database = await createPage("Outword table", { parentId: elsewhere, kind: "database" });
    expect((await world.call("POST", `/databases/${database}/rows`, { body: { title: "Row outword" } })).status).toBe(201);

    const connection = await connect(OWNER, { access: "read", rootPageId: root });
    const got = await asTools(OWNER, connection, { page: elsewhere, database, word: "outword" });
    expect(ids(got.listTop.body.data?.pages)).not.toContain(elsewhere);
    expect(got.searchFull.body.data.results).toEqual([]);
    expect(ids(got.searchTitle.body.data.pages)).toEqual([]);
    expect([got.getPage.status, got.getContent.status, got.query.status]).toEqual([404, 404, 404]);
    expect(flat(got)).not.toMatch(/outword/i);
    // Inside the root it still works.
    const own = await world.call("GET", `/pages/${inside}`, { actor: OWNER, headers: { "x-agent-connection-id": connection } });
    expect(own.status).toBe(200);
    // The owner, without the connection, sees the page.
    expect((await world.call("GET", `/pages/${elsewhere}`)).status).toBe(200);
  });
});

// ── The independent review of the access function (KS-6) ──────────────

/** Everything a cursor could say if someone decoded it. */
function decoded(cursor: string | null | undefined): string {
  if (!cursor) return "";
  try {
    return atob(cursor.replace(/^c1\./, "").replace(/-/g, "+").replace(/_/g, "/")).toLowerCase() + cursor.toLowerCase();
  } catch {
    return cursor.toLowerCase();
  }
}

describe("KS-6 review", () => {
  test("H1: walking the library's cursors in title order names no restricted page", async () => {
    await createPage("Aardvark notes");
    const secret = await createPage("Mmm hidden plans");
    await createPage("Zebra notes");
    await restrict(secret);
    const seen: string[] = [];
    const titles: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i += 1) {
      const res = await world.call("GET", `/pages?all=1&sort=title&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { actor: BUILDER });
      expect(res.status).toBe(200);
      titles.push(...(res.body.data.pages as Array<{ title: string }>).map((p) => p.title));
      cursor = res.body.meta?.cursor ?? null;
      seen.push(decoded(cursor));
      if (!cursor) break;
    }
    expect(titles).toEqual(["Aardvark notes", "Zebra notes"]);
    const all = seen.join(" ");
    expect(all).not.toContain("hidden plans");
    expect(all).not.toContain(pageUuid(secret));
  });

  test("H1: a cursor from one workspace or list is refused in another", async () => {
    await createPage("A");
    await createPage("B");
    const res = await world.call("GET", "/pages?all=1&limit=1");
    const cursor = res.body.meta!.cursor as string;
    expect((await world.call("GET", `/pages?limit=1&cursor=${encodeURIComponent(cursor)}`)).status).toBe(422);
    expect((await world.call("GET", `/pages?all=1&limit=1&cursor=${encodeURIComponent(cursor)}`, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(422);
  });

  test("L1: the tree's cursor names no hidden child", async () => {
    const parent = await createPage("Parent");
    const secret = await createPage("Hidden child", { parentId: parent });
    await createPage("Open child", { parentId: parent });
    await restrict(secret);
    const first = await world.call("GET", `/pages?parent=${parent}&limit=1`, { actor: BUILDER });
    expect(first.body.meta?.cursor).toBeTruthy();
    expect(decoded(first.body.meta?.cursor)).not.toContain(pageUuid(secret));
    const next = await world.call("GET", `/pages?parent=${parent}&limit=1&cursor=${encodeURIComponent(first.body.meta!.cursor!)}`, { actor: BUILDER });
    expect((next.body.data.pages as Array<{ title: string }>).map((p) => p.title)).toEqual(["Open child"]);
  });

  test("M1: All pages does not name a top-level page the member cannot open", async () => {
    const top = await createPage("Top secret root");
    const child = await createPage("Shared child", { parentId: top });
    await restrict(top);
    expect((await world.call("PUT", `/pages/${child}/grants`, { body: { principal: { userId: BUILDER.subjectId }, role: "view" } })).status).toBe(200);
    const res = await world.call("GET", "/pages?all=1", { actor: BUILDER });
    expect(ids(res.body.data.pages)).toContain(child);
    expect(flat(res.body.data)).not.toContain("Top secret root");
    // The root is the page itself (its parentId still names the hidden page: an id opens nothing).
    expect(res.body.data.pages[0].root).toEqual({ id: child, title: "Shared child" });
  });

  test("M2: a connection cannot be rooted at a page its member cannot open, and its listing never shows one", async () => {
    const top = await createPage("Root secret");
    await restrict(top);
    const res = await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "Agent", access: "read", rootPageId: top } });
    expect(res.status).toBe(404);
    // A connection rooted while the member could open it lists nothing once they cannot.
    const open = await createPage("Was open");
    const conn = await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "Agent", access: "read", rootPageId: open } });
    expect(conn.status).toBe(201);
    await restrict(open);
    const listed = await world.call("GET", "/pages", { actor: BUILDER, headers: { "x-agent-connection-id": conn.body.data.connection.id } });
    expect(flat(listed.body.data ?? {})).not.toContain("Was open");
  });

  test("M3: a guest sees no other guest's address in the access list", async () => {
    const page = await createPage("Shared");
    for (const email of ["me@example.com", "someone-else@example.com"]) {
      expect((await world.call("PUT", `/pages/${page}/grants`, { body: { principal: { email }, role: "view" } })).status).toBe(200);
    }
    const res = await world.call("GET", `/pages/${page}/access`, { actor: OUTSIDER, headers: { "x-actor-email": "me@example.com" } });
    expect(res.status).toBe(200);
    expect(flat(res.body.data)).not.toContain("someone-else@example.com");
    expect(flat(res.body.data)).toContain("me@example.com");
  });

  test("L2: moving a page into a restricted page re-checks its rooms at once", async () => {
    const secret = await createPage("Secret");
    const page = await createPage("Moving");
    await restrict(secret);
    rechecks.length = 0;
    expect((await world.call("PATCH", `/pages/${page}`, { body: { parentId: secret } })).status).toBe(200);
    expect(rechecks.some((p) => p.includes(page))).toBe(true);
  });

  test("L3: search gives no cursor that says hidden pages matched", async () => {
    const secret = await createPage("Secret folder");
    // More than the three rounds of 60 candidates one request reads.
    for (let i = 0; i < 181; i += 1) {
      const p = await createPage(`Note ${i}`, { parentId: secret });
      await write(p, "quasarword");
    }
    await restrict(secret);
    const res = await world.call("GET", "/search?q=quasarword", { actor: BUILDER });
    expect(res.body.data.results).toEqual([]);
    expect(res.body.data.nextCursor).toBeNull();
  }, 60_000);
});
