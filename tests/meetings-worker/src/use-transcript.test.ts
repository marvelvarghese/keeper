// KV-4: naming a transcript's speakers, and deleting it.

import type { PublicMeeting, TranscriptSegment, TranscriptSpeaker } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { createLiveTranscriptRepository, createMeetingSearch, createMeetingsRepository } from "@saas/db/meetings";
import { readTranscript } from "@meetings-worker/handlers/enhance";
import { sweep } from "@meetings-worker/sweeper";
import { createWorld, ORG_A, ORG_B_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const AGENT = { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" };

/** A finished meeting whose transcript is `me: hello`, `them: yes zebra`. */
async function finished(title = "Call"): Promise<PublicMeeting> {
  const meeting = (await world.call("POST", "/meetings", { body: { title } })).body.data.meeting as PublicMeeting;
  const put = await world.call("PUT", `/meetings/${meeting.id}/audio/0?activity=m0-1000,c1000-2000`, {
    bytes: "hello|yes zebra",
    headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" },
  });
  expect(put.status).toBe(201);
  await world.settle();
  expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).body.data.meeting.state).toBe("ready");
  return meeting;
}
const read = async (meeting: PublicMeeting) =>
  (await world.call("GET", `/meetings/${meeting.id}/transcript`)).body.data as { segments: TranscriptSegment[]; speakers: TranscriptSpeaker[] };
const name = (meeting: PublicMeeting, key: string, value: unknown, actor: Actor = OWNER) =>
  world.call("PUT", `/meetings/${meeting.id}/speakers/${key}`, { body: { name: value }, actor });
const remove = (meeting: PublicMeeting, actor: Actor = OWNER) => world.call("DELETE", `/meetings/${meeting.id}/transcript`, { actor });
/** Index what is due, as a sweep a few minutes from now does. */
const index = () => sweep(world.env, () => new Date(Date.now() + 5 * 60_000));
const rows = (table: string, meeting: PublicMeeting) => world.database.count(table, `meeting_id = '${uuidOf(meeting.id)}'`);

describe("PUT /meetings/{id}/speakers/{key}", () => {
  it("names a speaker once, for every line and for the models", async () => {
    const meeting = await finished();
    const res = await name(meeting, "them", "  Priya\nShah ");
    expect(res.status).toBe(200);
    expect(res.body.data.speakers).toEqual([{ key: "them", name: "Priya Shah" }]);
    const { segments, speakers } = await read(meeting);
    expect(segments.map((s) => s.speaker)).toEqual(["me", "them"]);
    expect(speakers).toEqual([{ key: "them", name: "Priya Shah" }]);
    const repo = createMeetingsRepository(createSqlExecutor(world.database.binding));
    expect((await readTranscript(repo, ORG_A, uuidOf(meeting.id)))!.map((l) => l.speaker)).toEqual(["Me", "Priya Shah"]);

    expect((await name(meeting, "them", null)).body.data.speakers).toEqual([]);
  });

  it("a member's name is not replaced by the meeting app's or the calendar's", async () => {
    const meeting = await finished();
    const repo = createMeetingsRepository(createSqlExecutor(world.database.binding));
    const id = uuidOf(meeting.id);
    await repo.nameSpeaker(ORG_A, id, "them", "From the calendar", "calendar", new Date());
    await repo.nameSpeaker(ORG_A, id, "them", "From the app", "app", new Date());
    expect((await read(meeting)).speakers[0]!.name).toBe("From the app");
    await name(meeting, "them", "Priya");
    await repo.nameSpeaker(ORG_A, id, "them", "From the app", "app", new Date());
    expect((await read(meeting)).speakers[0]!.name).toBe("Priya");
  });

  it("refuses what is not a speaker or a name", async () => {
    const meeting = await finished();
    for (const key of ["you", "s0", "s1000", "ME"]) expect((await name(meeting, key, "Priya")).status).toBe(422);
    for (const value of ["", "  \n ", "x".repeat(81), 5, undefined]) expect((await name(meeting, "them", value)).status).toBe(422);
    expect((await name(meeting, "s12", "Ana")).status).toBe(200);
  });

  it("needs edit on the page: 404 to who can only read it, to others and to agents", async () => {
    const meeting = await finished();
    world.pages.viewOnly.add(meeting.pageId);
    expect((await name(meeting, "them", "Priya")).status).toBe(404);
    world.pages.viewOnly.clear();
    expect((await name(meeting, "them", "Priya", VIEWER)).status).toBe(404);
    expect((await name(meeting, "them", "Priya", OUTSIDER)).status).toBe(404);
    const across = await world.call("PUT", `/meetings/${meeting.id}/speakers/them`, { body: { name: "x" }, actor: OUTSIDER, org: ORG_B_PUBLIC });
    expect(across.status).toBe(404);
    expect((await world.call("PUT", `/meetings/${meeting.id}/speakers/them`, { body: { name: "x" }, headers: AGENT })).status).toBe(404);
    expect((await read(meeting)).speakers).toEqual([]);
  });
});

