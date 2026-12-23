// KW-2: the people in a meeting see, signed out, who records it, and stop it for good.

import type { PublicMeeting } from "@saas/contracts/meetings";
import { PARTICIPANT_TOKEN_PATTERN } from "@saas/contracts/meetings";
import { isAgentRoute } from "@meetings-worker/agent";
import { hashParticipantToken, newParticipantToken } from "@meetings-worker/handlers/participants";
import { route } from "@meetings-worker/router";
import { sweep } from "@meetings-worker/sweeper";
import { BUILDER, createWorld, ORG_B_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type Envelope, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createMeeting(body: Record<string, unknown> = { title: "Secret plan" }, actor: Actor = OWNER): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body, actor });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}
const upload = (meeting: PublicMeeting, seq: number, actor: Actor = OWNER) =>
  world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, {
    bytes: `chunk ${seq}`,
    headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" },
    actor,
  });
const device = (meeting: PublicMeeting, seq: number) =>
  world.call("PUT", `/meetings/${meeting.id}/transcript/device/${seq}`, { body: { durationMs: 30000, segments: [{ startMs: 0, endMs: 500, text: "hi" }] } });
const get = async (meeting: PublicMeeting, actor: Actor = OWNER) => (await world.call("GET", `/meetings/${meeting.id}`, { actor })).body.data.meeting as PublicMeeting;
async function link(meeting: PublicMeeting, actor: Actor = OWNER): Promise<string> {
  const res = await world.call("POST", `/meetings/${meeting.id}/participant-link`, { actor });
  expect(res.status).toBe(201);
  return res.body.data.token as string;
}

const background: Promise<unknown>[] = [];
/** As api-edge's public route calls it: no actor. */
async function open(token: string, stop = false, headers: Record<string, string> = { "x-internal-caller": "api-edge" }): Promise<{ status: number; body: Envelope; text: string }> {
  const response = await route(
    new Request(`https://meetings.internal/v1/public/recordings/${token}${stop ? "/stop" : ""}`, { method: stop ? "POST" : "GET", headers: { "x-request-id": "req_public", ...headers } }),
    world.env,
    { waitUntil: (promise) => void background.push(promise) },
  );
  const text = await response.text();
  while (background.length > 0) await background.shift();
  return { status: response.status, body: JSON.parse(text) as Envelope, text };
}
const rows = (meeting: PublicMeeting) => world.database.count("kg_transcript_segments", `meeting_id = '${uuidOf(meeting.id)}'`);

