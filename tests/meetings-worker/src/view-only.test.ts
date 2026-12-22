// keeper-teams KT-2 review: everyone in the workspace opens the pages of an
// open teamspace, and only its people change them. A meeting is its page, so
// a member who may only read the page reads the meeting and writes nothing
// to it.

import { createWorld, uuidOf, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const hex = () => crypto.randomUUID().replace(/-/g, "");
const audio = { bytes: "x", headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } };

async function meeting(): Promise<{ id: string; pageId: string }> {
  const res = await world.call("POST", "/meetings", { body: { title: "Standup" } });
  expect(res.status).toBe(201);
  return res.body.data.meeting;
}
const state = (id: string) => (world.database.db.prepare(`SELECT state FROM kg_meetings WHERE id = ?`).get(uuidOf(id)) as { state: string }).state;

function writes(id: string): Array<[string, () => Promise<{ status: number }>]> {
  return [
    ["audio", () => world.call("PUT", `/meetings/${id}/audio/0`, audio)],
    ["device transcript", () => world.call("PUT", `/meetings/${id}/transcript/device/0`, { body: { durationMs: 30000, segments: [{ startMs: 0, endMs: 1000, text: "hi" }] } })],
    ["template", () => world.call("PATCH", `/meetings/${id}`, { body: { templateId: null } })],
    ["enhance", () => world.call("POST", `/meetings/${id}/enhance`, { body: {} })],
    ["stop", () => world.call("POST", `/meetings/${id}/stop`)],
  ];
}

it("reads the meeting and its transcript, and every write answers 404", async () => {
  const made = await meeting();
  world.pages.viewOnly.add(made.pageId);
  expect((await world.call("GET", `/meetings/${made.id}`)).status).toBe(200);
  expect((await world.call("GET", `/meetings/${made.id}/transcript`)).status).toBe(200);
  const before = state(made.id);
  for (const [name, write] of writes(made.id)) expect([name, (await write()).status]).toEqual([name, 404]);
  expect(state(made.id)).toBe(before);
  expect(world.audio.objects.size).toBe(0);
});

it("does not make a page of such a teamspace a meeting", async () => {
  const { pageId } = await meeting();
  world.pages.viewOnly.add(pageId);
  expect((await world.call("POST", "/meetings", { body: { id: `mtg_${hex()}`, pageId } })).status).toBe(404);
});

it("answers 503 when pages-worker cannot say, so a recording is kept and sent again", async () => {
  const made = await meeting();
  world.pages.failAccess = true;
  expect((await world.call("PUT", `/meetings/${made.id}/audio/0`, audio)).status).toBe(503);
  expect((await world.call("POST", `/meetings/${made.id}/stop`)).status).toBe(503);
});
