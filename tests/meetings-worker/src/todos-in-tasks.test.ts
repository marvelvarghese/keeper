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
const pagesTodos = async (body: object) => {
  const response = await world.env.PAGES_WORKER!.fetch(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/knowledge/todos`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-caller": "meetings-worker", "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user" },
    body: JSON.stringify(body),
  });
  return ((await response.json()) as { data: unknown }).data;
};
const setUp = async (actor?: Actor): Promise<Tasks> => (await ok("POST", "/knowledge", {}, actor)).roles.tasks;
const rows = async (databaseId: string, actor?: Actor) => (await ok("POST", `/databases/${databaseId}/query`, { limit: 100 }, actor)).rows as Array<{ id: string; title: string; values: Record<string, any> }>;
/** A database the member made themselves. */
const own = async () => {
  const { id } = (await ok("POST", "/pages", { title: "My own", kind: "database" })).page as { id: string };
  await ok("PUT", `/pages/${id}/restriction`);
  return { id, properties: await propsOf(id) };
};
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
  // What is copied is copied after the answer.
  await world.settle();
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

    // The answer does not wait for the copying.
    expect(await list()).toHaveLength(58);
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
    expect(asked.map((a) => a.do)).not.toContain("move");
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

  it("one changed between being copied and being marked is not marked as it was, but copied again", async () => {
    const id = plain("Old words");
    const tasks = await setUp();
    after = async (body, response) => {
      if (body.do === "move") db().prepare("UPDATE kg_todos SET text = 'New words', updated_at = '2026-12-24T09:00:00.000Z' WHERE id = ?").run(id);
      return response;
    };
    expect(await list()).toHaveLength(1);
    expect(asked.filter((a) => a.do === "move")).toHaveLength(2);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(0);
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
    const later = () => db().prepare("UPDATE kg_todos SET moving_at = '2026-01-01T00:00:00.000Z' WHERE moving_at IS NOT NULL").run();
    expect(texts(await list())).toEqual(["One", "Three", "Two"]);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
    after = null;
    later();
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
    // On both until the copying has looked at it.
    expect(await list("&all=1")).toHaveLength(3);
    expect(texts(await list("&all=1"))).toEqual(["Send the survey to everyone", "Something else said there"]);
    expect(await rows(tasks.databaseId)).toHaveLength(2);
  });

  it("a meeting's task that is in the trash, as done as the to-do is not, or only like it does not take its place", async () => {
    const call = await meeting("Weekly sync");
    const tasks = await setUp();
    const items = ["Send the survey", "Book a room", "Send the budget to Ana", "Reply to Cy"].map((task) => ({ owner: "Me", task, mine: true, ms: 41_000, due: null }));
    const filled = await world.env.PAGES_WORKER!.fetch(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/knowledge/tasks`, {
      method: "POST",
      headers: { "x-internal-caller": "meetings-worker", "content-type": "application/json", "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user" },
      body: JSON.stringify({ meetingPageId: call.pageId, items, add: "mine" }),
    });
    expect(filled.status).toBe(200);
    const made = await rows(tasks.databaseId);
    const id = (title: string) => made.find((r) => r.title === title)!.id;
    await ok("DELETE", `/pages/${id("Send the survey")}`);
    await patch(`todo_${id("Book a room").slice(3)}`, { done: true });
    const source = { meeting_id: uuidOf(call.id), source_page_id: uuidOf(call.pageId), source_title: "Weekly sync", source_ms: 41_000 };
    for (const text of ["Send the survey", "Book a room", "Send the deck to Ana", "Reply to Cy"]) plain(text, source);
    await list();
    const open = (await list("&all=1")).filter((t) => !t.doneAt);
    expect(texts(open)).toEqual(["Book a room", "Reply to Cy", "Send the budget to Ana", "Send the deck to Ana", "Send the survey"]);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(0);
    // The meeting named no day for it, the to-do had one.
    expect(open.find((t) => t.text === "Reply to Cy")!.dueDay).toBe(DAY);
  });

  it("one that can never be moved does not hold up the others", async () => {
    const long = plain("x".repeat(600));
    for (let i = 0; i < 30; i += 1) plain(`Many ${i}`, { created_at: "2026-12-21T08:00:00.000Z" });
    // The ids of these are taken, in a Tasks database that is in the trash.
    const first = await setUp();
    const stuck = Array.from({ length: 26 }, (_, i) => plain(`Stuck ${i}`, { created_at: "2026-12-19T08:00:00.000Z" }));
    after = async (body, response) => (body.do === "move" ? Response.json({ error: { code: "internal_error" } }, { status: 503 }) : response);
    await list();
    after = null;
    await ok("DELETE", `/pages/${first.databaseId}`);
    await setUp();
    expect(await list()).toHaveLength(57);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL AND text LIKE 'Many%'")).toBe(0);
    expect(await list()).toHaveLength(57);
    expect([long, ...stuck]).toHaveLength(27);
  });

  it("a half copied Tasks database deleted for good takes nothing with it", async () => {
    plain("Still to do");
    const tasks = await setUp();
    after = async (body, response) => (body.do === "move" ? Response.json({ error: { code: "internal_error" } }, { status: 503 }) : response);
    await list();
    after = null;
    await ok("DELETE", `/pages/${tasks.databaseId}`);
    await ok("DELETE", `/pages/${tasks.databaseId}?permanent=1`);
    expect(texts(await list())).toEqual(["Still to do"]);
    const mine = await own();
    const has = (type: string) => mine.properties.find((p: { type: string }) => p.type === type)?.id;
    const column = async (type: string, name: string) => has(type) ?? (await ok("POST", `/databases/${mine.id}/properties`, { type, name })).property.id;
    await ok("PUT", "/knowledge/tasks", { databaseId: mine.id, columns: { status: await column("status", "Status"), due: await column("date", "Due") } });
    await list();
    expect(texts(await list())).toEqual(["Still to do"]);
    expect((await rows(mine.id)).map((r) => r.title)).toEqual(["Still to do"]);
  });

  it("is each member's own", async () => {
    plain("Mine");
    await setUp(BUILDER);
    expect(await list("&all=1", BUILDER)).toEqual([]);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
  });
});

