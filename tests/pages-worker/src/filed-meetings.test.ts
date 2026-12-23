// keeper-meetings KG-33: the app's tree leaves out the meetings at the top of
// the workspace's own section. In SQL, so a level is never short or empty with
// more behind it; and without the parameter nothing about the list changes.

import { BUILDER, ORG_A, ORG_B, OWNER, OUTSIDER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function page(title: string, opts: { parentId?: string; in?: string; actor?: Actor } = {}): Promise<string> {
  const res = await world.call("POST", "/pages", {
    actor: opts.actor ?? OWNER,
    body: { title, ...(opts.parentId ? { parentId: opts.parentId } : {}), ...(opts.in ? { teamspaceId: opts.in } : {}) },
  });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}
function hold(pageId: string, org: string = ORG_A): string {
  world.database.db
    .prepare(`INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, created_at, updated_at) VALUES (?, ?, ?, 'ready', ?, '2026-12-01', '2026-12-01')`)
    .run(crypto.randomUUID(), org, pageUuid(pageId), OWNER.subjectId);
  return pageId;
}
const meeting = async (title: string, opts: Parameters<typeof page>[1] = {}) => hold(await page(title, opts));
function restrict(pageId: string) {
  const db = world.database.db;
  db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-01')`).run(pageUuid(pageId), ORG_A, OWNER.subjectId);
  db.prepare(
    `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'full', ?, '2026-12-01', '2026-12-01')`,
  ).run(crypto.randomUUID(), ORG_A, pageUuid(pageId), OWNER.subjectId, OWNER.subjectId);
}

interface Listed {
  title: string;
  id: string;
  meeting?: true;
}
async function list(query: string, actor: Actor = OWNER): Promise<{ pages: Listed[]; cursor: string | null }> {
  const res = await world.call("GET", `/pages?${query}`, { actor });
  expect([query, res.status]).toEqual([query, 200]);
  return { pages: res.body.data.pages, cursor: (res.body.meta as { cursor: string | null }).cursor };
}
const titles = (l: { pages: Listed[] }) => l.pages.map((p) => p.title);
const TREE = "parent=root&teamspace=none&meetings=filed";

it("leaves out an unfiled meeting, and lists one under a page or in a teamspace, marked", async () => {
  const project = await page("Project");
  await meeting("Unfiled");
  await meeting("Kick-off", { parentId: project });
  await page("Notes", { parentId: project });
  const made = await world.call("POST", "/teamspaces", { actor: OWNER, body: { name: "Sales", access: "open" } });
  const sales = made.body.data.teamspace.id as string;
  await meeting("Pipeline", { in: sales });

  expect(titles(await list(TREE))).toEqual(["Project"]);
  expect((await list(`parent=${project}&meetings=filed`)).pages.map((p) => [p.title, p.meeting])).toEqual([["Kick-off", true], ["Notes", undefined]]);
  expect((await list(`parent=root&teamspace=${sales}&meetings=filed`)).pages.map((p) => [p.title, p.meeting])).toEqual([["Pipeline", true]]);
  // Every section at once: only the workspace's own unfiled ones go.
  expect(titles(await list("parent=root&meetings=filed")).sort()).toEqual(["Pipeline", "Project"]);
});

it("fills every page of a level when most of the top level is meetings", async () => {
  const pages: string[] = [];
  for (let i = 0; i < 60; i++) {
    if (i % 12 === 5) {
      pages.push(`Page ${i}`);
      await page(`Page ${i}`);
    } else await meeting(`Meeting ${i}`);
  }
  const seen: string[][] = [];
  let cursor: string | null = null;
  do {
    const next: Awaited<ReturnType<typeof list>> = await list(`${TREE}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    seen.push(titles(next));
    cursor = next.cursor;
  } while (cursor);
  expect(seen).toEqual([pages.slice(0, 2), pages.slice(2, 4), pages.slice(4)]);
});

it("is empty, with nothing behind it, when there are only meetings", async () => {
  for (let i = 0; i < 5; i++) await meeting(`Meeting ${i}`);
  expect(await list(`${TREE}&limit=2`)).toEqual({ pages: [], cursor: null });
});

it("without the parameter the list answers as it did: every page, and no mark", async () => {
  const project = await page("Project");
  await meeting("Unfiled");
  await meeting("Kick-off", { parentId: project });
  const before = await list("parent=root&teamspace=none");
  expect(titles(before)).toEqual(["Project", "Unfiled"]);
  expect(titles(await list("parent=root"))).toEqual(["Project", "Unfiled"]);
  for (const l of [before, await list(`parent=${project}`)]) for (const p of l.pages) expect(p).not.toHaveProperty("meeting");
  // The same bytes once the meetings are gone: nothing about them was in it.
  world.database.db.exec("DELETE FROM kg_meetings");
  expect(await list("parent=root&teamspace=none")).toEqual(before);
});

it("shows and hides by where the page is: moved under a page and out again", async () => {
  const project = await page("Project");
  const kickOff = await meeting("Kick-off");
  const move = async (body: object) => expect((await world.call("PATCH", `/pages/${kickOff}`, { actor: OWNER, body })).status).toBe(200);
  await move({ parentId: project });
  expect(titles(await list(`parent=${project}&meetings=filed`))).toEqual(["Kick-off"]);
  await move({ teamspaceId: null });
  expect(titles(await list(`parent=${project}&meetings=filed`))).toEqual([]);
  expect(titles(await list(TREE))).toEqual(["Project"]);
});

it("changes nobody's access: a member still opens an open meeting and not a restricted one, listed or not", async () => {
  const open = await meeting("Open");
  const closed = await meeting("Closed");
  const project = await page("Secret project");
  const filed = await meeting("Filed in it", { parentId: project });
  restrict(closed);
  restrict(project);
  const status = async (id: string, actor: Actor) => (await world.call("GET", `/pages/${id}`, { actor })).status;
  for (const query of [TREE, "parent=root&teamspace=none"]) {
    const theirs = await list(query, BUILDER);
    expect(JSON.stringify(theirs)).not.toMatch(/Closed|Secret|Filed/);
    expect([await status(open, BUILDER), await status(closed, BUILDER), await status(filed, BUILDER)]).toEqual([200, 404, 404]);
  }
  expect((await world.call("GET", `/pages?parent=${project}&meetings=filed`, { actor: BUILDER })).status).toBe(404);
  expect((await world.call("GET", `/pages?${TREE}`, { actor: OUTSIDER })).status).toBe(404);
});

it("does not take another workspace's meeting row for this one's", async () => {
  hold(await page("Ours"), ORG_B);
  expect(titles(await list(TREE))).toEqual(["Ours"]);
});

it("refuses any other value", async () => {
  for (const value of ["", "1", "all"]) expect([value, (await world.call("GET", `/pages?parent=root&meetings=${value}`)).status]).toEqual([value, 422]);
});

it("search for a page to put another under finds only pages the caller may change", async () => {
  await page("Plan A");
  const made = await world.call("POST", "/teamspaces", { actor: OWNER, body: { name: "Ours", access: "open" } });
  await page("Plan B", { in: made.body.data.teamspace.id });
  restrict(await page("Plan C"));
  const find = async (query: string, actor: Actor) =>
    ((await world.call("GET", `/search?q=plan${query}`, { actor })).body.data.results as Array<{ page: { title: string } }>).map((r) => r.page.title).sort();
  // The builder reads an open teamspace they are not in, and does not write there.
  expect(await find("", BUILDER)).toEqual(["Plan A", "Plan B"]);
  expect(await find("&can=edit", BUILDER)).toEqual(["Plan A"]);
  expect(await find("&can=edit", OWNER)).toEqual(["Plan A", "Plan B", "Plan C"]);
  expect((await world.call("GET", "/search?q=plan&can=full")).status).toBe(422);
});

it("search for a page to put another under is not filled by rows and databases, and has one page", async () => {
  await page("Acme rollout plan");
  for (let i = 0; i < 25; i++) {
    const id = await page("Acme");
    world.database.db.prepare(`UPDATE kp_pages SET kind = ? WHERE id = ?`).run(i % 5 ? "row" : "database", pageUuid(id));
  }
  const res = await world.call("GET", "/search?q=acme&can=edit");
  expect((res.body.data.results as Array<{ page: { title: string } }>).map((r) => r.page.title)).toEqual(["Acme rollout plan"]);
  expect(res.body.data.nextCursor).toBeNull();
  expect((await world.call("GET", "/search?q=acme")).body.data.results).toHaveLength(20);
  expect((await world.call("GET", "/search?q=acme&can=edit&cursor=eyJzIjoyMH0")).status).toBe(422);
});

it("a page's access says when it is on the web, by itself or by a page above, and not past a restriction", async () => {
  const site = await page("Site");
  const inside = await page("Inside", { parentId: site });
  const closed = await page("Closed", { parentId: site });
  const below = await page("Below", { parentId: closed });
  const other = await page("Other");
  world.database.db
    .prepare(`INSERT INTO kp_public_links (page_id, org_id, slug, indexable, created_by, created_at) VALUES (?, ?, ?, 0, ?, '2026-12-01')`)
    .run(pageUuid(site), ORG_A, "a".repeat(22), OWNER.subjectId);
  restrict(closed);
  const published = async (id: string) => (await world.call("GET", `/pages/${id}/access`, { actor: OWNER })).body.data.published;
  expect([await published(site), await published(inside), await published(closed), await published(below), await published(other)]).toEqual([true, true, false, false, false]);
});

it("a page's access says where the page is to a member, and neither that nor the web to an agent", async () => {
  const top = await page("Top");
  const inside = await page("Inside", { parentId: top });
  const access = async (id: string, headers: Record<string, string> = {}) => {
    const res = await world.call("GET", `/pages/${id}/access`, { actor: OWNER, headers });
    expect(res.status).toBe(200);
    return res.body.data;
  };
  expect([(await access(top)).place, (await access(inside)).place]).toEqual([
    { parentId: null, teamspaceId: null },
    { parentId: top, teamspaceId: null },
  ]);
  const made = await world.call("POST", "/agent-connections", { actor: OWNER, body: { name: "A", access: "read" } });
  const seen = await access(inside, { "x-agent-connection-id": made.body.data.connection.id as string });
  expect(seen).not.toHaveProperty("place");
  expect(seen).not.toHaveProperty("published");
});
