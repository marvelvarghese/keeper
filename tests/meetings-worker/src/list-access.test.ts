// KG-31: the list of meetings is the list of those whose page the caller can
// open, against the real pages-worker and its access function: for a member,
// for an agent acting for them, in every form of the list. Nothing in an
// answer, its cursor included, says that a hidden meeting exists.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ListMeetingsResponse, PublicMeeting } from "@saas/contracts/meetings";
import { route as pagesRoute } from "@pages-worker/router";
import { BUILDER, createWorld, ORG_A, OWNER, uuidOf, type Actor, type World } from "./harness.js";

let world: World;
/** Calls from one Worker to another, from meetings-worker down. */
let calls: number;

beforeEach(() => {
  world = createWorld();
  calls = 0;
  const counted = (inner: Pick<Fetcher, "fetch">): Fetcher =>
    ({
      fetch(input: Request | string, init?: RequestInit) {
        calls += 1;
        return inner.fetch(input as Request, init);
      },
    }) as unknown as Fetcher;
  world.env.MEMBERSHIP_WORKER = counted(world.env.MEMBERSHIP_WORKER!);
  world.env.POLICY_WORKER = counted(world.env.POLICY_WORKER!);
  const real = { PLATFORM_DB: world.env.PLATFORM_DB, MEMBERSHIP_WORKER: world.env.MEMBERSHIP_WORKER, POLICY_WORKER: world.env.POLICY_WORKER, ENVIRONMENT: "test" };
  world.env.PAGES_WORKER = counted({
    fetch: (input: Request | string, init?: RequestInit) => pagesRoute(input instanceof Request ? input : new Request(input, init), real as never),
  } as unknown as Fetcher);
});
afterEach(() => world.close());

let minute = 0;
/** A meeting a minute newer than the one before it. */
async function meeting(title: string, options: { actor?: Actor; parentId?: string; calendarEvent?: unknown } = {}): Promise<PublicMeeting> {
  const { actor = OWNER, ...body } = options;
  const res = await world.call("POST", "/meetings", { actor, body: { title, ...body } });
  expect(res.status).toBe(201);
  const made = res.body.data.meeting as PublicMeeting;
  const at = new Date(Date.UTC(2026, 11, 1, 0, (minute += 1))).toISOString();
  world.database.db.prepare("UPDATE kg_meetings SET created_at = ? WHERE id = ?").run(at, uuidOf(made.id));
  return { ...made, createdAt: at };
}

/** Restricts the page to the owner. */
function restrict(pageId: string): void {
  const db = world.database.db;
  db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-01')`).run(uuidOf(pageId), ORG_A, OWNER.subjectId);
  db.prepare(
    `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'full', ?, '2026-12-01', '2026-12-01')`,
  ).run(crypto.randomUUID(), ORG_A, uuidOf(pageId), OWNER.subjectId, OWNER.subjectId);
}

/** Puts pages in a private teamspace that neither of them is in. */
function intoPrivateTeamspace(...pageIds: string[]): void {
  const id = crypto.randomUUID();
  world.database.db
    .prepare(`INSERT INTO kp_teamspaces (project_id, org_id, name, access, position, created_by, created_at, updated_at) VALUES (?, ?, 'Board', 'private', 'a', ?, '2026-12-01', '2026-12-01')`)
    .run(id, ORG_A, OWNER.subjectId);
  for (const pageId of pageIds) world.database.db.prepare("UPDATE kp_pages SET teamspace_id = ? WHERE id = ?").run(id, uuidOf(pageId));
}

function connect(user: Actor, rootPageId: string | null = null): Record<string, string> {
  const id = crypto.randomUUID();
  world.database.db
    .prepare(`INSERT INTO kp_agent_connections (id, org_id, user_id, name, access, root_page_id, via, created_at) VALUES (?, ?, ?, 'Claude', 'read', ?, 'token', '2026-12-01')`)
    .run(id, ORG_A, user.subjectId, rootPageId && uuidOf(rootPageId));
  return { "x-agent-connection-id": `agc_${id.replace(/-/g, "")}`, "x-internal-caller": "mcp-worker" };
}

