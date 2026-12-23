import { BUILDER, OUTSIDER, OWNER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

// KG-17: which of many pages the caller may read, for another Worker.

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function page(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}) } });
  const id = res.body.data.page.id as string;
  await world.call("POST", `/pages/${id}/blocks`, { body: { blocks: [{ type: "paragraph", content: `text of ${title}` }] } });
  return id;
}
const ask = (body: unknown, actor: Actor = BUILDER, extra: Record<string, unknown> = {}) =>
  world.call("POST", "/readable-pages", { actor, body, ...extra });

test("answers only the pages the caller may open, in the order asked", async () => {
  const open = await page("Open");
  const secret = await page("Secret");
  const under = await page("Under", secret);
  const last = await page("Last");
  world.database.db
    .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) SELECT id, org_id, ?, '2026-12-22' FROM kp_pages WHERE id = ?`)
    .run(OWNER.subjectId, pageUuid(secret));
  const missing = `pg_${"9".repeat(32)}`;
  const pageIds = [last, secret, under, missing, open];
  const res = await ask({ pageIds });
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual({ pageIds: [last, open] });

  const full = await ask({ pageIds, content: true });
  expect((full.body.data.pages as Array<{ pageId: string }>).map((p) => p.pageId)).toEqual([last, open]);
  expect(full.body.data.failed).toBe(0);
  expect(JSON.stringify(full.body)).toContain("text of Open");
  expect(JSON.stringify(full.body)).not.toMatch(/Secret|Under/);
});

test("answers an agent, a read-only one too, within its member's access and its root; never with content (KG-31)", async () => {
  const root = await page("Root");
  const inside = await page("Inside", root);
  const secret = await page("Secret", root);
  const outside = await page("Outside");
  world.database.db
    .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) SELECT id, org_id, ?, '2026-12-22' FROM kp_pages WHERE id = ?`)
    .run(OWNER.subjectId, pageUuid(secret));
  const pageIds = [outside, secret, inside, root];
  for (const access of ["read", "write"]) {
    const connect = async (rootPageId?: string) =>
      ({ headers: { "x-agent-connection-id": (await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "A", access, ...(rootPageId ? { rootPageId } : {}) } })).body.data.connection.id as string } });
    const [whole, confined] = [await connect(), await connect(root)];
    expect((await ask({ pageIds }, BUILDER, whole)).body.data).toEqual({ pageIds: [outside, inside, root] });
    expect((await ask({ pageIds }, BUILDER, confined)).body.data).toEqual({ pageIds: [inside, root] });
    expect((await ask({ pageIds: [root], content: true }, BUILDER, whole)).status).toBe(404);
  }
});

test("refuses strangers, unknown connections, other methods and bad lists", async () => {
  const open = await page("Open");
  expect((await ask({ pageIds: [open] }, OUTSIDER)).status).toBe(404);
  expect((await ask({ pageIds: [open] }, BUILDER, { headers: { "x-agent-connection-id": `agc_${"1".repeat(32)}` } })).status).toBe(404);
  expect((await world.call("GET", "/readable-pages")).status).toBe(405);
  expect((await ask({ pageIds: ["nope"] })).status).toBe(422);
  expect((await ask({})).status).toBe(422);
  expect((await ask({ pageIds: Array.from({ length: 11 }, () => open), content: true })).status).toBe(422);
});

// KH-2: the databases a member may read, for the chat.
describe("POST /readable-databases", () => {
  const databases = (body: unknown, actor: Actor = BUILDER, extra: Record<string, unknown> = {}) => world.call("POST", "/readable-databases", { actor, body, ...extra });
  async function database(title: string, property?: string, parentId?: string): Promise<string> {
    const id = (await world.call("POST", "/pages", { body: { title, kind: "database", ...(parentId ? { parentId } : {}) } })).body.data.page.id as string;
    if (property) expect((await world.call("POST", `/databases/${id}/properties`, { body: { name: property, type: "select", config: { options: [{ name: "Big" }] } } })).status).toBe(201);
    return id;
  }
  const titles = (res: { body: { data?: { databases: { title: string }[] } } }) => res.body.data!.databases.map((d) => d.title).sort();

  test("lists the ones the caller may open, by title or property, with their options", async () => {
    const secret = await page("Secret");
    await database("Hidden deals", "Size", secret);
    const deals = await database("Deals", "Size");
    await database("Books");
    await page("A page about deals");
    world.database.db
      .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) SELECT id, org_id, ?, '2026-12-22' FROM kp_pages WHERE id = ?`)
      .run(OWNER.subjectId, pageUuid(secret));
    expect(titles(await databases({}))).toEqual(["Books", "Deals"]);
    expect(titles(await databases({ query: "deals" }))).toEqual(["Deals"]);
    const bySize = await databases({ query: "size" });
    expect(titles(bySize)).toEqual(["Deals"]);
    expect(bySize.body.data.databases[0]).toMatchObject({ id: deals, properties: expect.arrayContaining([{ name: "Size", type: "select", options: ["Big"] }]) });
    expect(bySize.body.data.more).toBe(false);
    expect(titles(await databases({ query: "100%_" }))).toEqual([]);
  });

  test("refuses strangers, agents and a teamspace that is not one", async () => {
    expect((await databases({}, OUTSIDER)).status).toBe(404);
    const agent = (await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "A", access: "read" } })).body.data.connection.id as string;
    expect((await databases({}, BUILDER, { headers: { "x-agent-connection-id": agent } })).status).toBe(404);
    expect((await databases({ teamspaceId: "nope" })).status).toBe(422);
  });
});

test("search takes any of the words only when asked, and only when nothing open has them all (KH-2)", async () => {
  await page("Acme plan");
  await page("Contract list");
  const search = async (q: string) => ((await world.call("GET", `/search?${q}`, { actor: BUILDER })).body.data.results as Array<{ page: { title: string } }>).map((r) => r.page.title).sort();
  expect(await search("q=acme+contract")).toEqual([]);
  expect(await search("q=acme+contract&any=1")).toEqual(["Acme plan", "Contract list"]);
  expect(await search("q=acme+plan&any=1")).toEqual(["Acme plan"]);
  expect((await world.call("GET", "/search?q=x&teamspace=nope", { actor: BUILDER })).status).toBe(422);
});
