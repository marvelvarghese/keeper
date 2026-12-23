// KW-4: what AI may do in a workspace, and who reads its transcripts.

import type { GetMeetingPrefsResponse, PublicMeeting } from "@saas/contracts/meetings";
import { createMeetingsRepository } from "@saas/db/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { ADMIN, BUILDER, createWorld, ORG_B, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
const info = Reflect.get(console, "info") as unknown;
beforeEach(() => {
  world = createWorld();
  Reflect.set(console, "info", () => undefined);
});
afterEach(() => {
  world.close();
  Reflect.set(console, "info", info);
});

const set = (body: Record<string, unknown>, actor: Actor = OWNER) => world.call("PATCH", "/meeting-prefs", { body, actor });
const seen = async (actor: Actor = OWNER) => ((await world.call("GET", "/meeting-prefs", { actor })).body.data as GetMeetingPrefsResponse).workspace!;
const audit = () => (world.database.db.prepare("SELECT description FROM events_audit_entries ORDER BY rowid").all() as Array<{ description: string }>).map((e) => e.description);

/** A finished meeting OWNER made and BUILDER recorded, in which `words` were said. */
async function recorded(words = "The launch moves to Friday."): Promise<PublicMeeting> {
  const meeting = (await world.call("POST", "/meetings", { body: { title: "Standup" } })).body.data.meeting as PublicMeeting;
  await world.call("PUT", `/meetings/${meeting.id}/transcript/device/0`, { actor: BUILDER, body: { durationMs: 60000, segments: [{ startMs: 0, endMs: 60000, text: words }] } });
  await world.call("POST", `/meetings/${meeting.id}/stop`, { actor: BUILDER });
  await world.settle();
  return meeting;
}
const refusal = (res: { status: number; body: { error?: { code: string; details: Record<string, unknown> } } }) => [res.status, res.body.error?.code, res.body.error?.details.setting];

describe("the choices", () => {
  it("change nothing until someone chooses", async () => {
    expect(await seen(VIEWER)).toMatchObject({ aiNotes: true, aiChat: true, snapshots: true, transcriptSharing: "page", transcriptDays: null, canEdit: false });
  });

  it("are an owner's or admin's, one at a time, and in the audit log when they change something", async () => {
    for (const actor of [BUILDER, VIEWER, OUTSIDER]) expect((await set({ workspaceAiNotes: false }, actor)).status).toBe(404);
    for (const body of [{ workspaceAiNotes: "off" }, { workspaceAiChat: 0 }, { workspaceTranscriptSharing: "nobody" }]) expect((await set(body)).status).toBe(422);
    await set({ workspaceAiNotes: false }, ADMIN);
    await set({ workspaceAiNotes: false, workspaceTranscriptDays: 1 });
    await set({ workspaceTranscriptSharing: "recorder", workspaceNoticeText: "We record." });
    await set({ workspaceTranscriptSharing: "recorder", dayBrief: false });
    expect(await seen(BUILDER)).toMatchObject({ aiNotes: false, aiChat: true, transcriptSharing: "recorder", transcriptDays: 1, noticeText: "We record." });
    expect(audit()).toEqual([
      "Turned AI notes off",
      "Set transcripts to be deleted after 1 day",
      "Kept transcripts to who made or recorded the meeting, changed the workspace's recording notice",
    ]);
    expect(world.database.db.prepare("SELECT DISTINCT category FROM events_audit_entries").all()).toEqual([{ category: "security" }]);
  });
});

