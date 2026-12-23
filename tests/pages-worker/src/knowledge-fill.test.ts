// keeper-knowledge KE-2: a meeting's attendees become people and companies.
// Who counts as one is a table; the rest runs the real routes and SQL.

import { companyName, outsiders } from "@pages-worker/knowledge/attendees";
import { FILL_PER_REQUEST } from "@pages-worker/knowledge/fill";
import { route } from "@pages-worker/router";
import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { BUILDER, ORG_A_PUBLIC, OWNER, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

describe("who is a person", () => {
  const from = (emails: string[], own = ["me@home.example"], colleagues: string[] = []) =>
    outsiders(emails.map((email) => ({ name: null, email })), own, new Set(colleagues)).map((p) => p.email);

  test("not the member, their colleagues, or anyone at their domain", () => {
    expect(from(["ME@home.example", "me+cal@home.example", "bo@home.example", "ada@acme.example", "cy@else.example"], undefined, ["cy@else.example"])).toEqual(["ada@acme.example"]);
  });
  test("a member on free mail has no colleagues by domain, and is known however it is written", () => {
    expect(from(["m.e@gmail.com", "ada@gmail.com"], ["me@gmail.com"])).toEqual(["ada@gmail.com"]);
  });
  test.each(["no-reply@acme.example", "noreply@acme.example", "calendar-noreply@acme.example", "info@acme.example", "sales@acme.example", "team@acme.example", "eng-list@acme.example", "all@acme.example", "room-4@acme.example", "notifications@acme.example", "x@group.calendar.google.com", "c_123@resource.calendar.google.com", "dev@googlegroups.com", "a@lists.acme.example", "not an address", "", "a@b"])(
    "not %s",
    (email) => expect(from([email])).toEqual([]),
  );
  test("people whose names only look like one are kept", () => {
    expect(from(["information.ada@acme.example", "alli@acme.example", "tim.roomer@acme.example", "salesa@acme.example"])).toHaveLength(4);
  });
  test("once each, with the name the invite has; free mail makes no company", () => {
    expect(outsiders([{ name: null, email: "Ada@Acme.example" }, { name: " Ada  L ", email: "ada@acme.example" }, { name: "x@y.z", email: "x@gmail.com" }], [], new Set())).toEqual([
      { email: "ada@acme.example", name: "Ada L", domain: "acme.example" },
      { email: "x@gmail.com", name: null, domain: null },
    ]);
  });
  test.each([["acme.com", "Acme"], ["acme.co.uk", "Acme"], ["mail.acme.io", "Acme"], ["big-co.com.au", "Big-co"], ["co.uk", "Co"]])("%s is %s", (domain, name) => expect(companyName(domain)).toBe(name));
});

// ── Filling ──────────────────────────────────────────────────

let world: World;
let members: Array<{ subjectId: string; email: string }>;
let membersAnswer: number;
beforeEach(() => {
  world = createWorld();
  membersAnswer = 200;
  members = [
    { subjectId: BUILDER.subjectId, email: "bea@home.example" },
    { subjectId: OWNER.subjectId, email: "olu@elsewhere.example" },
  ];
  const membership = world.env.MEMBERSHIP_WORKER!;
  world.env.MEMBERSHIP_WORKER = {
    fetch: async (input: string, init?: RequestInit) => {
      if (init?.method !== "GET") return membership.fetch(input, init);
      if (membersAnswer !== 200) return new Response("{}", { status: membersAnswer });
      // Two pages, one member on each.
      const second = new URL(input).searchParams.get("cursor") === "2";
      return Response.json({ data: { members: [members[second ? 1 : 0]] }, meta: { cursor: second ? null : "2" } });
    },
  } as unknown as Fetcher;
  world.env.IDENTITY_WORKER = {
    fetch: async (_input: string, init?: RequestInit) => {
      const { userIds } = JSON.parse(String(init?.body)) as { userIds: string[] };
      return Response.json({ data: { users: members.filter((m) => userIds.includes(m.subjectId)).map((m) => ({ id: m.subjectId, email: m.email, displayName: "" })) } });
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = BUILDER): Promise<any> {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect([method, path, res.body.error]).toEqual([method, path, undefined]);
  return res.body.data;
}
type Attendee = { name?: string | null; email: string };
interface Fill {
  page?: string;
  attendees: Attendee[];
  day?: string;
  endedAt?: string;
  ownAddress?: string;
  past?: boolean;
}
let count = 0;
const meeting = async (actor: Actor = BUILDER) => (await ok("POST", "/pages", { title: `Call ${(count += 1)}` }, actor)).page.id as string;
async function ask(f: Fill, actor: Actor = BUILDER, headers: Record<string, string> = { "x-internal-caller": "meetings-worker" }) {
  const { page, attendees, ...rest } = f;
  return world.call("POST", "/knowledge/fill", {
    actor,
    headers,
    body: { meetingPageId: page ?? (await meeting(actor)), endedAt: "2099-01-05T10:00:00.000Z", day: "2099-01-05", attendees: attendees.map((a) => ({ name: null, ...a })), ...rest },
  });
}
async function fill(f: Fill, actor?: Actor): Promise<string> {
  const page = f.page ?? (await meeting(actor));
  for (let i = 0; i < 20; i += 1) {
    const res = await ask({ ...f, page }, actor);
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    if (res.body.data.status !== "more") {
      expect(res.body.data.status).toBe("done");
      return page;
    }
  }
  throw new Error("never done");
}
const setUp = async (actor: Actor = BUILDER) => (await ok("POST", "/knowledge", {}, actor)).roles as Record<"people" | "companies" | "tasks", { databaseId: string; columns: Record<string, string> }>;
const rows = async (databaseId: string) =>
  (await ok("POST", `/databases/${databaseId}/query`, { sorts: [{ property: "title", direction: "asc" }] })).rows as Array<{ id: string; title: string; values: Record<string, any> }>;
const links = (page: string) => (world.database.db.prepare(`SELECT row_id FROM kp_row_page_links WHERE page_id = ?`).all(pageUuid(page)) as unknown[]).length;
const ADA = { name: "Ada Lind", email: "ada@acme.example" };
const CY = { name: "Cy Moor", email: "cy@acme.example" };

describe("filling", () => {
  test("two people from one company: two people, one company, linked to each other and the meeting", async () => {
    const { people, companies } = await setUp();
    const page = await fill({ attendees: [ADA, CY, { email: "bea@home.example" }, { email: "olu@elsewhere.example" }, { email: "info@acme.example" }] });
    const [acme] = await rows(companies.databaseId);
    const got = await rows(people.databaseId);
    expect(got.map((r) => [r.title, r.values[people.columns.email!], r.values[people.columns.company!], r.values[people.columns.lastMet!]])).toEqual([
      ["Ada Lind", "ada@acme.example", [acme!.id], { start: "2099-01-05" }],
      ["Cy Moor", "cy@acme.example", [acme!.id], { start: "2099-01-05" }],
    ]);
    expect([acme!.title, acme!.values[companies.columns.domain!], acme!.values[companies.columns.people!].length]).toEqual(["Acme", "acme.example", 2]);
    expect(links(page)).toBe(3);
    // Nobody else can find them, nor after the rows are changed by a second meeting.
    await fill({ attendees: [ADA, CY], day: "2099-01-06" });
    expect((await ok("GET", "/search?q=Lind", undefined, OWNER)).results).toEqual([]);
    for (const table of ["events_audit_entries", "events_event_log"]) expect(JSON.stringify(world.database.db.prepare(`SELECT * FROM ${table}`).all())).not.toMatch(/Lind|ada@acme/);
  });

  test("again, and the next meeting: nobody new, a later day, and what the member typed stands", async () => {
    const { people, companies } = await setUp();
    const page = await fill({ attendees: [ADA, CY] });
    const before = world.database.count("kp_pages");
    await fill({ page, attendees: [ADA, CY] });
    const [ada] = await rows(people.databaseId);
    await ok("PATCH", `/pages/${ada!.id}/values`, { [people.columns.role!]: "CTO", [people.columns.company!]: [] });
    await ok("PATCH", `/pages/${ada!.id}`, { title: "Ada" });
    await fill({ attendees: [ADA, CY], day: "2099-02-01" });
    expect(world.database.count("kp_pages")).toBe(before + 1); // the second meeting's own page
    const [now, cy] = await rows(people.databaseId);
    expect(now).toMatchObject({ title: "Ada", values: { [people.columns.role!]: "CTO", [people.columns.lastMet!]: { start: "2099-02-01" } } });
    // Cleared by the member: it stays cleared.
    expect(now!.values[people.columns.company!] ?? []).toEqual([]);
    expect(cy!.values[people.columns.company!]).toHaveLength(1);
    expect((await rows(companies.databaseId))[0]!.values[companies.columns.lastMet!]).toEqual({ start: "2099-02-01" });
  });

  test("a last met the member set or cleared is theirs, and an older meeting takes no day back", async () => {
    const { people } = await setUp();
    await fill({ attendees: [ADA, CY], day: "2099-03-03" });
    const [ada, cy] = await rows(people.databaseId);
    const met = people.columns.lastMet!;
    await fill({ attendees: [ADA], day: "2098-01-01" });
    expect((await rows(people.databaseId))[0]!.values[met]).toEqual({ start: "2099-03-03" });
    await ok("PATCH", `/pages/${ada!.id}/values`, { [met]: { start: "2099-03-01" } });
    await ok("PATCH", `/pages/${cy!.id}/values`, { [met]: null });
    await fill({ attendees: [ADA, CY], day: "2099-04-04" });
    expect((await rows(people.databaseId)).map((r) => r.values[met])).toEqual([{ start: "2099-03-01" }, undefined]);
  });

  test("two meetings at once add one of each", async () => {
    const { people, companies } = await setUp();
    await Promise.all([1, 2, 3].map(() => fill({ attendees: [ADA, CY] })));
    expect([(await rows(people.databaseId)).length, (await rows(companies.databaseId)).length]).toEqual([2, 1]);
  });

  test("someone the member already had, whatever the case, is that person; empty cells are filled", async () => {
    const { people, companies } = await setUp();
    const mine = (await ok("POST", `/databases/${people.databaseId}/rows`, { title: "A. Lind", values: { [people.columns.email!]: "ADA@Acme.example" } })).page.id;
    await ok("POST", `/databases/${companies.databaseId}/rows`, { title: "Acme Inc", values: { [companies.columns.domain!]: "https://www.acme.example" } });
    await fill({ attendees: [ADA] });
    const got = await rows(people.databaseId);
    expect(got.map((r) => [r.id, r.title, r.values[people.columns.company!]?.length])).toEqual([[mine, "A. Lind", 1]]);
    expect((await rows(companies.databaseId)).map((r) => r.title)).toEqual(["Acme Inc"]);
  });

  test("one in the trash is not added again, nor after it is gone for good", async () => {
    const { people } = await setUp();
    await fill({ attendees: [ADA, CY] });
    const [ada] = await rows(people.databaseId);
    await ok("DELETE", `/pages/${ada!.id}`);
    await fill({ attendees: [ADA] });
    expect((await rows(people.databaseId)).map((r) => r.title)).toEqual(["Cy Moor"]);
    await purgeExpiredTrash(world.env, new Date("2100-01-01"));
    expect(world.database.count("kp_pages", `id = '${pageUuid(ada!.id)}'`)).toBe(0);
    expect(world.database.count("kp_row_fills", `row_id = '${pageUuid(ada!.id)}'`)).toBe(1);
    await fill({ attendees: [ADA] });
    expect((await rows(people.databaseId)).map((r) => r.title)).toEqual(["Cy Moor"]);
  });

  test("removed for good stays removed: a row the member made, and one whose address they changed", async () => {
    const { people, companies } = await setUp();
    const email = people.columns.email!;
    const typed = (await ok("POST", `/databases/${people.databaseId}/rows`, { title: "Ada", values: { [email]: "ADA@acme.example" } })).page.id;
    const site = (await ok("POST", `/databases/${companies.databaseId}/rows`, { title: "Acme", values: { [companies.columns.domain!]: "https://www.acme.example/about" } })).page.id;
    await fill({ attendees: [{ email: "old@beta.example" }] });
    const moved = (await rows(people.databaseId)).find((r) => r.values[email] === "old@beta.example")!.id;
    await ok("PATCH", `/pages/${moved}/values`, { [email]: "new@beta.example" });
    for (const id of [typed, site]) {
      await ok("DELETE", `/pages/${id}`);
      await ok("DELETE", `/pages/${id}?permanent=1`);
    }
    await ok("DELETE", `/pages/${moved}`);
    await purgeExpiredTrash(world.env, new Date("2100-01-01"));
    await fill({ attendees: [ADA, { email: "new@beta.example" }, { email: "old@beta.example" }] });
    expect(await rows(people.databaseId)).toEqual([]);
    expect((await rows(companies.databaseId)).map((r) => r.title)).toEqual(["Beta"]);
    // No address is kept.
    expect(JSON.stringify(world.database.db.prepare(`SELECT * FROM kp_row_fills`).all())).not.toMatch(/acme|beta/i);
  });

  test("named by address until a calendar says the name, unless the member named them", async () => {
    const { people } = await setUp();
    await fill({ attendees: [{ email: ADA.email }, { email: CY.email }] });
    const [ada, cy] = await rows(people.databaseId);
    expect([ada!.title, cy!.title]).toEqual([ADA.email, CY.email]);
    await ok("PATCH", `/pages/${cy!.id}`, { title: "Cyrus" });
    await fill({ attendees: [ADA, CY] });
    expect((await rows(people.databaseId)).map((r) => r.title)).toEqual(["Ada Lind", "Cyrus"]);
  });

  test("a column that is gone is skipped; without the address column nobody is added", async () => {
    const { people, companies } = await setUp();
    await ok("DELETE", `/databases/${people.databaseId}/properties/${people.columns.lastMet}`);
    await fill({ attendees: [ADA] });
    expect((await rows(people.databaseId))[0]!.values[people.columns.company!]).toHaveLength(1);
    await ok("DELETE", `/databases/${people.databaseId}/properties/${people.columns.email}`);
    await fill({ attendees: [CY, { email: "z@zeta.example" }] });
    expect(await rows(people.databaseId)).toHaveLength(1);
    expect((await rows(companies.databaseId)).map((r) => r.title)).toEqual(["Acme", "Zeta"]);
  });

  test("a big meeting goes in parts; more than 25 people is an event and fills nobody", async () => {
    const { people } = await setUp();
    const crowd = (n: number) => Array.from({ length: n }, (_, i) => ({ email: `p${i}@c${i % 3}.example` }));
    const page = await meeting();
    expect((await ask({ page, attendees: crowd(25) })).body.data.status).toBe("more");
    expect((await rows(people.databaseId)).length).toBeLessThanOrEqual(FILL_PER_REQUEST);
    await fill({ page, attendees: crowd(25) });
    expect(await rows(people.databaseId)).toHaveLength(25);
    await fill({ attendees: crowd(26).map((a) => ({ email: `x${a.email}` })) });
    expect(await rows(people.databaseId)).toHaveLength(25);
  });

  test("colleagues at the calendar's own address are not outsiders", async () => {
    const { people } = await setUp();
    await fill({ attendees: [{ email: "boss@work.example" }, ADA], ownAddress: "bea@work.example" });
    expect((await rows(people.databaseId)).map((r) => r.title)).toEqual(["Ada Lind"]);
  });
});

describe("when not to", () => {
  test("no databases, turned off, or a meeting from before: off, until the member agrees", async () => {
    expect((await ask({ attendees: [ADA] })).body.data).toEqual({ status: "off" });
    const { people } = await setUp();
    const before = { attendees: [ADA], endedAt: "2020-01-01T00:00:00.000Z", day: "2020-01-01" };
    expect((await ask(before)).body.data).toEqual({ status: "off" });
    await fill({ ...before, past: true });
    expect(await rows(people.databaseId)).toHaveLength(1);
    await ok("DELETE", "/knowledge/people");
    await ok("DELETE", "/knowledge/companies");
    expect((await ask({ attendees: [CY] })).body.data).toEqual({ status: "off" });
  });

  test("notes in the trash, or that the member cannot open, add nobody", async () => {
    const { people } = await setUp();
    const page = await meeting();
    await ok("DELETE", `/pages/${page}`);
    await fill({ page, attendees: [ADA] });
    const theirs = await meeting(OWNER);
    await ok("PUT", `/pages/${theirs}/restriction`, undefined, OWNER);
    await fill({ page: theirs, attendees: [ADA] });
    expect(await rows(people.databaseId)).toEqual([]);
  });

  test("not knowing who works here is not nobody: it is asked again later", async () => {
    const { people } = await setUp();
    membersAnswer = 500;
    expect((await ask({ attendees: [ADA] })).status).toBe(503);
    expect(await rows(people.databaseId)).toEqual([]);
  });

  test("nor is not knowing the member's own address: their colleagues are no strangers", async () => {
    const { people } = await setUp();
    const identity = world.env.IDENTITY_WORKER!;
    world.env.IDENTITY_WORKER = { fetch: async () => new Response("{}", { status: 503 }) } as unknown as Fetcher;
    expect((await ask({ attendees: [{ email: "cole@home.example" }, ADA] })).status).toBe(503);
    world.env.IDENTITY_WORKER = identity;
    await fill({ attendees: [{ email: "cole@home.example" }, ADA] });
    expect((await rows(people.databaseId)).map((r) => r.title)).toEqual(["Ada Lind"]);
  });

  test("a workspace too big to read adds nobody", async () => {
    const { people } = await setUp();
    const membership = world.env.MEMBERSHIP_WORKER!;
    world.env.MEMBERSHIP_WORKER = { fetch: async (input: string, init?: RequestInit) => (init?.method === "GET" ? Response.json({ data: { members: [] }, meta: { cursor: "more" } }) : membership.fetch(input, init)) } as unknown as Fetcher;
    await fill({ attendees: [ADA] });
    expect(await rows(people.databaseId)).toEqual([]);
  });

  test("opened to others since: nothing is added until the member says yes", async () => {
    const { people, companies } = await setUp();
    for (const r of [people, companies]) await ok("PUT", `/pages/${r.databaseId}/grants`, { principal: { userId: OWNER.subjectId }, role: "view" });
    expect((await ok("GET", "/knowledge")).roles.people).toMatchObject({ state: "on", shared: true, waiting: true });
    expect((await ask({ attendees: [ADA] })).body.data).toEqual({ status: "off" });
    await ok("PUT", "/knowledge/people", { databaseId: people.databaseId, columns: people.columns, allowShared: true });
    expect((await ok("GET", "/knowledge")).roles.people).toMatchObject({ state: "on", shared: true, waiting: false });
    await fill({ attendees: [ADA] });
    expect((await rows(people.databaseId)).map((r) => r.title)).toEqual(["Ada Lind"]);
    expect(await rows(companies.databaseId)).toEqual([]);
  });

  test("a value typed while it is being filled is kept", async () => {
    const { people } = await setUp();
    await fill({ attendees: [ADA], day: "2099-01-01" });
    const [ada] = await rows(people.databaseId);
    const met = people.columns.lastMet!;
    let typed = false;
    let guards = 0;
    world.database.intercept = async (sql) => {
      // The company's row is written first, then hers.
      if (!sql.includes("changed meanwhile") || (guards += 1) !== 2) return;
      typed = true;
      world.database.intercept = null;
      await ok("PATCH", `/pages/${ada!.id}/values`, { [met]: { start: "2098-12-31" } });
    };
    const res = await ask({ attendees: [ADA], day: "2099-05-05" });
    expect([typed, res.status, (await rows(people.databaseId))[0]!.values[met]]).toEqual([true, 503, { start: "2098-12-31" }]);
    await fill({ attendees: [ADA], day: "2099-05-05" });
    expect((await rows(people.databaseId))[0]!.values[met]).toEqual({ start: "2098-12-31" });
  });

  test("only meetings-worker may ask, over its binding", async () => {
    await setUp();
    expect((await ask({ attendees: [ADA] }, BUILDER, {})).status).toBe(404);
    expect((await ask({ attendees: [ADA] }, BUILDER, { "x-internal-caller": "mcp-worker" })).status).toBe(404);
    const outside = await route(new Request(`https://evil.example/v1/organizations/${ORG_A_PUBLIC}/knowledge/fill`, { method: "POST", headers: { "x-internal-caller": "meetings-worker", "x-actor-subject-id": BUILDER.subjectId, "x-actor-subject-type": "user" }, body: "{}" }), world.env);
    expect(outside.status).toBe(404);
    // As someone else, it fills that person's databases only.
    expect((await ask({ page: await meeting(OWNER), attendees: [ADA] }, VIEWER)).body.data).toEqual({ status: "off" });
  });
});

// ── KE-6: what is known before a meeting ─────────────────────

describe("the brief's sources", () => {
  const brief = async (body: Record<string, unknown>, actor: Actor = BUILDER, caller = "meetings-worker") =>
    world.call("POST", "/knowledge/brief", { actor, headers: { "x-internal-caller": caller }, body: { attendees: [ADA, CY], before: "2099-02-01T10:00:00.000Z", ...body } });
  const sources = async (body: Record<string, unknown> = {}, actor?: Actor) => {
    const res = await brief(body, actor);
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    return res.body.data as { outside: boolean; people: any[]; meetings: any[]; tasks: any[]; pages: any[] };
  };

  test("the member's rows, their meetings newest first and before this one, and the open tasks", async () => {
    const { people, companies, tasks } = await setUp();
    const first = await fill({ attendees: [ADA], endedAt: "2099-01-05T10:00:00.000Z" });
    const second = await fill({ attendees: [ADA, CY], endedAt: "2099-01-07T10:00:00.000Z" });
    const later = await fill({ attendees: [ADA], endedAt: "2099-03-07T10:00:00.000Z" });
    const [ada, cy] = await rows(people.databaseId);
    const [acme] = await rows(companies.databaseId);
    const status = (await ok("GET", `/databases/${tasks.databaseId}`)).database.properties.find((p: { id: string }) => p.id === tasks.columns.status).config.options;
    const task = async (title: string, values: Record<string, unknown>) => (await ok("POST", `/databases/${tasks.databaseId}/rows`, { title, values })).page.id as string;
    const open = await task("Send the price", { [tasks.columns.person!]: [ada!.id], [tasks.columns.due!]: { start: "2099-01-20" }, [tasks.columns.status!]: status[0].id });
    const theirs = await task("Renew the contract", { [tasks.columns.company!]: [acme!.id] });
    await task("Done already", { [tasks.columns.person!]: [ada!.id], [tasks.columns.status!]: status.at(-1).id });
    await task("Nobody's", {});

    const got = await sources();
    expect(got.outside).toBe(true);
    const company = { name: "Acme", pageId: acme!.id };
    expect(got.people).toEqual([
      { name: "Ada Lind", email: "ada@acme.example", pageId: ada!.id, company },
      { name: "Cy Moor", email: "cy@acme.example", pageId: cy!.id, company },
    ]);
    expect(got.meetings.map((m) => m.pageId)).toEqual([second, first]);
    expect(got.tasks).toEqual([
      { pageId: open, databaseId: tasks.databaseId, title: "Send the price", due: "2099-01-20" },
      { pageId: theirs, databaseId: tasks.databaseId, title: "Renew the contract", due: null },
    ]);
    // Its own page is not its last time, nor one in the trash.
    await ok("DELETE", `/pages/${second}`);
    expect((await sources({ exceptPageId: first, pages: [first, second, later] })).meetings).toEqual([]);
    expect((await sources({ pages: [first, second] })).pages.map((p) => p.pageId)).toEqual([first]);
    // Nothing was written.
    expect(await rows(people.databaseId)).toHaveLength(2);
  });

  test("someone new from a known company brings that company's meetings; a stranger brings nothing", async () => {
    await setUp();
    const met = await fill({ attendees: [ADA] });
    const news = await sources({ attendees: [CY] });
    expect([news.people[0].pageId, news.people[0].company.name, news.meetings.map((m) => m.pageId)]).toEqual([null, "Acme", [met]]);
    const stranger = await sources({ attendees: [{ name: "Flo", email: "flo@else.example" }] });
    expect(stranger).toEqual({ outside: true, people: [{ name: "Flo", email: "flo@else.example", pageId: null, company: { name: "Else", pageId: null } }], meetings: [], tasks: [], pages: [] });
  });

  test("another member sees none of it, and names no page they cannot open", async () => {
    const { people } = await setUp();
    const met = await fill({ attendees: [ADA] });
    await ok("PUT", `/pages/${met}/restriction`, undefined, OWNER);
    members[1] = { subjectId: VIEWER.subjectId, email: "vic@elsewhere.example" };
    const got = await sources({ pages: [met, people.databaseId] }, VIEWER);
    expect([got.meetings, got.tasks, got.pages, got.people.map((p) => p.pageId)]).toEqual([[], [], [], [null, null]]);
  });

  test("colleagues only when asked; not from the edge; a failed read is not nobody", async () => {
    await setUp();
    const attendees = [{ name: "Olu", email: "olu@elsewhere.example" }, { email: "bea@home.example" }];
    expect(await sources({ attendees })).toMatchObject({ outside: false, people: [] });
    expect(await sources({ attendees, ask: true })).toMatchObject({ outside: false, people: [{ name: "Olu", company: null }] });
    expect((await brief({}, BUILDER, "api-edge")).status).toBe(404);
    expect((await brief({ before: "soon" })).status).toBe(422);
    membersAnswer = 500;
    expect((await brief({})).status).toBe(503);
  });
});
