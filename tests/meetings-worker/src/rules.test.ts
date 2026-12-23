// KW-3: which meetings a workspace lets its people record.

import type { PublicMeeting, PublicRecordingRule, RecordingCheckResponse, RecordingRuleWhen } from "@saas/contracts/meetings";
import type { RecordingRule, RuleAction, RuleCondition } from "@saas/db/meetings";
import { isAgentRoute } from "@meetings-worker/agent";
import { describeRule, readDomain } from "@meetings-worker/handlers/rules";
import { matches, mayRecord, strictest, type MeetingFacts } from "@meetings-worker/rules";
import { createMeetingsRepository } from "@saas/db/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { ADMIN, BUILDER, createWorld, ORG_A, ORG_B, ORG_B_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const add = (body: Record<string, unknown>, actor: Actor = OWNER) => world.call("POST", "/recording-rules", { body, actor });
async function rule(action: RuleAction, when: RecordingRuleWhen, message: string | null = null): Promise<PublicRecordingRule> {
  const res = await add({ action, when, message });
  expect(res.status).toBe(201);
  return res.body.data.rule as PublicRecordingRule;
}
let events = 0;
async function meetingWith(emails: Array<string | null> | null, title = "Weekly"): Promise<PublicMeeting> {
  const calendarEvent = emails && {
    provider: "google", eventId: `e${(events += 1)}`, title, startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z",
    attendees: emails.map((email) => ({ name: null, email })),
  };
  const res = await world.call("POST", "/meetings", { body: { title: "Page title", ...(calendarEvent ? { calendarEvent } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}
const upload = (meeting: PublicMeeting, seq = 0) =>
  world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, { bytes: `chunk ${seq}`, headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } });
const device = (meeting: PublicMeeting, seq = 0) =>
  world.call("PUT", `/meetings/${meeting.id}/transcript/device/${seq}`, { body: { durationMs: 30000, segments: [{ startMs: 0, endMs: 500, text: "hi" }] } });
const live = (meeting: PublicMeeting) => world.call("GET", `/meetings/${meeting.id}/live`, { headers: { upgrade: "websocket" } });
const check = async (meeting: PublicMeeting) => ((await world.call("GET", `/meetings/${meeting.id}/recording-check`)).body.data as RecordingCheckResponse).rule;
const confirm = (meeting: PublicMeeting, { id, updatedAt }: { id: string; updatedAt: string }, actor: Actor = OWNER) =>
  world.call("POST", `/meetings/${meeting.id}/recording-check`, { body: { ruleId: id, version: updatedAt }, actor });
/** The code each way speech reaches the server answers with, or its status when it is taken. */
async function ways(meeting: PublicMeeting): Promise<Array<string | number>> {
  const answers = [await upload(meeting), await device(meeting, 1)];
  return answers.map((a) => a.body.error?.code ?? a.status);
}
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

describe("matching", () => {
  const facts = (over: Partial<MeetingFacts> = {}): MeetingFacts => ({ titles: ["Weekly sync"], invited: [], outsider: false, ...over });

  it("a domain is the address's own or one below it, in any case", () => {
    const acme: RuleCondition = { kind: "domain", domains: ["acme.com"] };
    for (const email of ["jo@acme.com", "JO@ACME.COM", "jo@eu.acme.com", '"a@b"@acme.com']) expect(matches(acme, facts({ invited: [email] }))).toBe(true);
    for (const email of ["jo@notacme.com", "jo@acme.com.evil.example", "acme.com@x.example", null]) expect(matches(acme, facts({ invited: [email] }))).toBe(false);
    expect(matches(acme, facts({ invited: null }))).toBe(false);
    // Rules keep a domain in its DNS form; an invitation may not.
    expect(matches({ kind: "domain", domains: ["xn--bcher-kva.example"] }, facts({ invited: ["jo@Bücher.example"] }))).toBe(true);
  });

  it("a title has the word or phrase in it, whatever its case, spacing or letter forms", () => {
    const words: RuleCondition = { kind: "title", words: ["Board  meeting", "1:1"] };
    for (const title of ["Q4 BOARD MEETING", "board\n meeting", "Ada 1:1 Jo", "Ｂｏａｒｄ meeting"]) expect(matches(words, facts({ titles: ["x", title] }))).toBe(true);
    expect(matches(words, facts({ titles: ["Boarding"] }))).toBe(false);
    // Whole words, in any script that has them.
    const has = (word: string, title: string) => matches({ kind: "title", words: [word] }, facts({ titles: [title] }));
    for (const [word, title] of [["HR", "HR: review"], ["hr", "Go through (HR)"], ["C++", "About C++"], ["été", "L'été"], ["面试", "明天面试安排"]] as const) expect([word, title, has(word, title)]).toEqual([word, title, true]);
    for (const [word, title] of [["HR", "Through"], ["1:1", "11:15 stand-up"], ["ete", "Peter"], ["суд", "судьба"]] as const) expect([word, title, has(word, title)]).toEqual([word, title, false]);
  });

  it("no event is no event, not an event with nobody in it; an unknown condition holds", () => {
    expect(matches({ kind: "no_event" }, facts({ invited: null }))).toBe(true);
    expect(matches({ kind: "no_event" }, facts({ invited: [] }))).toBe(false);
    expect(matches({ kind: "moon" } as never, facts())).toBe(true);
  });

  it("the strictest wins, the oldest of equals", () => {
    const at = new Date("2026-12-01T00:00:00Z");
    const made = (id: string, action: RuleAction): RecordingRule => ({ id, action, when: { kind: "no_event" }, updatedAt: at }) as unknown as RecordingRule;
    const pick = (...rules: RecordingRule[]) => strictest(rules, facts({ invited: null }), { startedAt: null }, new Map())?.id ?? null;
    expect(pick(made("w", "warn"), made("b", "block"), made("c", "confirm"), made("b2", "block"))).toBe("b");
    expect(pick(made("c", "confirm"), made("w", "warn"))).toBe("c");
    expect(pick(made("w1", "warn"), made("w2", "warn"))).toBe("w1");
    expect(pick()).toBeNull();
  });
});

describe("what a rule does", () => {
  it("with none, everything is recorded as before", async () => {
    const meeting = await meetingWith(["jo@acme.com"]);
    expect(await check(meeting)).toBeNull();
    expect(await ways(meeting)).toEqual([201, 201]);
  });

  it("block: nothing of the meeting is taken, by any way, and none of it is kept", async () => {
    const made = await rule("block", { kind: "domain", domains: ["acme.com"] }, "Ask legal first.");
    const meeting = await meetingWith([OWNER.subjectId, "jo@acme.com"]);
    expect(await check(meeting)).toEqual({ ruleId: made.id, action: "block", message: "Ask legal first.", version: made.updatedAt });
    expect(await ways(meeting)).toEqual(["recording_blocked", "recording_blocked"]);
    const refused = await upload(meeting);
    expect(refused.status).toBe(409);
    expect(refused.body.error?.details.rule).toEqual({ ruleId: made.id, action: "block", message: "Ask legal first.", version: made.updatedAt });
    world.env.MEETING_SESSION = {} as DurableObjectNamespace;
    expect((await live(meeting)).body.error?.code).toBe("recording_blocked");
    delete world.env.MEETING_SESSION;
    expect(world.audio.objects.size).toBe(0);
    expect([world.database.count("kg_audio_chunks"), world.database.count("kg_transcript_segments")]).toEqual([0, 0]);
    // A block cannot be confirmed away.
    expect((await confirm(meeting, made)).body.data.rule.action).toBe("block");
    // Others are recorded, and Stop is never refused.
    expect((await upload(await meetingWith(["jo@other.example"]))).status).toBe(201);
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).status).toBe(202);
  });

  it("warn says so, and takes everything", async () => {
    const made = await rule("warn", { kind: "title", words: ["interview"] });
    const meeting = await meetingWith([], "Interview with Jo");
    expect(await check(meeting)).toEqual({ ruleId: made.id, action: "warn", message: null, version: made.updatedAt });
    expect(await ways(meeting)).toEqual([201, 201]);
  });

  it("confirm waits for the member, who is remembered", async () => {
    const made = await rule("confirm", { kind: "no_event" }, "Everyone agreed?");
    await rule("warn", { kind: "no_event" }, "Mind the plants.");
    const meeting = await meetingWith(null);
    expect(await ways(meeting)).toEqual(["recording_unconfirmed", "recording_unconfirmed"]);
    expect((await confirm(meeting, made, VIEWER)).status).toBe(404);
    expect((await confirm(meeting, { ...made, id: "rul_nope" })).status).toBe(422);
    expect((await confirm(meeting, { ...made, updatedAt: "nope" })).status).toBe(422);
    // What applies then is the next strictest.
    expect((await confirm(meeting, made)).body.data.rule).toMatchObject({ action: "warn", message: "Mind the plants." });
    expect(await ways(meeting)).toEqual([201, 201]);
    expect(world.database.db.prepare("SELECT confirmed_by FROM kw_rule_confirmations").all()).toEqual([{ confirmed_by: OWNER.subjectId }]);
    // For that meeting only.
    expect((await upload(await meetingWith(null))).body.error?.code).toBe("recording_unconfirmed");
  });

  it("a confirmation given before the rule changed is asked for again, but not in the middle of a recording", async () => {
    const made = await rule("confirm", { kind: "no_event" });
    const [idle, recording] = [await meetingWith(null), await meetingWith(null)];
    for (const meeting of [idle, recording]) await confirm(meeting, made);
    expect((await upload(recording)).status).toBe(201);
    world.database.db.prepare("UPDATE kw_rules SET updated_at = ?").run(later(5_000));
    expect(await check(idle)).toMatchObject({ action: "confirm" });
    expect(await check(recording)).toBeNull();
    expect((await upload(recording, 1)).status).toBe(201);
    // The words the member read are the ones confirmed: not another wording since.
    expect((await confirm(idle, made)).body.data.rule).toMatchObject({ action: "confirm" });
    expect((await upload(idle)).body.error?.code).toBe("recording_unconfirmed");
  });

  it("a recording under way that comes to fit a rule by its title goes on when it asks, and ends when it blocks", async () => {
    await rule("confirm", { kind: "title", words: ["interview"] });
    const meeting = await meetingWith([]);
    expect((await upload(meeting)).status).toBe(201);
    world.database.db.prepare("UPDATE kp_pages SET title = 'Interview with Jo'").run();
    // An answer that allows is used for a minute: ask after it.
    const db = world.env.PLATFORM_DB!;
    const found = await createMeetingsRepository(createSqlExecutor(db)).getMeetingById(ORG_A, uuidOf(meeting.id));
    if (!found.ok) throw new Error("gone");
    expect(found.value.title).toBe("Interview with Jo");
    expect(await mayRecord(db, found.value, false, Date.now() + 61_000)).toBeNull();
    await rule("block", { kind: "title", words: ["interview"] });
    expect(await mayRecord(db, found.value, false, Date.now() + 122_000)).toMatchObject({ action: "block" });
  });
});