describe("AI notes off", () => {
  it("stops Enhance and the notes that write themselves, at once; another workspace's choice does not", async () => {
    const meeting = await recorded();
    const enhance = (actor: Actor = OWNER) => world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {}, actor });
    const due = async () => {
      const listed = await createMeetingsRepository(createSqlExecutor(world.env.PLATFORM_DB!)).listMeetingsDueNotes(new Date(0), 1, 10);
      return listed.ok ? listed.value.length : -1;
    };
    world.database.db.prepare("INSERT INTO kg_workspace_prefs (org_id, ai_notes) VALUES (?, 0)").run(ORG_B);
    expect(await due()).toBe(1);
    await set({ workspaceAiNotes: false });
    expect(await due()).toBe(0);
    expect(refusal(await enhance())).toEqual([403, "turned_off_by_workspace", "aiNotes"]);
    expect(world.notes.inputs).toHaveLength(0);
    // Someone who may not know of the meeting learns nothing more.
    expect((await enhance(OUTSIDER)).status).toBe(404);
    await set({ workspaceAiNotes: true });
    expect((await enhance()).status).toBe(200);
  });

  it("the day is still written, by no model", async () => {
    const day = async (key: string) =>
      (await world.call("POST", "/day", { body: { day: "2026-12-23", tz: 0, events: [{ key, title: "Call", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", others: 1 }] } })).body.data;
    world.notes.behaviour = { kind: "markdown", markdown: "A plain day." };
    expect((await day("google:1")).brief.source).toBe("llm");
    const before = world.notes.inputs.length;
    expect(before).toBeGreaterThan(0);
    await set({ workspaceAiNotes: false });
    // What a model wrote this morning goes as well.
    expect((await day("google:1")).brief.source).toBe("template");
    // And is back when it is on, unasked.
    await set({ workspaceAiNotes: true });
    expect((await day("google:1")).brief.source).toBe("llm");
    expect(world.notes.inputs).toHaveLength(before);
    world.database.intercept = (query) => {
      if (/SELECT \* FROM kg_workspace_prefs/.test(query)) throw new Error("d1 down");
    };
    expect((await day("google:1")).brief.source).toBe("template");
    world.database.intercept = null;
    await set({ workspaceAiNotes: false });
    expect((await day("google:2")).brief.source).toBe("template");
    expect(world.notes.inputs).toHaveLength(before);
  });
});

describe("AI questions off", () => {
  it("answers none, and asks no model; notes go on", async () => {
    const meeting = await recorded();
    const ask = () => world.call("POST", "/meeting-questions", { body: { question: "When is the launch?" } });
    expect((await ask()).status).toBe(200);
    const before = world.notes.inputs.length;
    await set({ workspaceAiChat: false });
    expect(refusal(await ask())).toEqual([403, "turned_off_by_workspace", "aiChat"]);
    expect(world.notes.inputs).toHaveLength(before);
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} })).status).toBe(200);
  });
});

describe("a choice that cannot be read", () => {
  it("sends nothing to a model", async () => {
    const meeting = await recorded();
    world.database.intercept = (query) => {
      if (/SELECT \* FROM kg_workspace_prefs/.test(query)) throw new Error("d1 down");
    };
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} })).status).toBe(503);
    expect((await world.call("POST", "/meeting-questions", { body: { question: "When?" } })).status).toBe(503);
    expect(world.notes.inputs).toHaveLength(0);
  });
});