describe("while it is being copied", () => {
  /** Runs once, after the rows are made and before they are marked. */
  const meanwhile = (act: () => Promise<unknown>) => {
    after = async (body, response) => {
      if (body.do === "move") {
        after = null;
        await act();
      }
      return response;
    };
  };
  const idOf = (id: string) => `todo_${id.replaceAll("-", "")}`;

  it("ticked, renamed or put off on the plain list: that is what is in Tasks", async () => {
    const [a, b, c] = [plain("Tick me"), plain("Rename me"), plain("Put me off")];
    const tasks = await setUp();
    meanwhile(async () => {
      expect((await patch(idOf(a), { done: true })).status).toBe(200);
      await patch(idOf(b), { text: "Renamed" });
      await patch(idOf(c), { dueDay: "2026-12-30" });
    });
    await list();
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(0);
    const all = await rows(tasks.databaseId);
    const options = (await propsOf(tasks.databaseId)).find((p) => p.id === tasks.columns.status)!.config.options;
    const row = (id: string) => all.find((r) => uuidOf(r.id) === id)!;
    expect([all.length, row(a).values[tasks.columns.status!], row(b).title, row(c).values[tasks.columns.due!]]).toEqual([3, options.at(-1)!.id, "Renamed", { start: "2026-12-30" }]);
  });

  it("deleted on the plain list: it does not come back", async () => {
    const id = plain("Forget it");
    plain("Keep it");
    await setUp();
    meanwhile(async () => expect((await world.call("DELETE", `/todos/${idOf(id)}`)).status).toBe(200));
    await list();
    expect(texts(await list("&all=1"))).toEqual(["Keep it"]);
  });

  it("deleted on the plain list while the answer is lost: neither does it", async () => {
    const id = plain("Forget it");
    await setUp();
    after = async (body, response) => {
      if (body.do !== "move") return response;
      after = null;
      db().prepare("DELETE FROM kg_todos WHERE id = ?").run(id);
      return Response.json({ error: { code: "internal_error" } }, { status: 503 });
    };
    await list();
    expect(await list("&all=1")).toEqual([]);
  });

  it("deleted after a copy that stopped before it was marked: neither does it", async () => {
    const id = plain("Forget it");
    await setUp();
    after = async (body, response) => (body.do === "move" ? Response.json({ error: { code: "internal_error" } }, { status: 503 }) : response);
    await list();
    after = null;
    expect((await world.call("DELETE", `/todos/${idOf(id)}`)).status).toBe(200);
    expect(await list("&all=1")).toEqual([]);
  });

  it("changed in Tasks after a copy that stopped before it was marked: that is what stays", async () => {
    const id = plain("Pay rent");
    await setUp();
    after = async (body, response) => (body.do === "move" ? Response.json({ error: { code: "internal_error" } }, { status: 503 }) : response);
    await list();
    after = null;
    await ok("PATCH", `/pages/pg_${id.replaceAll("-", "")}`, { title: "Pay the rent" });
    await list();
    expect(texts(await list())).toEqual(["Pay the rent"]);
  });

  it("two looks at once: copied by one, and a task ticked in Tasks stays ticked", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => plain(`Many ${i}`));
    const tasks = await setUp();
    const [x, y] = await Promise.all([list(), list()]);
    expect([x.length, y.length]).toEqual([30, 30]);
    const all = await rows(tasks.databaseId);
    expect([all.length, new Set(all.map((r) => r.id)).size]).toEqual([30, 30]);
    const copied = asked.filter((a) => a.do === "move").flatMap((a) => (a.todos as Array<{ id: string }>).map((t) => t.id));
    expect(copied.sort()).toEqual([...ids].sort());
    await patch(idOf(ids[0]!), { done: true });
    await Promise.all([list(), list()]);
    expect((await list()).filter((t) => t.id === idOf(ids[0]!) && !t.doneAt)).toEqual([]);
  });

  it("one that left the plain list between the two reads is on the list", async () => {
    plain("Here all along");
    await setUp();
    // The tasks are read first, then everything is moved, then the plain list is read.
    const before = await pagesTodos({ do: "list", day: DAY, doneSince: `${DAY}T00:00:00.000Z`, all: false });
    await list();
    let served = false;
    after = async (body, response) => {
      if (body.do !== "list" || served) return response;
      served = true;
      return Response.json({ data: before });
    };
    expect(texts(await list())).toEqual(["Here all along"]);
  });

  it("many: at most 100 after one look, the rest after the next", async () => {
    for (let i = 0; i < 130; i += 1) plain(`Many ${i}`);
    await setUp();
    expect(await list()).toHaveLength(130);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(30);
    expect(await list()).toHaveLength(130);
    expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(0);
    expect(await list()).toHaveLength(130);
  });
});

