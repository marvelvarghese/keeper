// KX-4: notes shared with the people who were there, and the transcript only when ticked.

import type { GetTranscriptResponse, PublicMeeting } from "@saas/contracts/meetings";
import { ADMIN, BUILDER, createWorld, ORG_A, ORG_B_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => (world = createWorld()));
afterEach(() => world.close());

/** Nobody in this workspace; the page is what is shared with them. */
const GUEST: Actor = { subjectId: `usr_${"9".repeat(32)}`, subjectType: "user" };
const run = (sql: string, ...values: Array<string | number>) => world.database.db.prepare(sql).run(...values);

async function finished(): Promise<PublicMeeting> {
  const m = (await world.call("POST", "/meetings", { body: { title: "Launch" } })).body.data.meeting as PublicMeeting;
  run("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) VALUES (?, 0, ?, 0, 900, 'them', 'said aloud')", uuidOf(m.id), ORG_A);
  run("UPDATE kg_meetings SET state = 'ready', recorded_by = ? WHERE id = ?", OWNER.subjectId, uuidOf(m.id));
  world.pages.sharable.add(m.pageId);
  return m;
}
function given(m: PublicMeeting, principal: string, at = new Date().toISOString()): void {
  run("INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'view', ?, ?, ?)", crypto.randomUUID(), ORG_A, uuidOf(m.pageId), principal, OWNER.subjectId, at, at);
}
const share = (m: PublicMeeting, body: Record<string, unknown>, actor: Actor = OWNER) => world.call("POST", `/meetings/${m.id}/share`, { body, actor });
const transcript = (m: PublicMeeting, actor: Actor = GUEST) => world.call("GET", `/meetings/${m.id}/transcript`, { actor });
const byPage = (m: PublicMeeting, actor: Actor = GUEST) => world.call("GET", `/meetings?pageId=${m.pageId}`, { actor });
const shared = () => (world.database.db.prepare("SELECT payload FROM events_event_log WHERE type = 'meeting.shared' ORDER BY rowid").all() as Array<{ payload: string }>).map((r) => JSON.parse(r.payload) as Record<string, unknown>);

