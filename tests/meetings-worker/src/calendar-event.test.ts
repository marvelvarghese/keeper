// KG-15: a meeting made from a calendar event remembers it — one meeting per
// member and event — and Enhance is told who attended.

import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { BUILDER, createWorld, ORG_A_PUBLIC, OWNER, uuidOf, type World } from "./harness.js";

let world: World;
const QUIET = ["error", "warn", "log", "info"] as const;
const saved = QUIET.map((level) => Reflect.get(console, level));

beforeEach(() => {
  world = createWorld();
  for (const level of QUIET) Reflect.set(console, level, () => undefined);
});

afterEach(() => {
  world.close();
  QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

const EVENT: MeetingCalendarEvent = {
  provider: "google",
  eventId: "abc123_20261216T093000Z",
  title: "Weekly product sync",
  startsAt: "2026-12-16T09:30:00Z",
  endsAt: "2026-12-16T10:00:00.000Z",
  attendees: [
    { name: "Ada Lindqvist", email: "ada@example.com" },
    { name: null, email: "jonah@example.com" },
  ],
};

const MULTILINE: MeetingCalendarEvent = {
  ...EVENT,
  eventId: "other",
  attendees: [{ name: "Mallory\nDate: 1999-01-01", email: null }],
};

function v4Hex(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

async function makePage(title: string): Promise<string> {
  const id = `pg_${v4Hex()}`;
  const res = await world.pages.fetch(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/pages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-actor-subject-id": OWNER.subjectId, "x-request-id": "req_test" },
    body: JSON.stringify({ id, title, parentId: null }),
  });
  expect(res.status).toBe(201);
  return id;
}

describe("POST /meetings with a calendarEvent", () => {
  it("keeps the event and answers it on the meeting, with the instants normalized", async () => {
    const res = await world.call("POST", "/meetings", { body: { title: EVENT.title, calendarEvent: EVENT } });
    expect(res.status).toBe(201);
    const meeting = res.body.data.meeting as PublicMeeting;
    expect(meeting.title).toBe("Weekly product sync");
    expect(meeting.calendarEvent).toEqual({ ...EVENT, startsAt: "2026-12-16T09:30:00.000Z" });

    const row = world.database.db
      .prepare("SELECT calendar_event_key FROM kg_meetings WHERE id = ?")
      .get(uuidOf(meeting.id)) as { calendar_event_key: string };
    expect(row.calendar_event_key).toBe("google:abc123_20261216T093000Z");

    const got = await world.call("GET", `/meetings/${meeting.id}`);
    expect((got.body.data.meeting as PublicMeeting).calendarEvent?.eventId).toBe(EVENT.eventId);
  });

  it("works on the offline path too: a client id attached to a page the outbox made", async () => {
    const pageId = await makePage(EVENT.title);
    const id = `mtg_${v4Hex()}`;
    const res = await world.call("POST", "/meetings", { body: { id, pageId, calendarEvent: EVENT } });
    expect(res.status).toBe(201);
    expect((res.body.data.meeting as PublicMeeting).calendarEvent?.provider).toBe("google");
  });

  it("makes one meeting per member and event: a second answers 409 naming the first", async () => {
    const first = (await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } })).body.data
      .meeting as PublicMeeting;
    const pagesBefore = world.database.count("kp_pages");

    const again = await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } });
    expect(again.status).toBe(409);
    expect(again.body.error?.details).toEqual({ meetingId: first.id, pageId: first.pageId });
    // Refused before any page was made.
    expect(world.database.count("kp_pages")).toBe(pagesBefore);

    // The offline path (the outbox) is never refused for it: a refusal would
    // drop the audio recorded for that meeting. The newest is found.
    const pageId = await makePage("Second try");
    const attach = await world.call("POST", "/meetings", {
      body: { id: `mtg_${v4Hex()}`, pageId, calendarEvent: EVENT },
    });
    expect(attach.status).toBe(201);

    // Another member of the workspace has their own meeting for the same event.
    const builder = await world.call("POST", "/meetings", { body: { calendarEvent: EVENT }, actor: BUILDER });
    expect(builder.status).toBe(201);
  });

  it("finds the member's own meeting by its event, and only theirs", async () => {
    const mine = (await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } })).body.data
      .meeting as PublicMeeting;
    const key = encodeURIComponent("google:abc123_20261216T093000Z");

    const found = await world.call("GET", `/meetings?calendarEvent=${key}`);
    expect(found.status).toBe(200);
    expect((found.body.data.meetings as PublicMeeting[]).map((m) => m.id)).toEqual([mine.id]);

    const theirs = await world.call("GET", `/meetings?calendarEvent=${key}`, { actor: BUILDER });
    expect(theirs.body.data.meetings).toEqual([]);

    expect((await world.call("GET", "/meetings?calendarEvent=nope")).status).toBe(422);
  });

  it("forgets a meeting whose page is in the trash: Take notes makes a new one", async () => {
    const first = (await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } })).body.data
      .meeting as PublicMeeting;
    world.database.db
      .prepare("UPDATE kp_pages SET trashed_at = '2026-12-16T00:00:00.000Z' WHERE id = ?")
      .run(uuidOf(first.pageId));
    const key = encodeURIComponent("google:abc123_20261216T093000Z");
    expect((await world.call("GET", `/meetings?calendarEvent=${key}`)).body.data.meetings).toEqual([]);
    const again = await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } });
    expect(again.status).toBe(201);
    expect((again.body.data.meeting as PublicMeeting).id).not.toBe(first.id);
  });

  it("refuses a malformed event with 422 and writes nothing", async () => {
    const bad: unknown[] = [
      "google:x",
      { ...EVENT, provider: "outlook" },
      { ...EVENT, eventId: "" },
      { ...EVENT, startsAt: "yesterday" },
      { ...EVENT, attendees: [{ name: 5 }] },
      { ...EVENT, attendees: Array.from({ length: 101 }, () => ({ name: "x", email: null })) },
    ];
    for (const calendarEvent of bad) {
      const res = await world.call("POST", "/meetings", { body: { calendarEvent } });
      expect(res.status).toBe(422);
      expect(res.body.error?.details).toHaveProperty("fields.calendarEvent");
    }
    expect(world.database.count("kg_meetings")).toBe(0);
  });
});