test("a Tasks of the member's own, with another date and another status before Due and Status: those Keeper writes are read and changed", async () => {
  const mine = await own();
  const options = [{ name: "Waiting", group: "To-do" }, { name: "Finished", group: "Complete" }].map((o) => ({ ...o, id: "", color: "gray" }));
  const column = async (type: string, name: string) =>
    (await ok("POST", `/databases/${mine.id}/properties`, { type, name, ...(type === "status" ? { config: { options } } : {}) })).property.id as string;
  const [started, stage, due, status] = [await column("date", "Started"), await column("status", "Stage"), await column("date", "Finish by"), await column("status", "Progress")];
  await ok("PUT", "/knowledge/tasks", { databaseId: mine.id, columns: { status, due } });
  plain("Finished", { done_at: `${DAY}T09:00:00.000Z` });
  await list();
  const todo = await add("For today");
  expect([todo.dueDay, todo.task?.own]).toEqual([DAY, true]);
  const today = await list();
  expect(today.map((t) => [t.text, t.dueDay, t.doneAt !== null])).toEqual(expect.arrayContaining([["For today", DAY, false], ["Finished", DAY, true]]));
  expect((await ok("GET", "/my-tasks")).tasks.map((t: { title: string; due: unknown }) => [t.title, t.due])).toEqual([["For today", { start: DAY }]]);
  await patch(todo.id, { dueDay: "2026-12-25", done: true });
  const row = (await rows(mine.id)).find((r) => r.title === "For today")!;
  expect([row.values[due], row.values[started] ?? null, row.values[stage] ?? null, row.values[status] != null]).toEqual([{ start: "2026-12-25" }, null, null, true]);
});

