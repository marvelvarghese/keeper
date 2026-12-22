// KG-31: the list of meetings is the list of those whose page the caller can
// open, against the real pages-worker and its access function: for a member,
// for an agent acting for them, in every form of the list. Nothing in an
// answer, its cursor included, says that a hidden meeting exists.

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

it("finds what is open behind many hidden meetings, well under the 32 Worker calls a request may make", async () => {
  await meeting("Old and open");
  const secret = await meeting("Secret");
  restrict(secret.pageId);
  const db = world.database.db;
  const row = db.prepare("SELECT * FROM kg_meetings WHERE id = ?").get(uuidOf(secret.id)) as Record<string, string | number | null>;
  const page = db.prepare("SELECT * FROM kp_pages WHERE id = ?").get(uuidOf(secret.pageId)) as Record<string, string | number | null>;
  const insert = (table: string, values: Record<string, string | number | null>) =>
    db.prepare(`INSERT INTO ${table} (${Object.keys(values).join(", ")}) VALUES (${Object.keys(values).map(() => "?").join(", ")})`).run(...Object.values(values));
  for (let i = 0; i < 1200; i++) {
    const pageId = crypto.randomUUID();
    insert("kp_pages", { ...page, id: pageId, parent_id: uuidOf(secret.pageId), position: `b${i}` });
    insert("kg_meetings", { ...row, id: crypto.randomUUID(), page_id: pageId, created_at: new Date(Date.UTC(2026, 11, 2, 0, 0, i)).toISOString() });
  }
  calls = 0;
  expect(titles(await list(member(BUILDER)))).toEqual(["Old and open"]);
  expect(calls).toBeLessThanOrEqual(21);
});
