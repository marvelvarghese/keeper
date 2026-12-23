// keeper-knowledge KE-7: a person or company shared with a teamspace is a copy
// of what was ticked and nothing else, and two rows for one become one.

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

describe("sharing", () => {
  test("copies what was ticked, linked to the company there; the private row stays as it was", async () => {
    const a = await ada();
    const before = await rows(mine.people);
    expect(await preview(a.id)).toMatchObject({ ready: false, match: null, fields: [{ key: "title", mine: "Ada Lind" }, { key: "email", fixed: true }, { key: "company", mine: "Acme" }, { key: "role", mine: "Secretrole" }, { key: "lastMet", mine: "2026-12-01" }] });
    const { pageId } = await share(a.id, ["title", "company"]);
    const there = await team();
    const [shared, ...rest] = await rows(there.people, OWNER);
    const [company] = await rows(there.companies, OWNER);
    expect(rest).toEqual([]);
    expect([shared!.id, shared!.title, shared!.values[there.people.columns.email!], shared!.values[there.people.columns.company!]]).toEqual([pageId, "Ada Lind", "ada@acme.example", [company!.id]]);
    expect([company!.title, company!.values[there.companies.columns.domain!]]).toEqual(["Acme", "acme.example"]);
    expect(await rows(mine.people)).toEqual(before);
    expect(await about(a.id)).toMatchObject({ role: "people", own: true, same: [], shares: [{ teamspaceId: sales, pageId, title: "Ada Lind" }] });
    // Nobody's Tasks were made by it.
    expect(there.tasks).toMatchObject({ databaseId: null });
  });

  test("the other person finds nothing private: not in the row, its page, history, search, links or events", async () => {
    const a = await ada();
    const { pageId } = await share(a.id, ["title", "company"]);
    const there = await team();
    const seen: unknown[] = [
      await rows(there.people, OWNER),
      await rows(there.companies, OWNER),
      await textOf(pageId, OWNER),
      await ok("GET", `/pages/${pageId}`, undefined, OWNER),
      await ok("GET", `/pages/${pageId}/versions`, undefined, OWNER),
      await ok("GET", `/pages/${pageId}/linked`, undefined, OWNER),
      await ok("GET", `/pages/${pageId}/backlinks`, undefined, OWNER),
      await ok("GET", `/databases/${there.people.databaseId}`, undefined, OWNER),
    ];
    for (const q of ["Secret", "Ada", "acme"]) seen.push(await ok("GET", `/search?q=${q}`, undefined, OWNER));
    for (const table of ["events_audit_entries", "events_event_log"]) seen.push(world.database.db.prepare(`SELECT * FROM ${table}`).all());
    const said = JSON.stringify(seen);
    expect(said).toContain("Ada Lind");
    expect(said).not.toMatch(/Secret(role|note|column|value|task|call|words)|2026-12-01"/);
    // Nor that there is a private row at all.
    const theirs = JSON.stringify(seen.slice(0, 11));
    for (const id of [a.id, a.acme, a.call, mine.people.databaseId, mine.companies.databaseId]) expect(theirs).not.toContain(id);
    expect(await about(pageId, OWNER)).toMatchObject({ own: false, shares: [], same: [] });
    expect((await world.call("GET", `/pages/${a.id}`, { actor: OWNER })).status).toBe(404);
  });

  test("one that is there already: each value that differs is chosen, and what is empty is filled", async () => {
    const a = await ada();
    await ok("POST", `/knowledge?teamspace=${sales}`, { roles: ["people", "companies"] }, OWNER);
    const there = await team();
    const theirs = await row(there.people, "A. Lind", { email: "Ada@Acme.example", role: "Buyer", lastMet: { start: "2027-01-01" } }, OWNER);
    const seen = await preview(a.id);
    expect(seen.match).toEqual({ pageId: theirs, title: "A. Lind" });
    expect(seen.fields.filter((f: { differs: boolean }) => f.differs).map((f: { key: string; mine: string; theirs: string }) => [f.key, f.mine, f.theirs])).toEqual([["title", "Ada Lind", "A. Lind"], ["role", "Secretrole", "Buyer"]]);
    const all = ["title", "email", "company", "role", "lastMet"];
    expect(await refused("POST", `/pages/${a.id}/share`, { teamspaceId: sales, fields: all, choices: { title: "mine" } })).toEqual([409, "choose_values"]);
    expect((await rows(there.people, OWNER))[0]!.title).toBe("A. Lind");
    // A value that is not shared needs no choice.
    await share(a.id, all, { title: "mine", role: "theirs" });
    const [now, ...rest] = await rows(there.people, OWNER);
    const c = there.people.columns;
    expect(rest).toEqual([]);
    // Of two days the later stands.
    expect([now!.id, now!.title, now!.values[c.role!], now!.values[c.lastMet!], now!.values[c.company!].length]).toEqual([theirs, "Ada Lind", "Buyer", { start: "2027-01-01" }, 1]);
  });

  test("twice, or by two people, is one row; deleted there, it is shared anew", async () => {
    const a = await ada();
    const first = await share(a.id, ["title"]);
    expect(await share(a.id, ["title"])).toEqual(first);
    await ok("DELETE", `/pages/${first.pageId}`, undefined, OWNER);
    expect((await about(a.id)).shares).toEqual([]);
    const again = await share(a.id, ["title"]);
    expect(again.pageId).not.toBe(first.pageId);
    expect(await rows((await team()).people, OWNER)).toHaveLength(1);
  });

  test("a company alone, and a person without an address", async () => {
    const acme = await row(mine.companies, "Acme", { domain: "https://www.acme.example/" });
    await share(acme, ["title"]);
    const noone = await row(mine.people, "Someone", {});
    await share(noone, ["title"]);
    await share(noone, ["title"]);
    const there = await team();
    expect((await rows(there.companies, OWNER)).map((r) => r.title)).toEqual(["Acme"]);
    expect((await rows(there.people, OWNER)).map((r) => r.title)).toEqual(["Someone"]);
  });

  test("only one's own, only where one can edit, never by an agent", async () => {
    const a = await ada();
    const at = `/pages/${a.id}/share`;
    const body = { teamspaceId: sales, fields: ["title"] };
    expect(await refused("POST", at, body, OWNER)).toEqual([404, "not_found"]);
    expect(await refused("POST", at, body, OUTSIDER)).toEqual([404, "not_found"]);
    const closed = (await ok("POST", "/teamspaces", { name: "Board", access: "private" }, OWNER)).teamspace.id;
    expect(await refused("GET", `${at}?teamspace=${closed}`)).toEqual([404, "not_found"]);
    expect(await refused("POST", at, { ...body, teamspaceId: closed })).toEqual([404, "not_found"]);
    expect((await refused("POST", at, { ...body, teamspaceId: "x" }))[0]).toBe(422);
    // A shared row is the teamspace's: it is not passed on as one's own.
    const { pageId } = await share(a.id, ["title"]);
    expect((await refused("POST", `/pages/${pageId}/share`, body))[0]).toBe(404);
    // The teamspace's People, closed to the member, is neither said to hold anyone nor replaced by another.
    const led = (await ok("POST", "/teamspaces", { name: "Led", access: "open" }, OWNER)).teamspace.id;
    await ok("POST", `/teamspaces/${led}/join`);
    const { people } = (await ok("POST", `/knowledge?teamspace=${led}`, { roles: ["people"] }, OWNER)).roles as typeof mine;
    await ok("PUT", `/pages/${people.databaseId}/restriction`, undefined, OWNER);
    expect(await refused("GET", `${at}?teamspace=${led}`)).toEqual([403, "forbidden"]);
    expect(await refused("POST", at, { ...body, teamspaceId: led })).toEqual([403, "forbidden"]);
    await ok("POST", `/knowledge?teamspace=${led}`, { roles: ["people"] });
    expect((await ok("GET", `/knowledge?teamspace=${led}`, undefined, OWNER)).roles.people.databaseId).toBe(people.databaseId);
  });
});

describe("after sharing", () => {
  const fill = async (page: string, day: string, attendees = [{ name: "Ada", email: "ada@acme.example" }, { name: "New", email: "new@acme.example" }]) => {
    for (let i = 0; i < 5; i += 1) {
      const res = await world.call("POST", "/knowledge/fill", { actor: BUILDER, headers: { "x-internal-caller": "meetings-worker" }, body: { meetingPageId: page, endedAt: `${day}T10:00:00.000Z`, day, attendees } });
      expect(res.body.error).toBeUndefined();
      if (res.body.data.status !== "more") return;
    }
  };
  const met = async () => {
    const there = await team();
    return (await rows(there.people, OWNER)).map((r) => [r.title, r.values[there.people.columns.lastMet!]?.start]);
  };
  test("the shared row moves on with the teamspace's meetings only, and nobody is added there", async () => {
    const a = await ada();
    const { pageId } = await share(a.id, ["title", "lastMet"]);
    await fill((await ok("POST", "/pages", { title: "Own call" })).page.id, "2099-01-01");
    expect(await met()).toEqual([["Ada Lind", "2026-12-01"]]);
    const inTeam = (await ok("POST", "/pages", { title: "Team call", teamspaceId: sales })).page.id;
    await fill(inTeam, "2099-02-01");
    expect(await met()).toEqual([["Ada Lind", "2099-02-01"]]);
    expect((await ok("GET", `/pages/${pageId}/linked`, undefined, OWNER)).links.map((l: { page: { title: string } }) => l.page.title)).toEqual(["Team call"]);
    // A page there that not everyone can open says nothing.
    const hidden = (await ok("POST", "/pages", { title: "Hidden call", teamspaceId: sales })).page.id;
    await ok("PUT", `/pages/${hidden}/restriction`);
    await fill(hidden, "2099-03-01");
    expect(await met()).toEqual([["Ada Lind", "2099-02-01"]]);
  });

  test("two addresses made one: the next meeting with either finds the row that stayed", async () => {
    const keep = await row(mine.people, "Ada", { email: "ada@acme.example" });
    const other = await row(mine.people, "Ada", { email: "ada@else.example" });
    await ok("POST", `/pages/${keep}/merge/${other}`, { choices: { [mine.people.columns.email!]: "mine" } });
    await fill((await ok("POST", "/pages", { title: "Call" })).page.id, "2099-01-01", [{ name: "Ada", email: "ada@else.example" }]);
    const all = await rows(mine.people);
    expect(all.map((r) => [r.id, r.values[mine.people.columns.lastMet!]?.start])).toEqual([[keep, "2099-01-01"]]);
    // Gone for good, it is still the same person.
    await ok("DELETE", `/pages/${other}?permanent=1`);
    await fill((await ok("POST", "/pages", { title: "Call" })).page.id, "2099-01-02", [{ name: "Ada", email: "ada@else.example" }]);
    expect((await rows(mine.people)).map((r) => r.values[mine.people.columns.lastMet!].start)).toEqual(["2099-01-02"]);
  });
});

describe("merging", () => {
  test("a choice for each value that differs; notes, links, tasks and shares come along; the other goes to the trash", async () => {
    const a = await ada();
    const c = mine.people.columns;
    await share(a.id, ["title"]);
    const keep = await row(mine.people, "Ada L", { email: "ADA@acme.example", lastMet: { start: "2026-01-01" } });
    await write(keep, "Kept note");
    expect((await about(keep)).same).toEqual([{ pageId: a.id, title: "Ada Lind" }]);
    const seen = await ok("GET", `/pages/${keep}/merge/${a.id}`);
    expect(seen.fields.map(({ seen: _, ...f }: { seen: string }) => f)).toEqual([{ key: "title", name: "Name", mine: "Ada L", theirs: "Ada Lind" }, { key: c.email, name: "Email", mine: "ADA@acme.example", theirs: "ada@acme.example" }]);
    expect(await refused("POST", `/pages/${keep}/merge/${a.id}`, {})).toEqual([409, "choose_values"]);
    await ok("POST", `/pages/${keep}/merge/${a.id}`, { choices: { title: "theirs", [c.email!]: "mine" } });
    const [now, ...rest] = await rows(mine.people);
    expect(rest).toEqual([]);
    expect([now!.id, now!.title, now!.values[c.role!], now!.values[c.lastMet!].start, now!.values[c.company!]]).toEqual([keep, "Ada Lind", "Secretrole", "2026-12-01", [a.acme]]);
    expect(await textOf(keep)).toMatch(/Kept note[\s\S]*Secretnote about the budget/);
    const [task] = await rows(mine.tasks);
    expect(task!.values[mine.tasks.columns.person!]).toEqual([keep]);
    // The meeting it was in, and once more as what mentions it.
    expect((await ok("GET", `/pages/${keep}/linked`)).links.map((l: { page: { title: string }; kind: string }) => [l.page.title, l.kind])).toEqual([["Secretcall", "meeting"]]);
    expect(await about(keep)).toMatchObject({ same: [], shares: [{ teamspaceId: sales }] });
    expect((await ok("GET", `/pages/${a.id}`)).page.trashedAt).not.toBeNull();
  });

  test("mentions of the row that went are the other's; restored, they are its own again", async () => {
    const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
    const plan = (await ok("POST", "/pages", { title: "Plan" })).page.id;
    await ok("POST", `/pages/${plan}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: other } }] }] });
    const links = async (id: string) => (await ok("GET", `/pages/${id}/linked`)).links.map((l: { page: { title: string } }) => l.page.title);
    await ok("POST", `/pages/${keep}/merge/${other}`, {});
    expect(await links(keep)).toEqual(["Plan"]);
    await ok("POST", `/pages/${other}/restore`);
    expect([await links(keep), await links(other)]).toEqual([[], ["Plan"]]);
  });

  test("asked for again after it stopped, it copies the notes once", async () => {
    const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Ada", {})];
    await write(other, "Only once");
    const db = world.database.db;
    db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF trashed_at ON kp_pages WHEN NEW.trashed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'stop'); END`);
    expect((await refused("POST", `/pages/${keep}/merge/${other}`, {}))[0]).toBe(503);
    db.exec("DROP TRIGGER stop");
    await ok("POST", `/pages/${keep}/merge/${other}`, {});
    expect((await textOf(keep)).match(/Only once/g)).toHaveLength(1);
  });

  test("refused: another database, itself, someone else's, pages inside, or access of its own", async () => {
    const [keep, other] = [await row(mine.people, "Ada", {}), await row(mine.people, "Bo", {})];
    const acme = await row(mine.companies, "Acme", {});
    for (const id of [acme, keep, "pg_x"]) expect((await refused("POST", `/pages/${keep}/merge/${id}`, {}))[0]).toBe(404);
    for (const actor of [OWNER, VIEWER]) expect((await refused("POST", `/pages/${keep}/merge/${other}`, {}, actor))[0]).toBe(404);
    const inside = (await ok("POST", "/pages", { title: "Inside", parentId: other })).page.id;
    expect(await refused("POST", `/pages/${keep}/merge/${other}`, {})).toEqual([409, "cannot_merge"]);
    await ok("DELETE", `/pages/${inside}`);
    await ok("PUT", `/pages/${keep}/grants`, { principal: { userId: OWNER.subjectId }, role: "view" });
    expect(await refused("GET", `/pages/${keep}/merge/${other}`)).toEqual([409, "cannot_merge"]);
    expect(await rows(mine.people)).toHaveLength(2);
  });
});