test("the list and my tasks start from what is the member's, not from every page", async () => {
  await setUp();
  const seen: string[] = [];
  const prepare = db().prepare.bind(db());
  Reflect.set(db(), "prepare", (sql: string) => (seen.push(sql), prepare(sql)));
  await list("&all=1");
  await ok("GET", "/my-tasks");
  Reflect.set(db(), "prepare", prepare);
  const queries = [...new Set(seen.filter((sql) => sql.includes(") mine")))];
  expect(queries.length).toBeGreaterThanOrEqual(2);
  for (const sql of queries) {
    const plan = (prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((r) => r.detail);
    expect(plan.filter((d) => /^(SEARCH|SCAN) r\b/.test(d))).toEqual([expect.stringMatching(/\(id=\?\)/)]);
    expect(plan.findIndex((d) => /^SCAN mine/.test(d))).toBeLessThan(plan.findIndex((d) => /^SEARCH r\b/.test(d)));
  }
});

describe("once it is a task", () => {
  it("it is a page like any other: opened, found and linked to by its id", async () => {
    const id = plain("Findable words");
    await setUp();
    await list();
    const page = `pg_${id.replaceAll("-", "")}`;
    expect((await ok("GET", `/pages/${page}`)).page).toMatchObject({ id: page, title: "Findable words", kind: "row" });
    expect(Array.isArray((await ok("GET", `/pages/${page}/content`)).blocks)).toBe(true);
    expect(JSON.stringify(await ok("GET", "/search?q=Findable"))).toContain(page);
    await ok("POST", `/pages/${page}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "text", text: "Notes on it", styles: {} }] }] });
    const other = (await ok("POST", "/pages", { title: "Links" })).page.id;
    await ok("POST", `/pages/${other}/blocks`, { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: page } }] }] });
    expect(JSON.stringify(await ok("GET", `/pages/${page}/backlinks`))).toContain(other);
  });

  it("trashed or deleted for good, it is not copied again", async () => {
    const [a, b] = [plain("Trashed"), plain("Purged")];
    await setUp();
    await list();
    for (const id of [a, b]) await ok("DELETE", `/pages/pg_${id.replaceAll("-", "")}`);
    await ok("DELETE", `/pages/pg_${b.replaceAll("-", "")}?permanent=1`);
    expect(await list("&all=1")).toEqual([]);
    expect(await list("&all=1")).toEqual([]);
  });

  it("from a meeting closed to the member since: still a link, without its name", async () => {
    const call = await meeting("Secret merger");
    plain("Send the survey", { meeting_id: uuidOf(call.id), source_page_id: uuidOf(call.pageId), source_title: "Secret merger", source_ms: 41_000 });
    await setUp();
    await list();
    db().prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ?, '2026-12-24')`).run(uuidOf(call.pageId), BUILDER.subjectId);
    expect((await list())[0]!.source).toEqual({ meetingId: null, pageId: call.pageId, title: "", ms: 41_000 });
  });
});

test("only the member in person sets off a move", async () => {
  plain("Mine");
  await setUp();
  const connection = await world.call("GET", `/todos?day=${DAY}`, { headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" } });
  const key = await world.call("GET", `/todos?day=${DAY}`, { actor: { subjectId: "sp_0123456789abcdef0123456789abcdef", subjectType: "service_principal" } as Actor });
  await world.settle();
  expect([connection.status, key.status >= 400 || key.body.data.todos.length === 0]).toEqual([404, true]);
  expect(n("SELECT count(*) n FROM kg_todos WHERE moved_at IS NULL")).toBe(1);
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

  it("shared in the very moment of the copy, or of a quick add: nothing of it is there", async () => {
    const tasks = await setUp();
    plain("A present for Bo");
    // Between the check and the write: the write is the first to touch the rows' order.
    const share = `INSERT OR IGNORE INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) SELECT 'g', org_id, id, '${BUILDER.subjectId}', 'view', 'u', '2026-12-24', '2026-12-24' FROM kp_pages WHERE id = '${uuidOf(tasks.databaseId)}'`;
    db().exec(`CREATE TRIGGER moment AFTER INSERT ON kp_pages WHEN NEW.database_id = '${uuidOf(tasks.databaseId)}' BEGIN ${share}; END`);
    await list();
    expect(await rows(tasks.databaseId)).toEqual([]);
    const quick = await world.call("POST", "/todos", { body: { text: "Another secret", dueDay: DAY } });
    expect(quick.status).toBeGreaterThanOrEqual(500);
    db().exec("DROP TRIGGER moment");
    await open(tasks);
    expect((await add("Another secret")).task).toBeUndefined();
    expect([await rows(tasks.databaseId), texts(await list())]).toEqual([[], ["A present for Bo", "Another secret"]]);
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
