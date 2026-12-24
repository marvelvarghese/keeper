// keeper-knowledge KE-1: a member's People, Companies and Tasks. Made under
// one restricted page, found again by id whatever they are called, and turned
// off by deleting them.

import { matchColumns } from "@saas/contracts/knowledge";
import { AGENT, BUILDER, OUTSIDER, OWNER, OWNER_KEY, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

type Roles = Record<"people" | "companies" | "tasks", { state: string; databaseId: string | null; title: string; columns: Record<string, string>; shared: boolean }>;
interface Knowledge {
  pageId: string | null;
  canSetUp: boolean;
  roles: Roles;
}

async function call(method: string, path: string, body?: unknown, actor: Actor = BUILDER) {
  return world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
}
async function ok<T = any>(method: string, path: string, body?: unknown, actor: Actor = BUILDER): Promise<T> {
  const res = await call(method, path, body, actor);
  expect([method, path, res.status, res.body.error]).toEqual([method, path, expect.any(Number), undefined]);
  return res.body.data as T;
}
const setUp = (body: unknown = {}, actor: Actor = BUILDER) => ok<Knowledge>("POST", "/knowledge", body, actor);
const now = (actor: Actor = BUILDER) => ok<Knowledge>("GET", "/knowledge", undefined, actor);
const shape = async (id: string, actor: Actor = BUILDER) => (await ok("GET", `/databases/${id}`, undefined, actor)).database as {
  title: string;
  properties: Array<{ id: string; name: string; type: string; config: Record<string, any> }>;
  views: Array<{ name: string; type: string; config: Record<string, any> }>;
};
const row = async (databaseId: string, title: string, values: Record<string, unknown> = {}) => (await ok("POST", `/databases/${databaseId}/rows`, { title, values })).page.id as string;

describe("making them", () => {
  test("nothing is made until asked, and asking says so", async () => {
    const k = await now();
    expect(k).toMatchObject({ pageId: null, canSetUp: true });
    expect(Object.values(k.roles).map((r) => [r.state, r.databaseId])).toEqual([["none", null], ["none", null], ["none", null]]);
    expect(world.database.count("kp_pages")).toBe(0);
  });

  test("three databases under one restricted page, with their columns, relations and views", async () => {
    const k = await setUp();
    expect(Object.values(k.roles).map((r) => [r.state, r.title, r.shared])).toEqual([["on", "People", false], ["on", "Companies", false], ["on", "Tasks", false]]);

    const people = await shape(k.roles.people.databaseId!);
    const companies = await shape(k.roles.companies.databaseId!);
    const tasks = await shape(k.roles.tasks.databaseId!);
    expect(people.properties.map((p) => [p.name, p.type])).toEqual([["Email", "email"], ["Company", "relation"], ["Role", "text"], ["Last met", "date"]]);
    expect(companies.properties.map((p) => [p.name, p.type])).toEqual([["Domain", "text"], ["People", "relation"], ["Tasks", "relation"], ["Last met", "date"]]);
    expect(tasks.properties.map((p) => [p.name, p.type])).toEqual([["Status", "status"], ["Due", "date"], ["Assignee", "person"], ["Person", "relation"], ["Company", "relation"], ["From", "url"]]);
    expect(people.views.map((v) => v.name)).toEqual(["Table", "Recently met"]);
    expect(tasks.views.map((v) => [v.name, v.type])).toEqual([["Open", "table"], ["Board", "board"], ["Calendar", "calendar"], ["All", "table"]]);

    // Every column the map names is the property it says, and none is missing.
    for (const [role, database] of [["people", people], ["companies", companies], ["tasks", tasks]] as const) {
      expect(Object.values(k.roles[role].columns).sort()).toEqual(database.properties.map((p) => p.id).sort());
    }
    // The page holds a word about itself and a link to each.
    const blocks = (await ok("GET", `/pages/${k.pageId}/blocks`)).blocks as Array<{ props: { pageLinks?: string[] } }>;
    expect(blocks.flatMap((b) => b.props.pageLinks ?? [])).toEqual([k.roles.people.databaseId, k.roles.companies.databaseId, k.roles.tasks.databaseId]);
  });

  test("the relations hold from both ends, and Open leaves out what is done", async () => {
    const { roles } = await setUp();
    const acme = await row(roles.companies.databaseId!, "Acme", { [roles.companies.columns.domain!]: "acme.example" });
    const ada = await row(roles.people.databaseId!, "Ada", { [roles.people.columns.company!]: [acme] });
    const statuses = (await shape(roles.tasks.databaseId!)).properties[0]!.config.options as Array<{ id: string }>;
    await row(roles.tasks.databaseId!, "Send the price", { [roles.tasks.columns.company!]: [acme], [roles.tasks.columns.person!]: [ada] });
    await row(roles.tasks.databaseId!, "Old", { [roles.tasks.columns.status!]: statuses.at(-1)!.id });
    const query = await ok("POST", `/databases/${roles.companies.databaseId}/query`, {});
    expect(query.rows[0].values[roles.companies.columns.people!]).toEqual([ada]);
    expect(query.rows[0].values[roles.companies.columns.tasks!]).toHaveLength(1);
    const open = (await shape(roles.tasks.databaseId!)).views[0]!.config;
    expect((await ok("POST", `/databases/${roles.tasks.databaseId}/query`, { filter: open.filter, sorts: open.sorts })).rows.map((r: { title: string }) => r.title)).toEqual(["Send the price"]);
  });

  test("no one else finds them: not the workspace's owner, by page, list, search or this route", async () => {
    const k = await setUp();
    await row(k.roles.people.databaseId!, "Zebedee Quill");
    for (const actor of [OWNER, OWNER_KEY, VIEWER, OUTSIDER]) {
      expect((await call("GET", `/pages/${k.pageId}`, undefined, actor)).status).toBe(404);
      expect((await call("GET", `/databases/${k.roles.people.databaseId}`, undefined, actor)).status).toBe(404);
    }
    expect((await ok("GET", "/search?q=Zebedee", undefined, OWNER)).results).toEqual([]);
    expect((await ok("GET", "/pages?parent=root", undefined, OWNER)).pages).toEqual([]);
    expect(await now(OWNER)).toMatchObject({ pageId: null, roles: { people: { state: "none" } } });
    // The audit log names none of it.
    const said = world.database.db.prepare(`SELECT description FROM events_audit_entries`).all() as Array<{ description: string }>;
    expect(said.filter((e) => /Knowledge|People|Zebedee/.test(e.description))).toEqual([]);
  });

  test("the pages are never there unrestricted, even for a moment", async () => {
    const seen: number[] = [];
    world.database.intercept = () => {
      seen.push(world.database.count("kp_pages", "parent_id IS NULL AND id NOT IN (SELECT page_id FROM kp_page_restrictions)"));
    };
    await setUp();
    expect(Math.max(...seen)).toBe(0);
  });

  test("twice, or twice at once, makes one set", async () => {
    const [a, b] = await Promise.all([setUp(), setUp()]);
    expect(await setUp()).toEqual(await now());
    expect(a.roles.people.databaseId).toBe(b.roles.people.databaseId);
    expect(world.database.count("kp_pages")).toBe(4);
    expect(world.database.count("kp_db_properties")).toBe(14);
    expect(Object.values((await now()).roles).map((r) => Object.keys(r.columns).length)).toEqual([4, 4, 6]);
  });

  test("one that stopped half way goes on where it was", async () => {
    let pages = 0;
    world.database.intercept = (sql) => {
      if (sql.includes("INSERT INTO kp_pages") && ++pages === 3) throw new Error("gone away");
    };
    expect((await call("POST", "/knowledge", {})).status).toBe(503);
    world.database.intercept = null;
    expect(world.database.count("kp_pages")).toBe(2);
    const k = await setUp();
    expect(world.database.count("kp_pages")).toBe(4);
    expect(Object.values(k.roles).map((r) => [r.state, Object.keys(r.columns).length])).toEqual([["on", 4], ["on", 4], ["on", 6]]);
  });

  test("one role at a time: the link to another is added when the other is made", async () => {
    const first = await setUp({ roles: ["people"] });
    expect(Object.keys(first.roles.people.columns)).toEqual(["email", "role", "lastMet"]);
    expect(first.roles.companies.state).toBe("none");
    const then = await setUp({ roles: ["companies"] });
    expect(Object.keys(then.roles.people.columns).sort()).toEqual(["company", "email", "lastMet", "role"]);
    expect(Object.keys(then.roles.companies.columns).sort()).toEqual(["domain", "lastMet", "people"]);
    expect(then.pageId).toBe(first.pageId);
    // And shown: a view that lists its columns lists this one too.
    expect((await shape(then.roles.people.databaseId!)).views[0]!.config.visible).toContain(then.roles.people.columns.company);
  });

  test("who may: a viewer sees it cannot, and a key, an agent or an outsider finds nothing", async () => {
    expect((await now(VIEWER)).canSetUp).toBe(false);
    expect((await call("POST", "/knowledge", {}, VIEWER)).status).toBe(403);
    for (const actor of [AGENT, OWNER_KEY, OUTSIDER]) {
      expect((await call("GET", "/knowledge", undefined, actor)).status).toBe(404);
      expect((await call("POST", "/knowledge", {}, actor)).status).toBe(404);
    }
    expect((await call("POST", "/knowledge", { roles: ["dogs"] })).status).toBe(422);
    expect((await call("PUT", "/knowledge/dogs", {})).status).toBe(404);
  });
});

describe("they are the member's to change", () => {
  test("renamed columns and databases are still found; a deleted column is left out", async () => {
    const { roles } = await setUp();
    await ok("PATCH", `/pages/${roles.people.databaseId}`, { title: "Humans" });
    await ok("PATCH", `/databases/${roles.people.databaseId}/properties/${roles.people.columns.email}`, { name: "Where to write" });
    await ok("DELETE", `/databases/${roles.people.databaseId}/properties/${roles.people.columns.lastMet}`);
    const after = (await now()).roles.people;
    expect(after).toMatchObject({ state: "on", title: "Humans" });
    expect(after.columns.email).toBe(roles.people.columns.email);
    expect(Object.keys(after.columns)).toEqual(["email", "company", "role"]);
  });

  test("a deleted database is off, others go on, and only asking makes another", async () => {
    const { roles, pageId } = await setUp();
    await ok("DELETE", `/pages/${roles.companies.databaseId}`);
    const off = await now();
    expect(off.roles.companies).toMatchObject({ state: "off", databaseId: null });
    expect(off.roles.people.state).toBe("on");
    // Its relation led there: nothing to fill until there is one again.
    expect(off.roles.people.columns.company).toBeUndefined();
    const again = await setUp({ roles: ["companies"] });
    expect(again.pageId).toBe(pageId);
    expect(again.roles.companies.databaseId).not.toBe(roles.companies.databaseId);
    const acme = await row(again.roles.companies.databaseId!, "Acme");
    await row(again.roles.people.databaseId!, "Ada", { [again.roles.people.columns.company!]: [acme] });
  });

  test("restored from the trash, it is on again", async () => {
    const { roles } = await setUp();
    await ok("DELETE", `/pages/${roles.tasks.databaseId}`);
    await ok("POST", `/pages/${roles.tasks.databaseId}/restore`);
    expect((await now()).roles.tasks).toEqual(roles.tasks);
  });

  test("the whole page deleted, then asked for again: a new page and new databases", async () => {
    const first = await setUp();
    await ok("DELETE", `/pages/${first.pageId}`);
    expect((await now()).pageId).toBeNull();
    const second = await setUp();
    expect(second.pageId).not.toBe(first.pageId);
    expect(Object.values(second.roles).map((r) => [r.state, Object.keys(r.columns).length])).toEqual([["on", 4], ["on", 4], ["on", 6]]);
  });

  test("stopped, the database stays and nothing new is made when it is turned on", async () => {
    const { roles } = await setUp();
    expect((await ok<Knowledge>("DELETE", "/knowledge/people")).roles.people).toMatchObject({ state: "off", databaseId: roles.people.databaseId });
    expect((await setUp({ roles: ["people"] })).roles.people).toEqual(roles.people);
    expect(world.database.count("kp_pages")).toBe(4);
    expect((await call("DELETE", "/knowledge/people", undefined, OWNER)).status).toBe(404);
  });

  test("shared says so, and what is made after the page was shared is still only the member's", async () => {
    const { pageId, roles } = await setUp({ roles: ["people"] });
    await ok("PUT", `/pages/${pageId}/grants`, { principal: { userId: OWNER.subjectId }, role: "view" });
    expect((await now()).roles.people.shared).toBe(true);
    expect((await call("GET", `/databases/${roles.people.databaseId}`, undefined, OWNER)).status).toBe(200);
    const after = await setUp();
    expect(after.roles.tasks.shared).toBe(false);
    expect((await call("GET", `/databases/${after.roles.tasks.databaseId}`, undefined, OWNER)).status).toBe(404);
  });
});

test("many set-ups at once make one of each", async () => {
  const all = await Promise.all(Array.from({ length: 12 }, () => setUp()));
  const ids = (k: Knowledge) => [k.roles.people.databaseId, k.roles.companies.databaseId, k.roles.tasks.databaseId];
  expect(new Set(all.map((k) => ids(k).join())).size).toBe(1);
  expect(world.database.count("kp_databases")).toBe(3);
});

describe("deleted for good", () => {
  test("one database, or the page with all of them: set up again, they are new ones", async () => {
    const first = await setUp();
    const purge = async (id: string) => {
      await ok("DELETE", `/pages/${id}`);
      await ok("DELETE", `/pages/${id}?permanent=1`);
    };
    await purge(first.roles.tasks.databaseId!);
    const second = await setUp();
    expect(second.roles.tasks).toMatchObject({ state: "on", shared: false });
    expect(second.roles.tasks.databaseId).not.toBe(first.roles.tasks.databaseId);
    expect(second.roles.people.databaseId).toBe(first.roles.people.databaseId);
    await row(second.roles.tasks.databaseId!, "A task");
    await purge(second.pageId!);
    const third = await setUp();
    for (const role of ["people", "companies", "tasks"] as const) {
      expect(third.roles[role].state).toBe("on");
      expect(third.roles[role].databaseId).not.toBe(second.roles[role].databaseId);
      expect((await call("GET", `/databases/${third.roles[role].databaseId}`)).status).toBe(200);
    }
  });
});

describe("a database the member already has", () => {
  async function contacts(opts: { restricted?: boolean; email?: boolean; actor?: Actor } = {}) {
    const actor = opts.actor ?? BUILDER;
    // A page only its member can open: what a builder has of those is under Knowledge.
    const parentId = opts.restricted === false || actor !== BUILDER ? null : ((await now()).pageId ?? (await setUp({ roles: ["tasks"] })).pageId);
    const id = (await ok("POST", "/pages", { title: "Contacts", kind: "database", parentId }, actor)).page.id as string;
    if (opts.email !== false) await ok("POST", `/databases/${id}/properties`, { name: "E-mail", type: "email" }, actor);
    await ok("POST", `/databases/${id}/properties`, { name: "Job title", type: "text" }, actor);
    if (opts.restricted !== false && !parentId) await ok("PUT", `/pages/${id}/restriction`, undefined, actor);
    return id;
  }

  test("is matched by its columns and linked to the others, from both ends", async () => {
    const before = await setUp({ roles: ["companies", "tasks"] });
    const id = await contacts();
    const k = await ok<Knowledge>("PUT", "/knowledge/people", { databaseId: id });
    expect(k.roles.people).toMatchObject({ state: "on", databaseId: id, title: "Contacts", shared: false });
    expect(Object.keys(k.roles.people.columns).sort()).toEqual(["company", "email", "role"]);
    expect(Object.keys(k.roles.companies.columns).sort()).toEqual(["domain", "lastMet", "people", "tasks"]);
    expect(Object.keys(k.roles.tasks.columns)).toContain("person");
    const acme = await row(before.roles.companies.databaseId!, "Acme");
    const ada = await row(id, "Ada", { [k.roles.people.columns.company!]: [acme] });
    const q = await ok("POST", `/databases/${before.roles.companies.databaseId}/query`, {});
    expect(q.rows[0].values[k.roles.companies.columns.people!]).toEqual([ada]);
    // Asked again, nothing is added twice.
    const count = world.database.count("kp_db_properties");
    expect(await ok("PUT", "/knowledge/people", { databaseId: id })).toEqual(k);
    expect(world.database.count("kp_db_properties")).toBe(count);
  });

  test("without a way to tell people apart it is refused, and so are columns that do not fit", async () => {
    await setUp({ roles: ["companies"] });
    const id = await contacts({ email: false });
    const refused = await call("PUT", "/knowledge/people", { databaseId: id });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body.error)).toContain("Email is needed");
    const other = await contacts();
    const status = (await shape(other)).properties.find((p) => p.type === "status")!.id;
    expect((await call("PUT", "/knowledge/people", { databaseId: other, columns: { email: status } })).status).toBe(422);
    const email = (await shape(other)).properties.find((p) => p.type === "email")!.id;
    expect((await call("PUT", "/knowledge/people", { databaseId: other, columns: { email, role: email } })).status).toBe(422);
    expect((await call("PUT", "/knowledge/people", { databaseId: other, columns: { constructor: email } })).status).toBe(422);
    expect((await now()).roles.people.state).toBe("none");
  });

  test("one others can open needs a yes, and one the member cannot edit is not found", async () => {
    const open = await contacts({ restricted: false });
    const refused = await call("PUT", "/knowledge/people", { databaseId: open });
    expect([refused.status, refused.body.error!.code]).toEqual([409, "database_shared"]);
    expect((await ok<Knowledge>("PUT", "/knowledge/people", { databaseId: open, allowShared: true })).roles.people).toMatchObject({ state: "on", shared: true });
    const theirs = await contacts({ actor: OWNER });
    expect((await call("PUT", "/knowledge/people", { databaseId: theirs })).status).toBe(404);
    expect((await call("PUT", "/knowledge/people", { databaseId: open, allowShared: true }, VIEWER)).status).toBe(404);
  });

  test("published on the web counts as shared", async () => {
    const id = await contacts();
    world.database.db.prepare(`INSERT INTO kp_public_links (page_id, org_id, slug, indexable, created_by, created_at) SELECT id, org_id, 'abc', 0, 'u', 'now' FROM kp_pages WHERE id = ?`).run(pageUuid(id));
    expect((await call("PUT", "/knowledge/people", { databaseId: id })).status).toBe(409);
  });

  test("one database cannot play two roles, and access lost turns it off", async () => {
    const { roles } = await setUp({ roles: ["people"] });
    expect((await call("PUT", "/knowledge/tasks", { databaseId: roles.people.databaseId })).status).toBe(422);
    const id = await contacts({ restricted: false, actor: OWNER });
    await ok("PUT", "/knowledge/people", { databaseId: id, allowShared: true });
    await ok("PUT", `/pages/${id}/restriction`, undefined, OWNER);
    expect((await now()).roles.people).toMatchObject({ state: "off", databaseId: null, title: "" });
  });
});

describe("matching columns", () => {
  const p = (id: string, name: string, type: string, target?: string) => ({ id, name, type: type as never, config: target ? { targetDatabaseId: target } : {} });
  test("by name before type, by another name, and a relation by where it leads", () => {
    expect(matchColumns("people", [p("1", "Work", "email"), p("2", "EMAIL", "email"), p("3", "Position", "text"), p("4", "Employer", "relation", "pg_c")], { companies: "pg_c" })).toEqual({ email: "2", company: "4", role: "3" });
  });
  test("a type that says it all is enough alone, but not when there are two", () => {
    expect(matchColumns("people", [p("1", "Work", "email")])).toEqual({ email: "1" });
    expect(matchColumns("people", [p("1", "Work", "email"), p("2", "Home", "email")])).toEqual({});
    expect(matchColumns("tasks", [p("1", "Start", "date"), p("2", "Employer", "relation", "pg_x")], { companies: "pg_c" })).toEqual({});
  });
});