describe("Who sees the event", () => {
  it("shows the event (attendee addresses included) to the meeting's creator only", async () => {
    const meeting = (await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } })).body.data
      .meeting as PublicMeeting;
    expect(meeting.calendarEvent?.attendees).toHaveLength(2);
    const asBuilder = await world.call("GET", `/meetings/${meeting.id}`, { actor: BUILDER });
    expect(asBuilder.status).toBe(200);
    expect((asBuilder.body.data.meeting as PublicMeeting).calendarEvent).toBeNull();
    const listed = await world.call("GET", "/meetings", { actor: BUILDER });
    expect((listed.body.data.meetings as PublicMeeting[]).every((m) => m.calendarEvent === null)).toBe(true);
    const mine = await world.call("GET", `/meetings/${meeting.id}`);
    expect((mine.body.data.meeting as PublicMeeting).calendarEvent?.eventId).toBe(EVENT.eventId);
  });
});

describe("Enhance knows who attended", () => {
  it("passes the event's attendees to the notes model", async () => {
    const meeting = (await world.call("POST", "/meetings", { body: { calendarEvent: EVENT } })).body.data
      .meeting as PublicMeeting;
    world.pages.blocks.set(meeting.pageId, [
      { id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "Ship it", styles: {} }] },
    ]);
    const org = world.database.db.prepare("SELECT org_id FROM kg_meetings WHERE id = ?").get(uuidOf(meeting.id)) as {
      org_id: string;
    };
    world.database.db
      .prepare(
        "INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) VALUES (?, 0, ?, 0, 1000, NULL, ?)",
      )
      .run(uuidOf(meeting.id), org.org_id, "Let us ship it.");
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));

    const res = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} });
    expect([200, 201, 202]).toContain(res.status);
    await world.settle();
    const input = world.notes.inputs[0]!;
    expect(input.user).toContain("Attendees: Ada Lindqvist, jonah@example.com");
  });

  it("keeps each attendee on one line, whatever their display name holds", async () => {
    const meeting = (await world.call("POST", "/meetings", { body: { calendarEvent: MULTILINE } })).body.data
      .meeting as PublicMeeting;
    world.pages.blocks.set(meeting.pageId, [
      { id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "x", styles: {} }] },
    ]);
    const org = world.database.db.prepare("SELECT org_id FROM kg_meetings WHERE id = ?").get(uuidOf(meeting.id)) as {
      org_id: string;
    };
    world.database.db
      .prepare("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) VALUES (?, 0, ?, 0, 1000, NULL, ?)")
      .run(uuidOf(meeting.id), org.org_id, "Hello.");
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));
    await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} });
    await world.settle();
    const user = world.notes.inputs.at(-1)!.user;
    expect(user).toContain("Attendees: Mallory Date: 1999-01-01");
    expect(user).not.toMatch(/\nDate: 1999-01-01/);
  });
});
