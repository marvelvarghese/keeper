// keeper-release KR-15: a copy keeps the privacy of the page it was made
// from, for the person who made it.

import { AGENT, BUILDER, OWNER, ORG_A, createWorld, pageUuid, type Actor, type World } from "./harness.js";

const GUEST: Actor = { subjectId: `usr_${"9".repeat(32)}`, subjectType: "user" };
const GUEST_EMAIL = { "x-actor-email": "guest@example.com" };

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = OWNER) {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect(res.status).toBeLessThan(300);
  return res.body.data;
}
const page = async (title: string, more: Record<string, unknown> = {}, actor: Actor = OWNER): Promise<string> => (await ok("POST", "/pages", { title, ...more }, actor)).page.id;
const restrict = (id: string, actor: Actor = OWNER) => ok("PUT", `/pages/${id}/restriction`, undefined, actor);
const mark = (id: string, actor: Actor = OWNER) => ok("PUT", `/pages/${id}/template`, undefined, actor);
const use = async (id: string, body: Record<string, unknown> = {}, actor: Actor = OWNER): Promise<string> => (await ok("POST", `/templates/${id}/use`, body, actor)).page.id;
const opens = async (id: string, actor: Actor): Promise<boolean> => (await world.call("GET", `/pages/${id}`, { actor })).status === 200;
const inside = async (id: string, actor: Actor = OWNER): Promise<Array<{ id: string; title: string }>> => (await ok("GET", `/pages?parent=${id}`, undefined, actor)).pages;
const restricted = (id: string) => world.database.count("kp_page_restrictions", `page_id = '${pageUuid(id)}'`) === 1;
const teamspace = async (access: string, actor: Actor = OWNER): Promise<string> => (await ok("POST", "/teamspaces", { name: "Team", access }, actor)).teamspace.id;

