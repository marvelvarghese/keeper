// keeper-knowledge KE-2: which meetings are read for people, when, and how
// often they are tried. pages-worker's half is tests/pages-worker/knowledge-fill.

import type { FillKnowledgeRequest } from "@saas/contracts/knowledge";
import { fillPeople } from "@meetings-worker/fill-people";
import { sweep } from "@meetings-worker/sweeper";
import { BUILDER, OUTSIDER, OWNER, createWorld, uuidOf, type Actor, type World } from "./harness.js";

let world: World;
let asked: Array<{ as: string | null; caller: string | null; body: FillKnowledgeRequest }>;
let answers: Array<number | "done" | "more" | "off">;
const warn = console.warn;
beforeEach(() => {
  world = createWorld();
  console.warn = () => undefined;
  asked = [];
  answers = [];
  const pages = world.env.PAGES_WORKER!;
  world.env.KNOWLEDGE_FILL = "on";
  world.env.PAGES_WORKER = {
    fetch: async (input: string, init?: RequestInit) => {
      if (!String(input).endsWith("/knowledge/fill")) return pages.fetch(input, init);
      const headers = new Headers(init?.headers);
      asked.push({ as: headers.get("x-actor-subject-id"), caller: headers.get("x-internal-caller"), body: JSON.parse(String(init?.body)) });
      const answer = answers.shift() ?? "done";
      return typeof answer === "number" ? Response.json({ error: { code: "x" } }, { status: answer }) : Response.json({ data: { status: answer } });
    },
  } as unknown as Fetcher;
});
afterEach(() => {
  world.close();
  console.warn = warn;
});

