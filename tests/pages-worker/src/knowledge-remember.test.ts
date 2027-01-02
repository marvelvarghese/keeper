// keeper-knowledge KE-9: what a brief reads of the member's earlier meetings:
// their notes, the tasks that came from them, and pages close to them.

import { namesPerson } from "@pages-worker/knowledge/remember";
import { BUILDER, ORG_A, OWNER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
  const membership = world.env.MEMBERSHIP_WORKER!;
  world.env.MEMBERSHIP_WORKER = {
    fetch: async (input: string, init?: RequestInit) => {
      if (init?.method !== "GET") return membership.fetch(input, init);
      return Response.json(input.includes("/members") ? { data: { members: [] }, meta: { cursor: null } } : { data: { organization: { slug: "acme" } } });
    },
  } as unknown as Fetcher;
  world.env.IDENTITY_WORKER = { fetch: async (_input: string, init?: RequestInit) => Response.json({ data: { users: (JSON.parse(String(init?.body)) as { userIds: string[] }).userIds.map((id) => ({ id, email: "bea@home.example", displayName: "" })) } }) } as unknown as Fetcher;
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = BUILDER): Promise<any> {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect([method, path, res.body.error]).toEqual([method, path, undefined]);
  return res.body.data;
}
const text = (words: string) => ({ type: "text", text: words, styles: {} });
const linkTo = (pageId: string) => ({ type: "pageLink", props: { pageId } });
async function page(title: string, content: unknown[] = [], actor: Actor = BUILDER): Promise<string> {
  const id = (await ok("POST", "/pages", { title }, actor)).page.id as string;
  if (content.length > 0) await ok("POST", `/pages/${id}/blocks`, { blocks: [{ type: "paragraph", content }] }, actor);
  return id;
}
/** A meeting row, as meetings-worker makes it in the same database. */
const record = (id: string) => world.database.db.prepare("INSERT INTO kg_meetings (id, org_id, page_id, created_by) VALUES (?, ?, ?, ?)").run(crypto.randomUUID(), ORG_A, pageUuid(id), BUILDER.subjectId);
const ask = (body: object, actor: Actor = BUILDER) =>
  world.call("POST", "/knowledge/brief", { actor, headers: { "x-internal-caller": "meetings-worker" }, body: { attendees: [{ name: "Vijay Kumar", email: "vijay@home.example" }], before: "2099-02-01T10:00:00.000Z", ask: true, ...body } });
async function remember(body: object, actor?: Actor) {
  const res = await ask(body, actor);
  expect([res.status, res.body.error]).toEqual([200, undefined]);
  return res.body.data as { meetings: any[]; notes: any[]; near: any[]; todos: any[] };
}
test("a notepad that was opened and not used is no last time; a recording without notes is", async () => {
  const written = await page("Written", [text("Notes")]);
  const unused = await page("Skipped", [text("Attendees: Vijay Kumar, Bea")]);
  const linked = await page("With a page", [linkTo(written)]);
  const earlier = (recorded: boolean) => [written, unused, linked].map((pageId, i) => ({ pageId, at: day(i + 1), recorded }));
  expect((await remember({ earlier: earlier(false) })).meetings.map((m) => m.title)).toEqual(["With a page", "Written"]);
  expect((await remember({ earlier: earlier(true) })).meetings.map((m) => m.title)).toEqual(["With a page", "Skipped", "Written"]);
});

const day = (n: number) => `2099-01-${String(n).padStart(2, "0")}T10:00:00.000Z`;

test("the notes of the latest three, those the member can open, newest first; never its own", async () => {
  const ids: string[] = [];
  for (let i = 1; i <= 5; i += 1) ids.push(await page(`Call ${i}`, [text(`Notes ${i}`)]));
  const theirs = await page("Theirs", [text("Secret")], OWNER);
  await ok("PUT", `/pages/${theirs}/restriction`, undefined, OWNER);
  await ok("DELETE", `/pages/${ids[3]}`);
  const got = await remember({ exceptPageId: ids[4], earlier: [...ids, theirs].map((pageId, i) => ({ pageId, at: day(i + 1) })) });
  expect(got.meetings.map((m) => m.title)).toEqual(["Call 3", "Call 2", "Call 1"]);
  expect(got.notes.map((n) => [n.title, n.at, n.blocks.at(-1).content[0].text])).toEqual([["Call 3", day(3), "Notes 3"], ["Call 2", day(2), "Notes 2"], ["Call 1", day(1), "Notes 1"]]);
  expect(JSON.stringify(got)).not.toContain("Secret");
});