describe("a copy keeps the privacy of the page it was made from", () => {
  test("a restricted template: the copy and what is inside it are the copier's", async () => {
    const template = await page("Review");
    await page("Notes", { parentId: template });
    await restrict(template);
    await mark(template);
    const copy = await use(template);
    const [sub] = await inside(copy);
    expect(restricted(copy)).toBe(true);
    for (const id of [copy, sub!.id]) {
      expect(await opens(id, OWNER)).toBe(true);
      expect(await opens(id, BUILDER)).toBe(false);
    }
    // They may share it from there, as any page of theirs.
    await ok("PUT", `/pages/${copy}/grants`, { principal: { userId: BUILDER.subjectId }, role: "view" });
    expect(await opens(sub!.id, BUILDER)).toBe(true);
  });

  test("somebody it was shared with makes a copy of their own", async () => {
    const template = await page("Review");
    await restrict(template);
    await mark(template);
    await ok("PUT", `/pages/${template}/grants`, { principal: { userId: BUILDER.subjectId }, role: "view" });
    const copy = await use(template, {}, BUILDER);
    expect(await opens(copy, BUILDER)).toBe(true);
    expect(await opens(copy, OWNER)).toBe(false);
  });

  test("a template under a restricted page", async () => {
    const above = await page("Private");
    const template = await page("Review", { parentId: above });
    await restrict(above);
    await mark(template);
    const copy = await use(template);
    expect(await opens(copy, OWNER)).toBe(true);
    expect(await opens(copy, BUILDER)).toBe(false);
    // Beside the template it is for the same people already.
    const beside = await use(template, { parentId: above });
    expect(restricted(beside)).toBe(false);
    expect(await opens(beside, BUILDER)).toBe(false);
    // Under a page for others, it is not theirs.
    expect(await opens(await use(template, { parentId: await page("Open") }), BUILDER)).toBe(false);
  });

  test.each(["private", "closed"])("a template in a %s teamspace", async (access) => {
    const id = await teamspace(access);
    const home = await page("Home", { teamspaceId: id });
    const template = await page("Review", { teamspaceId: id });
    await mark(template);
    const copy = await use(template);
    expect(await opens(copy, OWNER)).toBe(true);
    expect(await opens(copy, BUILDER)).toBe(false);
    // Another teamspace is other people.
    const other = await page("Elsewhere", { teamspaceId: await teamspace(access) });
    expect(restricted(await use(template, { parentId: other }))).toBe(true);
    // In its own teamspace the team has it.
    expect(restricted(await use(template, { parentId: home }))).toBe(false);
  });

  test("a restricted page inside stays the copier's, wherever the copy goes", async () => {
    const template = await page("Review");
    const sub = await page("Notes", { parentId: template });
    await restrict(sub);
    await mark(template);
    const copy = await use(template);
    expect(restricted(copy)).toBe(false);
    expect(await opens(copy, BUILDER)).toBe(true);
    expect(await inside(copy, BUILDER)).toEqual([]);
    expect(await inside(copy)).toHaveLength(1);
  });

  test("a restricted database, with its rows", async () => {
    const id = await page("Reviews", { kind: "database" });
    await ok("POST", `/databases/${id}/rows`, { title: "One" });
    await restrict(id);
    await mark(id);
    const copy = await use(id);
    const rows = world.database.db.prepare(`SELECT id FROM kp_pages WHERE org_id = ? AND parent_id = ?`).all(ORG_A, pageUuid(copy)) as Array<{ id: string }>;
    expect(rows).toHaveLength(1);
    for (const made of [copy, `pg_${rows[0]!.id.replace(/-/g, "")}`]) {
      expect(await opens(made, OWNER)).toBe(true);
      expect(await opens(made, BUILDER)).toBe(false);
    }
  });

  test("its title stays out of the workspace's events", async () => {
    const template = await page("Review of Ada");
    await restrict(template);
    await mark(template);
    const copy = await use(template);
    const rows = world.database.db.prepare(`SELECT payload, subject_name FROM events_event_log WHERE type = 'template.used' AND subject_id = ?`).all(pageUuid(copy));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("Ada");
  });

  test("a template open to the workspace makes an open copy, in an open teamspace too", async () => {
    const template = await page("Weekly");
    await mark(template);
    const copy = await use(template);
    expect(restricted(copy)).toBe(false);
    expect(await opens(copy, BUILDER)).toBe(true);
    const inOpen = await page("Weekly", { teamspaceId: await teamspace("open") });
    await mark(inOpen);
    const second = await use(inOpen);
    expect(restricted(second)).toBe(false);
    expect(await opens(second, BUILDER)).toBe(true);
  });

  test("under a page shared with others than the template is, it is the copier's", async () => {
    const above = await page("Private");
    const template = await page("Review", { parentId: above });
    const shared = await page("For Ada", { parentId: above });
    const web = await page("On the web", { parentId: above });
    await restrict(above);
    await mark(template);
    await ok("PUT", `/pages/${shared}/grants`, { principal: { userId: BUILDER.subjectId }, role: "edit" });
    await ok("PUT", `/pages/${web}/public-link`, {});
    for (const parentId of [shared, web, await page("Below", { parentId: shared })]) {
      const copy = await use(template, { parentId });
      expect(restricted(copy)).toBe(true);
      expect(await opens(copy, BUILDER)).toBe(false);
    }
    // Shared with the same person, it goes to them again.
    await ok("PUT", `/pages/${template}/grants`, { principal: { userId: BUILDER.subjectId }, role: "view" });
    expect(await opens(await use(template, { parentId: shared }), BUILDER)).toBe(true);
  });

  test("under a page shared with somebody the restricted page is shared with too, it is for the same people", async () => {
    const above = await page("Private");
    const template = await page("Review", { parentId: above });
    const folder = await page("Folder", { parentId: above });
    await restrict(above);
    await mark(template);
    await ok("PUT", `/pages/${above}/grants`, { principal: { userId: BUILDER.subjectId }, role: "view" });
    await ok("PUT", `/pages/${folder}/grants`, { principal: { userId: BUILDER.subjectId }, role: "edit" });
    const copy = await use(template, { parentId: folder }, BUILDER);
    expect(restricted(copy)).toBe(false);
    for (const actor of [OWNER, BUILDER]) expect(await opens(copy, actor)).toBe(true);
  });

  test("a page in a database of a published page is not on the web, and nor is its copy", async () => {
    const above = await page("Private");
    const web = await page("On the web", { parentId: above });
    const table = await page("Table", { parentId: web, kind: "database" });
    const row = (await ok("POST", `/databases/${table}/rows`, { title: "One" })).page.id as string;
    const template = await page("Review", { parentId: row });
    await restrict(above);
    await ok("PUT", `/pages/${web}/public-link`, {});
    await mark(template);
    expect(restricted(await use(template, { parentId: web }))).toBe(true);
    expect(restricted(await use(template, { parentId: row }))).toBe(false);
  });

  test("a restricted page inside that everyone in the workspace may read is copied for them, and nobody else", async () => {
    const template = await page("Weekly");
    const sub = await page("Notes", { parentId: template });
    await restrict(sub);
    await ok("PUT", `/pages/${sub}/grants`, { principal: { workspace: true }, role: "view" });
    await mark(template);
    const folder = await page("Shared");
    await ok("PUT", `/pages/${folder}/grants`, { principal: { email: "guest@example.com" }, role: "edit" });
    const copy = await use(template, { parentId: folder });
    const [made] = await inside(copy);
    expect(restricted(made!.id)).toBe(true);
    expect(await opens(made!.id, BUILDER)).toBe(true);
    const asGuest = async (id: string) => (await world.call("GET", `/pages/${id}`, { actor: GUEST, headers: GUEST_EMAIL })).status;
    expect([await asGuest(copy), await asGuest(made!.id)]).toEqual([200, 404]);
    expect(await inside(await use(template, {}, AGENT), BUILDER)).toEqual([]);
    // Inside a copy that is the copier's, it is theirs too.
    await restrict(template);
    const [mine] = await inside(await use(template));
    expect(await opens(mine!.id, BUILDER)).toBe(false);
  });

  test("a database beside itself on a published page is for the same people", async () => {
    const above = await page("Private");
    const web = await page("On the web", { parentId: above });
    const table = await page("Table", { parentId: web, kind: "database" });
    await restrict(above);
    await ok("PUT", `/pages/${web}/public-link`, {});
    await mark(table);
    expect(restricted(await use(table, { parentId: web }))).toBe(false);
  });

  test("a page moved under a restricted one while it is copied is not copied", async () => {
    const template = await page("Weekly");
    const sub = await page("Notes", { parentId: template });
    const secret = await page("Private");
    await restrict(secret);
    await mark(template);
    let done = false;
    world.database.intercept = (sql) => {
      if (done || !sql.includes("INSERT INTO kp_pages")) return;
      done = true;
      world.database.db.prepare(`UPDATE kp_pages SET parent_id = ? WHERE id = ?`).run(pageUuid(secret), pageUuid(sub));
    };
    expect((await world.call("POST", `/templates/${template}/use`, { body: {} })).status).toBe(503);
    expect(done).toBe(true);
  });

  test("a restricted template everyone may read makes a copy everyone may open", async () => {
    const template = await page("Weekly");
    await restrict(template);
    await ok("PUT", `/pages/${template}/grants`, { principal: { workspace: true }, role: "view" });
    await mark(template);
    const copy = await use(template, {}, BUILDER);
    expect(restricted(copy)).toBe(false);
    expect(await opens(copy, OWNER)).toBe(true);
  });

  test.each(["the template", "a page inside"])("%s restricted while it is copied is not copied", async (which) => {
    const template = await page("Weekly");
    const sub = await page("Notes", { parentId: template });
    await mark(template);
    const at = pageUuid(which === "the template" ? template : sub);
    let done = false;
    world.database.intercept = (sql) => {
      if (done || !sql.includes("INSERT INTO kp_pages")) return;
      done = true;
      world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-23')`).run(at, ORG_A, OWNER.subjectId);
    };
    expect((await world.call("POST", `/templates/${template}/use`, { body: {} })).status).toBe(503);
    world.database.intercept = null;
    expect(done).toBe(true);
    // What was begun is in the trash, with none of the content.
    expect(world.database.count("kp_pages", "trashed_at IS NOT NULL")).toBe(2);
    expect(world.database.count("kp_pages", "trashed_at IS NULL")).toBe(2);
    expect(world.database.count("kp_page_docs", "page_id IN (SELECT id FROM kp_pages WHERE trashed_at IS NOT NULL)")).toBe(0);
  });

  test("through an agent, the copy is the member's", async () => {
    const template = await page("Review");
    await restrict(template);
    await mark(template);
    const { connection } = await ok("POST", "/agent-connections", { name: "Bot", access: "write" });
    const headers = { "x-agent-connection-id": connection.id as string };
    const used = await world.call("POST", `/templates/${template}/use`, { body: {}, headers });
    expect(used.status).toBe(201);
    const copy = used.body.data.page.id as string;
    expect((await world.call("GET", `/pages/${copy}`, { headers })).status).toBe(200);
    expect(await opens(copy, OWNER)).toBe(true);
    expect(await opens(copy, BUILDER)).toBe(false);
  });

  test("an API key copies an open template, and not a restricted one", async () => {
    const template = await page("Weekly");
    await mark(template);
    expect(await opens(await use(template, {}, AGENT), BUILDER)).toBe(true);
    await restrict(template);
    await ok("PUT", `/pages/${template}/grants`, { principal: { serviceId: AGENT.subjectId }, role: "view" });
    expect((await world.call("POST", `/templates/${template}/use`, { actor: AGENT, body: {} })).status).toBe(403);
  });

  test("a guest is not given a restricted page inside, and copies the rest", async () => {
    const template = await page("Weekly");
    const sub = await page("Notes", { parentId: template });
    await page("Open", { parentId: template });
    const folder = await page("Shared");
    await restrict(sub);
    await mark(template);
    for (const id of [template, sub, folder]) await ok("PUT", `/pages/${id}/grants`, { principal: { email: "guest@example.com" }, role: "edit" });
    const res = await world.call("POST", `/templates/${template}/use`, { actor: GUEST, headers: GUEST_EMAIL, body: { parentId: folder } });
    expect([res.status, res.body.data.copied]).toEqual([201, 2]);
  });

  test("a guest copies an open template, and not a restricted one", async () => {
    const template = await page("Weekly");
    const folder = await page("Shared");
    await mark(template);
    for (const id of [template, folder]) await ok("PUT", `/pages/${id}/grants`, { principal: { email: "guest@example.com" }, role: "edit" });
    const asGuest = () => world.call("POST", `/templates/${template}/use`, { actor: GUEST, headers: GUEST_EMAIL, body: { parentId: folder } });
    expect((await asGuest()).status).toBe(201);
    await restrict(template);
    const before = world.database.count("kp_pages");
    expect((await asGuest()).status).toBe(403);
    expect(world.database.count("kp_pages")).toBe(before);
  });
});