const NOW = new Date("2026-12-22T12:00:00.000Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
let n = 0;
async function meeting(opts: { state?: string; ended?: Date | null; event?: Record<string, unknown> | null; actor?: Actor } = {}): Promise<{ id: string; pageId: string }> {
  const event = opts.event === null ? {} : { calendarEvent: { provider: "google", eventId: `e${(n += 1)}`, title: "Call", startsAt: "2026-12-22T01:30:00Z", endsAt: "2026-12-22T02:00:00Z", attendees: [{ name: "Ada", email: "ada@acme.example" }], ...opts.event } };
  const res = await world.call("POST", "/meetings", { actor: opts.actor ?? BUILDER, body: { title: "Call", ...event } });
  expect(res.status).toBe(201);
  const { id, pageId } = res.body.data.meeting;
  const ended = opts.ended === undefined ? later(-5) : opts.ended;
  world.database.db.prepare(`UPDATE kg_meetings SET state = ?, ended_at = ? WHERE id = ?`).run(opts.state ?? "ready", ended?.toISOString() ?? null, uuidOf(id));
  return { id, pageId };
}
const people = async (method: string, actor: Actor = BUILDER) => (await world.call(method, "/meeting-people", { actor, ...(method === "POST" ? { body: {} } : {}) })).body.data;

describe("the sweeper reads a meeting for people", () => {
  test("once, as its member, with the day it was for them and their address", async () => {
    const { pageId } = await meeting({ event: { ownAddress: "bea@work.example", day: "2026-12-21" } });
    expect((await sweep(world.env, () => NOW)).people).toBe(1);
    expect((await sweep(world.env, () => later(2))).people).toBe(0);
    expect(asked).toEqual([
      { as: BUILDER.subjectId, caller: "meetings-worker", body: { meetingPageId: pageId, endedAt: later(-5).toISOString(), day: "2026-12-21", attendees: [{ name: "Ada", email: "ada@acme.example" }], ownAddress: "bea@work.example" } },
    ]);
  });

  test("not one still going, without an event, from days ago, or with a crowd", async () => {
    await meeting({ state: "recording", ended: null });
    await meeting({ state: "transcribing" });
    await meeting({ event: null });
    await meeting({ ended: later(-60 * 25) });
    await meeting({ event: { attendees: Array.from({ length: 26 }, (_, i) => ({ name: null, email: `p${i}@acme.example` })) } });
    await fillPeople(world.env, NOW);
    expect(asked).toEqual([]);
  });

  test("a failed transcription is still a meeting that happened", async () => {
    await meeting({ state: "failed" });
    expect(await fillPeople(world.env, NOW)).toBe(1);
  });

  test("goes on while there is more, and waits longer after each failure before giving up", async () => {
    await meeting();
    answers = ["more", "more", "done"];
    await fillPeople(world.env, NOW);
    expect(asked).toHaveLength(3);
    asked = [];
    await meeting();
    answers = Array(9).fill(503) as number[];
    let at = 0;
    for (const wait of [1, 1, 2, 3, 5, 9, 17, 33, 65, 200]) await fillPeople(world.env, later((at += wait)));
    expect(asked).toHaveLength(6);
    expect(world.database.count("kg_meeting_fills", "state = 'failed'")).toBe(1);
  });

  test("a 404 is tried again: it may be a check that could not be made, or a deploy half done", async () => {
    await meeting();
    answers = [404];
    expect(await fillPeople(world.env, NOW)).toBe(0);
    expect(await fillPeople(world.env, later(3))).toBe(1);
  });

  test("today's meetings go before a pile of past ones, and one given up on can be asked for again", async () => {
    for (let i = 0; i < 25; i += 1) await meeting({ ended: later(-60 * 24 * 30) });
    await people("POST");
    const { pageId } = await meeting({ actor: OWNER });
    await fillPeople(world.env, new Date(NOW.getTime() + 60_000));
    expect(asked[0]!.body.meetingPageId).toBe(pageId);
    world.database.db.exec(`UPDATE kg_meeting_fills SET state = 'failed' WHERE state = 'waiting'`);
    expect((await people("GET")).past).toBeGreaterThan(0);
  });

  test("off, as on prod today, nothing is read and nothing offered", async () => {
    world.env.KNOWLEDGE_FILL = "off";
    await meeting();
    expect((await sweep(world.env, () => NOW)).people).toBe(0);
    expect(asked).toEqual([]);
    expect(await people("GET")).toEqual({ enabled: false, past: 0, waiting: 0 });
    expect(await people("POST")).toEqual({ enabled: false, past: 0, waiting: 0 });
    expect(world.database.count("kg_meeting_fills")).toBe(0);
  });
});

describe("past meetings", () => {
  test("are counted, and read once the member says so, never before", async () => {
    await meeting({ ended: later(-60 * 24 * 30) });
    await meeting();
    await meeting({ actor: OWNER, ended: later(-60 * 24 * 30) });
    answers = ["off"];
    await fillPeople(world.env, NOW);
    expect(asked).toHaveLength(1);
    expect(await people("GET")).toEqual({ enabled: true, past: 2, waiting: 0 });
    expect(await people("POST")).toEqual({ enabled: true, past: 0, waiting: 2 });
    asked = [];
    await fillPeople(world.env, new Date());
    expect(asked.map((a) => [a.as, a.body.past])).toEqual([[BUILDER.subjectId, true], [BUILDER.subjectId, true]]);
    expect(await people("GET")).toEqual({ enabled: true, past: 0, waiting: 0 });
    // Saying it twice reads nothing twice.
    await people("POST");
    asked = [];
    await fillPeople(world.env, new Date());
    expect(asked).toEqual([]);
    // The other member's was never touched.
    expect(await people("GET", OWNER)).toEqual({ enabled: true, past: 1, waiting: 0 });
  });

  test("notes in the trash are not offered; an outsider and an agent find nothing", async () => {
    const { pageId } = await meeting({ ended: later(-60 * 24 * 30) });
    world.database.db.prepare(`UPDATE kp_pages SET trashed_at = 'x' WHERE id = ?`).run(uuidOf(pageId));
    expect((await people("GET")).past).toBe(0);
    expect((await world.call("GET", "/meeting-people", { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("GET", "/meeting-people", { headers: { "x-agent-connection-id": "agc_1" } })).status).toBe(404);
    expect((await world.call("DELETE", "/meeting-people")).status).toBe(405);
  });
});