describe("people from outside", () => {
  it("are those who are neither members nor on a verified domain", async () => {
    const db = world.database.db;
    const now = new Date().toISOString();
    const user = (n: number, email: string, org: string, status = "active") => {
      const id = `00000000-0000-4000-8000-0000000000${n}`;
      db.prepare("INSERT INTO identity_users (id, email, email_lower) VALUES (?, ?, ?)").run(id, email, email.toLowerCase());
      db.prepare("INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(org, org, org, org);
      db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id, status) VALUES (?, ?, ?, ?)").run(crypto.randomUUID(), org, `usr_${id.replace(/-/g, "")}`, status);
    };
    user(11, "Ada@home.example", ORG_A);
    user(12, "left@home.example", ORG_A, "removed");
    user(13, "elsewhere@home.example", ORG_B);
    const domain = (name: string, org: string, verified: string | null) =>
      db.prepare("INSERT INTO identity_org_domains (id, org_id, domain, token, verified_at, created_by, created_at, updated_at) VALUES (?, ?, ?, 't', ?, 'u', ?, ?)").run(crypto.randomUUID(), org, name, verified, now, now);
    domain("ours.example", ORG_A, now);
    domain("claimed.example", ORG_A, null);
    domain("theirs.example", ORG_B, now);
    await rule("block", { kind: "outside" });

    const verdict = async (...emails: Array<string | null>) => ((await check(await meetingWith(emails))) === null ? "inside" : "outside");
    expect(await verdict()).toBe("inside");
    expect(await verdict("ada@HOME.example", "new.hire@ours.example")).toBe("inside");
    for (const email of ["left@home.example", "elsewhere@home.example", "x@claimed.example", "x@theirs.example", "x@sub.ours.example", "x@gmail.com", null]) {
      expect([email, await verdict("ada@home.example", email)]).toEqual([email, "outside"]);
    }
    // A member may be invited at the address of the calendar they connected.
    const calendar = (org: string, n: number, email: string, status = "active") =>
      db.prepare("INSERT INTO integrations_calendar_accounts (id, org_id, subject_id, provider, status, account_email) VALUES (?, ?, ?, 'google', ?, ?)").run(crypto.randomUUID(), org, `usr_000000000000400080000000000000${n}`, status, email);
    calendar(ORG_A, 11, "Ada@personal.example");
    calendar(ORG_A, 12, "left@personal.example");
    calendar(ORG_B, 13, "elsewhere@personal.example");
    expect(await verdict("ada@personal.example")).toBe("inside");
    for (const email of ["left@personal.example", "elsewhere@personal.example"]) expect([email, await verdict(email)]).toEqual([email, "outside"]);
    // A list as long as a meeting keeps may have been cut.
    expect(await verdict(...Array.from({ length: 99 }, (_, i) => `p${i}@ours.example`))).toBe("inside");
    expect(await verdict(...Array.from({ length: 100 }, (_, i) => `p${i}@ours.example`))).toBe("outside");
    // Without an event there is nobody to judge: that is the other rule's.
    expect(await check(await meetingWith(null))).toBeNull();
  });
});

