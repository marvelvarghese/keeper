// KX-1: what a meeting tells webhooks and automations, on the real schema.

import type { PublicMeeting } from "@saas/contracts/meetings";
import { createSqlExecutor, executeBatch } from "@saas/db/d1";
import { createMeetingsRepository, meetingEventStatement } from "@saas/db/meetings";
import { isPageHidden } from "@saas/db/pages";
import { hashParticipantToken } from "@meetings-worker/handlers/participants";
import { route } from "@meetings-worker/router";
import { sweep } from "@meetings-worker/sweeper";
import { BUILDER, createWorld, ORG_A, ORG_A_PUBLIC, OWNER, uuidOf, VIEWER, type World } from "./harness.js";

let world: World;
const quiet = ["warn", "info"] as const;
const saved = quiet.map((level) => Reflect.get(console, level) as unknown);
beforeEach(() => {
  world = createWorld();
  for (const level of quiet) Reflect.set(console, level, () => undefined);
});
afterEach(() => {
  world.close();
  quiet.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

const executor = () => createSqlExecutor(world.database.binding);
const EVENT = { provider: "google", eventId: "weekly_1", title: "Weekly", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", attendees: [{ email: "guest@elsewhere.example", name: "Gina Guest", response: "accepted" }] };

interface Row {
  id: string;
  type: string;
  source: string;
  occurred_at: string;
  actor_type: string;
  actor_id: string;
  org_id: string;
  subject_kind: string;
  subject_id: string;
  subject_name: string;
  data: Record<string, unknown>;
}
function events(type?: string): Row[] {
  const rows = world.database.db.prepare("SELECT * FROM events_event_log WHERE type LIKE 'meeting.%' ORDER BY rowid").all() as Array<Omit<Row, "data"> & { payload: string }>;
  return rows.filter((r) => !type || r.type === type).map(({ payload, ...r }) => ({ ...r, data: JSON.parse(payload) as Record<string, unknown> }));
}
async function create(body: Record<string, unknown> = { title: "Weekly" }): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}
const upload = (m: PublicMeeting, seq: number, ms = 30_000) =>
  world.call("PUT", `/meetings/${m.id}/audio/${seq}`, { bytes: `the secret of chunk ${seq}`, headers: { "content-type": "audio/webm", "x-audio-duration-ms": String(ms) } });
const stop = (m: PublicMeeting) => world.call("POST", `/meetings/${m.id}/stop`);
const about = (m: PublicMeeting) => ({ orgId: ORG_A_PUBLIC, meetingId: m.id, pageId: m.pageId });
const restrict = (page: string) => world.database.db.prepare("INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-01-01')").run(uuidOf(page), ORG_A, OWNER.subjectId);

describe("meeting.created", () => {
  it("is sent with the meeting, once, and says nothing of who was invited", async () => {
    const id = `mtg_${"0".repeat(12)}4000${"8".repeat(16)}`;
    const page = (await create({ title: "Page of its own" })).pageId;
    world.database.db.exec("DELETE FROM kg_meetings; DELETE FROM events_event_log");
    const body = { id, pageId: page, calendarEvent: EVENT };
    expect((await world.call("POST", "/meetings", { body })).status).toBe(201);
    expect((await world.call("POST", "/meetings", { body })).status).toBe(200);
    const [event, ...more] = events();
    expect(more).toEqual([]);
    expect(event).toMatchObject({
      type: "meeting.created", source: "meetings-worker", actor_type: "user", actor_id: OWNER.subjectId, org_id: ORG_A,
      subject_kind: "page", subject_id: uuidOf(page), subject_name: "Page of its own",
      data: { orgId: ORG_A_PUBLIC, meetingId: id, pageId: page, title: "Page of its own" },
    });
    expect(event!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Date.now() - Date.parse(event!.occurred_at)).toBeLessThan(5_000);
    expect(JSON.stringify(event)).not.toMatch(/guest@|Gina/);
  });

  it("is sent for a transcript brought in, without its text, and not when making the meeting failed", async () => {
    const res = await world.call("POST", "/meeting-imports", { body: { title: "Old call", text: "Ana: a private word\nBen: another" } });
    expect(res.status).toBe(201);
    expect(events().map((e) => [e.type, e.data.title])).toEqual([["meeting.created", "Old call"]]);
    expect(JSON.stringify(events())).not.toMatch(/private word|Ana/);

    world.database.intercept = (query) => {
      if (query.includes("INSERT INTO events_event_log")) throw new Error("D1 is away");
    };
    expect((await world.call("POST", "/meetings", { body: { title: "Lost" } })).status).toBe(503);
    world.database.intercept = null;
    // Neither without the other.
    expect(world.database.count("kg_meetings")).toBe(1);
    expect(events()).toHaveLength(1);
  });
});

it("a create sent twice says nothing more once its page is in the trash", async () => {
  const m = await create();
  world.database.db.prepare("UPDATE kp_pages SET trashed_at = '2026-01-01', trashed_root = id WHERE id = ?").run(uuidOf(m.pageId));
  const again = await createMeetingsRepository(executor()).createMeeting({
    id: uuidOf(m.id), orgId: ORG_A, pageId: uuidOf(m.pageId), actor: OWNER.subjectId, createdAt: new Date(), by: { actorType: "user", actorId: OWNER.subjectId, requestId: "req_test" },
  });
  expect(again).toEqual({ ok: false, error: { kind: "conflict", entity: "page" } });
  expect(events()).toHaveLength(1);
});

it("no event looks through the workspace's pages or meetings", async () => {
  const plans: string[] = [];
  const m = await create({ calendarEvent: EVENT });
  await upload(m, 0);
  const token = (await world.call("POST", `/meetings/${m.id}/participant-link`)).body.data.token as string;
  world.database.intercept = (query) => {
    if (!/INSERT INTO events_event_log|UPDATE kg_meetings SET state = 'transcribing'/.test(query)) return;
    const plan = world.database.db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...Array.from({ length: Math.max(...[...query.matchAll(/\?(\d+)/g)].map((n) => Number(n[1])), (query.match(/\?(?!\d)/g) ?? []).length) }, () => "x")) as Array<{ detail: string }>;
    plans.push(...plan.map((row) => row.detail));
  };
  world.pages.blocks.set(m.pageId, [{ id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "note", styles: {} }] }]);
  await route(new Request(`https://meetings.internal/v1/public/recordings/${token}/stop`, { method: "POST", headers: { "x-internal-caller": "api-edge" } }), world.env, { waitUntil: () => undefined });
  world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(m.id));
  expect((await world.call("POST", `/meetings/${m.id}/enhance`, { body: {} })).status).toBe(200);
  await create({ title: "Another" });
  world.database.intercept = null;
  expect(events().map((e) => e.type)).toEqual(["meeting.created", "meeting.recording_stopped", "meeting.notes_ready", "meeting.created"]);
  // Each table row by its own key: never by the workspace alone, nor all of them.
  expect(plans.length).toBeGreaterThan(10);
  expect(plans.filter((p) => /^SCAN (m|p|o|kp_pages|kg_meetings)\b/.test(p) || /^SEARCH (m|p|o|kp_pages|kg_meetings) .*\((org_id=\?)\)$/.test(p))).toEqual([]);
});

