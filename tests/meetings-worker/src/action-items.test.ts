// keeper-knowledge KE-4: what the notes' action items say, and when they are
// sent to a tasks database. What happens there is tests/pages-worker/knowledge-tasks.

import type { FillTasksRequest, FillTasksResponse } from "@saas/contracts/knowledge";
import { dueDay } from "@meetings-worker/enhance/due";
import { actionItems, isMine } from "@meetings-worker/enhance/todos";
import { OUTSIDER, OWNER, VIEWER, createWorld, uuidOf, type World } from "./harness.js";

// A Tuesday.
const DAY = "2026-12-22";

test.each<[string, string | null]>([
  ["Send the price by Friday", "2026-12-25"],
  ["Send it by Tuesday", "2026-12-29"],
  ["Ship on Monday, after the review", "2026-12-28"],
  ["Call them tomorrow", "2026-12-23"],
  ["Finish by end of day", "2026-12-22"],
  ["Finish by the end of the week", "2026-12-25"],
  ["Send the plan by 14 January", "2027-01-14"],
  ["Send the plan by January 14th, 2028", "2028-01-14"],
  ["Pay on 2027-02-01", "2027-02-01"],
  ["Meet on the 31st of February", null],
  ["Pay on 2027-02-31", null],
  ["Send it by next Friday", null],
  ["Write about the Friday meeting", null],
  ["Send the price", null],
  ["Ask whether May can join", null],
  ["Order 12 marbles", null],
])("%s is due %s", (task, due) => expect(dueDay(task, DAY)).toBe(due));

test("Me is the member only when they recorded it, and a ticked box is still an item", () => {
  expect([isMine("Me", [], true), isMine("Me", ["ada"], false), isMine("Unassigned", ["unassigned"], true), isMine("Ada L.", ["ada"], false), isMine("Them", ["ada"], true)]).toEqual([true, false, false, true, false]);
  expect(actionItems("## Action items\n- [x] Ada — Send it\n- [ ] Me — Book it")).toMatchObject([{ owner: "Ada" }, { owner: "Me" }]);
});

let world: World;
let asked: FillTasksRequest[];
let answer: (r: FillTasksRequest) => FillTasksResponse | number;
const saved = (["warn", "info", "log"] as const).map((level) => [level, console[level]] as const);
beforeEach(() => {
  world = createWorld();
  for (const [level] of saved) Reflect.set(console, level, () => undefined);
  asked = [];
  const place = { databaseId: "pg_t", title: "Tasks", teamspace: false };
  answer = (r) => ({ place, states: r.items.map((item, i) => ((r.add === "mine" ? item.mine : r.add !== "none" && r.add.includes(i)) ? "there" : "new")) });
  const pages = world.env.PAGES_WORKER!;
  world.env.PAGES_WORKER = {
    fetch: async (input: string, init?: RequestInit) => {
      if (!String(input).endsWith("/knowledge/tasks")) return pages.fetch(input, init);
      const body = JSON.parse(String(init?.body)) as FillTasksRequest;
      asked.push(body);
      const said = answer(body);
      return typeof said === "number" ? Response.json({ error: { code: "x" } }, { status: said }) : Response.json({ data: said });
    },
  } as unknown as Fetcher;
});
afterEach(() => {
  world.close();
  for (const [level, fn] of saved) Reflect.set(console, level, fn);
});

