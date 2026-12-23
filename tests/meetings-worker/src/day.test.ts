import type { DayResponse, PublicMeeting } from "@saas/contracts/meetings";
import {
  briefUserMessage,
  describeChanges,
  hashInputs,
  linkSentence,
  readModelBrief,
  readNotes,
  templateBrief,
  type DayInputs,
} from "@meetings-worker/day/compose";
import { MODEL_WRITES_PER_DAY } from "@meetings-worker/handlers/day";
import { BUILDER, createWorld, OUTSIDER, uuidOf, type World } from "./harness.js";

// KG-28: the member's day on Home.

const inputs = (over: Partial<DayInputs> = {}): DayInputs => ({
  day: "2026-12-16",
  events: [
    { key: "google:sync", title: "Weekly product sync", startsAt: "2026-12-16T10:30:00.000Z", endsAt: "2026-12-16T11:00:00.000Z", others: 3 },
    { key: "google:lunch", title: "Lunch", startsAt: "2026-12-16T12:30:00.000Z", endsAt: "2026-12-16T13:30:00.000Z", others: 0 },
  ],
  todos: [{ id: "t1", text: "Send the survey", late: true, sourceTitle: "Standup", sourcePageId: "pg_1" }],
  yesterday: [{ meetingId: "mtg_1", pageId: "pg_2", title: "Research interview", summary: null, hasNotes: false }],
  next: { key: "google:sync", title: "Weekly product sync", startsAt: "2026-12-16T10:30:00.000Z", lastTime: null },
  ...over,
});

describe("composing the day", () => {
  const now = new Date("2026-12-16T10:05:00.000Z");

  it("writes the template brief from the facts alone", () => {
    expect(templateBrief(inputs(), now, 0)).toEqual([
      "1 meeting left today; next is Weekly product sync at 10:30.",
      "1 to-do open, 1 late: Send the survey first.",
      "Research interview was recorded yesterday but has no notes yet.",
    ]);
    expect(templateBrief(inputs({ events: [], todos: [], yesterday: [], next: null }), now, 0)).toEqual([
      "No meetings on your calendar today.",
      "Nothing on your to-do list for today.",
    ]);
  });

  it("does not call a calendar it could not read an empty one", () => {
    const unread = inputs({ events: [], next: null, calendarUnread: true });
    expect(templateBrief(unread, now, 0)[0]).toBe("Keeper can't read all of your calendar right now.");
    expect(briefUserMessage(unread, now, 0)).toContain("could not be read");
    expect(briefUserMessage(inputs(), now, 0)).not.toContain("could not be read");
    // Events that went with it were not taken off the calendar, nor are they new when it is back.
    expect(describeChanges(inputs(), unread, 0)).toEqual(["Brought up to date."]);
    expect(describeChanges(unread, inputs(), 0)).toEqual(["Brought up to date."]);
  });

  it("hashes what the brief is written from, not the order it came in", async () => {
    const a = await hashInputs(inputs());
    const reordered = inputs();
    reordered.events.reverse();
    expect(await hashInputs(reordered)).toBe(a);
    expect(await hashInputs(inputs({ todos: [] }))).not.toBe(a);
    expect(await hashInputs(inputs({ calendarUnread: true }))).not.toBe(a);
  });

  it("says what changed in plain words", () => {
    const before = inputs();
    const after = inputs({
      events: [{ ...before.events[0]!, startsAt: "2026-12-16T11:30:00.000Z", endsAt: "2026-12-16T12:00:00.000Z" }],
      todos: [{ id: "t2", text: "Reply to Sam", late: false, sourceTitle: null, sourcePageId: null }],
      yesterday: [{ ...before.yesterday[0]!, hasNotes: true }],
    });
    expect(describeChanges(before, after, 0)).toEqual([
      "Weekly product sync moved from 10:30 to 11:30.",
      "Lunch is no longer on your calendar.",
      "New to-do: Reply to Sam.",
      "Off your list: Send the survey.",
      "Notes written for Research interview.",
    ]);
    expect(describeChanges(null, before, 0)[0]).toBe("Written from 2 events, 1 to-do and 1 meeting from yesterday.");
    expect(describeChanges(before, before, 0)).toEqual(["Brought up to date."]);
  });

  it("links the titles it knows, once each", () => {
    const parts = linkSentence("Research interview is waiting, and Research interview again.", [{ title: "Research interview", pageId: "pg_2" }]);
    expect(parts).toEqual([
      { text: "Research interview", pageId: "pg_2" },
      { text: " is waiting, and Research interview again." },
    ]);
  });

  it("takes a model's answer only when it is a short plain brief", () => {
    expect(readModelBrief("One.\nTwo.\n")).toEqual(["One.", "Two."]);
    expect(readModelBrief("## Summary\nNope")).toBeNull();
    expect(readModelBrief("- a bullet")).toBeNull();
    expect(readModelBrief("")).toBeNull();
  });

  it("reads a page's summary and decisions", () => {
    const md = "# Enhanced notes\n\n## Summary\n\nWe chose offline first. Then lunch.\n\n## Decisions\n\n- Offline ships first [04:12](#t=04:12)\n- None recorded\n\n## Action items\n";
    expect(readNotes(md)).toEqual({ summary: "We chose offline first.", decisions: ["Offline ships first"] });
  });
});

