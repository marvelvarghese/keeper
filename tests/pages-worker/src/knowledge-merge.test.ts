// keeper-knowledge KE-7: what an independent review of merging and sharing
// found, as tests: nothing is lost, doubled or replaced without a word.

import { COVER_PRESETS } from "@saas/contracts/pages";
import { BUILDER, OUTSIDER, OWNER, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
let membersOf: Array<{ subjectId: string; email: string }>;
type Role = { databaseId: string; columns: Record<string, string> };
let mine: Record<"people" | "companies" | "tasks", Role>;
let sales: string;
beforeEach(async () => {
  world = createWorld();
  membersOf = [{ subjectId: BUILDER.subjectId, email: "bea@home.example" }, { subjectId: OWNER.subjectId, email: "olu@home.example" }];
  const membership = world.env.MEMBERSHIP_WORKER!;
  world.env.MEMBERSHIP_WORKER = {
    fetch: async (input: string, init?: RequestInit) => (init?.method === "GET" ? Response.json({ data: { members: membersOf }, meta: { cursor: null } }) : membership.fetch(input, init)),
  } as unknown as Fetcher;
  world.env.IDENTITY_WORKER = {
    fetch: async (_i: string, init?: RequestInit) => {
      const { userIds } = JSON.parse(String(init?.body)) as { userIds: string[] };
      return Response.json({ data: { users: membersOf.filter((m) => userIds.includes(m.subjectId)).map((m) => ({ id: m.subjectId, email: m.email, displayName: "" })) } });
    },
  } as unknown as Fetcher;
  mine = (await ok("POST", "/knowledge", {})).roles;
  sales = (await ok("POST", "/teamspaces", { name: "Sales", access: "open" })).teamspace.id;
  await ok("POST", `/teamspaces/${sales}/join`, undefined, OWNER);
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = BUILDER): Promise<any> {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect([method, path, res.body.error]).toEqual([method, path, undefined]);
  return res.body.data;
}
const refused = async (method: string, path: string, body?: unknown, actor: Actor = BUILDER) => {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  return [res.status, res.body.error?.code] as const;
};
const row = async (role: Role, title: string, values: Record<string, unknown> = {}, actor: Actor = BUILDER) =>
  (await ok("POST", `/databases/${role.databaseId}/rows`, { title, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [role.columns[k] ?? k, v])) }, actor)).page.id as string;
const rows = async (role: Role, actor: Actor = BUILDER) => (await ok("POST", `/databases/${role.databaseId}/query`, {}, actor)).rows as Array<{ id: string; title: string; values: Record<string, any> }>;
const team = async (actor: Actor = OWNER) => (await ok("GET", `/knowledge?teamspace=${sales}`, undefined, actor)).roles as typeof mine;
const write = (page: string, text: string, actor: Actor = BUILDER) => ok("POST", `/pages/${page}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "text", text, styles: {} }] }] }, actor);
const textOf = async (page: string, actor: Actor = BUILDER) => (await ok("GET", `/pages/${page}/content?format=markdown`, undefined, actor)).markdown as string;
const preview = (id: string) => ok("GET", `/pages/${id}/share?teamspace=${sales}`);
const share = (id: string, fields: string[], choices = {}) => ok("POST", `/pages/${id}/share`, { teamspaceId: sales, fields, choices });
const about = async (id: string, actor: Actor = BUILDER) => (await ok("GET", `/pages/${id}/linked`, undefined, actor)).about;

/** Ada of Acme, with everything about them that is the member's own. */
async function ada() {
  const acme = await row(mine.companies, "Acme", { domain: "acme.example" });
  const id = await row(mine.people, "Ada Lind", { email: "ada@acme.example", company: [acme], role: "Secretrole", lastMet: { start: "2026-12-01" } });
  await write(id, "Secretnote about the budget");
  const own = await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: "Secretcolumn", type: "text" });
  await ok("PATCH", `/pages/${id}/values`, { [own.property.id]: "Secretvalue" });
  await row(mine.tasks, "Secrettask", { person: [id], company: [acme] });
  const call = (await ok("POST", "/pages", { title: "Secretcall", parentId: (await ok("GET", "/knowledge")).pageId })).page.id as string;
  world.database.db.prepare(`INSERT INTO kp_row_page_links (org_id, row_id, page_id, kind, source, at) SELECT org_id, ?, id, 'meeting', 'fill', '2026-12-01T00:00:00.000Z' FROM kp_pages WHERE id = ?`).run(pageUuid(id), pageUuid(call));
  await write(call, "Secretwords");
  await ok("POST", `/pages/${call}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: id } }] }] });
  return { id, acme, call };
}


const C = () => mine.people.columns;
const count = async (p: string, re: RegExp, a: Actor = BUILDER) => ((await textOf(p, a)).match(re) ?? []).length;
const para = (t: string, children?: any[]) => ({ type: "paragraph", content: [{ type: "text", text: t, styles: {} }], ...(children ? { children } : {}) });
const fill = async (email: string, day: string, page?: string) => {
  const p = page ?? (await ok("POST", "/pages", { title: "Call" })).page.id;
  return world.call("POST", "/knowledge/fill", { actor: BUILDER, headers: { "x-internal-caller": "meetings-worker" }, body: { meetingPageId: p, endedAt: `${day}T10:00:00.000Z`, day, attendees: [{ name: "Ada", email }] } });
};

