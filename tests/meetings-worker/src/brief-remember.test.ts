// keeper-knowledge KE-9: what comes back before a meeting: the rules, without a
// model, and the route over them.

import type { BriefSourcesRequest, BriefSourcesResponse } from "@saas/contracts/knowledge";
import { aboutOf, isRelated, keyOf, openFrom, readLines, readOpen, topicWords, unfinished } from "@meetings-worker/brief/remember";
import { BUILDER, OWNER, createWorld, uuidOf, type Actor, type World } from "./harness.js";

const line = (text: string) => {
  const box = /^- \[([ x])\] /.exec(text);
  const level = /^(#+) /.exec(text)?.[1]?.length ?? 0;
  return {
    id: crypto.randomUUID(),
    type: level ? "heading" : box ? "checkListItem" : text.startsWith("- ") ? "bulletListItem" : "paragraph",
    props: level ? { level } : box ? { checked: box[1] === "x" } : {},
    content: text.replace(/^(#+ |- \[[ x]\] |- )/, "") ? [{ type: "text" as const, text: text.replace(/^(#+ |- \[[ x]\] |- )/, ""), styles: {} }] : [],
    children: [],
  };
};
const blocks = (...lines: string[]) => lines.map(line);
const lines = (...given: string[]) => readLines(blocks(...given));
const WHO = { mine: ["rahul"], me: true, others: new Set(["vijay"]) };

describe("which earlier meetings it is about", () => {
  const at = (title: string, people: Array<[string | null, string]> = [], more: object = {}) =>
    aboutOf(title, people.length ? { attendees: people.map(([name, email]) => ({ name, email })), ...more } : null, ["rahul@home.example"]);
  const VIJAY: [string, string] = ["Vijay Kumar", "vijay@home.example"];
  const many = (n: number): Array<[string, string]> => Array.from({ length: n }, (_, i) => [`P${i}`, `p${i}@home.example`]);

  test("the same people, whatever it is called; not one of them among many", () => {
    expect(isRelated(at("Roadmap", [VIJAY, ["Rahul", "rahul@home.example"]]), at("Lunch", [["V", "VIJAY@home.example"]]))).toBe(true);
    expect(isRelated(at("Roadmap", [VIJAY]), at("Town hall", [VIJAY, ...many(6)]))).toBe(false);
    expect(isRelated(at("All hands", many(30)), at("All hands", many(30)))).toBe(false);
    expect(isRelated(at("All hands", many(30), { seriesId: "s" }), at("All hands", many(30), { seriesId: "s" }))).toBe(true);
  });
  test("the same title with someone else is another meeting", () => {
    expect(isRelated(at("Catch up", [VIJAY]), at("Catch up", [["Ann", "ann@home.example"]]))).toBe(false);
  });
  test("one made by hand is known by its title", () => {
    expect(isRelated(at("Call with Vijay"), at("Vijay sync"))).toBe(true);
    expect(isRelated(at("Vijay"), at("Roadmap", [VIJAY]))).toBe(true);
    expect(isRelated(at("Roadmap", [VIJAY]), at("Call with Vijay, 12 Jan"))).toBe(true);
    expect(isRelated(at("Pricing review"), at("Pricing and packaging"))).toBe(true);
    expect(isRelated(at("Weekly sync"), at("weekly sync"))).toBe(true);
    for (const title of ["Meeting", "Untitled", "New meeting", "Weekly sync"]) expect(isRelated(at(title), at("Call with Ann"))).toBe(false);
    expect(isRelated(at("Meeting"), at("Meeting"))).toBe(false);
  });
  test("a title that says nothing is the same only where neither says who", () => {
    expect(isRelated(at("1:1", [["Bob", "bob@home.example"]]), at("1:1"))).toBe(false);
    expect(isRelated(at("1:1"), at("1:1"))).toBe(true);
  });
  test("a title's words, in any script", () => {
    expect(topicWords("Weekly call with Vijay (12 Jan)")).toEqual(["vijay"]);
    expect(topicWords("വിജയ് കുമാർ")).toEqual(["വിജയ്", "കുമാർ"]);
    expect(at("x", [["വിജയ് കുമാർ", "v@home.example"]]).names).toEqual(new Set(["വിജയ്"]));
    expect(keyOf("കിളി")).not.toBe(keyOf("കുളി"));
  });
});

describe("what the notes left open", () => {
  test("action items go to whose they are; nobody's, and a stranger's, to no one", () => {
    const open = readOpen(
      lines("## Action items", "- Rahul — send the price list [12:04]", "- Me — book the room", "- Vijay — share the contract.", "- Unassigned — order lunch", "- Priya — call the bank", "- None recorded", "## Discussion", "- Rahul — said hello"),
      WHO,
    );
    expect(open.promised.map((p) => p.text)).toEqual(["send the price list", "book the room"]);
    expect(open.waiting.map((p) => p.text)).toEqual(["Vijay: share the contract"]);
  });
  test("a box: unticked is open, ticked is not, and a dash in it names nobody", () => {
    const open = readOpen(lines("- [ ] Call bank - ask the rate", "- [x] Done already", "- [ ] Vijay: send the logo", "- [ ]"), WHO);
    expect(open.promised).toEqual([{ text: "Call bank - ask the rate", box: true }]);
    expect(open.waiting).toEqual([{ text: "Vijay: send the logo", task: "send the logo", box: true }]);
  });
  test("questions: those asked and not answered, and what was put off", () => {
    const answered = { ...line("- Who signs it?"), children: [line("Irine does")] };
    const open = readOpen(
      readLines([...blocks("Do we need a lawyer?", "We do not.", "## Open questions", "- The start date", "- None"), answered, ...blocks("## Questions and answers", "- What is your name?", "## Follow-ups for next time", "- His leave in March")] as never),
      WHO,
    );
    expect(open.questions.map((q) => q.text)).toEqual(["Do we need a lawyer?", "The start date", "His leave in March"]);
  });
});

describe("how long a line stays open", () => {
  const notes = (pageId: string, ...given: string[]) => ({ pageId, title: pageId, at: "2026-12-01T00:00:00.000Z", lines: lines(...given), me: true });
  const NEW = notes("new", "## Action items", "- Rahul — send the deck", "- Vijay — pick a day", "When do we start?");
  const OLD = notes("old", "## Action items", "- Rahul — old promise", "- [ ] Old box", "- Vijay — old one", "An old question?");
  const texts = (open: ReturnType<typeof openFrom>) => Object.fromEntries(Object.entries(open).map(([k, v]) => [k, v.map((i) => `${i.pageId}: ${i.text}`)]));

  test("a list's lines from the latest notes only; a box until it is ticked", () => {
    expect(texts(openFrom([NEW, OLD], [], WHO.mine, WHO.others))).toEqual({ promised: ["new: send the deck", "old: Old box"], waiting: ["new: Vijay: pick a day"], questions: ["new: When do we start?"] });
    // The last one without a word in it is not the latest notes.
    expect(texts(openFrom([notes("empty"), OLD], [], WHO.mine, WHO.others)).promised).toEqual(["old: old promise", "old: Old box"]);
  });
  test("the to-do list knows better: done is done, renamed is as renamed, deleted is gone", () => {
    const todo = (pageId: string, text: string, done: boolean) => ({ pageId, text, done });
    expect(texts(openFrom([NEW, OLD], [todo("new", "Send the deck", true), todo("old", "Old promise", false)], WHO.mine, WHO.others)).promised).toEqual(["old: old promise", "old: Old box"]);
    expect(texts(openFrom([NEW], [todo("new", "Send the deck to Vijay", false)], WHO.mine, WHO.others)).promised).toEqual(["new: Send the deck to Vijay"]);
    // Not known: only what can be seen to be open.
    expect(texts(openFrom([NEW, OLD], null, WHO.mine, WHO.others)).promised).toEqual(["old: Old box"]);
  });
  test("what is another's stays theirs when the member has it among their tasks, and ends when it is done there", () => {
    const todo = (text: string, done: boolean) => ({ pageId: "new", text, done });
    const own = todo("send the deck", false);
    expect(texts(openFrom([NEW], [own, todo("pick a day", false)], WHO.mine, WHO.others))).toMatchObject({ promised: ["new: send the deck"], waiting: ["new: Vijay: pick a day"] });
    expect(texts(openFrom([NEW], [own, todo("pick a day", true)], WHO.mine, WHO.others))).toMatchObject({ waiting: [] });
    const stranger = notes("s", "## Action items", "- Priya — call the bank");
    expect(texts(openFrom([stranger], [{ pageId: "s", text: "call the bank", done: false }], WHO.mine, WHO.others))).toMatchObject({ promised: [], waiting: [] });
  });
  test("a page with only who was invited is not the latest notes", () => {
    expect(texts(openFrom([notes("unused", "Attendees: Vijay Kumar, Rahul"), OLD], [], WHO.mine, WHO.others)).promised).toEqual(["old: old promise", "old: Old box"]);
  });
  test("three at most of each, and nothing twice", () => {
    const many = notes("many", ...["a", "b", "c", "d"].map((t) => `- [ ] Box ${t}`), "- [ ] box A");
    expect(openFrom([many, many], [], WHO.mine, WHO.others).promised.map((p) => p.text)).toEqual(["Box a", "Box b", "Box c"]);
  });
});

test("an unfinished page says why; a finished one is none", () => {
  expect(unfinished(lines())).toBe("Nothing in it yet");
  expect(unfinished(lines("# Plan", "- [ ] One", "- [x] Two"))).toBe("1 box to tick");
  expect(unfinished(lines("# Plan", "Words", "## Pricing", "", "## Dates", "March"))).toBe("Nothing under “Pricing” yet");
  expect(unfinished(lines("# Plan", "## Dates", "March"))).toBeNull();
  expect(unfinished(lines("Words", "## Risks"))).toBe("Nothing under “Risks” yet");
  expect(unfinished(lines("The price is TBD"))).toBe("Has a TODO in it");
  // A page of links or pictures has something in it.
  expect(unfinished(readLines([{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: "pg_1" } }] }, { type: "image" }] as never))).toBeNull();
});