const NOTES = "## Summary\nShort.\n\n## Decisions\n- None recorded\n\n## Action items\n- Ana — Send the survey by Friday [00:00]\n- Ben — Ask legal\n- Me — Book the room\n";
async function enhanced() {
  const meeting = (await world.call("POST", "/meetings", { body: { title: "Weekly sync" } })).body.data.meeting;
  world.database.db
    .prepare("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) SELECT id, 0, org_id, 0, 1000, 'Ana', 'I will send it.' FROM kg_meetings WHERE id = ?")
    .run(uuidOf(meeting.id));
  world.database.db.prepare("UPDATE kg_meetings SET state = 'ready', started_at = ?, recorded_by = ? WHERE id = ?").run(`${DAY}T10:00:00.000Z`, OWNER.subjectId, uuidOf(meeting.id));
  world.notes.behaviour = { kind: "markdown", markdown: NOTES };
  expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: { day: DAY, names: ["Ana Ortiz"] } })).status).toBe(200);
  return meeting as { id: string; pageId: string };
}
const todos = async () => (await world.call("GET", `/todos?day=${DAY}`)).body.data.todos.map((t: { text: string }) => t.text) as string[];

test("with a tasks database, Enhance sends every item, adds the member's own, and the to-do list gets none", async () => {
  const meeting = await enhanced();
  expect(asked).toEqual([
    {
      meetingPageId: meeting.pageId,
      add: "mine",
      items: [
        { owner: "Ana", task: "Send the survey by Friday", mine: true, ms: 0, due: "2026-12-25" },
        { owner: "Ben", task: "Ask legal", mine: false, ms: null, due: null },
        { owner: "Me", task: "Book the room", mine: true, ms: null, due: null },
      ],
    },
  ]);
  expect(await todos()).toEqual([]);
});

test.each<[string, () => FillTasksResponse | number]>([
  ["there is none", () => ({ place: null, states: [] })],
  ["it cannot be reached", () => 503],
])("the to-do list gets them when %s", async (_why, said) => {
  answer = said;
  await enhanced();
  expect((await todos()).sort()).toEqual(["Book the room", "Send the survey by Friday"]);
});

test("the items are read from the page as it is, and the ones ticked are added", async () => {
  const meeting = await enhanced();
  asked = [];
  const listed = (await world.call("GET", `/meetings/${meeting.id}/action-items?name=Ana%20Ortiz`)).body.data;
  expect(asked[0]!.add).toBe("none");
  expect(listed.items.map((i: { task: string; mine: boolean; state: string }) => [i.task, i.mine, i.state])).toEqual([["Send the survey by Friday", true, "new"], ["Ask legal", false, "new"], ["Book the room", true, "new"]]);
  const added = await world.call("POST", `/meetings/${meeting.id}/action-items`, { body: { keys: [listed.items[1].key, "someone: else"], names: ["Ana Ortiz"] } });
  expect(asked[1]!.add).toEqual([1]);
  expect(added.body.data.items.map((i: { state: string }) => i.state)).toEqual(["new", "there", "new"]);
  // One rewritten on the page is offered as it is now; another reader's "Me" is not them.
  const block = world.pages.blocks.get(meeting.pageId)!.find((b) => JSON.stringify(b.content).includes("Ask legal"))!;
  block.content = [{ type: "text", text: "Ben — Ask legal again", styles: {} }];
  const other = (await world.call("GET", `/meetings/${meeting.id}/action-items`, { actor: VIEWER })).body.data.items;
  expect(other.map((i: { task: string; mine: boolean }) => [i.task, i.mine])).toEqual([["Send the survey by Friday", false], ["Ask legal again", false], ["Book the room", false]]);
});

test("notes without items ask nothing; outsiders, agents and empty requests are refused", async () => {
  const plain = (await world.call("POST", "/meetings", { body: { title: "Plain" } })).body.data.meeting;
  expect((await world.call("GET", `/meetings/${plain.id}/action-items`)).body.data).toEqual({ place: null, items: [] });
  expect(asked).toEqual([]);
  expect((await world.call("GET", `/meetings/${plain.id}/action-items`, { actor: OUTSIDER })).status).toBe(404);
  expect((await world.call("GET", `/meetings/${plain.id}/action-items`, { headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" } })).status).toBe(404);
  expect((await world.call("POST", `/meetings/${plain.id}/action-items`, { body: { keys: [] } })).status).toBe(422);
  expect((await world.call("DELETE", `/meetings/${plain.id}/action-items`)).status).toBe(405);
});