describe("a rule made while it records", () => {
  it("holds within a minute, and its end at once", async () => {
    const db = world.env.PLATFORM_DB!;
    const meeting = await meetingWith(["jo@acme.com"]);
    expect((await upload(meeting)).status).toBe(201);
    const read = async () => {
      const found = await createMeetingsRepository(createSqlExecutor(db)).getMeetingById(ORG_A, uuidOf(meeting.id));
      if (!found.ok) throw new Error("gone");
      return found.value;
    };
    const now = Date.now();
    expect(await mayRecord(db, await read(), false, now)).toBeNull();
    const made = await rule("block", { kind: "domain", domains: ["acme.com"] });
    expect(await mayRecord(db, await read(), false, now + 59_000)).toBeNull();
    expect(await mayRecord(db, await read(), false, now + 60_000)).toMatchObject({ action: "block" });
    expect((await upload(meeting, 1)).body.error?.code).toBe("recording_blocked");
    await world.call("DELETE", `/recording-rules/${made.id}`);
    expect((await upload(meeting, 1)).status).toBe(201);
  });

  it("rules that cannot be read refuse for now, and nothing is kept", async () => {
    const meeting = await meetingWith(["jo@acme.com"]);
    world.database.intercept = (query) => {
      if (query.includes("kw_rules")) throw new Error("d1 down");
    };
    expect([(await upload(meeting)).status, (await device(meeting)).status]).toEqual([503, 503]);
    expect((await world.call("GET", `/meetings/${meeting.id}/recording-check`)).status).toBe(503);
    world.database.intercept = null;
    expect(world.audio.objects.size).toBe(0);
    expect((await upload(meeting)).status).toBe(201);
  });
});