describe("meeting.recording_stopped", () => {
  it("is sent once, with how long the recording is", async () => {
    const m = await create();
    await upload(m, 0);
    await upload(m, 1, 12_500);
    expect((await stop(m)).status).toBe(202);
    await stop(m);
    await world.settle();
    expect(events("meeting.recording_stopped").map((e) => e.data)).toEqual([{ ...about(m), title: "Weekly", durationMs: 42_500 }]);
    expect(JSON.stringify(events())).not.toContain("secret");
  });

  it("is not sent for a meeting nobody recorded", async () => {
    const m = await create();
    expect((await stop(m)).status).toBe(202);
    expect(events("meeting.recording_stopped")).toEqual([]);
  });

  it("is sent for each meeting that someone there stopped, and names no one", async () => {
    const first = await create({ calendarEvent: EVENT });
    world.database.db.prepare("UPDATE kp_pages SET trashed_at = '2026-01-01', trashed_root = id WHERE id = ?").run(uuidOf(first.pageId));
    const second = await create({ calendarEvent: EVENT });
    const other = await create({ title: "Another" });
    for (const m of [first, second, other]) await upload(m, 0);
    const token = (await world.call("POST", `/meetings/${first.id}/participant-link`)).body.data.token as string;
    const press = () =>
      route(new Request(`https://meetings.internal/v1/public/recordings/${token}/stop`, { method: "POST", headers: { "x-internal-caller": "api-edge" } }), world.env, { waitUntil: () => undefined });
    expect((await press()).status).toBe(200);
    await press();
    const sent = events("meeting.recording_stopped");
    expect(sent.map((e) => e.data.meetingId).sort()).toEqual([first.id, second.id].sort());
    expect(new Set(sent.map((e) => e.id)).size).toBe(2);
    expect(sent[0]).toMatchObject({ actor_type: "system", actor_id: "meetings-worker" });
    expect(JSON.stringify(sent)).not.toContain(await hashParticipantToken(token));
  });
});