describe("a link", () => {
  it("is 22 base62 characters, new each time, and kept as a hash", async () => {
    const tokens = new Set(Array.from({ length: 200 }, newParticipantToken));
    expect(tokens.size).toBe(200);
    for (const token of tokens) expect(token).toMatch(PARTICIPANT_TOKEN_PATTERN);
    const token = await link(await createMeeting());
    const row = world.database.db.prepare("SELECT * FROM kw_session_links").get() as Record<string, unknown>;
    expect(row.token_hash).toBe(await hashParticipantToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("is for whoever may record, while it can be recorded", async () => {
    const meeting = await createMeeting();
    const ask = async (actor: Actor, org?: string) => (await world.call("POST", `/meetings/${meeting.id}/participant-link`, { actor, ...(org ? { org } : {}) })).status;
    expect(await ask(VIEWER)).toBe(404);
    expect(await ask(OUTSIDER)).toBe(404);
    expect(await ask(OUTSIDER, ORG_B_PUBLIC)).toBe(404);
    world.pages.viewOnly.add(meeting.pageId);
    expect(await ask(BUILDER)).toBe(404);
    world.pages.viewOnly.clear();
    expect(await ask(BUILDER)).toBe(201);
    expect(isAgentRoute("POST", [meeting.id, "participant-link"])).toBe(false);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const after = await world.call("POST", `/meetings/${meeting.id}/participant-link`);
    expect([after.status, after.body.error?.code]).toEqual([409, "conflict"]);
    expect(world.database.count("kw_session_links")).toBe(1);
  });

  it("a meeting has 50 at most", async () => {
    const meeting = await createMeeting();
    for (let i = 0; i < 50; i += 1) await link(meeting);
    expect((await world.call("POST", `/meetings/${meeting.id}/participant-link`)).status).toBe(409);
    expect(world.database.count("kw_session_links")).toBe(50);
  });
});

describe("the page", () => {
  it("says who records and since when, and nothing of the meeting", async () => {
    const meeting = await createMeeting({
      calendarEvent: { provider: "google", eventId: "e1", title: "Secret plan", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", attendees: [{ name: "Jo", email: "jo@acme.example" }] },
    });
    await upload(meeting, 0);
    const token = await link(meeting);
    const seen = await open(token);
    expect(seen.status).toBe(200);
    expect(seen.body.data).toEqual({ state: "recording", recorderId: OWNER.subjectId, since: (await get(meeting)).startedAt });
    for (const secret of ["Secret", "acme", meeting.id, meeting.pageId, uuidOf(meeting.id), "org_"]) expect(seen.text).not.toContain(secret);
  });

  it("dies with the recording; unknown, finished and malformed answer alike", async () => {
    const meeting = await createMeeting();
    const token = await link(meeting);
    expect((await open(token)).status).toBe(200);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const over = await open(token);
    const unknown = await open(newParticipantToken());
    expect(over.status).toBe(404);
    expect(over.text).toBe(unknown.text);
    // Stop with a dead link stops nothing.
    expect((await open(token, true)).status).toBe(404);
    expect((await get(meeting)).stoppedByParticipant).toBe(false);
    expect((await open("short")).status).toBe(404);
    expect((await open(`${token}x`)).status).toBe(404);
  });

  it("is api-edge's to ask for, and takes no other method", async () => {
    const token = await link(await createMeeting());
    expect((await open(token, false, {})).status).toBe(404);
    expect((await open(token, true, { "x-internal-caller": "mcp-worker" })).status).toBe(404);
    const get = await route(new Request(`https://meetings.internal/v1/public/recordings/${token}/stop`, { headers: { "x-internal-caller": "api-edge" } }), world.env);
    expect(get.status).toBe(405);
    expect((await open(token)).body.data.state).toBe("recording");
  });
});

describe("Stop, by someone in the meeting", () => {
  it("ends it for good: what had arrived is transcribed, nothing later is taken", async () => {
    const meeting = await createMeeting();
    await upload(meeting, 0);
    const token = await link(meeting);
    const other = await link(meeting);
    const stopped = await open(token, true);
    expect([stopped.status, stopped.body.data]).toEqual([200, { state: "stopped" }]);
    await world.settle();
    const kept = rows(meeting);
    expect(kept).toBeGreaterThan(0);

    for (const late of [await upload(meeting, 1), await device(meeting, 2)]) {
      expect([late.status, late.body.error?.code]).toEqual([409, "recording_stopped"]);
    }
    const again = await world.call("POST", `/meetings/${meeting.id}/participant-link`);
    expect([again.status, again.body.error?.code]).toEqual([409, "recording_stopped"]);
    await sweep(world.env);
    expect(rows(meeting)).toBe(kept);
    expect(world.audio.objects.size).toBe(0);

    // Told, not by whom.
    const now = await get(meeting);
    expect([now.state, now.stoppedByParticipant]).toEqual(["ready", true]);
    // Every link of the meeting says so, and Stop again says the same.
    for (const t of [token, other]) {
      expect((await open(t)).body.data).toEqual({ state: "stopped" });
      expect((await open(t, true)).body.data).toEqual({ state: "stopped" });
    }
    // The recorder's own Stop, sent as the app winds down, is no error.
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).status).toBe(202);
  });

  it("before anything has arrived: the first chunk is refused", async () => {
    const meeting = await createMeeting();
    const token = await link(meeting);
    expect((await open(token, true)).status).toBe(200);
    expect((await upload(meeting, 0)).body.error?.code).toBe("recording_stopped");
    expect(world.audio.objects.size).toBe(0);
  });

  it("stops being said after a day", async () => {
    const meeting = await createMeeting();
    const token = await link(meeting);
    await open(token, true);
    world.database.db.prepare("UPDATE kw_session_links SET stopped_at = ?").run(new Date(Date.now() - 25 * 3_600_000).toISOString());
    expect((await open(token)).status).toBe(404);
    expect((await get(meeting)).stoppedByParticipant).toBe(true);
  });

  it("holds for a second meeting its maker has for the same event, not for others", async () => {
    const calendarEvent = { provider: "google", eventId: "weekly_1", title: "Weekly", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", attendees: [] };
    const first = await createMeeting({ calendarEvent });
    const token = await link(first);
    await upload(first, 0);
    await open(token, true);
    // Through the outbox a second one can be made for the event.
    const page = (await createMeeting({ title: "Notes" })).pageId;
    world.database.db.prepare("DELETE FROM kg_meetings WHERE page_id = ?").run(uuidOf(page));
    const second = await world.call("POST", "/meetings", { body: { id: "mtg_0123456789ab4def8123456789abcdef", pageId: page, calendarEvent } });
    expect(second.status).toBe(201);
    expect((await upload(second.body.data.meeting as PublicMeeting, 0)).body.error?.code).toBe("recording_stopped");

    const next = await createMeeting({ calendarEvent: { ...calendarEvent, eventId: "weekly_2" } });
    expect((await upload(next, 0)).status).toBe(201);
    const colleague = await createMeeting({ calendarEvent }, BUILDER);
    expect((await upload(colleague, 0, BUILDER)).status).toBe(201);
    expect((await upload(await createMeeting(), 0)).status).toBe(201);
  });
});
