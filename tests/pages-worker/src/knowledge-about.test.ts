// keeper-knowledge KE-8: the member's About me page, and finding a person or
// company as an agent does.

import { ABOUT_ME_MAX } from "@saas/contracts/knowledge";
import { BUILDER, OUTSIDER, OWNER, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = BUILDER, headers: Record<string, string> = {}): Promise<any> {
  const res = await world.call(method, path, { actor, headers, ...(body === undefined ? {} : { body }) });
  expect([method, path, res.body.error]).toEqual([method, path, undefined]);
  return res.body.data;
}
const write = (page: string, text: string, actor: Actor = BUILDER) => ok("POST", `/pages/${page}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "text", text, styles: {} }] }] }, actor);

describe("About me", () => {
  const text = async (actor: Actor = BUILDER) => (await ok("POST", "/knowledge/about-text", {}, actor, { "x-internal-caller": "meetings-worker" })).text as string | null;

  test("made private and unread; read once the member says so, and not after they stop", async () => {
    expect((await ok("GET", "/knowledge")).about).toEqual({ pageId: null, use: false, shared: false });
    expect(await text()).toBeNull();
    const made = await ok("PUT", "/knowledge/about", { use: false });
    const id = made.about.pageId as string;
    expect(made).toMatchObject({ about: { use: false }, roles: { people: { state: "none" }, tasks: { state: "none" } } });
    expect((await ok("GET", `/pages/${id}`)).page).toMatchObject({ title: "About me", parentId: made.pageId });
    for (const actor of [OWNER, VIEWER]) expect((await world.call("GET", `/pages/${id}`, { actor })).status).toBe(404);
    await write(id, "I run the pilot");
    expect(await text()).toBeNull();
    expect((await ok("PUT", "/knowledge/about", { use: true })).about).toEqual({ pageId: id, use: true, shared: false });
    expect(await text()).toBe("I run the pilot");
    expect(await text(OWNER)).toBeNull();
    await write(id, "x".repeat(ABOUT_ME_MAX));
    expect(await text()).toHaveLength(ABOUT_ME_MAX);
    await ok("PUT", "/knowledge/about", { use: false });
    expect(await text()).toBeNull();
  });

  test("in the trash it is not read; making it again starts unread and in the same place", async () => {
    await ok("POST", "/knowledge", {});
    const home = (await ok("GET", "/knowledge")).pageId;
    const first = (await ok("PUT", "/knowledge/about", { use: true })).about.pageId as string;
    await write(first, "Old");
    await ok("DELETE", `/pages/${first}`);
    expect((await ok("GET", "/knowledge")).about).toEqual({ pageId: null, use: false, shared: false });
    expect(await text()).toBeNull();
    const again = await ok("PUT", "/knowledge/about", { use: false });
    expect(again.about.pageId).not.toBe(first);
    expect(again.pageId).toBe(home);
    // One that is there is found, not made twice.
    expect((await ok("PUT", "/knowledge/about", { use: true })).about.pageId).toBe(again.about.pageId);
  });

  test("in a Knowledge page the member opened to others, it is still only theirs", async () => {
    await ok("POST", "/knowledge", {});
    const home = (await ok("GET", "/knowledge")).pageId;
    await ok("PUT", `/pages/${home}/grants`, { principal: { userId: OWNER.subjectId }, role: "edit" });
    const id = (await ok("PUT", "/knowledge/about", { use: true })).about.pageId;
    expect((await world.call("GET", `/pages/${home}`, { actor: OWNER })).status).toBe(200);
    expect((await world.call("GET", `/pages/${id}`, { actor: OWNER })).status).toBe(404);
  });

  test("made first, it is still only theirs when they share or open Knowledge after", async () => {
    const made = await ok("PUT", "/knowledge/about", { use: true });
    const [id, home] = [made.about.pageId as string, made.pageId as string];
    await write(id, "Secretwords");
    const hidden = async () => {
      for (const actor of [OWNER, VIEWER]) {
        for (const path of [`/pages/${id}`, `/pages/${id}/content`, `/pages/${id}/versions`]) expect([path, (await world.call("GET", path, { actor })).status]).toEqual([path, 404]);
        expect(JSON.stringify((await world.call("GET", "/search?q=Secretwords", { actor })).body)).not.toContain(id);
        expect((await world.call("POST", `/pages/${id}/blocks`, { actor, body: { blocks: [{ type: "paragraph" }] } })).status).toBe(404);
      }
      expect(await text()).toBe("Secretwords");
    };
    await ok("PUT", `/pages/${home}/grants`, { principal: { userId: OWNER.subjectId }, role: "full" });
    expect((await world.call("GET", `/pages/${home}`, { actor: OWNER })).status).toBe(200);
    await hidden();
    await ok("DELETE", `/pages/${home}/restriction`);
    expect((await world.call("GET", `/pages/${home}`, { actor: VIEWER })).status).toBe(200);
    await hidden();
  });

  test("shared by the member themselves, it is not read: others may have written on it", async () => {
    const id = (await ok("PUT", "/knowledge/about", { use: true })).about.pageId as string;
    await write(id, "Mine");
    await ok("PUT", `/pages/${id}/grants`, { principal: { userId: OWNER.subjectId }, role: "edit" });
    await write(id, "Not mine", OWNER);
    expect(await text()).toBeNull();
    expect((await ok("GET", "/knowledge")).about).toEqual({ pageId: id, use: true, shared: true });
    await ok("DELETE", `/pages/${id}/restriction`);
    expect(await text()).toBeNull();
  });

  test("in a copy of Knowledge made as a template, it is only the copier's", async () => {
    const made = await ok("PUT", "/knowledge/about", { use: true });
    await write(made.about.pageId, "Secretwords");
    await write(made.pageId, "Openwords");
    await ok("PUT", `/pages/${made.pageId}/template`);
    const copy = (await ok("POST", `/templates/${made.pageId}/use`, {})).page.id as string;
    const seen = async (actor: Actor) => JSON.stringify((await world.call("GET", "/search?q=Secretwords", { actor })).body);
    // KR-15: Knowledge is private, so its copy is too until its maker opens it.
    expect((await world.call("GET", `/pages/${copy}`, { actor: OWNER })).status).toBe(404);
    await ok("DELETE", `/pages/${copy}/restriction`);
    expect((await world.call("GET", `/pages/${copy}`, { actor: OWNER })).status).toBe(200);
    for (const actor of [OWNER, VIEWER]) expect(await seen(actor)).not.toContain("pg_");
    expect((JSON.parse(await seen(BUILDER)).data.results as unknown[]).length).toBe(2);
    // The copy is a page like any other: it is not what Keeper reads.
    expect((await ok("GET", "/knowledge")).about.pageId).toBe(made.about.pageId);
  });

  test("on the web with Knowledge only when the member lifted its own restriction; the databases never are", async () => {
    await ok("POST", "/knowledge", {});
    const made = await ok("PUT", "/knowledge/about", { use: true });
    await write(made.about.pageId, "Mine");
    world.database.db.prepare(`INSERT INTO kp_public_links (org_id, page_id, slug, created_by, created_at) SELECT org_id, id, 'slug-1', 'u', created_at FROM kp_pages WHERE id = ?`).run(pageUuid(made.pageId));
    const now = await ok("GET", "/knowledge");
    expect([now.about.shared, now.roles.people.shared, now.roles.people.waiting]).toEqual([false, false, false]);
    expect(await text()).toBe("Mine");
    await ok("DELETE", `/pages/${made.about.pageId}/restriction`);
    expect((await ok("GET", "/knowledge")).about.shared).toBe(true);
    expect(await text()).toBeNull();
  });

  test("never cut in the middle of a character", async () => {
    const id = (await ok("PUT", "/knowledge/about", { use: true })).about.pageId as string;
    await write(id, `${"x".repeat(ABOUT_ME_MAX - 1)}🦊 and more`);
    expect(await text()).toBe("x".repeat(ABOUT_ME_MAX - 1));
  });

  test("refused: from the edge, a viewer who cannot make pages, outsiders, agents, nonsense", async () => {
    const at = "/knowledge/about";
    expect((await world.call("POST", "/knowledge/about-text", { actor: BUILDER, body: {} })).status).toBe(404);
    expect((await world.call("PUT", at, { actor: VIEWER, body: { use: true } })).status).toBe(403);
    expect((await world.call("PUT", at, { actor: OUTSIDER, body: { use: true } })).status).toBe(404);
    expect((await world.call("PUT", at, { actor: BUILDER, body: {} })).status).toBe(422);
    const conn = (await ok("POST", "/agent-connections", { name: "Bot", access: "write" })).connection.id;
    expect((await world.call("PUT", at, { actor: BUILDER, body: { use: true }, headers: { "x-agent-connection-id": conn } })).status).toBe(404);
  });
});

describe("finding someone", () => {
  type Role = { databaseId: string; columns: Record<string, string> };
  const find = async (q: string, actor: Actor = BUILDER, headers: Record<string, string> = {}, role = "people") =>
    (await ok("GET", `/knowledge/find?role=${role}&q=${encodeURIComponent(q)}`, undefined, actor, headers)).matches as Array<{ pageId: string; title: string; databaseTitle: string; values: Array<{ name: string; text: string }>; linked: Array<{ title: string; kind: string }> }>;
  const add = async (role: Role, title: string, values: Record<string, unknown>, actor: Actor = BUILDER) =>
    (await ok("POST", `/databases/${role.databaseId}/rows`, { title, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [role.columns[k]!, v])) }, actor)).page.id as string;
  let mine: Record<"people" | "companies", Role>;
  let ada: string;
  beforeEach(async () => {
    mine = (await ok("POST", "/knowledge", {})).roles;
    const acme = await add(mine.companies, "Acme", { domain: "acme.example" });
    ada = await add(mine.people, "Ada Lind", { email: "Ada@acme.example", role: "CTO", company: [acme] });
    await add(mine.people, "Bo 100%", { email: "bo@else.example" });
    const plan = (await ok("POST", "/pages", { title: "Plan" })).page.id;
    await ok("POST", `/pages/${plan}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: ada } }] }] });
  });

  test("by name, address or domain, in any case, with what is known and what they are linked to", async () => {
    for (const q of ["ada", "LIND", "ada@ACME.example", "acme.ex"]) expect((await find(q)).map((m) => m.pageId)).toEqual([ada]);
    expect(await find("ada")).toMatchObject([
      { title: "Ada Lind", databaseTitle: "People", values: [{ name: "Email", text: "Ada@acme.example" }, { name: "Company", text: "Acme" }, { name: "Role", text: "CTO" }], linked: [{ title: "Plan", kind: "mention" }] },
    ]);
    expect((await find("acme", BUILDER, {}, "companies"))[0]).toMatchObject({ title: "Acme", values: expect.arrayContaining([{ name: "People", text: "Ada Lind" }]) });
    // Signs that mean something in a search are only themselves.
    expect(await find("%")).toMatchObject([{ title: "Bo 100%" }]);
    expect(await find("a_a")).toEqual([]);
    expect(await find("nobody")).toEqual([]);
  });

  test("long words, and capitals SQLite does not know", async () => {
    const long = `${"Vereinigte ".repeat(7)}Werke`;
    const ids = [await add(mine.people, "Élodie Øst", {}), await add(mine.people, "Łukasz Nowak", {}), await add(mine.people, long, { email: `${"a".repeat(60)}@acme.example` })];
    for (const [q, i] of [["Élodie", 0], ["élodie øst", 0], ["ÉLODIE", 0], ["Łukasz Nowak", 1], ["łukasz", 1], [long, 2], [`${"A".repeat(60)}@acme.example`, 2]] as const) expect([q, (await find(q)).map((m) => m.pageId)]).toEqual([q, [ids[i]]]);
  });

  test("another member finds none of it; a teamspace's are found by those who can open them", async () => {
    expect(await find("ada", OWNER)).toEqual([]);
    const team = (await ok("POST", "/teamspaces", { name: "Sales", access: "private" })).teamspace.id;
    const { people } = (await ok("POST", `/knowledge?teamspace=${team}`, { roles: ["people"] })).roles as typeof mine;
    await add(people, "Ada of Sales", {});
    expect((await find("ada")).map((m) => m.title).sort()).toEqual(["Ada Lind", "Ada of Sales"]);
    expect(await find("ada", OWNER)).toEqual([]);
  });

  test("a connection finds what its member may open; one limited to a page only what is under it", async () => {
    const connect = async (rootPageId?: string) => ({ "x-agent-connection-id": (await ok("POST", "/agent-connections", { name: "Bot", access: "read", ...(rootPageId ? { rootPageId } : {}) })).connection.id as string });
    expect((await find("ada", BUILDER, await connect())).map((m) => m.pageId)).toEqual([ada]);
    const elsewhere = (await ok("POST", "/pages", { title: "Elsewhere" })).page.id;
    expect(await find("ada", BUILDER, await connect(elsewhere))).toEqual([]);
    // The tree that holds People, and not the page that mentions them.
    const inside = await find("ada", BUILDER, await connect((await ok("GET", "/knowledge")).pageId));
    expect(inside).toMatchObject([{ pageId: ada, linked: [] }]);
    // People alone: their company is outside it.
    const [only] = await find("ada", BUILDER, await connect(mine.people.databaseId));
    expect(only!.values.map((v) => v.name)).toEqual(["Email", "Role"]);
  });

  test("refused: outsiders, no words, another role", async () => {
    expect((await world.call("GET", "/knowledge/find?role=people&q=ada", { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("GET", "/knowledge/find?role=people&q=", { actor: BUILDER })).status).toBe(422);
    expect((await world.call("GET", "/knowledge/find?role=tasks&q=a", { actor: BUILDER })).status).toBe(422);
  });
});