describe("transcripts kept to who made or recorded the meeting", () => {
  const read = (meeting: PublicMeeting, actor: Actor) => world.call("GET", `/meetings/${meeting.id}/transcript`, { actor });
  const shared = async (meeting: PublicMeeting, actor: Actor) => ((await world.call("GET", `/meetings/${meeting.id}`, { actor })).body.data.meeting as PublicMeeting).transcriptShared;

  it("are read by those two, whatever anyone's role, and by everyone again when shared", async () => {
    const meeting = await recorded();
    expect((await read(meeting, VIEWER)).status).toBe(200);
    await set({ workspaceTranscriptSharing: "recorder" });
    for (const actor of [OWNER, BUILDER]) {
      expect((await read(meeting, actor)).status).toBe(200);
      expect(await shared(meeting, actor)).toBe(true);
    }
    for (const actor of [ADMIN, VIEWER]) {
      const refused = await read(meeting, actor);
      expect(refusal(refused)).toEqual([403, "turned_off_by_workspace", "transcriptSharing"]);
      expect(JSON.stringify(refused.body)).not.toContain("launch");
      expect(await shared(meeting, actor)).toBe(false);
    }
    // A page they cannot open is still not there at all.
    world.pages.unreadable.add(meeting.pageId);
    expect((await read(meeting, ADMIN)).status).toBe(404);
    world.pages.unreadable.clear();
    await set({ workspaceTranscriptSharing: "page" });
    expect((await read(meeting, VIEWER)).status).toBe(200);
  });

  it("one brought from elsewhere, or from before recorders were noted, is its maker's alone", async () => {
    const brought = (await world.call("POST", "/meeting-imports", { body: { text: "Ada: The codename is Zyntriq." } })).body.data.meeting as PublicMeeting;
    const old = await recorded();
    world.database.db.prepare("UPDATE kg_meetings SET recorded_by = NULL WHERE id = ?").run(uuidOf(old.id));
    for (const meeting of [brought, old]) expect((await read(meeting, VIEWER)).status).toBe(200);
    await set({ workspaceTranscriptSharing: "recorder" });
    for (const meeting of [brought, old]) {
      expect((await read(meeting, OWNER)).status).toBe(200);
      for (const actor of [ADMIN, BUILDER, VIEWER]) {
        expect(refusal(await read(meeting, actor))).toEqual([403, "turned_off_by_workspace", "transcriptSharing"]);
        expect(await shared(meeting, actor)).toBe(false);
      }
    }
    world.notes.inputs.length = 0;
    await world.call("POST", "/meeting-questions", { body: { question: "What is the codename?" }, actor: ADMIN });
    expect(JSON.stringify(world.notes.inputs)).not.toContain("Zyntriq");
  });

  it("one nobody has recorded is anyone's to start; its speakers are named by who reads it", async () => {
    await set({ workspaceTranscriptSharing: "recorder" });
    const idle = (await world.call("POST", "/meetings", { body: { title: "Later" } })).body.data.meeting as PublicMeeting;
    expect(await shared(idle, BUILDER)).toBe(true);
    const meeting = await recorded();
    const name = (actor: Actor) => world.call("PUT", `/meetings/${meeting.id}/speakers/s1`, { body: { name: "Priya" }, actor });
    expect(refusal(await name(ADMIN))).toEqual([403, "turned_off_by_workspace", "transcriptSharing"]);
    expect((await name(BUILDER)).status).toBe(200);
  });

  it("are not reached another way: live, by Enhance, or through a question", async () => {
    const meeting = await recorded("The codename is Zyntriq.");
    await set({ workspaceTranscriptSharing: "recorder" });
    world.env.MEETING_SESSION = {} as DurableObjectNamespace;
    for (const role of ["viewer", "writer"]) {
      expect(refusal(await world.call("GET", `/meetings/${meeting.id}/live?role=${role}`, { actor: ADMIN, headers: { upgrade: "websocket" } }))).toEqual([403, "turned_off_by_workspace", "transcriptSharing"]);
    }
    delete world.env.MEETING_SESSION;
    expect(refusal(await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {}, actor: ADMIN }))).toEqual([403, "turned_off_by_workspace", "transcriptSharing"]);
    const ask = async (actor: Actor) => {
      world.notes.inputs.length = 0;
      await world.call("POST", "/meeting-questions", { body: { question: "What is the codename?" }, actor });
      return JSON.stringify(world.notes.inputs);
    };
    expect(await ask(ADMIN)).not.toContain("Zyntriq");
    expect(await ask(BUILDER)).toContain("Zyntriq");
    // Notes on the page are the page's, and still answer.
    world.pages.blocks.set(meeting.pageId, [{ id: "n", type: "paragraph", props: {}, content: [{ type: "text", text: "Budget approved", styles: {} }] }]);
    const noted = await ask(ADMIN);
    expect(noted).toContain("Budget approved");
    expect(noted).not.toContain("Zyntriq");
  });

  it("a meeting nobody has recorded can be recorded by anyone who may, and is then theirs to read", async () => {
    await set({ workspaceTranscriptSharing: "recorder" });
    const meeting = (await world.call("POST", "/meetings", { body: {} })).body.data.meeting as PublicMeeting;
    const put = await world.call("PUT", `/meetings/${meeting.id}/transcript/device/0`, { actor: BUILDER, body: { durationMs: 1000, segments: [{ startMs: 0, endMs: 500, text: "hi" }] } });
    expect(put.status).toBe(201);
    expect([(await read(meeting, BUILDER)).status, (await read(meeting, ADMIN)).status]).toEqual([200, 403]);
    expect(uuidOf(meeting.id)).toBeTruthy();
  });
});