interface Caller {
  actor: Actor;
  headers?: Record<string, string>;
}
const member = (actor: Actor): Caller => ({ actor });
const agentOf = (actor: Actor, rootPageId?: string): Caller => ({ actor, headers: connect(actor, rootPageId) });

async function list(caller: Caller, query = ""): Promise<ListMeetingsResponse> {
  const res = await world.call("GET", `/meetings${query}`, caller);
  expect(res.status).toBe(200);
  return res.body.data as ListMeetingsResponse;
}
const titles = (data: ListMeetingsResponse) => data.meetings.map((m) => m.title);
/** The answer with its cursor readable, to look for what must not be in it. */
const spelledOut = (data: ListMeetingsResponse) => JSON.stringify(data) + (data.nextCursor ? atob(data.nextCursor) : "");

const EVENT = { provider: "google", eventId: "evt1", title: "Review", startsAt: "2026-12-01T10:00:00.000Z", endsAt: "2026-12-01T10:30:00.000Z", attendees: [] };
const WINDOW = "?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z";
const callers: Array<[string, (actor: Actor) => Caller]> = [
  ["a member", member],
  ["an agent acting for them", (actor) => agentOf(actor)],
];

describe.each(callers)("the list for %s", (_name, as) => {
  it("has the meetings whose page they can open, in the plain list, a window and by page", async () => {
    const open = await meeting("Weekly sync");
    const secret = await meeting("Layoffs");
    const under = await meeting("Layoffs, part two", { parentId: secret.pageId });
    restrict(secret.pageId);
    for (const query of ["", WINDOW]) {
      const theirs = await list(as(BUILDER), query);
      expect(titles(theirs)).toEqual(["Weekly sync"]);
      expect(theirs.nextCursor).toBeNull();
      expect(titles(await list(as(OWNER), query))).toEqual(["Layoffs, part two", "Layoffs", "Weekly sync"]);
    }
    expect(await list(as(BUILDER), `?pageId=${under.pageId}`)).toEqual({ meetings: [], nextCursor: null });
    expect(titles(await list(as(OWNER), `?pageId=${under.pageId}`))).toEqual(["Layoffs, part two"]);
    expect(titles(await list(as(BUILDER), `?pageId=${open.pageId}`))).toEqual(["Weekly sync"]);
  });

  it("leaves out their own meeting for a calendar event once its page is closed to them", async () => {
    const mine = await meeting("Review", { actor: BUILDER, calendarEvent: EVENT });
    expect(titles(await list(as(BUILDER), "?calendarEvent=google:evt1"))).toEqual(["Review"]);
    restrict(mine.pageId);
    expect(await list(as(BUILDER), "?calendarEvent=google:evt1")).toEqual({ meetings: [], nextCursor: null });
  });

  it("answers the same, page by page, whether hidden meetings exist or not", async () => {
    const hidden: PublicMeeting[] = [];
    for (const title of ["one", "two", "three", "four", "five"]) {
      await meeting(title);
      for (let i = 0; i < 3; i++) hidden.push(await meeting(`Secret ${title} ${i}`));
    }
    for (const m of hidden) restrict(m.pageId);
    const caller = as(BUILDER);
    const walk = async () => {
      const pages: ListMeetingsResponse[] = [];
      let cursor: string | null = null;
      do {
        const page: ListMeetingsResponse = await list(caller, `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        pages.push(page);
        cursor = page.nextCursor;
      } while (cursor);
      return pages;
    };
    const withHidden = await walk();
    expect(withHidden.map(titles)).toEqual([["five", "four"], ["three", "two"], ["one"]]);
    for (const page of withHidden) {
      for (const m of hidden) {
        for (const said of [m.title!, m.id, m.pageId, uuidOf(m.id), m.createdAt]) expect(spelledOut(page)).not.toContain(said);
      }
    }
    for (const m of hidden) world.database.db.prepare("DELETE FROM kg_meetings WHERE id = ?").run(uuidOf(m.id));
    expect(await walk()).toEqual(withHidden);
  });

  it("says nothing when every meeting is hidden", async () => {
    for (let i = 0; i < 4; i++) restrict((await meeting(`Secret ${i}`)).pageId);
    expect(await list(as(BUILDER), "?limit=2")).toEqual({ meetings: [], nextCursor: null });
  });

  it("answers 503, not an empty list, when pages-worker fails", async () => {
    const { pageId } = await meeting("Weekly sync", { calendarEvent: EVENT });
    const caller = as(OWNER);
    const failures: Array<() => Promise<Response>> = [() => Promise.resolve(new Response("{}", { status: 503 })), () => Promise.reject(new Error("down"))];
    for (const fetch of failures) {
      world.env.PAGES_WORKER = { fetch } as unknown as Fetcher;
      for (const query of ["", WINDOW, `?pageId=${pageId}`, "?calendarEvent=google:evt1"]) {
        expect([query, (await world.call("GET", `/meetings${query}`, caller)).status]).toEqual([query, 503]);
      }
    }
  });
});

describe.each(callers)("mine=1 for %s (KG-32)", (_name, as) => {
  /** Marks the meeting recorded by `actor`, whoever made it. */
  const recordedBy = (m: PublicMeeting, actor: Actor) =>
    world.database.db.prepare("UPDATE kg_meetings SET recorded_by = ? WHERE id = ?").run(actor.subjectId, uuidOf(m.id));

  it("has the meetings the member made or recorded, and no others", async () => {
    await meeting("Made by the builder", { actor: BUILDER });
    recordedBy(await meeting("Recorded by the builder"), BUILDER);
    recordedBy(await meeting("Made by the builder, recorded by the owner", { actor: BUILDER }), OWNER);
    recordedBy(await meeting("The owner's"), OWNER);
    for (const query of ["?mine=1", `${WINDOW}&mine=1`]) {
      expect(titles(await list(as(BUILDER), query))).toEqual(["Made by the builder, recorded by the owner", "Recorded by the builder", "Made by the builder"]);
      expect(titles(await list(as(OWNER), query))).toEqual(["The owner's", "Made by the builder, recorded by the owner", "Recorded by the builder"]);
    }
  });

  it("neither lists nor hints at their own meetings once the page is closed to them", async () => {
    const hidden: PublicMeeting[] = [];
    for (const title of ["one", "two", "three"]) {
      await meeting(title, { actor: BUILDER });
      await meeting(`The owner's ${title}`);
      for (let i = 0; i < 3; i++) hidden.push(await meeting(`Secret ${title} ${i}`, { actor: BUILDER }));
    }
    for (const m of hidden) restrict(m.pageId);
    const caller = as(BUILDER);
    const walk = async () => {
      const pages: ListMeetingsResponse[] = [];
      let cursor: string | null = null;
      do {
        const page: ListMeetingsResponse = await list(caller, `?mine=1&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        pages.push(page);
        cursor = page.nextCursor;
      } while (cursor);
      return pages;
    };
    const withHidden = await walk();
    expect(withHidden.map(titles)).toEqual([["three", "two"], ["one"]]);
    for (const page of withHidden) {
      for (const m of hidden) {
        for (const said of [m.title!, m.id, m.pageId, uuidOf(m.id), m.createdAt]) expect(spelledOut(page)).not.toContain(said);
      }
    }
    for (const m of hidden) world.database.db.prepare("DELETE FROM kg_meetings WHERE id = ?").run(uuidOf(m.id));
    expect(await walk()).toEqual(withHidden);
  });

  it("leaves out their meeting in a teamspace they are no longer in", async () => {
    await meeting("Still open", { actor: BUILDER });
    intoPrivateTeamspace((await meeting("In the teamspace", { actor: BUILDER })).pageId);
    expect(await list(as(BUILDER), "?mine=1&limit=1")).toMatchObject({ meetings: [{ title: "Still open" }], nextCursor: null });
  });

  it("refuses any other value", async () => {
    for (const value of ["", "0", "true"]) expect([value, (await world.call("GET", `/meetings?mine=${value}`, as(BUILDER))).status]).toEqual([value, 422]);
  });
});

describe.each(callers)("the page a meeting is filed under, for %s (KG-32)", (_name, as) => {
  const filed = (data: ListMeetingsResponse) => data.meetings.map((m) => [m.title, m.filedUnder]);
  /** Opens one page, and what is under it, to a member, whatever is above it. */
  const share = (pageId: string, actor: Actor = BUILDER) =>
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'view', ?, '2026-12-01', '2026-12-01')`)
      .run(crypto.randomUUID(), ORG_A, uuidOf(pageId), actor.subjectId, OWNER.subjectId);

  it("is named, and is null at the top", async () => {
    const project = await meeting("Project");
    await meeting("Kick-off", { parentId: project.pageId });
    expect(filed(await list(as(BUILDER)))).toEqual([
      ["Kick-off", { pageId: project.pageId, title: "Project" }],
      ["Project", null],
    ]);
  });

  it("is not named to someone who can open the meeting but not that page", async () => {
    const restricted = await meeting("Restructuring");
    const one = await meeting("Shared one", { parentId: restricted.pageId });
    restrict(restricted.pageId);
    share(one.pageId);
    const teamspace = await meeting("Board");
    const two = await meeting("Shared two", { parentId: teamspace.pageId });
    intoPrivateTeamspace(teamspace.pageId, two.pageId);
    share(two.pageId);
    share(teamspace.pageId, OWNER);
    const theirs = await list(as(BUILDER));
    expect(filed(theirs)).toEqual([["Shared two", null], ["Shared one", null]]);
    for (const said of ["Restructuring", "Board", restricted.pageId, teamspace.pageId]) expect(spelledOut(theirs)).not.toContain(said);
    // KG-33: nor does where the page is say that there is one, or name its teamspace.
    for (const m of theirs.meetings) expect(m.page ?? { parentId: null, teamspaceId: null }).toMatchObject({ parentId: null, teamspaceId: null });
    expect(filed(await list(as(OWNER)))).toEqual([
      ["Shared two", { pageId: teamspace.pageId, title: "Board" }],
      ["Board", null],
      ["Shared one", { pageId: restricted.pageId, title: "Restructuring" }],
      ["Restructuring", null],
    ]);
  });
});

it("says where each meeting's page is to a member, and not to an agent (KG-33)", async () => {
  const project = await meeting("Project");
  await meeting("Kick-off", { parentId: project.pageId });
  const mine = await list(member(OWNER), "?mine=1");
  expect(mine.meetings.map((m) => [m.title, m.page])).toEqual([
    ["Kick-off", { parentId: project.pageId, teamspaceId: null, icon: null, hasChildren: false }],
    ["Project", { parentId: null, teamspaceId: null, icon: null, hasChildren: true }],
  ]);
  for (const m of (await list(agentOf(OWNER, project.pageId))).meetings) expect(m).not.toHaveProperty("page");
});

it("asks about the pages above in the call that asks about the meetings (KG-33)", async () => {
  const project = await meeting("Project");
  calls = 0;
  await list(member(OWNER));
  const before = calls;
  await meeting("Kick-off", { parentId: project.pageId });
  calls = 0;
  expect((await list(member(OWNER))).meetings[0]!.filedUnder).toEqual({ pageId: project.pageId, title: "Project" });
  expect(calls).toBe(before);
});

it("keeps a confined agent to its tree and to what its member can open", async () => {
  const root = await meeting("Root");
  await meeting("Inside", { parentId: root.pageId });
  const closed = await meeting("Inside, closed", { parentId: root.pageId });
  for (let i = 0; i < 3; i++) await meeting(`Outside ${i}`);
  restrict(closed.pageId);
  const caller = agentOf(BUILDER, root.pageId);
  const first = await list(caller, "?limit=1");
  expect(titles(first)).toEqual(["Inside"]);
  const second = await list(caller, `?limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
  expect([titles(second), second.nextCursor]).toEqual([["Root"], null]);
  expect(titles(await list(agentOf(OWNER, root.pageId)))).toEqual(["Inside, closed", "Inside", "Root"]);
});

/** `count` meetings newer than every other, `open` saying which the builder can open. */
async function many(count: number, open: (i: number) => boolean): Promise<void> {
  const [shown, secret] = [await meeting("Bulk, open"), await meeting("Bulk, hidden")];
  restrict(secret.pageId);
  const db = world.database.db;
  type Values = Record<string, string | number | null>;
  const rowOf = (table: string, id: string) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(uuidOf(id)) as Values;
  const row = rowOf("kg_meetings", secret.id);
  const page = rowOf("kp_pages", secret.pageId);
  const insert = (table: string, columns: Values) => {
    const statement = db.prepare(`INSERT INTO ${table} (${Object.keys(columns).join(", ")}) VALUES (${Object.keys(columns).map(() => "?").join(", ")})`);
    return (values: Values) => statement.run(...Object.values({ ...columns, ...values }));
  };
  const [addPage, addMeeting] = [insert("kp_pages", page), insert("kg_meetings", row)];
  db.exec("BEGIN");
  for (let i = 0; i < count; i++) {
    const pageId = crypto.randomUUID();
    addPage({ id: pageId, parent_id: uuidOf(open(i) ? shown.pageId : secret.pageId), position: `b${i}` });
    addMeeting({ id: crypto.randomUUID(), page_id: pageId, created_at: new Date(Date.UTC(2026, 11, 2, 0, 0, i)).toISOString() });
  }
  db.exec("COMMIT");
}

it("finds what is open behind thousands of hidden meetings, well under the 32 Worker calls a request may make", async () => {
  await meeting("Old and open");
  await many(5000, () => false);
  calls = 0;
  const found = await list(member(BUILDER));
  expect([titles(found), found.nextCursor]).toEqual([["Bulk, open", "Old and open"], null]);
  expect(calls).toBeLessThanOrEqual(21);
});

it("loses no open meeting when the rounds run out: the cursor is still the last one shown", async () => {
  await many(9000, (i) => i % 90 === 0);
  const ids: string[] = [];
  let cursor: string | null = null;
  let requests = 0;
  do {
    const page: ListMeetingsResponse = await list(member(BUILDER), `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    ids.push(...page.meetings.map((m) => m.id));
    cursor = page.nextCursor;
    if (cursor) expect(JSON.parse(atob(cursor)).i).toBe(uuidOf(page.meetings.at(-1)!.id));
    requests += 1;
  } while (cursor);
  expect([ids.length, new Set(ids).size, requests]).toEqual([101, 101, 2]);
});

/** KR-29: the fields the public API's document says every meeting has, and those of an object in it. */
function promised(name: string): string[] {
  const file = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "apps/api-edge/src/generated/openapi.json");
  type Schema = { required?: string[]; properties?: Record<string, Schema> };
  const schema = (JSON.parse(readFileSync(file, "utf8")) as { components: { schemas: Record<string, Schema> } }).components.schemas[name]!;
  return schema.required!.flatMap((key) => [key, ...(schema.properties![key]!.required ?? []).map((inner) => `${key}.${inner}`)]);
}
const has = (item: unknown, path: string): boolean => {
  let at = item;
  for (const key of path.split(".")) {
    if (!at || typeof at !== "object" || !(key in at)) return false;
    at = (at as Record<string, unknown>)[key];
  }
  return true;
};

test("a member gets every field the public API's document promises (KR-29)", async () => {
  await meeting("Weekly");
  const res = await world.call("GET", "/meetings", { actor: BUILDER });
  expect(res.status).toBe(200);
  expect(res.body.data).toHaveProperty("nextCursor", null);
  expect(res.body.data.meetings).toHaveLength(1);
  expect(promised("Meeting")).toContain("page.teamspaceId");
  expect(promised("Meeting").filter((path) => !has(res.body.data.meetings[0], path))).toEqual([]);
});
