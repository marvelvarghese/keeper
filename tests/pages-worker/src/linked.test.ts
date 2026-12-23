// keeper-knowledge KE-3: a person's or company's meetings and mentions.

import { BUILDER, OWNER, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
let people: { databaseId: string; columns: Record<string, string> };
let ada: string;
beforeEach(async () => {
  world = createWorld();
  people = (await ok("POST", "/knowledge", {})).roles.people;
  ada = (await ok("POST", `/databases/${people.databaseId}/rows`, { title: "Ada" })).page.id;
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = BUILDER, headers: Record<string, string> = {}): Promise<any> {
  const res = await world.call(method, path, { actor, headers, ...(body === undefined ? {} : { body }) });
  expect([method, path, res.body.error]).toEqual([method, path, undefined]);
  return res.body.data;
}
const page = async (title: string, actor: Actor = BUILDER, parentId: string | null = null) => (await ok("POST", "/pages", { title, parentId }, actor)).page.id as string;
const mention = (from: string, to = ada, actor: Actor = BUILDER) =>
  ok("POST", `/pages/${from}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "text", text: "with ", styles: {} }, { type: "pageLink", props: { pageId: to } }] }] }, actor);
/** What the fill writes (KE-2). */
const met = (meeting: string, at: string, row = ada) =>
  world.database.db.prepare(`INSERT INTO kp_row_page_links (org_id, row_id, page_id, kind, source, at) SELECT org_id, ?, id, 'meeting', 'fill', ? FROM kp_pages WHERE id = ? ON CONFLICT DO NOTHING`).run(pageUuid(row), at, pageUuid(meeting));
const linked = async (row = ada, actor: Actor = BUILDER, headers: Record<string, string> = {}) =>
  ((await ok("GET", `/pages/${row}/linked`, undefined, actor, headers)).links as Array<{ page: { title: string }; kind: string; at: string }>).map((l) => [l.page.title, l.kind]);
const share = (id: string) => ok("PUT", `/pages/${id}/grants`, { principal: { userId: OWNER.subjectId }, role: "edit" });

test("meetings by when they were and mentions by when they changed, newest first, each page once", async () => {
  const [call, notes, later] = [await page("Call"), await page("Notes"), await page("Later call")];
  met(call, "2020-01-01T00:00:00.000Z");
  met(later, "2099-01-01T00:00:00.000Z");
  await mention(notes);
  await mention(call);
  await mention(call);
  expect(await linked()).toEqual([["Later call", "meeting"], ["Notes", "mention"], ["Call", "meeting"]]);
  await ok("DELETE", `/pages/${later}`);
  expect(await linked()).toEqual([["Notes", "mention"], ["Call", "meeting"]]);
});

test("a person can be found to be mentioned by name", async () => {
  const found = (await ok("GET", "/search?q=Ada")).results as Array<{ page: { id: string; kind: string } }>;
  expect(found.map((r) => r.page.id)).toEqual([ada]);
});

test("only what the reader can open, and nothing says there is more", async () => {
  await share(people.databaseId);
  const [open, theirs] = [await page("Open"), await page("Owner's", OWNER)];
  const secret = (await ok("GET", "/knowledge")).pageId as string;
  const own = await page("Private call", BUILDER, secret);
  await ok("PUT", `/pages/${theirs}/restriction`, undefined, OWNER);
  met(own, "2098-01-01T00:00:00.000Z");
  await mention(open);
  await mention(theirs, ada, OWNER);
  expect(await linked()).toEqual([["Private call", "meeting"], ["Open", "mention"]]);
  expect((await linked(ada, OWNER)).map(([t]) => t).sort()).toEqual(["Open", "Owner's"]);
  expect((await world.call("GET", `/pages/${ada}/linked`, { actor: VIEWER })).status).toBe(404);
});

test("a removed link is not put back, by a save, a new mention or the meeting being read again", async () => {
  const [call, notes] = [await page("Call"), await page("Notes")];
  met(call, "2020-01-01T00:00:00.000Z");
  await mention(notes);
  await mention(call);
  for (const id of [call, notes]) await ok("DELETE", `/pages/${ada}/linked/${id}`);
  expect(await linked()).toEqual([]);
  await mention(notes);
  met(call, "2020-01-01T00:00:00.000Z");
  expect(await linked()).toEqual([]);
  // The pages are as they were, and link to others as before.
  expect((await ok("GET", `/pages/${notes}`)).page.title).toBe("Notes");
  const bo = (await ok("POST", `/databases/${people.databaseId}/rows`, { title: "Bo" })).page.id;
  await mention(notes, bo);
  expect(await linked(bo)).toEqual([["Notes", "mention"]]);
});

test("who may remove one: someone who can edit the person; nothing is learned of a page they cannot see", async () => {
  const theirs = await page("Owner's", OWNER);
  const [there, nowhere] = [await world.call("DELETE", `/pages/${ada}/linked/${theirs}`, { actor: BUILDER }), await world.call("DELETE", `/pages/${ada}/linked/pg_${"0".repeat(32)}`, { actor: BUILDER })];
  expect([there.status, nowhere.status]).toEqual([200, 200]);
  expect(world.database.count("kp_row_page_links")).toBe(2);
  await ok("PUT", `/pages/${people.databaseId}/grants`, { principal: { userId: OWNER.subjectId }, role: "view" });
  expect((await world.call("DELETE", `/pages/${ada}/linked/${theirs}`, { actor: OWNER })).status).toBe(404);
  expect((await world.call("DELETE", `/pages/${ada}/linked/nonsense`, { actor: BUILDER })).status).toBe(404);
});

test("rows of other databases and pages have none", async () => {
  const db = (await ok("POST", "/pages", { title: "Bugs", kind: "database" })).page.id;
  const bug = (await ok("POST", `/databases/${db}/rows`, { title: "Bug" })).page.id;
  await mention(await page("Notes"), bug);
  expect(await ok("GET", `/pages/${bug}/linked`)).toEqual({ listed: false, links: [] });
  expect((await world.call("DELETE", `/pages/${bug}/linked/${db}`, { actor: BUILDER })).status).toBe(404);
  expect((await world.call("GET", `/pages/${db}/linked`, { actor: BUILDER })).status).toBe(404);
});

test("an agent kept to one page sees none of it, and one that reads removes nothing", async () => {
  const notes = await page("Notes");
  await mention(notes);
  const connect = async (body: object) => ({ "x-agent-connection-id": (await ok("POST", "/agent-connections", { name: "Agent", via: "token", ...body })).connection.id as string });
  expect((await world.call("GET", `/pages/${ada}/linked`, { actor: BUILDER, headers: await connect({ access: "read", rootPageId: notes }) })).status).toBe(404);
  const reader = await connect({ access: "read" });
  expect(await linked(ada, BUILDER, reader)).toEqual([["Notes", "mention"]]);
  expect((await world.call("DELETE", `/pages/${ada}/linked/${notes}`, { actor: BUILDER, headers: reader })).status).toBe(404);
  // Kept to the knowledge page: the person, but no page outside it.
  const inside = await connect({ access: "read", rootPageId: (await ok("GET", "/knowledge")).pageId });
  expect(await linked(ada, BUILDER, inside)).toEqual([]);
});