test("pages those notes link to, and the member's own that name who is coming; not other meetings, other people's or databases", async () => {
  const plan = await page("Launch plan", [text("Dates")]);
  const closed = await page("Salaries", [text("Secret")], OWNER);
  await ok("PUT", `/pages/${closed}/restriction`, undefined, OWNER);
  const call = await page("Call", [text("See "), linkTo(plan), linkTo(closed)]);
  const offer = await page("Offer for Vijay", [text("TBD")]);
  const inWords = await page("Hiring", [text("Ask Vijay Kumar about it")]);
  await page("vijayawada trip", [text("Pack")]);
  await page("Another", [text("vijay said so")]);
  await page("Vijay, by someone else", [], OWNER);
  record(await page("Vijay one to one"));
  const old = await page("Vijay long ago");
  world.database.db.prepare("UPDATE kp_pages SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(pageUuid(old));

  const got = await remember({ earlier: [{ pageId: call, at: day(1) }], topics: ["Vijay Kumar"] });
  expect(got.near.map((n) => n.pageId).sort()).toEqual([plan, offer, inWords].sort());
  const found = got.near.find((n) => n.pageId === offer);
  expect([found.title, found.blocks.at(-1).content[0].text]).toEqual(["Offer for Vijay", "TBD"]);
  // The page being looked at is not offered to itself.
  expect((await remember({ earlier: [], topics: ["Vijay Kumar"], exceptPageId: offer })).near.map((n) => n.pageId)).toEqual([inWords]);
});

test("the member's tasks that came from those notes, done or not", async () => {
  const { tasks } = (await ok("POST", "/knowledge", {})).roles;
  const call = await page("Call");
  const item = { owner: "Bea", mine: true, ms: null, due: null };
  const added = await world.call("POST", "/knowledge/tasks", { actor: BUILDER, headers: { "x-internal-caller": "meetings-worker" }, body: { meetingPageId: call, items: [{ ...item, task: "Send the deck" }, { ...item, task: "Write the launch plan" }], add: "mine" } });
  expect(added.status).toBe(200);
  const database = (await ok("GET", `/databases/${tasks.databaseId}`)).database;
  const done = database.properties.find((p: { id: string }) => p.id === tasks.columns.status).config.options.at(-1).id;
  const rows = (await ok("POST", `/databases/${tasks.databaseId}/query`, {})).rows as Array<{ id: string; title: string }>;
  await ok("PATCH", `/pages/${rows.find((r) => r.title === "Send the deck")!.id}/values`, { [tasks.columns.status]: done });
  const got = await remember({ earlier: [{ pageId: call, at: day(1), recorded: true }] });
  expect(got.todos.map((t) => [t.pageId, t.text, t.done]).sort()).toEqual([[call, "Send the deck", true], [call, "Write the launch plan", false]]);
});

test("without earlier meetings asked for, the answer is as it was; what is no list is refused", async () => {
  expect(Object.keys((await ask({})).body.data as object).sort()).toEqual(["meetings", "outside", "pages", "people", "tasks"]);
  expect(await remember({ earlier: [] })).toMatchObject({ meetings: [], notes: [], near: [], todos: [] });
  for (const earlier of ["x", [{ pageId: 1, at: day(1) }], [{ pageId: "pg_1", at: "soon" }], Array.from({ length: 9 }, () => ({ pageId: "pg_1", at: day(1) }))]) expect((await ask({ earlier })).status).toBe(422);
});

test("whether a page names someone", () => {
  expect(namesPerson("Offer for Vijay", "", "Vijay Kumar")).toBe(true);
  expect(namesPerson("OFFER VIJAY", "", "vijay")).toBe(true);
  expect(namesPerson("What we will do", "", "Will Smith")).toBe(false);
  expect(namesPerson("Plan", "ask \uE000Vijay\uE001 Kumar", "Vijay Kumar")).toBe(true);
  expect(namesPerson("Plan", "ask Vijay", "Vijay")).toBe(false);
  expect(namesPerson("വിജയ് പ്ലാൻ", "", "വിജയ്")).toBe(true);
  expect(namesPerson("വിജയകുമാർ", "", "വിജയ്")).toBe(false);
  expect(namesPerson("Plan", "", "")).toBe(false);
});