describe("the rules' routes", () => {
  it("are an owner's and an admin's; to anyone else there are none", async () => {
    const made = await rule("block", { kind: "outside" });
    for (const actor of [BUILDER, VIEWER, OUTSIDER]) {
      expect((await world.call("GET", "/recording-rules", { actor })).status).toBe(404);
      expect((await add({ action: "warn", when: { kind: "outside" } }, actor)).status).toBe(404);
      expect((await world.call("PATCH", `/recording-rules/${made.id}`, { actor, body: { action: "warn" } })).status).toBe(404);
      expect((await world.call("DELETE", `/recording-rules/${made.id}`, { actor })).status).toBe(404);
    }
    const agent = { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef", "x-internal-caller": "mcp-worker" };
    expect((await world.call("GET", "/recording-rules", { headers: agent })).status).toBe(404);
    expect(isAgentRoute("POST", ["mtg_1", "recording-check"])).toBe(false);
    expect((await add({ action: "warn", when: { kind: "no_event" } }, ADMIN)).status).toBe(201);
    const listed = (await world.call("GET", "/recording-rules", { actor: ADMIN })).body.data.rules as PublicRecordingRule[];
    expect(listed.map((r) => [r.action, r.updatedBy])).toEqual([["block", OWNER.subjectId], ["warn", ADMIN.subjectId]]);
  });

  it("are one workspace's: another's owner neither sees nor changes them", async () => {
    const made = await rule("block", { kind: "no_event" });
    const other = { actor: OUTSIDER, org: ORG_B_PUBLIC };
    expect((await world.call("GET", "/recording-rules", other)).body.data.rules).toEqual([]);
    expect((await world.call("PATCH", `/recording-rules/${made.id}`, { ...other, body: { action: "warn" } })).status).toBe(404);
    expect((await world.call("DELETE", `/recording-rules/${made.id}`, other)).status).toBe(404);
    expect(world.database.count("kw_rules")).toBe(1);
  });

  it("take what a rule can be, cleaned, and refuse the rest", async () => {
    expect((await rule("block", { kind: "domain", domains: ["@Acme.com", "acme.com", "jo@Beta.example", "bücher.example"] })).when).toEqual({
      kind: "domain", domains: ["acme.com", "beta.example", "xn--bcher-kva.example"],
    });
    expect((await rule("warn", { kind: "title", words: ["  Board \n meeting ", "HR"] })).when).toEqual({ kind: "title", words: ["Board meeting", "HR"] });
    for (const bad of ["acme", "", "acme.com/x", "acme.com:80", "http://acme.com", "a b.com", "10.0.0.1", "-a.com", 7, null]) expect([bad, readDomain(bad)]).toEqual([bad, null]);
    for (const body of [
      {},
      { action: "deny", when: { kind: "outside" } },
      { action: "warn" },
      { action: "warn", when: { kind: "moon" } },
      { action: "warn", when: { kind: "domain", domains: [] } },
      { action: "warn", when: { kind: "domain", domains: ["acme.com", "nope"] } },
      { action: "warn", when: { kind: "title", words: [" "] } },
      { action: "warn", when: { kind: "title", words: ["a".repeat(81)] } },
      { action: "warn", when: { kind: "title", words: Array.from({ length: 51 }, (_, i) => `w${i}`) } },
      { action: "warn", when: { kind: "outside" }, message: "a".repeat(501) },
    ]) {
      expect((await add(body)).status).toBe(422);
    }
    expect(world.database.count("kw_rules")).toBe(2);
  });

  it("a workspace has 50 at most", async () => {
    for (let i = 0; i < 50; i += 1) await rule("warn", { kind: "no_event" });
    expect((await add({ action: "warn", when: { kind: "no_event" } })).status).toBe(409);
  });

  it("every change is in the audit log, with who made it; a change to nothing is none", async () => {
    const made = await rule("block", { kind: "domain", domains: ["acme.com"] }, "No.");
    const patch = (body: Record<string, unknown>, actor: Actor = OWNER) => world.call("PATCH", `/recording-rules/${made.id}`, { body, actor });
    expect((await patch({ action: "block", message: "No." })).status).toBe(200);
    const changed = (await patch({ action: "warn" }, ADMIN)).body.data.rule as PublicRecordingRule;
    expect(changed).toMatchObject({ action: "warn", when: made.when, message: "No." });
    expect(changed.updatedBy).toBe(ADMIN.subjectId);
    const gone = await Promise.all([1, 2].map(() => world.call("DELETE", `/recording-rules/${made.id}`)));
    expect(gone.map((r) => r.status)).toEqual([200, 200]);
    expect((await patch({ action: "warn" })).status).toBe(404);
    const entries = world.database.db
      .prepare("SELECT a.category, a.description, e.actor_id FROM events_audit_entries a JOIN events_event_log e ON e.id = a.event_id ORDER BY a.rowid")
      .all();
    expect(entries).toEqual([
      { category: "security", description: "Added a recording rule: do not record meetings with someone at acme.com", actor_id: OWNER.subjectId },
      { category: "security", description: "Changed a recording rule: warn before recording meetings with someone at acme.com", actor_id: ADMIN.subjectId },
      { category: "security", description: "Deleted a recording rule: warn before recording meetings with someone at acme.com", actor_id: OWNER.subjectId },
    ]);
    expect(describeRule({ action: "confirm", when: { kind: "title", words: ["a", "b", "c", "d", "e"] } })).toBe('ask for a confirmation before recording meetings with "a, b, c and 2 more" in the title');
  });
});