describe("DELETE /meetings/{id}/transcript", () => {
  it("takes the text, the names and the search index, and leaves the page and another meeting", async () => {
    const meeting = await finished();
    const other = await finished("Other");
    await name(meeting, "them", "Priya");
    await name(other, "them", "Ana");
    await index();
    const search = createMeetingSearch(createSqlExecutor(world.database.binding));
    const found = async () => {
      const hits = await search.byTranscript(ORG_A, ["zebra"], 10);
      return hits.ok ? hits.value.map((h) => h.meetingId) : null;
    };
    expect(await found()).toHaveLength(2);

    const res = await remove(meeting);
    expect(res.status).toBe(200);
    expect(res.body.data.meeting.transcriptDeletedAt).not.toBeNull();
    expect(res.body.data.meeting.state).toBe("ready");
    expect(await read(meeting)).toMatchObject({ segments: [], speakers: [] });
    expect(rows("kg_transcript_segments", meeting) + rows("kg_meeting_speakers", meeting) + rows("kg_search_docs", meeting)).toBe(0);
    expect(world.database.count("kg_search_fts")).toBe(1);
    expect(await found()).toEqual([uuidOf(other.id)]);
    expect((await read(other)).segments).toHaveLength(2);
    expect((await read(other)).speakers).toHaveLength(1);
    expect(world.database.count("kp_pages", `id = '${uuidOf(meeting.pageId)}' AND trashed_at IS NULL`)).toBe(1);

    // The sweeper does not index it again.
    await index();
    expect(rows("kg_search_docs", meeting)).toBe(0);
  });

  it("is all or nothing", async () => {
    const meeting = await finished();
    await index();
    world.database.intercept = (query) => {
      if (query.includes("DELETE FROM kg_transcript_segments")) throw new Error("d1 down");
    };
    expect((await remove(meeting)).status).toBe(503);
    world.database.intercept = null;
    expect(rows("kg_transcript_segments", meeting)).toBe(2);
    expect(rows("kg_search_docs", meeting)).toBe(1);
    expect((await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting.transcriptDeletedAt).toBeNull();
  });

  it("waits for the transcript to be finished", async () => {
    const meeting = (await world.call("POST", "/meetings", { body: { title: "Live" } })).body.data.meeting as PublicMeeting;
    for (const state of ["idle", "recording", "transcribing"]) {
      world.database.db.prepare("UPDATE kg_meetings SET state = ? WHERE id = ?").run(state, uuidOf(meeting.id));
      expect((await remove(meeting)).status).toBe(409);
    }
    expect(world.database.count("kg_meetings", "transcript_deleted_at IS NOT NULL")).toBe(0);
  });

  it("twice is once; a name given after it is not kept", async () => {
    const meeting = await finished();
    const first = (await remove(meeting)).body.data.meeting.transcriptDeletedAt as string;
    expect((await remove(meeting)).body.data.meeting.transcriptDeletedAt).toBe(first);
    expect((await name(meeting, "them", "Priya")).body.data.speakers).toEqual([]);
  });

  it("needs edit on the page: 404 to who can only read it, to others and to agents", async () => {
    const meeting = await finished();
    world.pages.viewOnly.add(meeting.pageId);
    expect((await remove(meeting)).status).toBe(404);
    world.pages.viewOnly.clear();
    expect((await remove(meeting, VIEWER)).status).toBe(404);
    expect((await remove(meeting, OUTSIDER)).status).toBe(404);
    expect((await world.call("DELETE", `/meetings/${meeting.id}/transcript`, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(404);
    expect((await world.call("DELETE", `/meetings/${meeting.id}/transcript`, { headers: AGENT })).status).toBe(404);
    expect((await read(meeting)).segments).toHaveLength(2);
  });
});

describe("after the delete", () => {
  const executor = () => createSqlExecutor(world.database.binding);

  it("text the live session was still writing is not kept", async () => {
    const meeting = await finished();
    await remove(meeting);
    const late = [{ seq: 900_000, startMs: 5000, endMs: 9000, speaker: "them", text: "late secret" }];
    expect(await createLiveTranscriptRepository(executor()).storeLiveSegments(ORG_A, uuidOf(meeting.id), late, new Date())).toEqual({ ok: true, value: 0 });
    expect(rows("kg_transcript_segments", meeting)).toBe(0);
  });

  it("a chunk of a failed meeting is finished without its text", async () => {
    const meeting = (await world.call("POST", "/meetings", { body: { title: "Call" } })).body.data.meeting as PublicMeeting;
    const id = uuidOf(meeting.id);
    const repo = createMeetingsRepository(executor());
    await repo.putAudioChunk({ orgId: ORG_A, meetingId: id, seq: 0, r2Key: "k", bytes: 1, durationMs: 1000, receivedAt: new Date() });
    await repo.stopMeeting(ORG_A, id, new Date(0), { actorType: "user", actorId: OWNER.subjectId, requestId: "req_test" });
    await repo.failStuckMeetings(new Date(), new Date(), 5);
    expect(await repo.deleteTranscript(ORG_A, id, new Date())).toEqual({ ok: true, value: "deleted" });
    const stored = await repo.storeChunkTranscript({
      orgId: ORG_A,
      meetingId: id,
      chunkSeq: 0,
      segments: [{ seq: 0, startMs: 0, endMs: 1, speaker: null, text: "late", source: "batch" }],
      deletedAt: new Date(),
      usage: null,
    });
    expect(stored).toEqual({ ok: true, value: true });
    expect(rows("kg_transcript_segments", meeting)).toBe(0);
  });

  it("again takes whatever is there, and the first time stays", async () => {
    const meeting = await finished();
    const first = (await remove(meeting)).body.data.meeting.transcriptDeletedAt as string;
    await executor().execute(
      `INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, text) VALUES ($1, 7, $2, 0, 1, 'left')`,
      [uuidOf(meeting.id), ORG_A],
    );
    const again = await remove(meeting);
    expect(again.status).toBe(200);
    expect(again.body.data.meeting.transcriptDeletedAt).toBe(first);
    expect(rows("kg_transcript_segments", meeting)).toBe(0);
  });

  it("Enhance does not replace the notes that are left of it", async () => {
    const meeting = await finished();
    const own = { id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "my note", styles: {} }], children: [] };
    world.pages.blocks.set(meeting.pageId, [own]);
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} })).status).toBe(200);
    const written = JSON.stringify(world.pages.blocks.get(meeting.pageId));
    await remove(meeting);
    for (const body of [{}, { confirm: true }]) {
      const refused = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatchObject({ code: "transcript_deleted" });
    }
    expect(JSON.stringify(world.pages.blocks.get(meeting.pageId))).toBe(written);
    world.pages.blocks.set(meeting.pageId, [own]);
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} })).status).toBe(200);
  });
});
