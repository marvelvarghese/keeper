import type { ListTodosResponse, PublicMeeting, PublicTodo } from "@saas/contracts/meetings";
import { actionItems, itemsFor, memberFirstNames } from "@meetings-worker/enhance/todos";
import { createWorld, OUTSIDER, uuidOf, VIEWER, type World } from "./harness.js";

// KG-27: a member's own to-dos, and the action items Enhance turns into them.

let world: World;
const QUIET = ["warn", "info"] as const;
const saved = QUIET.map((level) => Reflect.get(console, level) as unknown);
beforeEach(() => {
  world = createWorld();
  for (const level of QUIET) Reflect.set(console, level, () => undefined);
});
afterEach(() => {
  world.close();
  QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

describe("reading action items", () => {
  const md = [
    "## Summary",
    "- Owner — not an action item",
    "## Action items",
    "- Ada — Send the onboarding survey [00:41](#t=00:41)",
    "- **Priya Raman** — Write the offline test plan.",
    "- Unassigned — Book the room",
    "- None recorded",
    "## Discussion",
    "- Ada — not here either",
  ].join("\n");

  it("reads owner, task and the cited moment from the section only", () => {
    expect(actionItems(md)).toEqual([
      { owner: "Ada", task: "Send the onboarding survey", ms: 41_000 },
      { owner: "Priya Raman", task: "Write the offline test plan", ms: null },
      { owner: "Unassigned", task: "Book the room", ms: null },
    ]);
  });

  it("keeps the items whose owner's first name is the member's", () => {
    const names = memberFirstNames(["Ada Lindqvist"], "ada.l@x.dev");
    expect(names).toEqual(["ada"]);
    expect(itemsFor(actionItems(md), names).map((i) => i.task)).toEqual(["Send the onboarding survey"]);
    expect(itemsFor(actionItems(md), memberFirstNames([], "priya@x.dev")).map((i) => i.task)).toEqual(["Write the offline test plan"]);
    expect(itemsFor(actionItems(md), [])).toEqual([]);
  });
});

describe("/todos", () => {
  it("adds, lists by day, moves, finishes and deletes the member's own", async () => {
    const add = await world.call("POST", "/todos", { body: { text: "  Reply to Sam  ", dueDay: "2026-12-16" } });
    expect(add.status).toBe(201);
    const todo = add.body.data.todo as PublicTodo;
    expect(todo).toMatchObject({ text: "Reply to Sam", origin: "member", source: null, dueDay: "2026-12-16", doneAt: null });
    expect(todo.id).toMatch(/^todo_[0-9a-f]{32}$/);

    const today = await world.call("GET", "/todos?day=2026-12-16");
    expect((today.body.data as ListTodosResponse).todos.map((t) => t.text)).toEqual(["Reply to Sam"]);
    expect(((await world.call("GET", "/todos?day=2026-12-15")).body.data as ListTodosResponse).todos).toEqual([]);

    const moved = await world.call("PATCH", `/todos/${todo.id}`, { body: { dueDay: "2026-12-17" } });
    expect(moved.body.data.todo.dueDay).toBe("2026-12-17");
    expect(((await world.call("GET", "/todos?day=2026-12-16")).body.data as ListTodosResponse).todos).toEqual([]);

    const done = await world.call("PATCH", `/todos/${todo.id}`, { body: { done: true } });
    expect(done.body.data.todo.doneAt).toBeTruthy();
    // Done today still shows today, ticked.
    const day = new Date().toISOString().slice(0, 10);
    expect(((await world.call("GET", `/todos?day=${day}`)).body.data as ListTodosResponse).todos.map((t) => t.text)).toEqual(["Reply to Sam"]);

    // Another member cannot see, change or delete it.
    expect(((await world.call("GET", `/todos?day=${day}`, { actor: VIEWER })).body.data as ListTodosResponse).todos).toEqual([]);
    expect((await world.call("PATCH", `/todos/${todo.id}`, { body: { done: false }, actor: VIEWER })).status).toBe(404);
    expect((await world.call("DELETE", `/todos/${todo.id}`, { actor: VIEWER })).status).toBe(404);
    expect((await world.call("DELETE", `/todos/${todo.id}`)).status).toBe(200);
    expect(world.database.count("kg_todos")).toBe(0);
  });

  it("refuses bad input, outsiders and agents", async () => {
    expect((await world.call("GET", "/todos")).status).toBe(422);
    expect((await world.call("GET", "/todos?day=2026-12-16&tz=99999")).status).toBe(422);
    expect((await world.call("POST", "/todos", { body: { text: "", dueDay: "2026-12-16" } })).status).toBe(422);
    expect((await world.call("POST", "/todos", { body: { text: "x", dueDay: "16/12" } })).status).toBe(422);
    expect((await world.call("PATCH", "/todos/todo_0123456789abcdef0123456789abcdef", { body: {} })).status).toBe(422);
    expect((await world.call("GET", "/todos?day=2026-12-16", { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("PUT", "/todos")).status).toBe(405);
    expect(
      (await world.call("GET", "/todos?day=2026-12-16", { headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" } })).status,
    ).toBe(404);
  });
});

describe("Enhance makes the member's to-dos", () => {
  it("adds the action items naming the member once per meeting, with the meeting as their source", async () => {
    const created = await world.call("POST", "/meetings", { body: { title: "Weekly sync" } });
    const meeting = created.body.data.meeting as PublicMeeting;
    world.database.db
      .prepare("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) SELECT id, 0, org_id, 0, 1000, 'Ana', 'I will send it.' FROM kg_meetings WHERE id = ?")
      .run(uuidOf(meeting.id));
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));
    world.notes.behaviour = { kind: "markdown", markdown: "## Summary\nShort.\n\n## Decisions\n- None recorded\n\n## Action items\n- Ana — Send the survey [00:00]\n- Ben — Ask legal\n" };

    const first = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: { day: "2026-12-16", names: ["Ana Ortiz"] } });
    expect(first.status).toBe(200);
    const again = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: { day: "2026-12-16", names: ["Ana Ortiz"], confirm: true } });
    expect(again.status).toBe(200);

    const todos = ((await world.call("GET", "/todos?day=2026-12-16")).body.data as ListTodosResponse).todos;
    expect(todos.map((t) => [t.text, t.origin, t.source?.title, t.source?.ms])).toEqual([["Send the survey", "enhance", "Weekly sync", 0]]);
    expect(todos[0]!.source?.pageId).toBe(meeting.pageId);
  });
});
