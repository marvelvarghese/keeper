// KV-6: transcripts are deleted after the time the member or the workspace
// chose; the shorter applies.

import type { PublicMeeting } from "@saas/contracts/meetings";
import { sweep } from "@meetings-worker/sweeper";
import { ADMIN, BUILDER, createWorld, ORG_B, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const DAY = 86_400_000;
const NOW = Date.now();

/** A meeting `actor` recorded, that ended `days` ago. */
async function ended(days: number, actor: Actor = OWNER, state = "ready"): Promise<PublicMeeting> {
  const meeting = (await world.call("POST", "/meetings", { body: { title: "Call" }, actor: OWNER })).body.data.meeting as PublicMeeting;
  const put = await world.call("PUT", `/meetings/${meeting.id}/audio/0?activity=m0-1000`, {
    bytes: "hello",
    headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" },
    actor,
  });
  expect(put.status).toBe(201);
  await world.settle();
  await world.call("PUT", `/meetings/${meeting.id}/speakers/me`, { body: { name: "Ana" } });
  world.database.db.prepare("UPDATE kg_meetings SET state = ?, ended_at = ? WHERE id = ?").run(state, new Date(NOW - days * DAY).toISOString(), uuidOf(meeting.id));
  return meeting;
}
const choose = (body: Record<string, unknown>, actor: Actor = OWNER) => world.call("PATCH", "/meeting-prefs", { body, actor });
const run = () => sweep(world.env, () => new Date(NOW));
const kept = (meeting: PublicMeeting) => world.database.count("kg_transcript_segments", `meeting_id = '${uuidOf(meeting.id)}'`) > 0;
const get = async (meeting: PublicMeeting) => (await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting as PublicMeeting;

describe("retention", () => {
  it("nothing is deleted until someone chooses", async () => {
    const old = await ended(4000);
    expect((await run()).expired).toBe(0);
    expect(kept(old)).toBe(true);
    expect((await get(old)).transcriptDeletesAt).toBeNull();
  });

  it("the member's choice covers what they recorded, to the hour", async () => {
    await choose({ transcriptDays: 7 });
    const [older, younger, theirs] = [await ended(7.01), await ended(6.99), await ended(100, BUILDER)];
    expect(Date.parse((await get(younger)).transcriptDeletesAt!)).toBeCloseTo(NOW + 0.01 * DAY, -2);
    expect((await get(theirs)).transcriptDeletesAt).toBeNull();
    expect((await run()).expired).toBe(1);
    expect([kept(older), kept(younger), kept(theirs)]).toEqual([false, true, true]);
    expect((await get(older)).transcriptDeletedAt).not.toBeNull();
    expect((await get(older)).transcriptDeletesAt).toBeNull();
    expect((await run()).expired).toBe(0);
  });

  it("takes the index and the names too, and leaves the page and its notes", async () => {
    const meeting = await ended(8);
    world.pages.blocks.set(meeting.pageId, [{ id: "n", type: "paragraph", props: {}, content: [] }]);
    await sweep(world.env, () => new Date(NOW + 5 * 60_000));
    const rows = (table: string) => world.database.count(table, `meeting_id = '${uuidOf(meeting.id)}'`);
    expect([rows("kg_search_docs"), rows("kg_meeting_speakers")]).toEqual([1, 1]);
    await choose({ transcriptDays: 7 });
    await run();
    expect([rows("kg_search_docs"), rows("kg_meeting_speakers"), rows("kg_transcript_segments"), world.database.count("kg_search_fts")]).toEqual([0, 0, 0, 0]);
    expect(world.pages.blocks.get(meeting.pageId)).toHaveLength(1);
    expect((await get(meeting)).state).toBe("ready");
  });

  it("the shorter of the member's and the workspace's wins, either way round", async () => {
    const [mine, theirs] = [await ended(10), await ended(10, BUILDER)];
    await choose({ workspaceTranscriptDays: 30 });
    await choose({ transcriptDays: 7 });
    await choose({ transcriptDays: 365 }, BUILDER);
    await run();
    expect([kept(mine), kept(theirs)]).toEqual([false, true]);
    await choose({ workspaceTranscriptDays: 7 }, ADMIN);
    await run();
    expect(kept(theirs)).toBe(false);
  });

  it("a workspace's choice is its own", async () => {
    const meeting = await ended(10);
    world.database.db.prepare("INSERT INTO kg_workspace_prefs (org_id, transcript_days) VALUES (?, 1)").run(ORG_B);
    await run();
    expect(kept(meeting)).toBe(true);
  });

  it("waits for a recording that is not finished", async () => {
    await choose({ transcriptDays: 1 });
    const meeting = await ended(0, OWNER, "recording");
    world.database.db.prepare("UPDATE kg_meetings SET ended_at = NULL WHERE id = ?").run(uuidOf(meeting.id));
    expect((await run()).expired).toBe(0);
    expect(kept(meeting)).toBe(true);
    expect((await get(meeting)).transcriptDeletesAt).toBeNull();
  });
});

describe("the settings", () => {
  it("are a member's own, and the workspace's for an owner or admin", async () => {
    expect((await choose({ workspaceTranscriptDays: 30 }, BUILDER)).status).toBe(404);
    expect((await choose({ workspaceTranscriptDays: 30 }, VIEWER)).status).toBe(404);
    expect((await choose({ workspaceTranscriptDays: 30 }, OUTSIDER)).status).toBe(404);
    expect((await choose({ workspaceTranscriptDays: 30 }, ADMIN)).status).toBe(200);
    expect((await choose({ transcriptDays: 7 }, BUILDER)).body.data.prefs.transcriptDays).toBe(7);
    const seen = async (actor: Actor) => (await world.call("GET", "/meeting-prefs", { actor })).body.data;
    expect(await seen(BUILDER)).toMatchObject({ prefs: { transcriptDays: 7 }, workspace: { transcriptDays: 30, canEdit: false } });
    expect(await seen(OWNER)).toMatchObject({ prefs: { transcriptDays: null }, workspace: { transcriptDays: 30, canEdit: true } });
    // A refused change changes nothing, the member's own part included.
    await choose({ transcriptDays: 1, workspaceTranscriptDays: null }, BUILDER);
    expect(await seen(BUILDER)).toMatchObject({ prefs: { transcriptDays: 7 }, workspace: { transcriptDays: 30 } });
  });

  it("are one of the choices; another setting leaves them alone", async () => {
    for (const days of [0, 2, -1, 1.5, "7", 100000]) {
      expect((await choose({ transcriptDays: days })).status).toBe(422);
      expect((await choose({ workspaceTranscriptDays: days })).status).toBe(422);
    }
    await choose({ transcriptDays: 90 });
    expect((await choose({ dayBrief: false })).body.data.prefs.transcriptDays).toBe(90);
    expect((await choose({ transcriptDays: null })).body.data.prefs.transcriptDays).toBeNull();
  });
});