test("long and nested notes go over whole, once", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await ok("POST", `/pages/${other}/blocks`, { blocks: Array.from({ length: 50 }, (_, i) => para(`first${i}x`)) });
  for (let j = 0; j < 2; j++) await ok("POST", `/pages/${other}/blocks`, { blocks: Array.from({ length: 25 }, (_, i) => para(`n${j}_${i}`, [1, 2, 3, 4, 5].map((k) => para(`c${k}`)))) });
  const a = await refused("POST", `/pages/${keep}/merge/${other}`, {});
  expect([a[0], await count(keep, /first0x/g), await count(keep, /n1_24/g)]).toEqual([200, 1, 1]);
});
test("many small nested blocks are not too much", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  for (let j = 0; j < 2; j++) await ok("POST", `/pages/${other}/blocks`, { blocks: Array.from({ length: 25 }, (_, i) => para(`n${j}_${i}`, [1, 2, 3, 4, 5].map((k) => para(`c${k}`)))) });
  expect(await refused("POST", `/pages/${keep}/merge/${other}`, {})).toEqual([200, undefined]);
});
test("stopped at its start, nothing is doubled", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await write(other, "Only once");
  const db = world.database.db;
  db.exec(`CREATE TRIGGER stop BEFORE INSERT ON kp_row_merges BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  const a = await refused("POST", `/pages/${keep}/merge/${other}`, {});
  db.exec("DROP TRIGGER stop");
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  expect([a[0], await count(keep, /Only once/g)]).toEqual([503, 1]);
});
test("merged, undone, the copy deleted, merged again: the notes are copied again", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await write(other, "Precious");
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  await ok("POST", `/pages/${other}/restore`);
  const blocks = (await ok("GET", `/pages/${keep}/content`)).blocks as any[];
  for (const b of blocks) if (JSON.stringify(b).includes("Precious")) await ok("DELETE", `/pages/${keep}/blocks/${b.id}`);
  expect(await count(keep, /Precious/g)).toBe(0);
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  expect(await count(keep, /Precious/g)).toBe(1);
});
test("links the member cannot open are not dropped: the merge is refused", async () => {
  const led = (await ok("POST", "/teamspaces", { name: "Led", access: "open" }, OWNER)).teamspace.id;
  await ok("POST", `/teamspaces/${led}/join`);
  await ok("POST", `/knowledge?teamspace=${led}`, { roles: ["people", "companies"] }, OWNER);
  const there = (await ok("GET", `/knowledge?teamspace=${led}`, undefined, OWNER)).roles;
  const deals = (await ok("POST", "/pages", { kind: "database", title: "Deals", teamspaceId: led }, OWNER)).page.id;
  const open = (await ok("POST", "/pages", { kind: "database", title: "Open", teamspaceId: led }, OWNER)).page.id;
  const prop = (await ok("POST", `/databases/${there.people.databaseId}/properties`, { name: "Deals", type: "relation", config: { targetDatabaseId: deals } }, OWNER)).property.id;
  const one = (await ok("POST", `/databases/${there.people.databaseId}/properties`, { name: "Main", type: "relation", config: { targetDatabaseId: deals, limit: "one" } }, OWNER)).property.id;
  const into = (await ok("POST", `/databases/${deals}/properties`, { name: "Contact", type: "relation", config: { targetDatabaseId: there.people.databaseId } }, OWNER)).property.id;
  const keep = await row(there.people, "Ada", {}, OWNER);
  const other = await row(there.people, "Ada", {}, OWNER);
  const deal = (await ok("POST", `/databases/${deals}/rows`, { title: "Big deal", values: { [into]: [other] } }, OWNER)).page.id;
  await ok("PATCH", `/pages/${other}/values`, { [prop]: [deal], [one]: [deal] }, OWNER);
  const was = (await rows(there.people, OWNER)).find((r) => r.id === other)!;
  expect([was.values[prop], was.values[one]]).toEqual([[deal], [deal]]);
  await ok("PUT", `/pages/${deals}/restriction`, undefined, OWNER);
  const res = await refused("POST", `/pages/${keep}/merge/${other}`, {});
  const now = (await rows(there.people, OWNER)).find((r) => r.id === other)!;
  const d = (await ok("POST", `/databases/${deals}/query`, {}, OWNER)).rows[0];
  expect([res[0], now.values[prop], now.values[one], d.values[into]]).toEqual([409, [deal], [deal], [other]]);
  // Someone who can open them may.
  await ok("POST", `/pages/${keep}/merge/${other}`, {}, OWNER);
  const kept = (await rows(there.people, OWNER)).find((r) => r.id === keep)!;
  expect([kept.values[prop], kept.values[one], (await ok("POST", `/databases/${deals}/query`, {}, OWNER)).rows[0].values[into]]).toEqual([[deal], [deal], [keep]]);
});
test("whichever address stays, a meeting with the other finds the row", async () => {
  const keep = await row(mine.people, "Ada", { email: "ada@acme.example" });
  const other = await row(mine.people, "Ada", { email: "ada@else.example" });
  await ok("POST", `/pages/${keep}/merge/${other}`, { choices: { [C().email!]: "theirs" } });
  await fill("ada@acme.example", "2099-01-01");
  expect((await rows(mine.people)).map((r) => [r.id, r.values[C().email!]])).toEqual([[keep, "ada@else.example"]]);
});
test("a company of the same name, or other capitals, is a difference to choose", async () => {
  await ok("POST", `/knowledge?teamspace=${sales}`, { roles: ["people", "companies"] }, OWNER);
  const there = await team();
  const co = await row(there.companies, "Acme", { domain: "acme.test" }, OWNER);
  const theirs = await row(there.people, "ada LIND", { email: "ada@acme.example", role: "vp Sales", company: [co] }, OWNER);
  const acme = await row(mine.companies, "Acme", { domain: "acme.example" });
  const id = await row(mine.people, "Ada Lind", { email: "ada@acme.example", role: "VP sales", company: [acme] });
  expect((await preview(id)).fields.filter((f: { differs: boolean }) => f.differs).map((f: { key: string; mine: string; theirs: string }) => [f.key, f.mine, f.theirs])).toEqual([["title", "Ada Lind", "ada LIND"], ["company", "Acme (acme.example)", "Acme (acme.test)"], ["role", "VP sales", "vp Sales"]]);
  expect(await refused("POST", `/pages/${id}/share`, { teamspaceId: sales, fields: ["title", "role", "company"] })).toEqual([409, "choose_values"]);
  const now = (await rows(there.people, OWNER)).find((r) => r.id === theirs)!;
  expect([now.title, now.values[there.people.columns.role!], now.values[there.people.columns.company!]]).toEqual(["ada LIND", "vp Sales", [co]]);
});
test("mentions outlive the row that went", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  const plan = (await ok("POST", "/pages", { title: "Plan" })).page.id;
  await ok("POST", `/pages/${plan}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: other } }] }] });
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  await ok("DELETE", `/pages/${other}?permanent=1`);
  expect((await ok("GET", `/pages/${keep}/linked`)).links.map((l: any) => l.page.title)).toEqual(["Plan"]);
});
test("a restored row has its files back when the one that stayed is purged", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  const org = (world.database.db.prepare(`SELECT org_id o FROM kp_pages WHERE id = ?`).get(pageUuid(keep)) as any).o;
  world.database.db.prepare(`INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by, created_at) VALUES ('f1', ?, ?, 'k', 'a.png', 'image/png', 1, 'image', 'u', '2026-12-01')`).run(org, pageUuid(other));
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  await ok("POST", `/pages/${other}/restore`);
  await ok("DELETE", `/pages/${keep}`);
  await ok("DELETE", `/pages/${keep}?permanent=1`);
  expect((world.database.db.prepare(`SELECT deleted_at d FROM kp_files`).get() as any).d).toBeNull();
});
test("a value of an option that is gone does not stop it", async () => {
  const p = (await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: "Kind", type: "select", config: { options: [{ id: "opt_aaaaaaaa", name: "A", color: "gray" }, { id: "opt_bbbbbbbb", name: "B", color: "gray" }] } })).property;
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await ok("PATCH", `/pages/${other}/values`, { [p.id]: p.config.options[0].id });
  await ok("PATCH", `/databases/${mine.people.databaseId}/properties/${p.id}`, { config: { options: [p.config.options[1]] } });
  expect(await refused("POST", `/pages/${keep}/merge/${other}`, {})).toEqual([200, undefined]);
});
test("comments come along", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await write(other, "Noted");
  const b = ((await ok("GET", `/pages/${other}/content`)).blocks as any[]).find((x) => JSON.stringify(x).includes("Noted"));
  await ok("POST", `/pages/${other}/comments`, { blockId: b.id, body: "Remember this" });
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  expect(JSON.stringify(await ok("GET", `/pages/${keep}/comments?state=all`))).toContain("Remember this");
});
test("what was added after a stop comes along, the rest once", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await write(other, "Only once");
  const db = world.database.db;
  db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF trashed_at ON kp_pages WHEN NEW.trashed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  await refused("POST", `/pages/${keep}/merge/${other}`, {});
  db.exec("DROP TRIGGER stop");
  await write(other, "Added later");
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  expect([await count(keep, /Only once/g), await count(keep, /Added later/g)]).toEqual([1, 1]);
});
test("large values", async () => {
  const long = "x".repeat(1900);
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  for (let i = 0; i < 10; i++) {
    const p = (await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: `T${i}`, type: "text" })).property.id;
    await ok("PATCH", `/pages/${other}/values`, { [p]: long });
  }
  expect(await refused("POST", `/pages/${keep}/merge/${other}`, {})).toEqual([200, undefined]);
});
test("synced blocks survive", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  const sb = (await ok("POST", "/synced-blocks", { originPageId: other, blocks: [{ type: "paragraph", content: "Shared words" }] })).syncedBlock.id;
  await ok("POST", `/pages/${other}/blocks`, { blocks: [{ type: "syncedBlock", props: { syncedId: sb } }] });
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  await ok("DELETE", `/pages/${other}?permanent=1`);
  expect(await textOf(keep)).toContain("Shared words");
});
test("a row is not linked to itself", async () => {
  const p = (await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: "Knows", type: "relation", config: { targetDatabaseId: mine.people.databaseId } })).property.id;
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await ok("PATCH", `/pages/${keep}/values`, { [p]: [other] });
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  expect((await rows(mine.people))[0]!.values[p] ?? []).toEqual([]);
});
test("an address written with a name is found and sent as an address", async () => {
  const db = (await ok("POST", "/pages", { kind: "database", title: "Contacts" })).page.id;
  const e = (await ok("POST", `/databases/${db}/properties`, { name: "Email", type: "text" })).property.id;
  await ok("PUT", "/knowledge/people", { databaseId: db, allowShared: true, columns: { email: e } });
  const id = (await ok("POST", `/databases/${db}/rows`, { title: "Ada", values: { [e]: "Ada <ada@acme.example>" } })).page.id;
  expect(await refused("POST", `/pages/${id}/share`, { teamspaceId: sales, fields: ["title"] })).toEqual([200, undefined]);
});