describe("a guest", () => {
  it("cannot open the transcript of a page shared with them, until it is ticked, and no longer once it is not", async () => {
    const m = await finished();
    expect((await transcript(m)).status).toBe(404);
    expect((await byPage(m)).status).toBe(404);
    expect((await share(m, { transcript: true })).body.data.meeting).toMatchObject({ id: m.id, transcriptForGuests: true });
    const read = await transcript(m);
    expect(read.status).toBe(200);
    expect((read.body.data as GetTranscriptResponse).segments.map((s) => s.text)).toEqual(["said aloud"]);
    expect((await byPage(m)).body.data.meetings).toMatchObject([{ id: m.id, calendarEvent: null }]);
    await share(m, { transcript: false });
    expect((await transcript(m)).status).toBe(404);
    expect((await byPage(m)).status).toBe(404);
  });

  it("reads it only while the page itself opens for them", async () => {
    const m = await finished();
    await share(m, { transcript: true });
    world.pages.unreadable.add(m.pageId);
    expect((await transcript(m)).status).toBe(404);
    expect((await byPage(m)).status).toBe(404);
  });

  it("reads nothing else of the meeting, nor any other", async () => {
    const m = await finished();
    const other = await finished();
    await share(m, { transcript: true });
    expect((await transcript(other)).status).toBe(404);
    // A live session no guest gets to.
    world.env.MEETING_SESSION = { idFromName: () => { throw new Error("a guest reached the live session"); } } as unknown as DurableObjectNamespace;
    for (const [method, path] of [["GET", ""], ["PATCH", ""], ["DELETE", "/transcript"], ["GET", "/enhance-runs"], ["GET", "/snapshots"], ["POST", "/enhance"], ["GET", "/live?role=viewer"], ["POST", "/stop"], ["GET", "/action-items"], ["PUT", "/speakers/them"], ["POST", "/share"]] as const) {
      expect([path, (await world.call(method, `/meetings/${m.id}${path}`, { actor: GUEST, ...(path.startsWith("/live") ? { headers: { upgrade: "websocket" } } : {}), ...(method === "GET" || method === "DELETE" ? {} : { body: path === "" ? { templateId: null } : path === "/speakers/them" ? { name: "x" } : {} }) })).status]).toEqual([path, 404]);
    }
    expect((await world.call("GET", "/meetings", { actor: GUEST })).status).toBe(404);
    expect((await world.call("GET", `/meetings?calendarEvent=google:x`, { actor: GUEST })).status).toBe(404);
    expect((await world.call("GET", `/meetings/${m.id}/transcript`, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(404);
  });

  it("reads none that is still being recorded, or was deleted", async () => {
    const m = await finished();
    await share(m, { transcript: true });
    run("UPDATE kg_meetings SET state = 'recording' WHERE id = ?", uuidOf(m.id));
    expect((await transcript(m)).status).toBe(404);
    run("UPDATE kg_meetings SET state = 'ready', transcript_deleted_at = '2026-01-01' WHERE id = ?", uuidOf(m.id));
    expect((await transcript(m)).status).toBe(404);
  });

  it("is not one through an agent or with a key", async () => {
    const m = await finished();
    await share(m, { transcript: true });
    expect((await transcript(m, { ...GUEST, subjectType: "service_principal" })).status).toBe(404);
    expect((await world.call("GET", `/meetings/${m.id}/transcript`, { actor: GUEST, headers: { "x-agent-connection-id": `agc_${"1".repeat(32)}`, "x-internal-caller": "mcp-worker" } })).status).toBe(404);
  });
});

describe("the workspace comes first", () => {
  it("where transcripts are kept to who recorded, none is opened, and one opened before is closed", async () => {
    const m = await finished();
    await share(m, { transcript: true });
    expect((await world.call("PATCH", "/meeting-prefs", { body: { workspaceTranscriptSharing: "recorder" } })).status).toBe(200);
    expect((await transcript(m)).status).toBe(404);
    expect((await byPage(m)).status).toBe(404);
    const other = await finished();
    const res = await share(other, { transcript: true });
    expect([res.status, res.body.error?.code, res.body.error?.details.setting]).toEqual([403, "turned_off_by_workspace", "transcriptSharing"]);
    // Closing one is always allowed, and members read as before.
    expect((await share(m, { transcript: false })).status).toBe(200);
    expect((await transcript(m, OWNER)).status).toBe(200);
  });

  it("where guests are turned off, none is opened, and nothing is written of it", async () => {
    const m = await finished();
    run("INSERT INTO kp_workspace_settings (org_id, guests_allowed, updated_by, updated_at) VALUES (?, 0, 'usr_1', '2026-01-01')", ORG_A);
    const res = await share(m, { transcript: true });
    expect([res.status, res.body.error?.details.setting]).toEqual([403, "guestsAllowed"]);
    expect(world.database.count("events_audit_entries", "event_type LIKE 'workspace.meeting_transcript%'")).toBe(0);
    expect((await transcript(m)).status).toBe(404);
    // Nor anything else of a refused share.
    given(m, "email:gina@x.example");
    expect((await share(m, { transcript: true, people: [{ email: "gina@x.example" }] })).status).toBe(403);
    expect(shared()).toEqual([]);
    expect(world.database.count("kg_meetings", "shared_at IS NOT NULL")).toBe(0);
  });

  it("turning guests off closes one that was open, though they keep the page", async () => {
    const m = await finished();
    await share(m, { transcript: true });
    run("INSERT INTO kp_workspace_settings (org_id, guests_allowed, updated_by, updated_at) VALUES (?, 0, 'usr_1', '2026-01-01')", ORG_A);
    expect((await transcript(m)).status).toBe(404);
    expect((await byPage(m)).status).toBe(404);
    expect((await share(m, { transcript: false })).status).toBe(200);
  });

  it("nor is it read of a page in the trash", async () => {
    const m = await finished();
    await share(m, { transcript: true });
    run("UPDATE kp_pages SET trashed_at = '2026-01-01' WHERE id = ?", uuidOf(m.pageId));
    expect((await transcript(m)).status).toBe(404);
    expect((await byPage(m)).status).toBe(404);
  });
});

describe("who shares", () => {
  it("is a member with full access on the page, and it is in the audit log without the page's name", async () => {
    const m = await finished();
    for (const actor of [OUTSIDER, GUEST, { ...OWNER, subjectType: "service_principal" }]) expect((await share(m, { transcript: true }, actor)).status).toBe(404);
    world.pages.sharable.delete(m.pageId);
    for (const actor of [OWNER, ADMIN, BUILDER, VIEWER]) expect((await share(m, { transcript: true }, actor)).status).toBe(404);
    expect((await transcript(m)).status).toBe(404);
    world.pages.sharable.add(m.pageId);
    await share(m, { transcript: true });
    await share(m, { transcript: true });
    await share(m, { transcript: false });
    const log = world.database.db.prepare("SELECT description, payload, subject_name FROM events_audit_entries WHERE event_type LIKE 'workspace.meeting_transcript%' ORDER BY rowid").all() as Array<Record<string, string>>;
    expect(log.map((l) => l.description)).toEqual(["Let guests of a page read its meeting's transcript", "Closed a meeting's transcript to guests"]);
    expect(JSON.stringify(log)).not.toContain("Launch");
  });

  it("is said once for each person the page was given to, by how many and not who", async () => {
    const m = await finished();
    given(m, "email:gina@x.example");
    given(m, BUILDER.subjectId);
    const people = [{ email: "Gina@x.example" }, { userId: BUILDER.subjectId }, { email: "never.given@x.example" }];
    expect((await share(m, { people })).status).toBe(200);
    await share(m, { people });
    expect(shared()).toEqual([expect.objectContaining({ meetingId: m.id, title: "Launch", count: 2 })]);
    expect(JSON.stringify(shared())).not.toContain("gina");
    await new Promise((done) => setTimeout(done, 5));
    given(m, "email:tom@x.example");
    await share(m, { people: [...people, { email: "tom@x.example" }] });
    expect(shared().map((e) => e.count)).toEqual([2, 1]);
    // Naming people gives nobody anything, the transcript least of all.
    expect(world.database.count("kp_page_grants")).toBe(3);
    expect((await transcript(m)).status).toBe(404);
  });

  it("two who open it at once leave one entry", async () => {
    const m = await finished();
    await Promise.all([share(m, { transcript: true }), share(m, { transcript: true })]);
    expect(world.database.count("events_audit_entries", "event_type = 'workspace.meeting_transcript.shared'")).toBe(1);
  });

  it("refuses what names no person", async () => {
    const m = await finished();
    for (const body of [{ people: "x" }, { people: [{}] }, { people: [{ email: "x" }] }, { people: [{ userId: "usr_1" }] }, { people: [{ userId: OWNER.subjectId, email: "a@b.co" }] }, { people: Array(101).fill({ email: "a@b.co" }) }, { transcript: "yes" }]) {
      expect((await share(m, body)).status).toBe(422);
    }
  });
});