// ── The route ────────────────────────────────────────────────

const EVENT = {
  provider: "google",
  eventId: "evt_next",
  title: "Vijay and Rahul",
  startsAt: "2099-01-10T10:00:00.000Z",
  endsAt: "2099-01-10T11:00:00.000Z",
  attendees: [{ name: "Vijay Kumar", email: "vijay@home.example" }, { name: "Rahul", email: "rahul@home.example" }],
  ownAddress: "rahul@home.example",
};
let world: World;
let asked: BriefSourcesRequest[];
let near: NonNullable<BriefSourcesResponse["near"]>;
beforeEach(() => {
  world = createWorld();
  asked = [];
  near = [];
  const pages = world.env.PAGES_WORKER!;
  world.env.PAGES_WORKER = {
    fetch: async (input: string, init?: RequestInit) => {
      if (!String(input).endsWith("/knowledge/brief")) return pages.fetch(input, init);
      const body = JSON.parse(String(init?.body)) as BriefSourcesRequest;
      asked.push(body);
      const meetings = (body.earlier ?? []).filter((e) => !world.pages.unreadable.has(e.pageId)).map((e) => ({ ...e, title: "Before" }));
      return Response.json({ data: { outside: false, people: [{ name: "Vijay Kumar", email: "vijay@home.example", pageId: null, company: null }], meetings, tasks: [], pages: [], todos: [], near, notes: meetings.slice(0, 3).map((m) => ({ ...m, blocks: world.pages.blocks.get(m.pageId) ?? [] })) } satisfies BriefSourcesResponse });
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

/** A meeting that was, `days` ago, and what its page says. */
async function met(title: string, days: number, notes: string[], over: { actor?: Actor; event?: object | null } = {}): Promise<string> {
  const event = over.event === undefined ? { ...EVENT, title, eventId: `evt_${title}` } : over.event;
  const res = await world.call("POST", "/meetings", { body: { title, ...(event ? { calendarEvent: event } : {}) }, ...(over.actor ? { actor: over.actor } : {}) });
  const { id, pageId } = res.body.data.meeting as { id: string; pageId: string };
  const at = new Date(Date.now() - days * 86_400_000).toISOString();
  world.database.db.prepare("UPDATE kg_meetings SET state = 'ready', started_at = ?, recorded_by = created_by WHERE id = ?").run(at, uuidOf(id));
  world.pages.blocks.set(pageId, blocks(...notes) as never);
  return pageId;
}
const brief = async (body: Record<string, unknown> = { event: EVENT }, actor?: Actor) => {
  const res = await world.call("POST", "/meeting-briefs", { body: { names: ["Rahul Varghese"], ...body }, ...(actor ? { actor } : {}) });
  expect([res.status, res.body.error]).toEqual([200, undefined]);
  return res.body.data.brief;
};

test("before meeting a colleague again, what was left open comes back without being asked for, and no model is asked", async () => {
  const older = await met("Kickoff", 20, ["- [ ] Rahul: draft the plan"]);
  const last = await met("Roadmap", 2, ["## Decisions", "- Ship in March", "## Action items", "- Rahul — send Vijay the budget", "- Vijay — find a designer", "## Open questions", "- Who tests it?"]);
  near = [{ pageId: "pg_plan", title: "Launch plan", blocks: blocks("# Plan", "- [ ] Dates") }, { pageId: "pg_done", title: "Done", blocks: blocks("All written.") }];
  const answer = await brief();
  const from = (pageId: string, text: string) => expect.objectContaining({ pageId, text });
  expect(answer).toMatchObject({
    promised: [from(last, "send Vijay the budget"), from(older, "draft the plan")],
    waiting: [from(last, "Vijay: find a designer")],
    questions: [from(last, "Who tests it?")],
    unfinished: [{ pageId: "pg_plan", title: "Launch plan", why: "1 box to tick" }],
    lastTime: { pageId: last, decisions: ["Ship in March"] },
    points: [],
    writing: false,
  });
  expect(asked[0]!.topics).toEqual(["Vijay Kumar"]);
  await world.settle();
  expect(world.notes.inputs).toHaveLength(0);
});

test("with nothing left open between colleagues nothing is said, unless asked", async () => {
  const last = await met("Roadmap", 2, ["## Decisions", "- Ship in March", "- [x] Rahul: done"]);
  expect(await brief()).toBeNull();
  expect(await brief({ event: EVENT, ask: true })).toMatchObject({ lastTime: { pageId: last }, promised: [] });
});

test("a to-do from the notes that is done does not come back", async () => {
  const page = await met("Roadmap", 2, ["## Action items", "- Rahul — send the budget", "- Vijay — find a designer"]);
  const { org_id, created_by } = world.database.db.prepare("SELECT org_id, created_by FROM kg_meetings").get() as { org_id: string; created_by: string };
  world.database.db
    .prepare("INSERT INTO kg_todos (id, org_id, user_id, text, text_key, origin, source_page_id, due_day, done_at) VALUES ('t1', ?, ?, 'send the budget', 'send the budget', 'enhance', ?, '2026-12-01', '2026-12-02T00:00:00.000Z')")
    .run(org_id, created_by, uuidOf(page));
  expect(await brief()).toMatchObject({ promised: [], waiting: [{ text: "Vijay: find a designer" }] });
});

test("only the member's own meetings, and only pages they can open", async () => {
  await met("Roadmap", 2, ["- [ ] Secret of someone else"], { actor: BUILDER });
  expect(await brief()).toBeNull();
  expect(asked.at(-1)!.earlier).toEqual([]);
  const closed = await met("Roadmap", 3, ["- [ ] Closed since"]);
  world.pages.unreadable.add(closed);
  expect(await brief()).toBeNull();
  // The other way round they have theirs.
  expect(await brief({ event: EVENT }, BUILDER)).toMatchObject({ promised: [{ text: "Secret of someone else" }] });
  expect(OWNER.subjectId).not.toBe(BUILDER.subjectId);
});

test("a meeting made by hand is known by its title, and is not its own last time", async () => {
  const last = await met("Call with Vijay", 5, ["- [ ] Send him the offer", "- [ ] Vijay: send the logo"], { event: null });
  const self = await met("Vijay", 0, ["- [ ] Written just now"], { event: null });
  expect(await brief({ title: "Vijay", pageId: self })).toMatchObject({ promised: [{ text: "Send him the offer", pageId: last }], waiting: [{ text: "Vijay: send the logo" }], lastTime: { pageId: last } });
  expect(asked[0]).toMatchObject({ attendees: [], topics: ["vijay"] });
  expect(await brief({ title: "Something else", pageId: self })).toBeNull();
  for (const body of [{}, { title: " " }, { title: "x".repeat(501) }]) expect((await world.call("POST", "/meeting-briefs", { body })).status).toBe(422);
});

test("a meeting still to come, and this one's own, are no last time", async () => {
  await met("Later", -2, ["- [ ] Not yet"], { event: { ...EVENT, eventId: "evt_later", startsAt: "2099-02-01T10:00:00.000Z" } });
  world.database.db.prepare("UPDATE kg_meetings SET state = 'idle', started_at = NULL").run();
  await met("Itself", 1, ["- [ ] Its own"], { event: EVENT });
  expect(await brief()).toBeNull();
});
