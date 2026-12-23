// keeper-release KR-15: a copy keeps the privacy of the page it was made
// from, for the person who made it.

import { BUILDER, OWNER, ORG_A, createWorld, pageUuid, type Actor, type World } from "./harness.js";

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
