// keeper-knowledge KE-8: the member's About me page, and finding a person or
// company as an agent does.

import { ABOUT_ME_MAX } from "@saas/contracts/knowledge";
import { BUILDER, OUTSIDER, OWNER, VIEWER, createWorld, type Actor, type World } from "./harness.js";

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
    expect((await ok("GET", "/knowledge")).about).toEqual({ pageId: null, use: false });
    expect(await text()).toBeNull();
    const made = await ok("PUT", "/knowledge/about", { use: false });
    const id = made.about.pageId as string;
    expect(made).toMatchObject({ about: { use: false }, roles: { people: { state: "none" }, tasks: { state: "none" } } });
    expect((await ok("GET", `/pages/${id}`)).page).toMatchObject({ title: "About me", parentId: made.pageId });
    for (const actor of [OWNER, VIEWER]) expect((await world.call("GET", `/pages/${id}`, { actor })).status).toBe(404);
    await write(id, "I run the pilot");
    expect(await text()).toBeNull();
    expect((await ok("PUT", "/knowledge/about", { use: true })).about).toEqual({ pageId: id, use: true });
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
    expect((await ok("GET", "/knowledge")).about).toEqual({ pageId: null, use: false });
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
