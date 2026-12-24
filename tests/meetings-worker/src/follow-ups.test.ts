// KX-2: a member's draft of the message that follows a meeting.

import { isEmailAddress, type FollowUpDraft, type GetFollowUpResponse } from "@saas/contracts/follow-ups";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { plainFollowUp, readFollowUp } from "@meetings-worker/follow-up/compose";
import { NotesModelError } from "@meetings-worker/llm/model";
import { sweep } from "@meetings-worker/sweeper";
import { ADMIN, BUILDER, createWorld, ORG_A, ORG_B_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
const quiet = ["warn", "info"] as const;
const saved = quiet.map((level) => Reflect.get(console, level) as unknown);
let warned: string[];
beforeEach(() => {
  world = createWorld();
  warned = [];
  Reflect.set(console, "info", () => undefined);
  Reflect.set(console, "warn", (line: string) => warned.push(line));
});
afterEach(() => {
  world.close();
  quiet.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

const EVENT = {
  provider: "google", eventId: "e1", title: "Launch", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", ownAddress: "me@work.example",
  attendees: [{ name: "Me", email: "Me@work.example" }, { name: "Gina  Guest", email: "Gina@elsewhere.example" }, { name: null, email: "gina@elsewhere.example" }, { name: "Room", email: null }, { name: "Bad", email: "a@b.example, c@d.example" }],
};
const NOTES = ["## Summary", "We ship on Friday.", "## Decisions", "- Ship the beta", "## Action items", "- Ana — write the post", "- Unassigned — book a room"];

function put(pageId: string, lines: readonly string[] = NOTES): void {
  world.pages.blocks.set(pageId, lines.map((line) => {
    const [, hashes, rest] = /^(#*)\s*(?:- )?(.*)$/.exec(line)!;
    const type = hashes ? "heading" : line.startsWith("- ") ? "bulletListItem" : "paragraph";
    return { id: crypto.randomUUID(), type, props: hashes ? { level: hashes.length } : {}, content: [{ type: "text", text: rest!, styles: {} }] };
  }));
}
async function page(body: Record<string, unknown> = { title: "Launch" }, actor: Actor = OWNER): Promise<PublicMeeting> {
  const meeting = (await world.call("POST", "/meetings", { body, actor })).body.data.meeting as PublicMeeting;
  put(meeting.pageId);
  return meeting;
}
const write = (pageId: string, body: Record<string, unknown> = {}, actor: Actor = OWNER) => world.call("POST", "/follow-ups", { body: { pageId, ...body }, actor });
const read = async (pageId: string, actor: Actor = OWNER) => (await world.call("GET", `/follow-ups?pageId=${pageId}`, { actor })).body.data as GetFollowUpResponse;
const answer = (markdown: string) => void (world.notes.behaviour = { kind: "markdown", markdown });
const rows = () => world.database.count("kx_drafts");

describe("writing one", () => {
  it("is from the page's notes, never the transcript, and is the member's to change", async () => {
    const m = await page();
    world.database.db.prepare("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) VALUES (?, 0, ?, 0, 1, 'them', 'said in confidence')").run(uuidOf(m.id), ORG_A);
    answer("Subject: The launch\n\nHi all,\n\nWe ship **on Friday** [00:41](#t=00:41).\n\n\n\nBest,\nAda");
    const res = await write(m.pageId, { name: "Ada" });
    expect(res.status).toBe(201);
    const draft = res.body.data.draft as FollowUpDraft;
    expect(draft).toMatchObject({ pageId: m.pageId, to: [], subject: "The launch", body: "Hi all,\n\nWe ship on Friday.\n\nBest,\nAda", source: "model" });
    expect(Date.parse(draft.expiresAt) - Date.parse(draft.createdAt)).toBe(30 * 86_400_000);
    const [prompt] = world.notes.inputs;
    expect(prompt!.user).toContain("We ship on Friday.");
    expect(prompt!.user).toContain("Sender: Ada");
    expect(JSON.stringify(prompt)).not.toContain("said in confidence");

    const changed = await world.call("PATCH", `/follow-ups/${draft.id}`, { body: { to: ["gina@elsewhere.example"], subject: "Launch\r\nBcc: x@y.example", body: "Mine\r\nnow  " } });
    expect(changed.body.data.draft).toMatchObject({ to: ["gina@elsewhere.example"], subject: "Launch Bcc: x@y.example", body: "Mine\nnow  " });
    expect((await read(m.pageId)).draft).toEqual(changed.body.data.draft);
    // The page has none of it.
    expect(JSON.stringify(world.pages.blocks.get(m.pageId))).not.toContain("Mine");
    expect(world.pages.calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/readable-pages") && !c.path.endsWith("/pages"))).toEqual([]);
  });

  it("again takes the draft's place and keeps who the member had put in", async () => {
    const m = await page();
    const first = (await write(m.pageId, { plain: true })).body.data.draft as FollowUpDraft;
    await world.call("PATCH", `/follow-ups/${first.id}`, { body: { to: ["a@b.example", "a@b.example"] } });
    const second = (await write(m.pageId, { plain: true })).body.data.draft as FollowUpDraft;
    expect(second.id).not.toBe(first.id);
    expect(second.to).toEqual(["a@b.example"]);
    expect(rows()).toBe(1);
    expect((await world.call("PATCH", `/follow-ups/${first.id}`, { body: { subject: "x" } })).status).toBe(404);
  });

  it("needs no model: where there is none, or AI notes are off, it is put together from the notes", async () => {
    const m = await page();
    const body = 'Hi all,\n\nHere are the notes from "Notes".\n\nWe ship on Friday.\n\nDecided:\n- Ship the beta\n\nNext steps:\n- Ana: write the post\n- book a room\n\nThanks,\nAda';
    delete world.env.NOTES_MODEL;
    expect((await write(m.pageId, { name: "Ada" })).body.data.draft).toMatchObject({ source: "plain", subject: "Notes: Notes", body });
    world.env.NOTES_MODEL = world.notes;
    expect((await world.call("PATCH", "/meeting-prefs", { body: { workspaceAiNotes: false } })).status).toBe(200);
    expect((await write(m.pageId, { name: "Ada" })).body.data.draft).toMatchObject({ source: "plain", body });
    expect(world.notes.inputs).toEqual([]);
  });

  it("says so when the model fails, keeps the draft there was, and logs no words", async () => {
    const m = await page();
    const first = (await write(m.pageId, { plain: true })).body.data.draft as FollowUpDraft;
    world.notes.behaviour = { kind: "throw", error: new NotesModelError("refusal", "no", null, { model: "m", inputTokens: 5, outputTokens: 2 }) };
    const res = await write(m.pageId);
    expect([res.status, res.body.error?.code, res.body.error?.details.reason]).toEqual([502, "follow_up_failed", "refusal"]);
    answer("Subject: only that");
    expect((await write(m.pageId)).status).toBe(502);
    expect((await read(m.pageId)).draft).toEqual(first);
    expect(warned.join()).not.toMatch(/Friday|Launch/);
    const usage = world.database.db.prepare("SELECT metadata FROM metering_usage_records").all() as Array<{ metadata: string }>;
    expect(usage).toHaveLength(2);
    expect(JSON.stringify(usage)).not.toContain(m.pageId);
  });

  it("refuses a page with nothing on it, and a body that is not one", async () => {
    const m = await page();
    put(m.pageId, []);
    expect((await write(m.pageId)).body.error?.code).toBe("nothing_to_write_from");
    for (const body of [{ pageId: "x" }, { pageId: m.pageId, name: 1 }, { pageId: m.pageId, plain: "yes" }]) expect((await world.call("POST", "/follow-ups", { body })).status).toBe(422);
    put(m.pageId);
    const { id } = (await write(m.pageId, { plain: true })).body.data.draft as FollowUpDraft;
    for (const body of [{ to: "a@b.example" }, { to: ["Ada <a@b.example>"] }, { to: Array.from({ length: 51 }, (_, i) => `a${i}@b.example`) }, { subject: "x".repeat(201) }, { body: "x".repeat(20_001) }]) {
      expect((await world.call("PATCH", `/follow-ups/${id}`, { body })).status).toBe(422);
    }
    // Every character escaped is still a body it takes.
    expect((await world.call("PATCH", `/follow-ups/${id}`, { body: { body: "\u0001".repeat(20_000) } })).status).toBe(200);
  });
});

describe("whose it is", () => {
  it("is its member's alone, whoever else can open the page, owner and admin too", async () => {
    const m = await page({ title: "Launch", calendarEvent: EVENT }, BUILDER);
    const draft = (await write(m.pageId, { plain: true }, BUILDER)).body.data.draft as FollowUpDraft;
    for (const actor of [OWNER, ADMIN, VIEWER]) {
      expect(await read(m.pageId, actor)).toEqual({ draft: null, suggestions: [], sent: [] });
      expect((await world.call("PATCH", `/follow-ups/${draft.id}`, { actor, body: { subject: "x" } })).status).toBe(404);
      expect((await world.call("DELETE", `/follow-ups/${draft.id}`, { actor })).status).toBe(404);
    }
    // Theirs is another draft.
    expect((await write(m.pageId, { plain: true }, OWNER)).status).toBe(201);
    expect((await read(m.pageId, BUILDER)).draft).toEqual(draft);
    expect(rows()).toBe(2);
  });

  it("is not shown once the page is closed to them, and can still be deleted", async () => {
    const m = await page();
    const { id } = (await write(m.pageId, { plain: true })).body.data.draft as FollowUpDraft;
    world.pages.unreadable.add(m.pageId);
    expect((await world.call("GET", `/follow-ups?pageId=${m.pageId}`)).status).toBe(404);
    expect((await world.call("PATCH", `/follow-ups/${id}`, { body: { subject: "x" } })).status).toBe(404);
    expect((await write(m.pageId)).status).toBe(404);
    expect((await world.call("DELETE", `/follow-ups/${id}`)).status).toBe(200);
    expect(rows()).toBe(0);
  });

  it("is not for another workspace's people, an agent, a key, or someone signed out", async () => {
    const m = await page();
    expect((await write(m.pageId, {}, OUTSIDER)).status).toBe(404);
    expect((await world.call("GET", `/follow-ups?pageId=${m.pageId}`, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(404);
    expect((await world.call("GET", `/follow-ups?pageId=${m.pageId}`, { headers: { "x-agent-connection-id": `agc_${"0".repeat(32)}`, "x-internal-caller": "mcp-worker" } })).status).toBe(404);
    expect((await write(m.pageId, {}, { ...OWNER, subjectType: "service_principal" })).status).toBe(404);
    expect((await world.call("GET", `/follow-ups?pageId=${m.pageId}`, { actor: null })).status).toBe(401);
    expect((await world.call("PUT", "/follow-ups")).status).toBe(405);
    // KX-3's routes: one they never had, and no others.
    const send = { provider: "google", from: "me@work.example", updatedAt: "2026-12-23T10:00:00.000Z" };
    expect((await world.call("POST", `/follow-ups/fup_${"0".repeat(32)}/send`, { body: send })).status).toBe(404);
    expect((await world.call("POST", `/follow-ups/fup_${"0".repeat(32)}/other`, { body: send })).status).toBe(404);
  });

  it("suggests who was invited, to the member whose event it is, and puts no one in", async () => {
    const m = await page({ title: "Launch", calendarEvent: EVENT });
    expect((await write(m.pageId, { plain: true })).body.data.draft.to).toEqual([]);
    expect((await read(m.pageId)).suggestions).toEqual([{ name: "Gina Guest", email: "gina@elsewhere.example" }]);
    expect((await read(m.pageId, ADMIN)).suggestions).toEqual([]);
  });
});

it("is kept 30 days, and goes with a page deleted for good", async () => {
  const m = await page();
  const other = await page({ title: "Other" });
  await write(m.pageId, { plain: true });
  await write(other.pageId, { plain: true });
  world.database.db.exec("PRAGMA foreign_keys = OFF");
  world.database.db.prepare("DELETE FROM kp_pages WHERE id = ?").run(uuidOf(other.pageId));
  const onTheHour = new Date();
  onTheHour.setUTCMinutes(0);
  await sweep(world.env, () => onTheHour);
  expect(rows()).toBe(1);
  world.database.db.prepare("UPDATE kx_drafts SET expires_at = ?").run("2026-01-01T00:00:00.000Z");
  expect((await read(m.pageId)).draft).toBeNull();
  await sweep(world.env, () => onTheHour);
  expect(rows()).toBe(0);
});

describe("the words", () => {
  it("read a subject however the model marked it, and do without one", () => {
    expect(readFollowUp("**Subject:** Plan\n\n# Hi\n- [ ] do [this](https://x.example)", "T")).toEqual({ subject: "Plan", body: "Hi\n- do this" });
    expect(readFollowUp("Hi all,\nnotes", "T")).toEqual({ subject: "Notes: T", body: "Hi all,\nnotes" });
    expect(readFollowUp("Subject: x", "T")).toBeNull();
  });

  it("are the page's own where it has no sections, cut at a word", () => {
    const long = plainFollowUp({ title: "", notes: "word ".repeat(900), name: null })!;
    expect(long.body).toMatch(/^Hi all,\n\nHere are the notes\.\n\nword .* word…\n\nThanks$/s);
    expect(long.body.length).toBeLessThan(2_100);
    expect(plainFollowUp({ title: "T", notes: " \n", name: null })).toBeNull();
    expect(plainFollowUp({ title: "T", notes: "## Decisions\n- None recorded\n\n## Action items\n- None", name: null })!.body).not.toContain("Decided");
  });
});

it("an address is one address", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.com", "ü@example.org"]) expect(isEmailAddress(ok)).toBe(true);
  for (const no of ["", "a@b", "a b@c.de", "a@b.co,c@d.ef", "a@b.co\nBcc:x@y.zz", "<a@b.co>", "a@@b.co", 5, null]) expect(isEmailAddress(no)).toBe(false);
});
