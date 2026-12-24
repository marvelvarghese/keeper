// keeper-knowledge KE-5: the to-do list becomes the Tasks database, through
// both Workers and one database. Nothing is lost, shown twice, or put where
// others can read it without the member's word.

import type { DayResponse, PublicMeeting, PublicTodo } from "@saas/contracts/meetings";
import { route as pagesRoute } from "@pages-worker/router";
import { BUILDER, createWorld, ORG_A_PUBLIC, OWNER, uuidOf, type Actor, type World } from "./harness.js";

let world: World;
let asked: Array<{ do: string; todos?: unknown[] }>;
/** Runs after pages-worker has answered; what it returns replaces the answer. */
let after: ((body: { do: string }, response: Response) => Promise<Response>) | null;
const QUIET = ["warn", "info"] as const;
const saved = QUIET.map((level) => Reflect.get(console, level) as unknown);

beforeEach(() => {
  world = createWorld();
  for (const level of QUIET) Reflect.set(console, level, () => undefined);
  asked = [];
  after = null;
  const membership = world.env.MEMBERSHIP_WORKER!;
  const real = {
    PLATFORM_DB: world.env.PLATFORM_DB,
    MEMBERSHIP_WORKER: { fetch: async (input: string, init?: RequestInit) => (init?.method === "GET" ? Response.json({ data: { organization: { slug: "acme" } } }) : membership.fetch(input, init)) },
    POLICY_WORKER: world.env.POLICY_WORKER,
    APP_ORIGIN: "https://app.test",
    ENVIRONMENT: "test",
  };
  world.env.PAGES_WORKER = {
    async fetch(input: Request | string, init?: RequestInit) {
      const request = input instanceof Request ? input : new Request(input, init);
      const body = request.url.endsWith("/knowledge/todos") ? ((await request.clone().json()) as { do: string }) : null;
      if (body) asked.push(body);
      const response = await pagesRoute(request, real as never);
      return body && after ? after(body, response) : response;
    },
  } as unknown as Fetcher;
});
afterEach(() => {
  world.close();
  QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

const DAY = "2026-12-24";
const db = () => world.database.db;
const n = (sql: string, ...params: Array<string | number>) => Number((db().prepare(sql).get(...params) as { n: number }).n);

/** pages-worker as the app reaches it. */
async function pages(method: string, path: string, body?: unknown, actor: Actor = OWNER) {
  const response = await world.env.PAGES_WORKER!.fetch(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-request-id": "req_test", "x-actor-subject-id": actor.subjectId, "x-actor-subject-type": "user", "x-actor-email": "member@example.com" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const { data, error } = (await response.json()) as { data?: any; error?: { code: string } };
  return { status: response.status, data, error };
}
async function ok(method: string, path: string, body?: unknown, actor?: Actor) {
  const res = await pages(method, path, body, actor);
  expect([method, path, res.error]).toEqual([method, path, undefined]);
  return res.data;
}
interface Tasks {
  databaseId: string;
  columns: Record<string, string>;
}
const setUp = async (actor?: Actor): Promise<Tasks> => (await ok("POST", "/knowledge", {}, actor)).roles.tasks;
const rows = async (databaseId: string, actor?: Actor) => (await ok("POST", `/databases/${databaseId}/query`, { limit: 100 }, actor)).rows as Array<{ id: string; title: string; values: Record<string, any> }>;
const propsOf = async (databaseId: string) => (await ok("GET", `/databases/${databaseId}`)).database.properties as Array<{ id: string; type: string; config: { options: Array<{ id: string; name: string }> } }>;

const add = async (text: string, dueDay = DAY, actor?: Actor) => {
  const res = await world.call("POST", "/todos", { body: { text, dueDay }, ...(actor ? { actor } : {}) });
  expect(res.status).toBe(201);
  return res.body.data.todo as PublicTodo;
};
const patch = (id: string, body: object, actor?: Actor) => world.call("PATCH", `/todos/${id}`, { body, ...(actor ? { actor } : {}) });
async function list(query = "", actor?: Actor) {
  const res = await world.call("GET", `/todos?day=${DAY}${query}`, actor ? { actor } : {});
  expect([res.status, res.body.error]).toEqual([200, undefined]);
  return res.body.data.todos as PublicTodo[];
}
const texts = (todos: PublicTodo[]) => todos.map((t) => t.text).sort();
/** One on the plain list, however it came there. */
function plain(text: string, more: Partial<Record<"due_day" | "done_at" | "meeting_id" | "source_page_id" | "source_title" | "source_ms" | "created_at", string | number>> = {}): string {
  const id = crypto.randomUUID();
  const at = String(more.created_at ?? "2026-12-20T08:00:00.000Z");
  db()
    .prepare(`INSERT INTO kg_todos (id, org_id, user_id, text, text_key, origin, meeting_id, source_page_id, source_title, source_ms, due_day, done_at, created_at, updated_at) VALUES (?, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ?, ?, lower(?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, OWNER.subjectId, text, text, more.meeting_id ? "enhance" : "member", more.meeting_id ?? null, more.source_page_id ?? null, more.source_title ?? null, more.source_ms ?? null, more.due_day ?? DAY, more.done_at ?? null, at, at);
  return id;
}
async function meeting(title: string): Promise<PublicMeeting> {
  return (await world.call("POST", "/meetings", { body: { title } })).body.data.meeting as PublicMeeting;
}

describe("without a Tasks database", () => {
  it("the list is as it was, and none is made", async () => {
    const todo = await add("Reply to Sam");
    expect(todo.task).toBeUndefined();
    expect(texts(await list("&all=1"))).toEqual(["Reply to Sam"]);
    expect((await patch(todo.id, { done: true })).body.data.todo.doneAt).toBeTruthy();
    expect(n("SELECT count(*) n FROM kp_role_databases")).toBe(0);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
    // Nor is it asked to move what has nowhere to go.
    expect(asked.map((a) => a.do)).not.toContain("move");
  });
});

describe("the move", () => {
  it("copies every to-do once, with its day, whether it is done and where it is from, and counts them", async () => {
    const call = await meeting("Weekly sync");
    const from = plain("Send the survey", { meeting_id: uuidOf(call.id), source_page_id: uuidOf(call.pageId), source_title: "Weekly sync", source_ms: 41_000 });
    const done = plain("Done long ago", { done_at: "2026-12-01T09:00:00.000Z", due_day: "2026-12-01" });
    plain("Next year", { due_day: "2027-01-05" });
    for (let i = 0; i < 57; i += 1) plain(`Many ${i}`);
    const before = n("SELECT count(*) n FROM kg_todos");
    const tasks = await setUp();
    const events = n("SELECT count(*) n FROM events_event_log");

    const today = await list();
    expect(today).toHaveLength(58);
    expect(await list("&all=1")).toHaveLength(59);
    expect(n("SELECT count(*) n FROM kp_pages WHERE database_id = ? AND kind = 'row'", uuidOf(tasks.databaseId))).toBe(before);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NOT NULL")).toBe(before);
    // Nothing of it is news.
    expect(n("SELECT count(*) n FROM events_event_log")).toBe(events);

    const options = (await propsOf(tasks.databaseId)).find((p) => p.id === tasks.columns.status)!.config.options;
    const all = await rows(tasks.databaseId);
    const survey = all.find((r) => uuidOf(r.id) === from)!;
    expect(survey).toMatchObject({
      title: "Send the survey",
      values: { [tasks.columns.status!]: options[0]!.id, [tasks.columns.due!]: { start: DAY }, [tasks.columns.assignee!]: [OWNER.subjectId], [tasks.columns.from!]: `https://app.test/w/acme/p/${call.pageId}#t=00:41` },
    });
    expect(all.find((r) => uuidOf(r.id) === done)!.values[tasks.columns.status!]).toBe(options.at(-1)!.id);
    expect(today.find((t) => t.text === "Send the survey")).toMatchObject({ origin: "enhance", source: { pageId: call.pageId, title: "Weekly sync", ms: 41_000 }, dueDay: DAY, task: { pageId: survey.id, databaseId: tasks.databaseId, own: true } });

    // Again: nothing is copied twice, nor asked.
    asked = [];
    expect(await list()).toHaveLength(58);
    expect(asked.map((a) => a.do)).toEqual(["list"]);
    expect(n("SELECT count(*) n FROM kp_pages WHERE database_id = ? AND kind = 'row'", uuidOf(tasks.databaseId))).toBe(before);
  });

  it("stopped between the copy and the mark: shown once, as the plain list has it, and finished the next time", async () => {
    const id = plain("Half way");
    const tasks = await setUp();
    after = async (body, response) => (body.do === "move" ? Response.json({ error: { code: "internal_error" } }, { status: 503 }) : response);
    expect(texts(await list())).toEqual(["Half way"]);
    expect(await rows(tasks.databaseId)).toHaveLength(1);
    // Ticked meanwhile, on the plain list, which is still where it lives.
    expect((await patch(`todo_${id.replaceAll("-", "")}`, { done: true, text: "All the way" })).status).toBe(200);
    after = null;
    await list();
    const [row, ...more] = await rows(tasks.databaseId);
    const options = (await propsOf(tasks.databaseId)).find((p) => p.id === tasks.columns.status)!.config.options;
    expect([more.length, row!.title, row!.values[tasks.columns.status!]]).toEqual([0, "All the way", options.at(-1)!.id]);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(0);
  });

  it("one changed between being copied and being marked is not marked as it was", async () => {
    const id = plain("Old words");
    const tasks = await setUp();
    after = async (body, response) => {
      if (body.do === "move") db().prepare("UPDATE kg_todos SET text = 'New words', updated_at = '2026-12-24T09:00:00.000Z' WHERE id = ?").run(id);
      return response;
    };
    expect(await list()).toHaveLength(1);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
    after = null;
    expect(texts(await list())).toEqual(["New words"]);
    expect((await rows(tasks.databaseId)).map((r) => r.title)).toEqual(["New words"]);
  });

  it("a count that comes short leaves those on the plain list", async () => {
    for (const t of ["One", "Two", "Three"]) plain(t);
    const tasks = await setUp();
    after = async (body, response) => {
      if (body.do !== "move") return response;
      const { data } = (await response.json()) as { data: { there: string[] } };
      return Response.json({ data: { there: data.there.slice(0, 2) } });
    };
    expect(texts(await list())).toEqual(["One", "Three", "Two"]);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
    after = null;
    expect(texts(await list())).toEqual(["One", "Three", "Two"]);
    expect([n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL"), (await rows(tasks.databaseId)).length]).toEqual([0, 3]);
  });

  it("what a meeting made a task of already is not copied beside it", async () => {
    const call = await meeting("Weekly sync");
    const tasks = await setUp();
    const headers = { "x-internal-caller": "meetings-worker" };
    const filled = await world.env.PAGES_WORKER!.fetch(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/knowledge/tasks`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user" },
      body: JSON.stringify({ meetingPageId: call.pageId, items: [{ owner: "Me", task: "Send the survey to everyone", mine: true, ms: 41_000, due: null }], add: "mine" }),
    });
    expect(filled.status).toBe(200);
    // An agent's Enhance writes to the plain list.
    plain("Send the survey to everyone", { meeting_id: uuidOf(call.id), source_page_id: uuidOf(call.pageId), source_title: "Weekly sync", source_ms: 41_000 });
    plain("Something else said there", { meeting_id: uuidOf(call.id), source_page_id: uuidOf(call.pageId), source_title: "Weekly sync", source_ms: 90_000 });
    expect(texts(await list("&all=1"))).toEqual(["Send the survey to everyone", "Something else said there"]);
    expect(await rows(tasks.databaseId)).toHaveLength(2);
  });

  it("is each member's own", async () => {
    plain("Mine");
    await setUp(BUILDER);
    expect(await list("&all=1", BUILDER)).toEqual([]);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
  });
});

describe("a list in Tasks", () => {
  it("adds, ticks, moves to another day, renames and removes, by the id it always had", async () => {
    const old = await add("Was plain");
    const tasks = await setUp();
    await list();
    const todo = await add("Buy milk");
    expect(todo).toMatchObject({ text: "Buy milk", origin: "member", source: null, dueDay: DAY, doneAt: null, task: { databaseId: tasks.databaseId, databaseTitle: "Tasks", own: true } });
    expect(n("SELECT count(*) n FROM kg_todos")).toBe(1);
    expect(texts(await list())).toEqual(["Buy milk", "Was plain"]);
    for (const { id } of [old, todo]) {
      expect((await patch(id, { done: true })).body.data.todo.doneAt).toBeTruthy();
      // Done today is still on today's list, ticked.
      const now = new Date().toISOString().slice(0, 10);
      const shown = (await world.call("GET", `/todos?day=${now}`)).body.data.todos as PublicTodo[];
      expect(shown.find((t) => t.id === id)!.doneAt).toBeTruthy();
      expect((await patch(id, { done: false })).body.data.todo.doneAt).toBeNull();
      expect((await patch(id, { dueDay: "2026-12-25", text: "Renamed" })).body.data.todo).toMatchObject({ dueDay: "2026-12-25", text: "Renamed" });
      expect((await list()).map((t) => t.id)).not.toContain(id);
      expect((await patch(id, { done: false }, BUILDER)).status).toBe(404);
      expect((await world.call("DELETE", `/todos/${id}`, { actor: BUILDER })).status).toBe(404);
      expect((await world.call("DELETE", `/todos/${id}`)).status).toBe(200);
      expect((await patch(id, { done: true })).status).toBe(404);
    }
    expect(await list("&all=1")).toEqual([]);
    // To the trash, as any row.
    expect(n("SELECT count(*) n FROM kp_pages WHERE kind = 'row' AND trashed_at IS NOT NULL")).toBe(2);
  });

  it("holds every open task that names the member, once, and what nobody is named on in their own Tasks", async () => {
    const tasks = await setUp();
    await ok("POST", `/databases/${tasks.databaseId}/rows`, { title: "Typed in Tasks" });
    const team = (await ok("POST", "/pages", { kind: "database", title: "Launch" })).page.id as string;
    for (const p of (await propsOf(team)).filter((x) => x.type === "status")) await ok("DELETE", `/databases/${team}/properties/${p.id}`);
    const property = async (name: string, type: string) => (await ok("POST", `/databases/${team}/properties`, { name, type })).property.id as string;
    const [who, when, ticked] = [await property("Who", "person"), await property("When", "date"), await property("Finished", "checkbox")];
    await ok("POST", `/databases/${team}/rows`, { title: "Book the room", values: { [who]: [OWNER.subjectId], [when]: { start: "2026-12-20", end: "2026-12-23" } } });
    await ok("POST", `/databases/${team}/rows`, { title: "Someone else's", values: { [who]: [BUILDER.subjectId] } });
    const [room, ...others] = await list();
    expect(others).toEqual([]);
    expect(room).toMatchObject({ text: "Book the room", dueDay: "2026-12-23", task: { databaseTitle: "Launch", own: false } });
    expect(texts(await list("&all=1"))).toEqual(["Book the room", "Typed in Tasks"]);
    // A stretch of days is moved whole, and a checkbox is ticked.
    await patch(room!.id, { dueDay: "2026-12-25" });
    await patch(room!.id, { done: true });
    const row = (await rows(team)).find((r) => r.title === "Book the room")!;
    expect([row.values[when], row.values[ticked]]).toEqual([{ start: "2026-12-22", end: "2026-12-25" }, true]);
  });

  it("nothing to tick in its database: said, not ignored", async () => {
    await setUp();
    const team = (await ok("POST", "/pages", { kind: "database", title: "Names" })).page.id as string;
    for (const p of (await propsOf(team)).filter((x) => x.type === "status" || x.type === "checkbox")) await ok("DELETE", `/databases/${team}/properties/${p.id}`);
    const who = (await ok("POST", `/databases/${team}/properties`, { name: "Who", type: "person" })).property.id as string;
    await ok("POST", `/databases/${team}/rows`, { title: "Named", values: { [who]: [OWNER.subjectId] } });
    const [todo] = await list("&all=1");
    expect((await patch(todo!.id, { done: true })).status).toBe(409);
  });
});

describe("what is private stays private", () => {
  const open = async (tasks: Tasks) => ok("PUT", `/pages/${tasks.databaseId}/grants`, { principal: { userId: BUILDER.subjectId }, role: "view" });

  it("a Tasks others can open gets nothing until the member says yes", async () => {
    const tasks = await setUp();
    const kept = await add("Before it was shared");
    await open(tasks);
    plain("A present for Bo");
    const quick = await add("Another secret");
    expect(quick.task).toBeUndefined();
    // On Home all the same, together with what is in Tasks.
    expect(texts(await list())).toEqual(["A present for Bo", "Another secret", "Before it was shared"]);
    expect((await rows(tasks.databaseId, BUILDER)).map((r) => r.title)).toEqual(["Before it was shared"]);
    expect((await patch(quick.id, { done: true })).status).toBe(200);
    expect((await patch(kept.id, { done: true })).status).toBe(200);

    await ok("PUT", "/knowledge/tasks", { databaseId: tasks.databaseId, columns: tasks.columns, allowShared: true });
    await list();
    expect((await rows(tasks.databaseId)).map((r) => r.title).sort()).toEqual(["A present for Bo", "Another secret", "Before it was shared"]);
  });

  it("nor does one without a status or a day", async () => {
    const tasks = await setUp();
    await ok("DELETE", `/databases/${tasks.databaseId}/properties/${tasks.columns.status}`);
    expect((await add("Keep me")).task).toBeUndefined();
    expect(texts(await list())).toEqual(["Keep me"]);
    expect(await rows(tasks.databaseId)).toEqual([]);
  });
});

describe("turned off or deleted", () => {
  it("it is not made again: Home goes on with the plain list, and gets the tasks back with the database", async () => {
    const tasks = await setUp();
    await add("In Tasks");
    await ok("DELETE", "/knowledge/tasks");
    expect((await add("While off")).task).toBeUndefined();
    // Turned off, what is in it is still the member's to do.
    expect(texts(await list())).toEqual(["In Tasks", "While off"]);
    await ok("DELETE", `/pages/${tasks.databaseId}`);
    expect((await add("While gone")).task).toBeUndefined();
    expect(texts(await list("&all=1"))).toEqual(["While gone", "While off"]);
    expect(n("SELECT count(*) n FROM kp_pages WHERE kind = 'database' AND title = 'Tasks'")).toBe(1);
    await ok("POST", `/pages/${tasks.databaseId}/restore`);
    await ok("POST", "/knowledge", { roles: ["tasks"] });
    expect(texts(await list())).toEqual(["In Tasks", "While gone", "While off"]);
    expect(await rows(tasks.databaseId)).toHaveLength(3);
  });
});

test("your day counts each once, and moving them is no news", async () => {
  plain("Reply to Sam");
  plain("Call the bank", { due_day: "2026-12-20" });
  const day = async () => (await world.call("POST", "/day", { body: { day: DAY, tz: 0, events: [] } })).body.data as DayResponse;
  const said = (d: DayResponse) => d.brief!.sentences.flat().map((p) => p.text).join("");
  expect(said(await day())).toContain("2 to-dos open, 1 late");
  await setUp();
  after = async (body, response) => (body.do === "move" ? Response.json({ error: { code: "internal_error" } }, { status: 503 }) : response);
  await list();
  expect(said(await day())).toContain("2 to-dos open, 1 late");
  after = null;
  await list();
  const last = await day();
  expect(said(last)).toContain("2 to-dos open, 1 late");
  expect(last.changes.map((c) => c.text).join(" ")).not.toMatch(/New to-do|Off your list/);
});

test("pages-worker not answering is said, not a shorter list; and a quick add is not made twice", async () => {
  plain("Here");
  await setUp();
  after = async () => Response.json({ error: { code: "internal_error" } }, { status: 503 });
  expect((await world.call("GET", `/todos?day=${DAY}`)).status).toBe(503);
  expect((await world.call("POST", "/todos", { body: { text: "Maybe", dueDay: DAY } })).status).toBe(503);
  expect(n("SELECT count(*) n FROM kg_todos")).toBe(1);
});

test("a pages-worker from before this, for the minutes of a deploy: the plain list, as it was", async () => {
  after = async () => Response.json({ error: { code: "not_found" } }, { status: 404 });
  const todo = await add("Meanwhile");
  expect(texts(await list("&all=1"))).toEqual(["Meanwhile"]);
  expect((await patch(todo.id, { done: true })).status).toBe(200);
  expect((await patch("todo_0123456789abcdef0123456789abcdef", { done: true })).status).toBe(404);
  expect((await world.call("DELETE", `/todos/${todo.id}`)).status).toBe(200);
});