describe("POST /day", () => {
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

  const today = new Date().toISOString().slice(0, 10);
  const hour = (h: number) => new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + h * 3_600_000).toISOString();
  const sync = { key: "google:sync", title: "Weekly product sync", startsAt: hour(1), endsAt: hour(2), others: 2 };
  const body = (events = [sync]) => ({
    day: today,
    tz: 0,
    events,
  });

  it("writes the brief once, keeps it while nothing changes, and rewrites it with what changed", async () => {
    const first = await world.call("POST", "/day", { body: body() });
    expect(first.status).toBe(200);
    const day = first.body.data as DayResponse;
    expect(day.enabled).toBe(true);
    expect(day.brief?.source).toBe("template");
    expect(day.brief?.sentences[0]![0]!.text).toContain("Weekly product sync");
    expect(day.next?.title).toBe("Weekly product sync");
    expect(day.changes).toHaveLength(1);

    const same = await world.call("POST", "/day", { body: body() });
    expect((same.body.data as DayResponse).brief?.writtenAt).toBe(day.brief?.writtenAt);
    expect((same.body.data as DayResponse).changes).toHaveLength(1);

    await world.call("POST", "/todos", { body: { text: "Reply to Sam", dueDay: today } });
    const changed = await world.call("POST", "/day", { body: body() });
    const after = changed.body.data as DayResponse;
    expect(after.changes.map((c) => c.text)[0]).toBe("New to-do: Reply to Sam.");
    expect(after.brief?.sentences.flat().map((p) => p.text).join("")).toContain("Reply to Sam");
  });

  it("counts the member's tasks: those due are to do, and the others keep it from saying there is nothing (KE-6)", async () => {
    const pages = world.env.PAGES_WORKER!;
    let tasks: object[] = [{ id: "pg_later", title: "Renew the lease", due: { start: "2199-01-01" } }, { id: "pg_none", title: "Someday", due: null }];
    world.env.PAGES_WORKER = {
      fetch: (input: string, init?: RequestInit) => (String(input).endsWith("/my-tasks") ? Promise.resolve(Response.json({ data: { tasks } })) : pages.fetch(input, init)),
    } as unknown as Fetcher;
    const text = async () => ((await world.call("POST", "/day", { body: body([]) })).body.data as DayResponse).brief!.sentences.flat();
    expect((await text()).map((p) => p.text).join(" ")).toContain("2 tasks open, none due today.");
    tasks = [{ id: "pg_late", title: "Send the price", due: { start: "2020-01-01" } }, ...tasks];
    const late = await text();
    expect(late.map((p) => p.text).join("")).toContain("1 to-do open, 1 late: Send the price first.");
    expect(late).toContainEqual({ text: "Send the price", pageId: "pg_late" });
  });

  it("takes the app's word that a calendar could not be read", async () => {
    const res = await world.call("POST", "/day", { body: { ...body([]), calendarUnread: true } });
    const text = (res.body.data as DayResponse).brief!.sentences.flat().map((p) => p.text).join(" ");
    expect(text).toContain("can't read all of your calendar");
    expect(text).not.toContain("No meetings");
    expect((await world.call("POST", "/day", { body: { ...body([]), calendarUnread: "yes" } })).status).toBe(422);
  });

  it("finds what the next meeting decided last time, and yesterday's meetings", async () => {
    const created = await world.call("POST", "/meetings", { body: { title: "Weekly product sync" } });
    const last = created.body.data.meeting as PublicMeeting;
    const yesterday = new Date(Date.now() - 24 * 3_600_000).toISOString();
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready', started_at = ? WHERE id = ?").run(yesterday, uuidOf(last.id));
    world.database.db
      .prepare("INSERT INTO kg_enhance_runs (id, meeting_id, org_id, state, created_by, created_at, updated_at) SELECT 'r1', id, org_id, 'succeeded', 'usr_x', ?, ? FROM kg_meetings WHERE id = ?")
      .run(yesterday, yesterday, uuidOf(last.id));
    world.pages.blocks.set(last.pageId, [
      { id: "h", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "Decisions", styles: {} }] },
      { id: "d", type: "bulletListItem", props: {}, content: [{ type: "text", text: "Offline ships first", styles: {} }] },
    ]);
    const res = await world.call("POST", "/day", { body: body() });
    const day = res.body.data as DayResponse;
    expect(day.next?.lastTime).toEqual({ pageId: last.pageId, title: "Weekly product sync", decisions: ["Offline ships first"] });
    expect(day.yesterday.map((m) => [m.title, m.hasNotes])).toEqual([["Weekly product sync", true]]);

    // KT-2: a meeting whose page the member cannot open is not in their day.
    world.pages.unreadable.add(last.pageId);
    const without = (await world.call("POST", "/day", { body: body() })).body.data as DayResponse;
    expect(without.yesterday).toEqual([]);
    expect(without.next?.lastTime ?? null).toBeNull();
  });

  it("uses the model's brief when it gives a plain one, and records its tokens", async () => {
    world.notes.behaviour = { kind: "markdown", markdown: "Your sync at 10:30 matters most.\nReply to Sam first." };
    const res = await world.call("POST", "/day", { body: body() });
    expect((res.body.data as DayResponse).brief?.source).toBe("llm");
    expect(world.database.count("metering_usage_records", "metric = 'meeting.llm_tokens'")).toBe(1);
  });

  it("leaves the brief out when the member turned it off", async () => {
    await world.call("PATCH", "/meeting-prefs", { body: { dayBrief: false } });
    const res = await world.call("POST", "/day", { body: body() });
    expect((res.body.data as DayResponse).brief).toBeNull();
    expect((res.body.data as DayResponse).next?.title).toBe("Weekly product sync");
  });

  const yesterdayMeeting = async (title: string, actor = undefined as typeof BUILDER | undefined) => {
    const created = await world.call("POST", "/meetings", { body: { title }, ...(actor ? { actor } : {}) });
    const m = created.body.data.meeting as PublicMeeting;
    const at = new Date(Date.now() - 24 * 3_600_000).toISOString();
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready', started_at = ? WHERE id = ?").run(at, uuidOf(m.id));
    return m;
  };

  it("tells the member about their own meetings yesterday, not the workspace's", async () => {
    await yesterdayMeeting("Mine");
    await yesterdayMeeting("A colleague's", BUILDER);
    const day = (await world.call("POST", "/day", { body: body() })).body.data as DayResponse;
    expect(day.yesterday.map((m) => m.title)).toEqual(["Mine"]);
  });

  it("records the model's tokens for every write, even when the day returns to inputs it had", async () => {
    world.notes.behaviour = { kind: "markdown", markdown: "A plain brief." };
    const created = await world.call("POST", "/todos", { body: { text: "Reply to Sam", dueDay: today } });
    await world.call("POST", "/day", { body: body() });
    const id = created.body.data.todo.id as string;
    await world.call("PATCH", `/todos/${id}`, { body: { done: true } });
    await world.call("POST", "/day", { body: body() });
    await world.call("PATCH", `/todos/${id}`, { body: { done: false } });
    await world.call("POST", "/day", { body: body() });
    expect(world.database.count("metering_usage_records", "metric = 'meeting.llm_tokens'")).toBe(3);
  });

  it("writes with the template once the member's model briefs for the day are used up", async () => {
    world.notes.behaviour = { kind: "markdown", markdown: "A plain brief." };
    const insert = world.database.db.prepare("INSERT INTO kg_day_changes (id, org_id, user_id, day, text, created_at) SELECT ?, org_id, ?, ?, 'x', ? FROM kg_meetings LIMIT 1");
    await yesterdayMeeting("Seed");
    const org = world.database.db.prepare("SELECT org_id FROM kg_meetings LIMIT 1").get() as { org_id: string };
    expect(org.org_id).toBeTruthy();
    for (let i = 0; i < MODEL_WRITES_PER_DAY; i += 1) insert.run(`c${i}`, "usr_00000000000000000000000000000001", today, new Date(Date.now() - (i + 1) * 60_000).toISOString());
    const day = (await world.call("POST", "/day", { body: body() })).body.data as DayResponse;
    expect(day.brief?.source).toBe("template");
  });

  it("writes the brief again when the stored one cannot be read", async () => {
    await world.call("POST", "/day", { body: body() });
    world.database.db.prepare("UPDATE kg_day_briefs SET brief = 'not json'").run();
    const res = await world.call("POST", "/day", { body: body() });
    expect(res.status).toBe(200);
    expect((res.body.data as DayResponse).brief?.sentences.length).toBeGreaterThan(0);
  });

  it("refuses bad input, other methods, outsiders and agents", async () => {
    expect((await world.call("POST", "/day", { body: { day: "16/12", tz: 0, events: [] } })).status).toBe(422);
    expect((await world.call("POST", "/day", { body: { day: "2026-13-01", tz: 0, events: [] } })).status).toBe(422);
    expect((await world.call("POST", "/day", { body: { day: today, tz: 9999, events: [] } })).status).toBe(422);
    expect((await world.call("POST", "/day", { body: { day: today, tz: 0, events: [{ key: "x" }] } })).status).toBe(422);
    expect((await world.call("GET", "/day")).status).toBe(405);
    expect((await world.call("POST", "/day", { body: body(), actor: OUTSIDER })).status).toBe(404);
    expect(
      (await world.call("POST", "/day", { body: body(), headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" } })).status,
    ).toBe(404);
  });
});