describe("meeting.notes_ready", () => {
  async function ready(): Promise<PublicMeeting> {
    const m = await create();
    world.pages.blocks.set(m.pageId, [{ id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "a private note", styles: {} }] }]);
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(m.id));
    return m;
  }
  const enhance = (m: PublicMeeting, body: unknown = {}) => world.call("POST", `/meetings/${m.id}/enhance`, { body });

  it("is sent once for each run that wrote notes, with the run and none of the words", async () => {
    const m = await ready();
    const one = await enhance(m);
    const two = await enhance(m, { confirm: true });
    expect([one.status, two.status]).toEqual([200, 200]);
    const sent = events("meeting.notes_ready");
    expect(sent.map((e) => e.data)).toEqual([one, two].map((r) => ({ ...about(m), title: "Weekly", runId: r.body.data.run.id as string })));
    expect(JSON.stringify(sent)).not.toContain("private note");
  });

  it("is not sent by a run that failed, nor when the workspace has AI notes off", async () => {
    const m = await ready();
    world.pages.failAppend = true;
    expect((await enhance(m)).status).toBe(502);
    world.pages.failAppend = false;
    world.database.db.prepare("INSERT INTO kg_workspace_prefs (org_id, ai_notes, updated_at) VALUES (?, 0, '2026-01-01')").run(ORG_A);
    expect((await enhance(m)).status).toBe(403);
    expect(events("meeting.notes_ready")).toEqual([]);
  });

  it("is not sent again by a run finished twice", async () => {
    const m = await ready();
    const run = uuidOf((await enhance(m)).body.data.run.id as string);
    const again = await createMeetingsRepository(executor()).succeedEnhanceRun({
      orgId: ORG_A, meetingId: uuidOf(m.id), runId: run, model: "m", inputTokens: 0, outputTokens: 0, pageVersion: null, blockIds: [], blockHashes: [], now: new Date(),
      usage: { id: crypto.randomUUID(), resourceId: m.id, metric: "x", quantity: 1, idempotencyKey: "again", metadata: {} },
      by: { actorType: "user", actorId: OWNER.subjectId, requestId: "req_test" },
    });
    expect(again).toEqual({ ok: true, value: { finished: false, posts: false } });
    expect(events("meeting.notes_ready")).toHaveLength(1);
  });

  it("says which agent did it, when a member's agent did", async () => {
    const m = await ready();
    const id = crypto.randomUUID();
    world.database.db
      .prepare("INSERT INTO kp_agent_connections (id, org_id, user_id, name, access, via, created_at) VALUES (?, ?, ?, 'Claude', 'write', 'token', '2026-01-01')")
      .run(id, ORG_A, OWNER.subjectId);
    const agent = `agc_${id.replace(/-/g, "")}`;
    const res = await world.call("POST", `/meetings/${m.id}/enhance`, { body: {}, headers: { "x-agent-connection-id": agent, "x-internal-caller": "mcp-worker" } });
    expect(res.status).toBe(200);
    expect(events("meeting.notes_ready")).toMatchObject([{ actor_type: "agent", actor_id: agent }]);
  });
});

