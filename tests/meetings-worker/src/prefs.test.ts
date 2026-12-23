import type { GetMeetingPrefsResponse, PublicEnhanceRun, PublicMeeting } from "@saas/contracts/meetings";
import { createWorld, OUTSIDER, uuidOf, VIEWER, type World } from "./harness.js";

// KG-25: a member's own meeting settings, their choice per calendar event, and
// the template Enhance falls back to.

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

describe("GET/PATCH /meeting-prefs", () => {
  it("answers the defaults, saves a change, and keeps each member's own", async () => {
    const first = await world.call("GET", "/meeting-prefs");
    expect(first.status).toBe(200);
    expect((first.body.data as GetMeetingPrefsResponse).prefs).toEqual({ autoRecord: "off", defaultTemplateId: null, dayBrief: true, language: null, autoEnhance: true, transcriptDays: null, noticeOffer: true, noticeText: null, hideNumbers: false });

    const saved = await world.call("PATCH", "/meeting-prefs", { body: { autoRecord: "accepted", defaultTemplateId: "builtin:standup" } });
    expect(saved.status).toBe(200);
    expect((saved.body.data as GetMeetingPrefsResponse).prefs).toEqual({
      autoRecord: "accepted",
      defaultTemplateId: "builtin:standup",
      dayBrief: true,
      language: null,
      autoEnhance: true,
      transcriptDays: null,
      noticeOffer: true,
      noticeText: null, hideNumbers: false,
    });
    const off = await world.call("PATCH", "/meeting-prefs", { body: { dayBrief: false } });
    expect((off.body.data as GetMeetingPrefsResponse).prefs.autoRecord).toBe("accepted");
    expect((off.body.data as GetMeetingPrefsResponse).prefs.dayBrief).toBe(false);

    // Another member still has the defaults.
    const viewer = await world.call("GET", "/meeting-prefs", { actor: VIEWER });
    expect((viewer.body.data as GetMeetingPrefsResponse).prefs.autoRecord).toBe("off");
  });

  it("refuses a bad rule, a bad switch, an unknown template, and outsiders", async () => {
    expect((await world.call("PATCH", "/meeting-prefs", { body: { autoRecord: "always" } })).status).toBe(422);
    expect((await world.call("PATCH", "/meeting-prefs", { body: { dayBrief: "yes" } })).status).toBe(422);
    expect((await world.call("PATCH", "/meeting-prefs", { body: { defaultTemplateId: "builtin:nope" } })).status).toBe(422);
    expect((await world.call("GET", "/meeting-prefs", { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("DELETE", "/meeting-prefs")).status).toBe(405);
  });
});

describe("PUT /meeting-prefs/events/{key}", () => {
  const key = encodeURIComponent("google:evt_1");

  it("stores one event's choice, answers it when asked, and clears it with both null", async () => {
    const put = await world.call("PUT", `/meeting-prefs/events/${key}`, { body: { autoRecord: true, templateId: "builtin:standup" } });
    expect(put.status).toBe(200);
    expect(put.body.data.event).toEqual({ eventKey: "google:evt_1", autoRecord: true, templateId: "builtin:standup" });

    const asked = await world.call("GET", "/meeting-prefs?events=google:evt_1,google:other");
    expect((asked.body.data as GetMeetingPrefsResponse).events).toEqual([
      { eventKey: "google:evt_1", autoRecord: true, templateId: "builtin:standup" },
    ]);
    const cleared = await world.call("PUT", `/meeting-prefs/events/${key}`, { body: { autoRecord: null, templateId: null } });
    expect(cleared.body.data.event).toBeNull();
    expect(world.database.count("kg_event_prefs")).toBe(0);
  });

  it("refuses a bad key, a bad value, and an agent", async () => {
    expect((await world.call("PUT", "/meeting-prefs/events/nope", { body: { autoRecord: true, templateId: null } })).status).toBe(422);
    expect((await world.call("PUT", `/meeting-prefs/events/${key}`, { body: { autoRecord: "on", templateId: null } })).status).toBe(422);
    expect((await world.call("PUT", `/meeting-prefs/events/${key}`, { body: { autoRecord: true } })).status).toBe(422);
    expect(
      (await world.call("GET", "/meeting-prefs", { headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" } })).status,
    ).toBe(404);
  });
});

describe("Enhance falls back to the member's template", () => {
  async function readyMeeting(): Promise<PublicMeeting> {
    const res = await world.call("POST", "/meetings", { body: { title: "Standup" } });
    const meeting = res.body.data.meeting as PublicMeeting;
    world.database.db
      .prepare("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) SELECT id, 0, org_id, 0, 1000, 'Ana', 'Yesterday I shipped the beta.' FROM kg_meetings WHERE id = ?")
      .run(uuidOf(meeting.id));
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));
    return meeting;
  }

  it("uses the event's template, then the member's default, then General", async () => {
    const meeting = await readyMeeting();
    const general = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} });
    expect((general.body.data.run as PublicEnhanceRun).templateId).toBe("builtin:general");

    await world.call("PATCH", "/meeting-prefs", { body: { defaultTemplateId: "builtin:standup" } });
    const byDefault = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: { confirm: true } });
    expect((byDefault.body.data.run as PublicEnhanceRun).templateId).toBe("builtin:standup");

    world.database.db.prepare("UPDATE kg_meetings SET calendar_event_key = 'google:evt_9' WHERE id = ?").run(uuidOf(meeting.id));
    await world.call("PUT", `/meeting-prefs/events/${encodeURIComponent("google:evt_9")}`, {
      body: { autoRecord: null, templateId: "builtin:one-on-one" },
    });
    const byEvent = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: { confirm: true } });
    expect(byEvent.status).toBe(200);
    expect((byEvent.body.data.run as PublicEnhanceRun).templateId).toBe("builtin:one-on-one");
  });
});
