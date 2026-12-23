// KW-5: with numbers hidden, no way into the transcript stores one.

import type { GetMeetingPrefsResponse, PublicMeeting } from "@saas/contracts/meetings";
import { ADMIN, BUILDER, createWorld, ORG_B, OWNER, VIEWER, type Actor, type World } from "./harness.js";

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

const CARD = "4242 4242 4242 4242";
const set = (body: Record<string, unknown>, actor: Actor = OWNER) => world.call("PATCH", "/meeting-prefs", { body, actor });
const create = async (actor: Actor = OWNER) => (await world.call("POST", "/meetings", { body: { title: "Standup" }, actor })).body.data.meeting as PublicMeeting;
/** The test transcriber reads a chunk's bytes as its words, `|` between segments. */
const upload = async (meeting: PublicMeeting, seq: number, words: string, actor: Actor = OWNER) => {
  const res = await world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, { actor, bytes: words, headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } });
  await world.settle();
  return res.status;
};
const device = (meeting: PublicMeeting, seq: number, texts: string[], actor: Actor = OWNER) =>
  world.call("PUT", `/meetings/${meeting.id}/transcript/device/${seq}`, {
    actor, body: { durationMs: 30000, segments: texts.map((text, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900, text })) },
  });
const texts = () => (world.database.db.prepare("SELECT text FROM kg_transcript_segments ORDER BY meeting_id, seq").all() as Array<{ text: string }>).map((row) => row.text);
/** Every text in the database, whatever its table. */
function everything(): string {
  const db = world.database.db;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_idx' AND name NOT LIKE '%_data'").all() as Array<{ name: string }>;
  return tables.map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).join("\n");
}

describe("every way in", () => {
  it("off, which is how it begins, nothing changes", async () => {
    await upload(await create(), 0, `my card is ${CARD}`);
    expect(texts()).toEqual([`my card is ${CARD}`]);
  });

  it("a chunk, and one on the device: also a number cut by the chunk's end", async () => {
    await set({ hideNumbers: true });
    const meeting = await create();
    expect(await upload(meeting, 0, `my card is 4242 4242 | 4242 | 4242. ok | it is 4242 4242`)).toBe(201);
    expect(await upload(meeting, 1, `4242 4242, yes`)).toBe(201);
    expect((await device(meeting, 2, ["IBAN DE89 3704 0044", "0532 0130 00", "call 415 555 0123"])).status).toBe(201);
    expect(texts()).toEqual(["my card is [card number]", ". ok", "it is [number]", "[number], yes", "IBAN [bank account]", "call [phone number]"]);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    await world.settle();
    expect(everything()).not.toMatch(/4242|3704|0123/);
  });

  it("an import, also where the caller's number is their name", async () => {
    await set({ hideNumbers: true });
    const res = await world.call("POST", "/meeting-imports", { body: { text: `WEBVTT\n\n00:01.000 --> 00:02.000\n<v +1 415 555 0123>Hi, it's jo@acme.com\n\n00:05.000 --> 00:06.000\n<v Ada>And ${CARD}` } });
    expect(res.status).toBe(201);
    expect(texts()).toEqual(["Hi, it's [email address]", "And [card number]"]);
    expect(world.database.db.prepare("SELECT name FROM kg_meeting_speakers ORDER BY rowid").all()).toEqual([{ name: "[phone number]" }, { name: "Ada" }]);
    expect(everything()).not.toMatch(/4242|555 0123|jo@acme/);
  });

  it("while it cannot be read whether to, nothing is stored", async () => {
    const meeting = await create();
    world.database.intercept = (query) => {
      if (query.includes("hide_numbers")) throw new Error("d1 down");
    };
    await upload(meeting, 0, CARD);
    expect((await device(meeting, 1, [CARD])).status).toBe(503);
    expect((await world.call("POST", "/meeting-imports", { body: { text: `Ada: ${CARD}` } })).status).toBe(503);
    expect(texts()).toEqual([]);
    world.database.intercept = null;
    await set({ hideNumbers: true });
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    await world.settle();
    expect(texts()).toEqual(["[card number]"]);
  });
});

describe("whose it is", () => {
  it("who made the meeting or who records it: either is enough, from the first chunk", async () => {
    await set({ hideNumbers: true }, BUILDER);
    const [theirs, ours, neither] = [await create(BUILDER), await create(), await create()];
    await device(theirs, 0, [CARD], OWNER);
    await device(ours, 0, [CARD], BUILDER);
    expect(texts()).toEqual(["[card number]", "[card number]"]);
    await device(neither, 0, [CARD]);
    expect(texts()).toContain(CARD);
  });

  it("the workspace's holds for everyone, is an admin's to choose, and is in the audit log", async () => {
    for (const actor of [BUILDER, VIEWER]) expect((await set({ workspaceHideNumbers: true }, actor)).status).toBe(404);
    expect((await set({ workspaceHideNumbers: "yes" })).status).toBe(422);
    expect((await set({ hideNumbers: 1 })).status).toBe(422);
    world.database.db.prepare("INSERT INTO kg_workspace_prefs (org_id, hide_numbers) VALUES (?, 1)").run(ORG_B);
    await device(await create(), 0, [CARD]);
    expect(texts()).toEqual([CARD]);
    expect((await set({ workspaceHideNumbers: true }, ADMIN)).status).toBe(200);
    const seen = (await world.call("GET", "/meeting-prefs", { actor: BUILDER })).body.data as GetMeetingPrefsResponse;
    expect([seen.prefs.hideNumbers, seen.workspace?.hideNumbers]).toEqual([false, true]);
    await device(await create(BUILDER), 0, [CARD], BUILDER);
    // What was stored before stays as it is.
    expect(texts().sort()).toEqual([CARD, "[card number]"].sort());
    expect(world.database.db.prepare("SELECT description FROM events_audit_entries").all()).toEqual([{ description: "Turned hiding card, bank and ID numbers in transcripts on" }]);
  });
});