test("keys, guests, viewers and outsiders find nothing", async () => {
  await ok("POST", `/knowledge?teamspace=${sales}`, { roles: ["people", "companies"] }, OWNER);
  const there = await team();
  const [k, o] = [await row(there.people, "A", {}, OWNER), await row(there.people, "B", {}, OWNER)];
  const key: Actor = { subjectId: "sp_00000000000000000000000000000001", subjectType: "service_principal" } as any;
  const guest: Actor = { subjectId: "usr_00000000000000000000000000000009", subjectType: "user" };
  const out = [];
  const mineId = await row(mine.people, "Ada", { email: "ada@acme.example" });
  for (const a of [key, guest, VIEWER, OUTSIDER]) out.push((await refused("POST", `/pages/${k}/merge/${o}`, { choices: { title: "mine" } }, a))[0], (await refused("GET", `/pages/${k}/merge/${o}`, undefined, a))[0], (await refused("GET", `/pages/${mineId}/share?teamspace=${sales}`, undefined, a))[0], (await refused("POST", `/pages/${mineId}/share`, { teamspaceId: sales, fields: [] }, a))[0]);
  expect(out).toEqual(out.map(() => 404));
});
test("nobody is told of a mention twice", async () => {
  await ok("POST", `/knowledge?teamspace=${sales}`, { roles: ["people", "companies"] }, OWNER);
  const there = await team();
  const [k, o] = [await row(there.people, "A", {}), await row(there.people, "A", {})];
  await ok("POST", `/pages/${o}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "mention", props: { userId: OWNER.subjectId, name: "Olu" } }] }] });
  const n = () => (world.database.db.prepare(`SELECT count(*) n FROM kp_inbox_items`).get() as any).n;
  const before = n();
  await ok("POST", `/pages/${k}/merge/${o}`, {});
  expect([before, n()]).toEqual([1, 1]);
});
test("notes too long for one page: refused, and nothing was taken or added", async () => {
  const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  const long = "words ".repeat(20_000);
  for (const id of [keep, other]) for (let i = 0; i < 5; i += 1) await ok("POST", `/pages/${id}/blocks`, { blocks: [para(`${long}${i}${id}`)] });
  const before = [await textOf(keep), await textOf(other)];
  expect(await refused("POST", `/pages/${keep}/merge/${other}`, {})).toEqual([409, "cannot_merge"]);
  expect([await textOf(keep), await textOf(other)]).toEqual(before);
});
test("the same two the other way round at once: one is refused, and one row is left", async () => {
  const [a, b] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
  await Promise.all([refused("POST", `/pages/${a}/merge/${b}`, {}), refused("POST", `/pages/${b}/merge/${a}`, {})]);
  expect(await rows(mine.people)).toHaveLength(1);
});

// ── What a second review found, mostly after an undo ─────────

const two = async () => [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})] as [string, string];
const go = (k: string, o: string, choices = {}) => refused("POST", `/pages/${k}/merge/${o}`, { choices });
const blocksOf = async (p: string) => (await ok("GET", `/pages/${p}/content`)).blocks as any[];
test("large values in other scripts", async () => {
  const [keep, other] = await two();
  for (let i = 0; i < 6; i++) {
    const p = (await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: `T${i}`, type: "text" })).property.id;
    await ok("PATCH", `/pages/${other}/values`, { [p]: "\u6f22".repeat(1900) });
  }
  expect(await go(keep, other)).toEqual([200, undefined]);
});
test("a copy that was cleared is copied again after an undo", async () => {
  const [keep, other] = await two();
  await write(other, "Precious");
  await go(keep, other);
  await ok("POST", `/pages/${other}/restore`);
  const b = (await blocksOf(keep)).find((x) => JSON.stringify(x).includes("Precious"));
  await ok("PATCH", `/pages/${keep}/blocks/${b.id}`, { block: { type: "paragraph", content: [] } });
  expect(await go(keep, other)).toEqual([200, undefined]);
  expect(await count(keep, /Precious/g)).toBe(1);
});
test("blocks moved about after an undo are never there twice under one id", async () => {
  const [keep, other] = await two();
  await ok("POST", `/pages/${other}/blocks`, { blocks: [para("Parent", [para("Child")])] });
  await go(keep, other);
  await ok("POST", `/pages/${other}/restore`);
  const p = (await blocksOf(keep)).find((x) => JSON.stringify(x).includes("Parent"));
  const child = p.children[0];
  await ok("DELETE", `/pages/${keep}/blocks/${p.id}`);
  await ok("POST", `/pages/${keep}/blocks`, { blocks: [{ ...para("Wrap"), children: [child] }] });
  const res = await go(keep, other);
  const ids: string[] = []; const walk = (l: any[]) => l.forEach((x) => { ids.push(x.id); walk(x.children ?? []); }); walk(await blocksOf(keep));
  expect([res[0], ids.length - new Set(ids).size]).toEqual([200, 0]);
});
test("a comment deleted on the copy comes back with the next merge", async () => {
  const [keep, other] = await two();
  await write(other, "Noted");
  const b = (await blocksOf(other)).find((x) => JSON.stringify(x).includes("Noted"));
  await ok("POST", `/pages/${other}/comments`, { blockId: b.id, body: "Remember this" });
  await go(keep, other);
  await ok("POST", `/pages/${other}/restore`);
  const c = (await ok("GET", `/pages/${keep}/comments?state=all`)).threads[0].comments[0];
  await ok("DELETE", `/pages/${keep}/comments/${c.id}`);
  await go(keep, other);
  expect(JSON.stringify(await ok("GET", `/pages/${keep}/comments?state=all`))).toContain("Remember this");
});
test("undone, each address leads to its own row again", async () => {
  await fill("ada@acme.example", "2098-01-01"); await fill("bo@else.example", "2098-01-01");
  const all = await rows(mine.people);
  const by = (e: string) => all.find((r) => r.values[C().email!] === e)!.id;
  const [a, bo] = [by("ada@acme.example"), by("bo@else.example")];
  expect((await go(a, bo, { title: "mine", [C().email!]: "mine", [C().company!]: "mine" }))[0]).toBe(200);
  await ok("POST", `/pages/${bo}/restore`);
  await ok("PATCH", `/pages/${bo}/values`, { [C().email!]: "bo@new.example" });
  await fill("bo@else.example", "2099-01-01");
  const now = await rows(mine.people);
  expect(now.map((r) => [r.id === a ? "ada" : "bo", r.values[C().lastMet!].start]).sort()).toEqual([["ada", "2098-01-01"], ["bo", "2099-01-01"]]);
});
test("undone and then removed, a person stays removed", async () => {
  const [a, bo] = [await row(mine.people, "Ada", { email: "ada@acme.example" }), await row(mine.people, "Bo", { email: "bo@else.example" })];
  await go(a, bo, { title: "mine", [C().email!]: "mine" });
  await ok("POST", `/pages/${bo}/restore`);
  await ok("DELETE", `/pages/${bo}`);
  await fill("bo@else.example", "2099-01-01");
  expect((await rows(mine.people)).map((r) => [r.title, r.values[C().lastMet!]?.start])).toEqual([["Ada", undefined]]);
});
const file = (id: string, page: string) => {
  const org = (world.database.db.prepare(`SELECT org_id o FROM kp_pages WHERE id = ?`).get(pageUuid(page)) as any).o;
  world.database.db.prepare(`INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by, created_at) VALUES (?, ?, ?, 'k', 'a.png', 'image/png', 1, 'image', 'u', '2026-12-01')`).run(id, org, pageUuid(page));
};
const purge = async (p: string) => { await world.call("DELETE", `/pages/${p}`, { actor: BUILDER }); await ok("DELETE", `/pages/${p}?permanent=1`); };
/** The live pages that show the file. */
const keepers = () => (world.database.db.prepare(`SELECT page_id p FROM kp_files WHERE r2_key = 'k' AND deleted_at IS NULL`).all() as any[]).map((r) => r.p as string);
const f1 = () => world.database.db.prepare(`SELECT page_id p, deleted_at d FROM kp_files WHERE id='f1'`).get() as any;
test("files through two merges", async () => {
  const [a, b] = await two(); const c = await row(mine.people, "Ada", {});
  file("f1", a);
  await go(b, a); await go(c, b);
  await ok("DELETE", `/pages/${a}?permanent=1`);
  await ok("POST", `/pages/${b}/restore`);
  await purge(c);
  expect(keepers()).toEqual([pageUuid(b)]);
});
test("a refused merge takes no file", async () => {
  const [a, b] = await two(); const c = await row(mine.people, "Ada", {});
  file("f1", a);
  await go(b, a);
  await ok("POST", `/pages/${a}/restore`);
  const long = "words ".repeat(20_000);
  for (const id of [a, c]) for (let i = 0; i < 5; i += 1) await ok("POST", `/pages/${id}/blocks`, { blocks: [para(`${long}${i}${id}`)] });
  expect((await go(c, a))[0]).toBe(409);
  await purge(b);
  expect({ ...f1() }).toEqual({ p: pageUuid(a), d: null });
});
test("a file outlives the first of two rows it went to", async () => {
  const [a, b] = await two(); const c = await row(mine.people, "Ada", {});
  file("f1", a);
  await go(b, a);
  await ok("POST", `/pages/${a}/restore`);
  expect((await go(c, a))[0]).toBe(200);
  await purge(b);
  expect(keepers()).toContain(pageUuid(c));
});
test("a mention stays after its page is edited", async () => {
  const [keep, other] = await two();
  const plan = (await ok("POST", "/pages", { title: "Plan" })).page.id;
  await ok("POST", `/pages/${plan}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: other } }] }] });
  await go(keep, other);
  await ok("DELETE", `/pages/${other}?permanent=1`);
  await write(plan, "One more line");
  expect((await ok("GET", `/pages/${keep}/linked`)).links.map((l: any) => l.page.title)).toEqual(["Plan"]);
});
test("a company in the trash does not stop a merge", async () => {
  const [x, y] = [await row(mine.companies, "X", { domain: "x.example" }), await row(mine.companies, "Y", { domain: "y.example" })];
  const [keep, other] = [await row(mine.people, "Ada", { company: [x] }), await row(mine.people, "Ada", { company: [y] })];
  await ok("DELETE", `/pages/${x}`);
  expect([await go(keep, other), await go(keep, other)]).toEqual([[200, undefined], [200, undefined]].map((v, i) => i ? [404, "not_found"] : v));
});
test("nor sharing", async () => {
  await ok("POST", `/knowledge?teamspace=${sales}`, { roles: ["people", "companies"] }, OWNER);
  const there = await team();
  const co = await row(there.companies, "Old", { domain: "old.example" }, OWNER);
  await row(there.people, "Ada", { email: "ada@acme.example", company: [co] }, OWNER);
  await ok("DELETE", `/pages/${co}`, undefined, OWNER);
  const acme = await row(mine.companies, "Acme", { domain: "acme.example" });
  const id = await row(mine.people, "Ada", { email: "ada@acme.example", company: [acme] });
  expect(await refused("POST", `/pages/${id}/share`, { teamspaceId: sales, fields: ["company"] })).toEqual([200, undefined]);
});
test("a row is not its own only link", async () => {
  const p = (await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: "Boss", type: "relation", config: { targetDatabaseId: mine.people.databaseId, limit: "one" } })).property.id;
  const [keep, other] = await two();
  await ok("PATCH", `/pages/${other}/values`, { [p]: [keep] });
  const r = await go(keep, other);
  expect([r[0], (await rows(mine.people))[0]!.values[p] ?? []]).toEqual([200, []]);
});
test("a refused merge leaves nothing behind", async () => {
  const [keep, other] = await two();
  const plan = (await ok("POST", "/pages", { title: "Plan" })).page.id;
  await ok("POST", `/pages/${plan}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: other } }] }] });
  const long = "words ".repeat(20_000);
  for (const id of [keep, other]) for (let i = 0; i < 5; i += 1) await ok("POST", `/pages/${id}/blocks`, { blocks: [para(`${long}${i}${id}`)] });
  expect((await go(keep, other))[0]).toBe(409);
  await ok("DELETE", `/pages/${other}`);
  expect((await ok("GET", `/pages/${keep}/linked`)).links).toEqual([]);
});
test("removed after a merge, a person stays removed under either address", async () => {
  const [keep, other] = [await row(mine.people, "Ada", { email: "ada@acme.example" }), await row(mine.people, "Ada", { email: "ada@else.example" })];
  await go(keep, other, { [C().email!]: "theirs" });
  await ok("DELETE", `/pages/${keep}`);
  await fill("ada@acme.example", "2099-01-01");
  expect(await rows(mine.people)).toEqual([]);
});
test("what a file holds is deleted with the last row that shows it, and its copy is what the notes name", async () => {
  const [keep, other] = await two();
  const id = "11111111-1111-4111-8111-111111111111";
  file(id, other);
  const said = `file_${id.replaceAll("-", "")}`;
  await ok("POST", `/pages/${other}/blocks`, { blocks: [{ type: "image", props: { url: `keeper-file://${said}` } }] });
  const deleted: string[] = [];
  Object.assign(world.env, { FILES: { delete: async (keys: string[]) => void deleted.push(...keys) } });
  await go(keep, other);
  expect(JSON.stringify(await blocksOf(keep))).not.toContain(said);
  expect(JSON.stringify(await blocksOf(keep))).toMatch(/keeper-file:..file_[0-9a-f]{32}/);
  await ok("DELETE", `/pages/${other}?permanent=1`);
  expect([deleted, keepers()]).toEqual([[], [pageUuid(keep)]]);
  await purge(keep);
  expect(keepers()).toEqual([]);
});

// ── What a third found ───────────────────────────────────────

const T2 = async () => [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})] as [string, string];
const G = (k: string, o: string, choices = {}) => refused("POST", `/pages/${k}/merge/${o}`, { choices });
const F = (id: string, page: string) => {
  const org = (world.database.db.prepare(`SELECT org_id o FROM kp_pages WHERE id = ?`).get(pageUuid(page)) as any).o;
  world.database.db.prepare(`INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by, created_at) VALUES (?, ?, ?, ?, 'a.png', 'image/png', 1, 'image', 'u', '2026-12-01')`).run(id, org, pageUuid(page), "k" + id);
};
test("lines both have keep their place", async () => {
  const [k, o] = await T2();
  for (const t of ["Berlin office", "Approved"]) await write(k, t);
  for (const t of ["Paris office", "Approved", "Oslo office", "Rejected"]) await write(o, t);
  await G(k, o);
  expect(((await textOf(k)).match(/\w+ office|Approved|Rejected/g))).toEqual(["Berlin office", "Approved", "Paris office", "Approved", "Oslo office", "Rejected"]);
});
test("one of two merges undone: each address goes where it belongs", async () => {
  const e = C().email!;
  const [a2, a, bo] = [await row(mine.people, "Ada", { email: "ada2@x.example" }), await row(mine.people, "Ada", { email: "ada@x.example" }), await row(mine.people, "Bo", { email: "bo@x.example" })];
  expect((await G(a, a2, { [e]: "mine" }))[0]).toBe(200);
  expect((await G(bo, a, { [e]: "mine", title: "mine" }))[0]).toBe(200);
  await ok("POST", `/pages/${a}/restore`);
  await fill("ada2@x.example", "2099-01-01");
  expect((await rows(mine.people)).map((r) => [r.title, r.values[C().lastMet!]?.start]).sort()).toEqual([["Ada", "2099-01-01"], ["Bo", undefined]]);
});
test("asked for twice at once", async () => {
  const [k, o] = await T2(); await write(o, "Only once");
  await Promise.all([G(k, o), G(k, o)]);
  expect(await count(k, /Only once/g)).toBe(1);
});
test("files in a column are not a difference the second time", async () => {
  const p = (await ok("POST", `/databases/${mine.people.databaseId}/properties`, { name: "Docs", type: "files" })).property.id;
  const [k, o] = await T2(); const id = crypto.randomUUID(); F(id, o);
  const pub = "file_" + id.replace(/-/g, "");
  await ok("PATCH", `/pages/${o}/values`, { [p]: [pub] });
  const db = world.database.db;
  db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF trashed_at ON kp_pages WHEN NEW.trashed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  const first = await G(k, o); db.exec("DROP TRIGGER stop");
  expect([first[0], await G(k, o)]).toEqual([503, [200, undefined]]);
});
test("purged in either order, what a file holds goes with the last", async () => {
  for (const order of [0, 1]) {
    const [k, o] = await T2(); const id = crypto.randomUUID(); F(id, o);
    const pub = "file_" + id.replace(/-/g, "");
    await ok("POST", `/pages/${o}/blocks`, { blocks: [{ type: "image", props: { url: `keeper-file://${pub}` } }] });
    expect((await G(k, o))[0]).toBe(200);
    const u = JSON.stringify((await ok("GET", `/pages/${k}/content`)).blocks);
    expect(u).not.toContain(pub);
    const now = /file_[0-9a-f]{32}/.exec(u)![0];
    expect((await ok("GET", `/files/${now}`)).file.id).toBe(now);
    await ok("POST", `/pages/${o}/restore`);
    const [x, y] = order ? [k, o] : [o, k];
    const live = () => (world.database.db.prepare(`SELECT count(*) n FROM kp_files WHERE r2_key = ? AND deleted_at IS NULL`).get("k" + id) as any).n;
    const gone = () => world.files.objects.has("k" + id);
    world.files.objects.set("k" + id, { bytes: new Uint8Array(1), body: new Uint8Array(1), size: 1 } as any);
    await ok("DELETE", `/pages/${x}`); await ok("DELETE", `/pages/${x}?permanent=1`);
    expect([live(), gone()]).toEqual([1, true]);
    await ok("DELETE", `/pages/${y}`); await ok("DELETE", `/pages/${y}?permanent=1`);
    expect([live(), gone()]).toEqual([0, false]);
  }
});
test("undone, each is shared to its own row again", async () => {
  const e = C().email!;
  const [a, bo] = [await row(mine.people, "Ada", { email: "ada@x.example" }), await row(mine.people, "Bo", { email: "bo@x.example" })];
  await share(bo, ["title"]);
  await G(a, bo, { [e]: "mine", title: "mine" });
  await ok("POST", `/pages/${bo}/restore`);
  expect((await preview(a)).match).toBeNull();
});
test("two merges, the row in the middle purged: addresses, mentions and shares lead to the last", async () => {
  const e = C().email!;
  const [a2, a, bo] = [await row(mine.people, "Ada", { email: "ada2@x.example" }), await row(mine.people, "Ada", { email: "ada@x.example" }), await row(mine.people, "Bo", { email: "bo@x.example" })];
  const plan = (await ok("POST", "/pages", { title: "Plan" })).page.id;
  await ok("POST", `/pages/${plan}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: a2 } }] }] });
  await share(a2, ["title"]);
  await ok("POST", `/pages/${a}/merge/${a2}`, { choices: { [e]: "mine" } });
  await ok("POST", `/pages/${bo}/merge/${a}`, { choices: { [e]: "mine", title: "mine" } });
  await ok("DELETE", `/pages/${a}?permanent=1`);
  await fill("ada2@x.example", "2099-01-01");
  expect((await rows(mine.people)).map((r) => [r.title, r.values[C().lastMet!]?.start])).toEqual([["Bo", "2099-01-01"]]);
  expect((await ok("GET", `/pages/${bo}/linked`)).links.map((l: any) => l.page.title).sort()).toEqual(["Call", "Plan"]);
  expect((await about(bo)).shares).toHaveLength(1);
});

// ── What a fourth found ──────────────────────────────────────

const orgOf = (p: string) => (world.database.db.prepare(`SELECT org_id o FROM kp_pages WHERE id = ?`).get(pageUuid(p)) as any).o;
test("an image from an earlier merge survives a refused second", async () => {
  const [k, o] = await T2(); const id = crypto.randomUUID();
  world.database.db.prepare(`INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by, created_at) VALUES (?, ?, ?, 'k1', 'a.png', 'image/png', 1, 'image', 'u', '2026-12-01')`).run(id, orgOf(o), pageUuid(o));
  await ok("POST", `/pages/${o}/blocks`, { blocks: [{ type: "image", props: { url: `keeper-file://file_${id.replace(/-/g, "")}` } }] });
  expect((await G(k, o))[0]).toBe(200);
  const now = /file_[0-9a-f]{32}/.exec(JSON.stringify((await ok("GET", `/pages/${k}/content`)).blocks))![0];
  expect((await refused("GET", `/files/${now}`))[0]).toBe(200);
  await ok("POST", `/pages/${o}/restore`);
  const long = "words ".repeat(20_000);
  for (const p of [k, o]) for (let i = 0; i < 5; i += 1) await ok("POST", `/pages/${p}/blocks`, { blocks: [para(`${long}${i}${p}`)] });
  expect((await G(k, o))[0]).toBe(409);
  expect((await refused("GET", `/files/${now}`))[0]).toBe(200);
});
test("the first of two merges undone takes its share along", async () => {
  const e = C().email!;
  const [x, a, b] = [await row(mine.people, "X", { email: "x@x.example" }), await row(mine.people, "A", { email: "a@x.example" }), await row(mine.people, "B", { email: "b@x.example" })];
  await share(x, ["title"]);
  await G(a, x, { [e]: "mine", title: "mine" }); await G(b, a, { [e]: "mine", title: "mine" });
  await ok("POST", `/pages/${x}/restore`);
  expect((await preview(b)).match).toBeNull();
});
test("stopped before anything was copied, a line both have is still copied", async () => {
  const [k, o] = await T2();
  await write(k, "Approved"); await write(k, "Berlin");
  await write(o, "Approved"); await write(o, "Paris");
  const db = world.database.db;
  db.exec(`CREATE TRIGGER stop BEFORE UPDATE ON kp_page_docs BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  const first = await G(k, o); db.exec("DROP TRIGGER stop");
  await G(k, o);
  expect([first[0], (await textOf(k)).match(/Approved|Berlin|Paris/g)]).toEqual([503, ["Approved", "Berlin", "Approved", "Paris"]]);
});
test("asked for twice, and once the other way round", async () => {
  const [k, o] = await T2(); await write(o, "Only once");
  const r = await Promise.all([G(k, o), G(k, o), G(o, k)]);
  expect([await count(k, /Only once/g), (await rows(mine.people)).length]).toEqual([1, 1]);
});
test("a share is found through the merge, also when the row it was made from is purged", async () => {
  const [x, a] = await T2();
  await share(x, ["title"]);
  await G(a, x);
  expect((await about(a)).shares).toHaveLength(1);
  await ok("DELETE", `/pages/${x}?permanent=1`);
  expect((await about(a)).shares).toHaveLength(1);
});

// Someone writes while two rows are being merged. The live room is asked to
// save three times in each round: before the other is read, before it goes, and after.
const during = (steps: Record<number, () => unknown>, answer: (n: number) => Response = () => Response.json({ saved: true })) => {
  const asked = { saves: 0 };
  let other = "";
  let busy = false;
  world.env.SYNC_WORKER = {
    fetch: async (url: string) => {
      if (!url.endsWith("/save")) return new Response(null, { status: 202 });
      // The first one asked about is the one that goes; the one that stays is not counted.
      other ||= url;
      if (busy || url !== other) return Response.json({ saved: true });
      asked.saves += 1;
      busy = true;
      await (steps[asked.saves] ?? steps[0])?.();
      busy = false;
      return answer(asked.saves);
    },
  } as unknown as Fetcher;
  return asked;
};
const db = () => world.database.db;
const trashed = (p: string) => (db().prepare(`SELECT trashed_at t FROM kp_pages WHERE id = ?`).get(pageUuid(p)) as any).t !== null;
const kept = async (id: string) => (await rows(mine.people)).find((r) => r.id === id)!;
const COPIED = 3; // the save after everything was copied, right before the other goes

test("a line written while it is merged comes along, the rest once", async () => {
  const [keep, other] = await T2();
  await write(other, "First");
  const asked = during({ [COPIED]: () => write(other, "Meanwhile") });
  expect(await G(keep, other)).toEqual([200, undefined]);
  expect([asked.saves, await count(keep, /First/g), await count(keep, /Meanwhile/g), trashed(other)]).toEqual([6, 1, 1, true]);
});
test("a line changed while it is merged is there as it was left", async () => {
  const [keep, other] = await T2();
  await write(other, "Stays");
  await write(other, "Draft");
  const block = (await blocksOf(other)).find((b) => JSON.stringify(b).includes("Draft"));
  during({ [COPIED]: () => ok("PATCH", `/pages/${other}/blocks/${block.id}`, { block: para("Finished") }) });
  expect(await G(keep, other)).toEqual([200, undefined]);
  expect([await count(keep, /Stays/g), await count(keep, /Finished/g), await count(keep, /Draft/g)]).toEqual([1, 1, 0]);
});
test("a comment, a value and a task added while it is merged come along", async () => {
  const [keep, other] = await T2();
  await write(other, "Line");
  const block = (await blocksOf(other))[0].id;
  let task = "";
  during({
    [COPIED]: async () => {
      await ok("POST", `/pages/${other}/comments`, { blockId: block, body: "Late remark" });
      await ok("PATCH", `/pages/${other}/values`, { [C().role!]: "CFO" });
      task = await row(mine.tasks, "Late task", { person: [other] });
    },
  });
  expect(await G(keep, other)).toEqual([200, undefined]);
  const comments = db().prepare(`SELECT body FROM kp_comments WHERE page_id = ?`).all(pageUuid(keep)) as any[];
  const linked = (await rows(mine.tasks)).find((r) => r.id === task)!.values[mine.tasks.columns.person!];
  expect([comments.length, (await kept(keep)).values[C().role!], linked]).toEqual([1, "CFO", [keep]]);
});
test("written after the last look and before the trash, it comes along too", async () => {
  const [keep, other] = await T2();
  await ok("PATCH", `/pages/${other}/values`, { [C().role!]: "CTO" });
  db().exec(`CREATE TRIGGER late BEFORE UPDATE OF trashed_at ON kp_pages WHEN NEW.trashed_at IS NOT NULL AND OLD.trashed_at IS NULL AND (SELECT count(*) FROM kp_row_values WHERE value = '"CEO"') = 0
             BEGIN UPDATE kp_row_values SET value = '"CEO"' WHERE page_id = OLD.id AND value = '"CTO"'; END`);
  const answer = await G(keep, other);
  db().exec("DROP TRIGGER late");
  expect([answer, (await kept(keep)).values[C().role!], trashed(other)]).toEqual([[200, undefined], "CEO", true]);
});
test("a value set on the row that stays since the choice is not replaced", async () => {
  const [keep, other] = await T2();
  await ok("PATCH", `/pages/${keep}/values`, { [C().role!]: "Old" });
  await ok("PATCH", `/pages/${other}/values`, { [C().role!]: "Theirs" });
  during({ 2: () => ok("PATCH", `/pages/${keep}/values`, { [C().role!]: "Just set" }) });
  expect(await G(keep, other, { [C().role!]: "theirs" })).toEqual([409, "choose_values"]);
  expect([(await kept(keep)).values[C().role!], trashed(other)]).toEqual(["Just set", false]);
  // Nor one set where there was none.
  const [k2, o2] = await T2();
  await ok("PATCH", `/pages/${o2}/values`, { [C().role!]: "Theirs" });
  during({ 2: () => ok("PATCH", `/pages/${k2}/values`, { [C().role!]: "Just set" }) });
  expect(await G(k2, o2)).toEqual([409, "choose_values"]);
  expect((await kept(k2)).values[C().role!]).toBe("Just set");
});
test("someone who never stops writing: refused, and the other is not in the trash", async () => {
  const [keep, other] = await T2();
  let n = 0;
  during({ 0: () => write(other, `Line${(n += 1)}x`) });
  expect(await G(keep, other)).toEqual([409, "cannot_merge"]);
  expect([trashed(other), trashed(keep), await count(keep, /Line1x/g)]).toEqual([false, false, 1]);
  during({});
  expect(await G(keep, other)).toEqual([200, undefined]);
  expect(await count(keep, new RegExp(`Line${n}x`, "g"))).toBe(1);
});
test("what is being typed cannot be saved: nothing is merged", async () => {
  const [keep, other] = await T2();
  during({}, () => Response.json({ saved: false }));
  expect((await G(keep, other))[0]).toBe(503);
  expect([trashed(other), db().prepare(`SELECT count(*) n FROM kp_row_merges`).get()]).toEqual([false, { n: 0 }]);
});
test("two into one at once: the second waits", async () => {
  const [keep, one] = await T2();
  const two = await row(mine.people, "Ada", {});
  let second: unknown;
  during({ [COPIED]: async () => (second = await G(keep, two)) });
  expect([await G(keep, one), second, trashed(two)]).toEqual([[200, undefined], [409, "cannot_merge"], false]);
});
test("the row that stays goes to the trash meanwhile: the other does not", async () => {
  const [keep, other] = await T2();
  during({ [COPIED]: () => ok("DELETE", `/pages/${keep}`) });
  expect((await G(keep, other))[0]).toBeGreaterThanOrEqual(400);
  expect([trashed(keep), trashed(other)]).toEqual([true, false]);
});
test("reminders come along for whoever set them, once, and the row that comes back has its own", async () => {
  const REM = "rem_0123456789abcdef0123456789abcdef";
  const [keep, other] = await T2();
  const reminder = JSON.stringify({ id: REM, offset: "at", userId: OWNER.subjectId, dueAt: "2099-12-24T09:00:00.000Z" });
  await ok("POST", `/pages/${other}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "dateMention", props: { date: "2099-12-24", endDate: "", includeTime: false, reminder } }] }] });
  // Set by someone else, as when the row is in a teamspace.
  db().prepare(`DELETE FROM kp_reminders`).run();
  const block = (await blocksOf(other))[0].id;
  db().prepare(`INSERT INTO kp_reminders (id, org_id, page_id, block_id, user_id, due_at, status, attempts, created_at, updated_at) SELECT ?, org_id, id, ?, ?, '2099-12-24T09:00:00.000Z', 'scheduled', 0, created_at, created_at FROM kp_pages WHERE id = ?`).run(REM, block, OWNER.subjectId, pageUuid(other));
  expect(await G(keep, other)).toEqual([200, undefined]);
  const on = (p: string) => db().prepare(`SELECT id, user_id u, block_id b FROM kp_reminders WHERE page_id = ? AND status = 'scheduled'`).all(pageUuid(p)) as any[];
  const [copy, ...more] = on(keep);
  expect([copy.u, more.length, copy.id === REM]).toEqual([OWNER.subjectId, 0, false]);
  expect(JSON.stringify(await blocksOf(keep))).toContain(copy.id);
  expect((await blocksOf(keep)).map((b) => b.id)).toContain(copy.b);
  await ok("POST", `/pages/${other}/restore`);
  expect(JSON.stringify(await blocksOf(other))).toContain(REM);
});
test("an icon and a cover come along where there is none", async () => {
  const [keep, other] = await T2();
  await ok("PATCH", `/pages/${other}`, { icon: "🦊" });
  await ok("PATCH", `/pages/${other}`, { cover: `preset:${COVER_PRESETS[0]}` });
  expect(await G(keep, other)).toEqual([200, undefined]);
  const { page } = await ok("GET", `/pages/${keep}`);
  expect([page.icon, page.cover]).toEqual(["🦊", `preset:${COVER_PRESETS[0]}`]);
});
const put = (page: string, id: string, text: string) => ok("PATCH", `/pages/${page}/blocks/${id}`, { block: para(text) });
const find = async (page: string, text: string) => (await blocksOf(page)).find((b) => JSON.stringify(b).includes(text))?.id as string;
test("someone types in one line all along: each request leaves one wording, and the last is there", async () => {
  const [keep, other] = await T2();
  await write(other, "Stays");
  await write(other, "Typing0x");
  const id = await find(other, "Typing0x");
  let n = 0;
  during({ 0: () => put(other, id, `Typing${(n += 1)}x`) });
  for (let i = 0; i < 3; i++) expect(await G(keep, other)).toEqual([409, "cannot_merge"]);
  during({});
  expect(await G(keep, other)).toEqual([200, undefined]);
  expect([await count(keep, /Stays/g), await count(keep, /Typing/g), await count(keep, new RegExp(`Typing${n}x`, "g"))]).toEqual([1, 4, 1]);
});
test("nothing is taken off the page, and a copy someone changed stands beside the new wording", async () => {
  const [keep, other] = await T2();
  await write(other, "Removed");
  await write(other, "Reworded");
  const [a, b] = [await find(other, "Removed"), await find(other, "Reworded")];
  during({
    [COPIED]: async () => {
      await ok("DELETE", `/pages/${other}/blocks/${a}`);
      await put(other, b, "Reworded there");
      await put(keep, await find(keep, "Reworded"), "Reworded here");
    },
  });
  expect(await G(keep, other)).toEqual([200, undefined]);
  expect([await count(keep, /Removed/g), await count(keep, /Reworded there/g), await count(keep, /Reworded here/g)]).toEqual([1, 1, 1]);
});
test("words the live room still holds when the other is in the trash bring it back", async () => {
  const [keep, other] = await T2();
  // The fourth is the first after the trash; the words are stored once it is back.
  const asked = during({ 5: () => write(other, "Last words") }, (n) => Response.json({ saved: n !== 4 }));
  expect(await G(keep, other)).toEqual([200, undefined]);
  expect([asked.saves, await count(keep, /Last words/g), trashed(other)]).toEqual([7, 1, true]);
});
test("a page made inside it meanwhile is not taken to the trash", async () => {
  const [keep, other] = await T2();
  let inside = "";
  during({ [COPIED]: async () => (inside = (await ok("POST", "/pages", { title: "Inside", parentId: other })).page.id) });
  expect(await G(keep, other)).toEqual([409, "cannot_merge"]);
  expect([trashed(inside), trashed(other)]).toEqual([false, false]);
});
test("a value changed while the dialog was open is asked about again", async () => {
  const [keep, other] = await T2();
  const role = C().role!;
  await ok("PATCH", `/pages/${keep}/values`, { [role]: "Old" });
  await ok("PATCH", `/pages/${other}/values`, { [role]: "Theirs" });
  const shown = async () => Object.fromEntries((await ok("GET", `/pages/${keep}/merge/${other}`)).fields.map((f: any) => [f.key, f.seen]));
  const go = (seen: unknown, choice = "theirs") => refused("POST", `/pages/${keep}/merge/${other}`, { choices: { [role]: choice }, seen });
  const first = await shown();
  await ok("PATCH", `/pages/${keep}/values`, { [role]: "Colleague" });
  expect(await go(first)).toEqual([409, "choose_values"]);
  const second = await shown();
  await ok("PATCH", `/pages/${other}/values`, { [role]: "Theirs, newer" });
  expect(await go(second, "mine")).toEqual([409, "choose_values"]);
  expect([(await kept(keep)).values[role], trashed(other)]).toEqual(["Colleague", false]);
  expect((await go("x"))[0]).toBe(422);
  expect(await go(await shown())).toEqual([200, undefined]);
  expect((await kept(keep)).values[role]).toBe("Theirs, newer");
});
test("stopped with the other in the trash and not all of it copied: asking again finishes it", async () => {
  const [keep, other] = await T2();
  await ok("PATCH", `/pages/${other}/values`, { [C().role!]: "CTO" });
  db().exec(`CREATE TRIGGER late BEFORE UPDATE OF trashed_at ON kp_pages WHEN NEW.trashed_at IS NOT NULL AND OLD.trashed_at IS NULL BEGIN UPDATE kp_row_values SET value = '"CEO"' WHERE page_id = OLD.id AND value = '"CTO"'; END`);
  db().exec(`CREATE TRIGGER stuck BEFORE UPDATE OF trashed_at ON kp_pages WHEN NEW.trashed_at IS NULL AND OLD.trashed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  expect((await G(keep, other))[0]).toBe(503);
  expect(trashed(other)).toBe(true);
  db().exec("DROP TRIGGER late; DROP TRIGGER stuck");
  // It is back, and the two differ by now.
  expect(await G(keep, other)).toEqual([409, "choose_values"]);
  expect(trashed(other)).toBe(false);
  expect(await G(keep, other, { [C().role!]: "theirs" })).toEqual([200, undefined]);
  expect([(await kept(keep)).values[C().role!], trashed(other)]).toEqual(["CEO", true]);
  // The dialog's own question brings it back as well, and says so while it is under way.
  await ok("POST", `/pages/${other}/restore`);
  await ok("DELETE", `/pages/${other}`);
  db().prepare(`INSERT INTO kp_row_merges (org_id, from_row, into_row, merged_at, going) SELECT org_id, id, ?, '2099-01-01T00:00:00.000Z', 1 FROM kp_pages WHERE id = ?`).run(pageUuid(keep), pageUuid(other));
  expect(await refused("GET", `/pages/${keep}/merge/${other}`)).toEqual([409, "cannot_merge"]);
  db().prepare(`UPDATE kp_row_merges SET merged_at = ''`).run();
  expect((await refused("GET", `/pages/${keep}/merge/${other}`))[0]).toBe(200);
  expect(trashed(other)).toBe(false);
  expect(await G(keep, other)).toEqual([200, undefined]);
  // Done, it is not brought back by asking once more.
  expect((await G(keep, other))[0]).toBe(404);
  expect(trashed(other)).toBe(true);
});
test("a copied comment changed after an undo stands", async () => {
  const [keep, other] = await T2();
  await write(other, "Line");
  const comment = (await ok("POST", `/pages/${other}/comments`, { blockId: await find(other, "Line"), body: "As it was" })).comment.id;
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  await ok("POST", `/pages/${other}/restore`);
  const on = () => db().prepare(`SELECT id, body, deleted_at d, resolved_at r FROM kp_comments WHERE page_id = ?`).get(pageUuid(keep)) as any;
  db().prepare(`UPDATE kp_comments SET body = 'Changed here', edited_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`).run(on().id);
  await ok("DELETE", `/pages/${other}/comments/${comment}`);
  await ok("POST", `/pages/${keep}/merge/${other}`, {});
  expect([on().body, on().d]).toEqual(["Changed here", null]);
});
const refuse = async (keep: string, other: string) => {
  let n = 0;
  during({ 0: () => ok("PATCH", `/pages/${other}/values`, { [C().role!]: `R${(n += 1)}` }) });
  expect(await G(keep, other)).toEqual([409, "cannot_merge"]);
  delete (world.env as { SYNC_WORKER?: Fetcher }).SYNC_WORKER;
};
const role = async (keep: string) => ({ [C().role!]: (await kept(keep)).values[C().role!] ? "theirs" : "mine" });
test("tidied up after a refused merge: a line taken off or shortened on the other stays on the page", async () => {
  const [keep, other] = await T2();
  await write(other, "Alpha");
  await write(other, "Long precious text");
  await refuse(keep, other);
  expect([await count(keep, /Alpha/g), await count(keep, /Long precious/g)]).toEqual([1, 1]);
  await ok("DELETE", `/pages/${other}/blocks/${await find(other, "Alpha")}`);
  await put(other, await find(other, "Long precious"), "Short");
  expect(await G(keep, other, await role(keep))).toEqual([200, undefined]);
  expect([await count(keep, /Alpha/g), await count(keep, /Long precious/g), await count(keep, /Short/g)]).toEqual([1, 1, 1]);
});
test("a line in columns changed after a refused merge, or during one, does not stop it", async () => {
  const column = (t: string) => ({ type: "column", props: { width: 1 }, children: [para(t)] });
  for (const meanwhile of [false, true]) {
    const [keep, other] = await T2();
    await ok("POST", `/pages/${other}/blocks`, { blocks: [{ type: "columnList", children: [column("Left"), column("Right")] }] });
    const id = (await blocksOf(other)).flatMap((b) => b.children ?? []).flatMap((c: any) => c.children).find((b: any) => JSON.stringify(b).includes("Left")).id;
    const set = () => db().prepare(`SELECT 1`).get() && write(other, "After");
    if (meanwhile) during({ [COPIED]: async () => (await world.call("PATCH", `/pages/${other}/blocks/${id}`, { actor: BUILDER, body: { block: para("Left two") } }), await set()) });
    else {
      await refuse(keep, other);
      await world.call("PATCH", `/pages/${other}/blocks/${id}`, { actor: BUILDER, body: { block: para("Left two") } });
      await set();
    }
    expect(await G(keep, other, await role(keep))).toEqual([200, undefined]);
    expect([await count(keep, /Right/g), await count(keep, /After/g)].every((x) => x >= 1)).toBe(true);
  }
});
test("the page is written on just before the copy would be changed: the new wording is added", async () => {
  const [keep, other] = await T2();
  await write(other, "Alpha");
  const id = await find(other, "Alpha");
  during({ [COPIED]: async () => (await put(other, id, "Alpha two"), F("f77", other)) });
  // Files are copied after the page was read and before its lines are changed.
  db().exec(`CREATE TRIGGER wrote AFTER INSERT ON kp_files WHEN NEW.page_id = '${pageUuid(keep)}' BEGIN UPDATE kp_page_docs SET seq = seq + 1 WHERE page_id = NEW.page_id; END`);
  expect(await G(keep, other)).toEqual([200, undefined]);
  db().exec("DROP TRIGGER wrote");
  expect([await count(keep, /Alpha/g), await count(keep, /Alpha two/g)]).toEqual([2, 1]);
});
test("a line emptied or shortened on the page after a refused merge is copied again", async () => {
  const [keep, other] = await T2();
  await write(other, "Alpha precious");
  await write(other, "Beta precious");
  await write(other, "Gamma");
  await refuse(keep, other);
  await put(keep, await find(keep, "Alpha"), "");
  await put(keep, await find(keep, "Beta"), "Beta");
  expect(await G(keep, other, await role(keep))).toEqual([200, undefined]);
  expect([await count(keep, /Alpha precious/g), await count(keep, /Beta precious/g), await count(keep, /Gamma/g)]).toEqual([1, 1, 1]);
});
test("a comment deleted on the other after a refused merge stays on the page, also in a second round", async () => {
  const [keep, other] = await T2();
  await write(other, "Line");
  const comment = (await ok("POST", `/pages/${other}/comments`, { blockId: await find(other, "Line"), body: "Remark" })).comment.id;
  await refuse(keep, other);
  await ok("DELETE", `/pages/${other}/comments/${comment}`);
  during({ [COPIED]: () => write(other, "More") });
  expect(await G(keep, other, await role(keep))).toEqual([200, undefined]);
  expect(db().prepare(`SELECT deleted_at d FROM kp_comments WHERE page_id = ?`).all(pageUuid(keep))).toEqual([{ d: null }]);
});
test("a reminder with another date after a refused merge is one of its own", async () => {
  const [keep, other] = await T2();
  const line = (due: string) => ({ type: "paragraph", content: [{ type: "dateMention", props: { date: due, endDate: "", includeTime: false, reminder: JSON.stringify({ id: "rem_0123456789abcdef0123456789abcdef", offset: "at", userId: BUILDER.subjectId, dueAt: `${due}T09:00:00.000Z` }) } }] });
  await ok("POST", `/pages/${other}/blocks`, { blocks: [line("2099-12-24")] });
  await refuse(keep, other);
  await ok("PATCH", `/pages/${other}/blocks/${(await blocksOf(other))[0].id}`, { block: line("2099-06-01") });
  expect(await G(keep, other, await role(keep))).toEqual([200, undefined]);
  await write(keep, "An edit");
  const due = db().prepare(`SELECT due_at d FROM kp_reminders WHERE page_id = ? AND status = 'scheduled' ORDER BY due_at`).all(pageUuid(keep)) as any[];
  expect(due.map((r) => r.d.slice(0, 10))).toEqual(["2099-06-01", "2099-12-24"]);
});
const propUuid = (id: string) => id.replace(/^[a-z]+_/, "").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
test("a name, a company or an icon set on the page right before each is written stands", async () => {
  // Written from inside the database, at the last moment there is: when the copy of the notes has just been noted.
  const at = async (sql: (keep: string, firm: string) => string, given: { title?: string; look?: object } = {}) => {
    const [mineCo, firm] = [await row(mine.companies, "Mine co", {}), await row(mine.companies, "Their co", {})];
    const [keep, other] = [await row(mine.people, given.title ?? "", {}), await row(mine.people, "Theirs", { company: [firm] })];
    if (given.look) await ok("PATCH", `/pages/${other}`, given.look);
    db().exec(`CREATE TRIGGER moment AFTER UPDATE OF copied ON kp_row_merges WHEN OLD.copied IS NULL BEGIN ${sql(pageUuid(keep), pageUuid(mineCo))}; END`);
    const answer = await G(keep, other);
    db().exec("DROP TRIGGER moment");
    const now = await kept(keep);
    return { answer, title: now.title, company: (db().prepare(`SELECT target_row_id t FROM kp_row_relations WHERE row_id = ? AND property_id = ?`).all(pageUuid(keep), propUuid(C().company!)) as any[]).map((r) => r.t), icon: (await ok("GET", `/pages/${keep}`)).page.icon, mineCo, gone: trashed(other) };
  };
  const named = await at((keep) => `UPDATE kp_pages SET title = 'LATE' WHERE id = '${keep}'`);
  expect([named.answer, named.title, named.gone]).toEqual([[409, "choose_values"], "LATE", false]);
  const iconed = await at((keep) => `UPDATE kp_pages SET icon = '🐙' WHERE id = '${keep}'`, { title: "Theirs", look: { icon: "🦊" } });
  expect([iconed.answer, iconed.icon, iconed.gone]).toEqual([[200, undefined], "🐙", true]);
  const linked = await at(
    (keep, co) => `INSERT INTO kp_row_relations (org_id, property_id, row_id, target_row_id, position, created_at) SELECT org_id, '${propUuid(C().company!)}', '${keep}', '${co}', 'a0', created_at FROM kp_pages WHERE id = '${keep}'`,
    { title: "Theirs" },
  );
  expect([linked.answer, linked.company, linked.gone]).toEqual([[409, "choose_values"], [pageUuid(linked.mineCo)], false]);
});