describe("a page the workspace may not know by name", () => {
  it("has no title under a restriction, wherever above it that is", async () => {
    const top = await create({ title: "Board" });
    const middle = await create({ title: "Minutes", parentId: top.pageId });
    const m = await create({ title: "Layoffs", parentId: middle.pageId });
    restrict(top.pageId);
    await upload(m, 0);
    await stop(m);
    const [event] = events("meeting.recording_stopped");
    expect(event).toMatchObject({ subject_name: "A restricted page", data: { ...about(m), title: null } });
    expect(JSON.stringify(event)).not.toContain("Layoffs");
    expect(await isPageHidden(executor(), ORG_A, uuidOf(m.pageId))).toBe(true);
  });

  it("has none in a teamspace that is not open, and has one in an open one", async () => {
    const space = crypto.randomUUID();
    world.database.db
      .prepare("INSERT INTO kp_teamspaces (project_id, org_id, name, access, position, created_by, created_at, updated_at) VALUES (?, ?, 'S', 'open', 'V', ?, '2026-01-01', '2026-01-01')")
      .run(space, ORG_A, OWNER.subjectId);
    const say = async (title: string, access: string) => {
      const m = await create({ title });
      world.database.db.prepare("UPDATE kp_pages SET teamspace_id = ? WHERE id = ?").run(space, uuidOf(m.pageId));
      world.database.db.prepare("UPDATE kp_teamspaces SET access = ?").run(access);
      await upload(m, 0);
      await stop(m);
      const event = events("meeting.recording_stopped").at(-1)!;
      return [event.subject_name, event.data.title];
    };
    expect(await say("Open plan", "open")).toEqual(["Open plan", "Open plan"]);
    expect(await say("Closed plan", "closed")).toEqual(["In a teamspace", null]);
    expect(await say("Private plan", "private")).toEqual(["In a teamspace", null]);
  });
});

describe("meeting.shared", () => {
  // Sharing with attendees is KX-4's; the event it appends is ready for it.
  it("says how many, not who", async () => {
    const m = await create();
    await executeBatch(executor(), [
      meetingEventStatement({
        type: "meeting.shared", by: { actorType: "user", actorId: BUILDER.subjectId, requestId: "req_test" },
        where: "m.org_id = $6 AND m.id = $7", params: [ORG_A, uuidOf(m.id), 3], data: { count: "$8" },
      }),
    ]);
    expect(events("meeting.shared").map((e) => e.data)).toEqual([{ ...about(m), title: "Weekly", count: 3 }]);
  });
});

it("someone who may only look makes no event", async () => {
  expect((await world.call("POST", "/meetings", { actor: VIEWER, body: { title: "No" } })).status).toBe(404);
  expect(events()).toEqual([]);
});

describe("notes for Slack (KX-6)", () => {
  const rule = (scope: string, scopeId: string, owner: string, channel = "slk_1") =>
    world.database.db.prepare("INSERT INTO kx_note_rules (id, org_id, scope, scope_id, owner, destination_id, author, channel_seen, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'x', '2026', '2026')").run(crypto.randomUUID(), ORG_A, scope, scopeId, owner, channel, OWNER.subjectId);
  const queued = () => world.database.db.prepare("SELECT meeting_id, destination_id, status FROM kx_note_posts").all();
  const wakes = () => world.pages.calls.filter((c) => c.path.endsWith("/note-posts/wake"));
  async function enhanced(body: Record<string, unknown>) {
    const m = await create(body);
    world.pages.blocks.set(m.pageId, [{ id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "a note", styles: {} }] }]);
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(m.id));
    for (const confirm of [false, true]) expect((await world.call("POST", `/meetings/${m.id}/enhance`, { body: { confirm } })).status).toBe(200);
    return m;
  }

  it("are queued once when the notes of a chosen series are ready, and pages-worker is told", async () => {
    rule("series", "google:weekly", OWNER.subjectId);
    const m = await enhanced({ title: "Weekly", calendarEvent: { ...EVENT, seriesId: "weekly" } });
    expect(queued()).toEqual([{ meeting_id: uuidOf(m.id), destination_id: "slk_1", status: "queued" }]);
    expect(wakes()).toMatchObject([{ method: "POST", headers: { "x-internal-caller": "meetings-worker" } }]);
  });

  it("are not for anyone else's series, or a meeting that is in none; and nobody is woken", async () => {
    rule("series", "google:weekly", VIEWER.subjectId);
    rule("teamspace", crypto.randomUUID(), "");
    await enhanced({ title: "Weekly", calendarEvent: { ...EVENT, seriesId: "weekly" } });
    await enhanced({ title: "Once" });
    expect(queued()).toEqual([]);
    expect(wakes()).toEqual([]);
  });

  it("are asked for again by the sweeper when the word was lost", async () => {
    rule("series", "google:weekly", OWNER.subjectId);
    await enhanced({ title: "Weekly", calendarEvent: { ...EVENT, seriesId: "weekly" } });
    await sweep(world.env, () => new Date(Date.now() + 60_000));
    expect(wakes()).toHaveLength(1);
    await sweep(world.env, () => new Date(Date.now() + 6 * 60_000));
    expect(wakes()).toHaveLength(2);
  });
});
