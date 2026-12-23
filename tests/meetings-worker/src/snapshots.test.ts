// KY-1: pictures of what a shared tab or window showed.

import type { PublicMeeting, PublicSnapshot } from "@saas/contracts/meetings";
import { SNAPSHOT_MAX_BYTES, SNAPSHOTS_MAX_PER_MEETING } from "@saas/contracts/meetings";
import { readWebp } from "@meetings-worker/snapshots/webp";
import { sweep } from "@meetings-worker/sweeper";
import { route } from "@meetings-worker/router";
import { ADMIN, BUILDER, createWorld, ORG_B_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

/** A lossy WebP's first bytes, for a picture of this size, and `padding` more. */
function webp(width = 1280, height = 720, padding = 40): Uint8Array {
  const bytes = new Uint8Array(30 + padding);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, bytes.byteLength - 8, true);
  bytes.set(new TextEncoder().encode("WEBPVP8 "), 8);
  view.setUint32(16, bytes.byteLength - 20, true);
  bytes.set([0, 0, 0, 0x9d, 0x01, 0x2a], 20);
  view.setUint16(26, width, true);
  view.setUint16(28, height, true);
  return bytes;
}

const HASH = "0123456789abcdef";
const make = async (title = "Demo", actor: Actor = OWNER) => (await world.call("POST", "/meetings", { body: { title }, actor })).body.data.meeting as PublicMeeting;
const add = (meeting: PublicMeeting, options: { atMs?: number | string; hash?: string; bytes?: Uint8Array; actor?: Actor; type?: string; org?: string } = {}) =>
  world.call("POST", `/meetings/${meeting.id}/snapshots?atMs=${options.atMs ?? 65_000}&hash=${options.hash ?? HASH}`, {
    bytes: options.bytes ?? webp(),
    actor: options.actor ?? OWNER,
    headers: { "content-type": options.type ?? "image/webp" },
    ...(options.org ? { org: options.org } : {}),
  });
const list = (meeting: PublicMeeting, actor: Actor = OWNER) => world.call("GET", `/meetings/${meeting.id}/snapshots`, { actor });
const shown = async (meeting: PublicMeeting, actor: Actor = OWNER) => (await list(meeting, actor)).body.data.snapshots as PublicSnapshot[];
const set = (body: Record<string, unknown>) => world.call("PATCH", "/meeting-prefs", { body });
const stop = async (meeting: PublicMeeting) => {
  await world.call("PUT", `/meetings/${meeting.id}/transcript/device/0`, { body: { durationMs: 60000, segments: [{ startMs: 0, endMs: 60000, text: "Here is the plan." }] } });
  await world.call("POST", `/meetings/${meeting.id}/stop`);
  await world.settle();
};
const fileIds = () => [...world.pages.files.keys()];

describe("keeping a picture", () => {
  it("makes a file of the page and lists it by the moment it was shown", async () => {
    const meeting = await make();
    const later = await add(meeting, { atMs: 125_000 });
    expect(later.status).toBe(201);
    expect(later.body.data.snapshot).toEqual({ id: expect.stringMatching(/^snp_[0-9a-f]{32}$/), url: expect.stringMatching(/^keeper:\/\/file\/file_[0-9a-f]{32}$/), atMs: 125_000, width: 1280, height: 720 });
    expect((await add(meeting, { atMs: 0 })).status).toBe(201);
    expect((await shown(meeting)).map((s) => s.atMs)).toEqual([0, 125_000]);
    const upload = world.pages.calls.find((c) => c.path.endsWith("/files"))!;
    expect(upload.path).toContain(meeting.pageId);
    // The member's own upload: pages-worker decides, and keeps their name.
    expect(upload.headers).toMatchObject({ "x-actor-subject-id": OWNER.subjectId, "content-type": "image/webp", "x-file-name": "Slide%2000-02-05.webp" });
    expect((await shown(meeting, VIEWER)).length).toBe(2);
  });

  it("refuses what is no still WebP of a fair size, and keeps nothing of it", async () => {
    const meeting = await make();
    const animated = webp();
    animated.set(new TextEncoder().encode("VP8X"), 12);
    animated[20] = 0x02;
    expect((await add(meeting, { type: "image/png" })).status).toBe(415);
    for (const bytes of [new TextEncoder().encode("<svg onload=alert(1)>".padEnd(60)), new Uint8Array(0), webp(1921, 10), webp(10, 4000), webp().subarray(0, 40), animated]) {
      expect((await add(meeting, { bytes })).status).toBe(422);
    }
    expect((await add(meeting, { bytes: webp(1280, 720, SNAPSHOT_MAX_BYTES) })).status).toBe(413);
    for (const atMs of ["-1", "1.5", "", "86400001", "0x10"]) expect((await add(meeting, { atMs })).status).toBe(422);
    for (const hash of ["", "XYZ", "0123", "g".repeat(16)]) expect((await add(meeting, { hash })).status).toBe(422);
    expect(fileIds()).toEqual([]);
    expect(world.database.count("kg_snapshots")).toBe(0);
  });

  it("is for who may change the page; agents and others find nothing", async () => {
    const meeting = await make();
    expect((await add(meeting, { actor: VIEWER })).status).toBe(404);
    expect((await add(meeting, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(404);
    world.pages.viewOnly.add(meeting.pageId);
    expect((await add(meeting, { actor: BUILDER })).status).toBe(404);
    world.pages.viewOnly.clear();
    const kept = (await add(meeting)).body.data.snapshot as PublicSnapshot;
    expect((await world.call("DELETE", `/meetings/${meeting.id}/snapshots/${kept.id}`, { actor: VIEWER })).status).toBe(404);
    world.pages.unreadable.add(meeting.pageId);
    expect((await list(meeting, VIEWER)).status).toBe(404);
    world.pages.unreadable.clear();
    const agent = await route(
      new Request(`https://meetings.internal/v1/organizations/org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa/meetings/${meeting.id}/snapshots`, {
        headers: { "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user", "x-agent-connection-id": `agc_${"1".repeat(32)}`, "x-internal-caller": "mcp-worker" },
      }),
      world.env,
    );
    expect(agent.status).toBe(404);
  });

  it("stops at a hundred", async () => {
    const meeting = await make();
    for (let i = 0; i < SNAPSHOTS_MAX_PER_MEETING; i += 1) expect((await add(meeting, { atMs: i * 5000 })).status).toBe(201);
    const refused = await add(meeting, { atMs: 900_000 });
    expect([refused.status, refused.body.error?.code]).toEqual([409, "snapshot_limit_reached"]);
    expect(fileIds()).toHaveLength(SNAPSHOTS_MAX_PER_MEETING);
    // One taken away makes room.
    await world.call("DELETE", `/meetings/${meeting.id}/snapshots/${(await shown(meeting))[0]!.id}`);
    expect((await add(meeting, { atMs: 900_000 })).status).toBe(201);
  });
});

describe("what is switched off, or stopped", () => {
  it("keeps none where the workspace said no; those it has stay", async () => {
    const meeting = await make();
    await add(meeting);
    await set({ workspaceSnapshots: false });
    const refused = await add(meeting);
    expect([refused.status, refused.body.error?.code, refused.body.error?.details.setting]).toEqual([403, "turned_off_by_workspace", "snapshots"]);
    expect(await shown(meeting)).toHaveLength(1);
    await set({ workspaceSnapshots: true });
    expect((await add(meeting, { atMs: 1 })).status).toBe(201);
  });

  it("keeps none once the recording is over", async () => {
    const meeting = await make();
    await stop(meeting);
    expect((await add(meeting)).status).toBe(409);
    expect(fileIds()).toEqual([]);
  });

  it("keeps none of a meeting a rule does not let be recorded, or that someone in it stopped", async () => {
    await world.call("POST", "/recording-rules", { body: { action: "block", when: { kind: "title", words: ["hiring"] }, message: "Not these." } });
    const blocked = await add(await make("Hiring talk"));
    expect([blocked.status, blocked.body.error?.code]).toEqual([409, "recording_blocked"]);
    const meeting = await make();
    const { token } = (await world.call("POST", `/meetings/${meeting.id}/participant-link`)).body.data as { token: string };
    const asked = (stopIt: boolean) =>
      route(new Request(`https://meetings.internal/v1/public/recordings/${token}${stopIt ? "/stop" : ""}`, { method: stopIt ? "POST" : "GET", headers: { "x-internal-caller": "api-edge" } }), world.env);
    // The people in the meeting are told that pictures are kept, from the first one.
    expect(((await (await asked(false)).json()) as { data: object }).data).not.toHaveProperty("pictures");
    await add(meeting);
    expect(((await (await asked(false)).json()) as { data: object }).data).toMatchObject({ state: "recording", pictures: true });
    await asked(true);
    const stopped = await add(meeting);
    expect([stopped.status, stopped.body.error?.code]).toEqual([409, "recording_stopped"]);
    expect(fileIds()).toHaveLength(1);
  });

  it("asks again once the picture is in: what was switched off meanwhile is not kept", async () => {
    const meeting = await make();
    world.pages.onUpload = () => world.database.db.prepare("INSERT INTO kg_workspace_prefs (org_id, snapshots) VALUES (?, 0)").run("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const refused = await add(meeting);
    expect([refused.status, refused.body.error?.details.setting]).toEqual([403, "snapshots"]);
    expect(fileIds()).toEqual([]);
    expect(world.database.count("kg_snapshots")).toBe(0);
  });
});

describe("deleting", () => {
  it("takes one, with its file", async () => {
    const meeting = await make();
    const kept = (await add(meeting)).body.data.snapshot as PublicSnapshot;
    await add(meeting, { atMs: 1 });
    const other = await make("Other");
    expect((await world.call("DELETE", `/meetings/${other.id}/snapshots/${kept.id}`)).status).toBe(404);
    expect((await world.call("DELETE", `/meetings/${meeting.id}/snapshots/nonsense`)).status).toBe(404);
    expect((await world.call("DELETE", `/meetings/${meeting.id}/snapshots/${kept.id}`)).status).toBe(200);
    expect((await world.call("DELETE", `/meetings/${meeting.id}/snapshots/${kept.id}`)).status).toBe(404);
    expect((await shown(meeting)).map((s) => s.atMs)).toEqual([1]);
    expect(fileIds()).toHaveLength(1);
    expect(world.database.count("kg_snapshots")).toBe(1);
  });

  it("all go with the transcript, by hand and by retention", async () => {
    const [first, second] = [await make("First"), await make("Second")];
    for (const meeting of [first, second]) {
      await add(meeting);
      await stop(meeting);
    }
    expect((await world.call("DELETE", `/meetings/${first.id}/transcript`)).status).toBe(200);
    expect(await shown(first)).toEqual([]);
    expect(await shown(second)).toHaveLength(1);
    await set({ workspaceTranscriptDays: 1 });
    await sweep(world.env, () => new Date(Date.now() + 2 * 86_400_000));
    expect(await shown(second)).toEqual([]);
    expect(fileIds()).toEqual([]);
  });

  it("what fails is not shown, and is tried again", async () => {
    const meeting = await make();
    const kept = (await add(meeting)).body.data.snapshot as PublicSnapshot;
    world.pages.failDelete = true;
    expect((await world.call("DELETE", `/meetings/${meeting.id}/snapshots/${kept.id}`)).status).toBe(200);
    expect(await shown(meeting)).toEqual([]);
    expect((await sweep(world.env)).pictures).toBe(0);
    expect(fileIds()).toHaveLength(1);
    world.pages.failDelete = false;
    expect((await sweep(world.env)).pictures).toBe(1);
    expect(fileIds()).toEqual([]);
    expect(world.database.count("kg_snapshots")).toBe(0);
  });
});

describe("nothing is left behind", () => {
  const later = (days: number) => () => new Date(Date.now() + days * 86_400_000);

  it("when the answer of the upload is lost, or the Worker is, or the database fails", async () => {
    const meeting = await make();
    world.pages.loseUpload = true;
    world.pages.failDelete = true;
    expect((await add(meeting)).status).toBe(503);
    world.pages.loseUpload = false;
    // Cut off between the file and the row that keeps it.
    world.database.intercept = (query) => {
      if (/UPDATE kg_snapshots SET deleted_at/.test(query)) throw new Error("d1 down");
    };
    expect((await add(meeting, { atMs: 1 })).status).toBe(503);
    world.database.intercept = null;
    world.pages.failDelete = false;
    expect(fileIds()).toHaveLength(2);
    expect(await shown(meeting)).toEqual([]);
    // One on its way is not taken from under the upload.
    expect((await sweep(world.env)).pictures).toBe(1);
    expect((await sweep(world.env, later(1))).pictures).toBe(1);
    expect(fileIds()).toEqual([]);
    expect(world.database.count("kg_snapshots")).toBe(0);
  });

  it("with no answer at all it waits: the file may be made yet", async () => {
    const meeting = await make();
    world.pages.loseUpload = "no answer";
    expect((await add(meeting)).status).toBe(503);
    expect((await sweep(world.env)).pictures).toBe(0);
    expect(world.database.count("kg_snapshots")).toBe(1);
    expect((await sweep(world.env, later(1))).pictures).toBe(1);
    expect(fileIds()).toEqual([]);
  });

  it("sent again, it is the same picture", async () => {
    const meeting = await make();
    const first = (await add(meeting)).body.data.snapshot as PublicSnapshot;
    const again = await add(meeting);
    expect([again.status, again.body.data.snapshot]).toEqual([200, first]);
    expect(fileIds()).toHaveLength(1);
  });

  it("of a meeting nobody stopped: its pictures go when a transcript would", async () => {
    const meeting = await make();
    await add(meeting);
    world.database.db.prepare("UPDATE kg_meetings SET created_at = '2020-01-01T00:00:00.000Z'").run();
    await sweep(world.env, later(400));
    expect(await shown(meeting)).toHaveLength(1);
    await set({ workspaceTranscriptDays: 7 });
    await sweep(world.env, later(6));
    expect(await shown(meeting)).toHaveLength(1);
    await sweep(world.env, later(8));
    expect(await shown(meeting)).toEqual([]);
    expect(fileIds()).toEqual([]);
  });
});

describe("transcripts kept to who made or recorded the meeting", () => {
  it("keep their pictures to them too", async () => {
    const meeting = await make();
    await add(meeting);
    await stop(meeting);
    await set({ workspaceTranscriptSharing: "recorder" });
    expect(await shown(meeting)).toHaveLength(1);
    const refused = await list(meeting, ADMIN);
    expect([refused.status, refused.body.error?.details.setting]).toEqual([403, "transcriptSharing"]);
    expect(JSON.stringify(refused.body)).not.toContain("file_");
    const id = `snp_${(world.database.db.prepare("SELECT id FROM kg_snapshots").get() as { id: string }).id.replace(/-/g, "")}`;
    expect((await world.call("DELETE", `/meetings/${meeting.id}/snapshots/${id}`, { actor: ADMIN })).status).toBe(403);
    expect(uuidOf(id)).toBeTruthy();
  });
});

describe("readWebp", () => {
  it("reads the size in each of the three forms", () => {
    expect(readWebp(webp(640, 360))).toEqual({ width: 640, height: 360 });
    const lossless = webp();
    lossless.set(new TextEncoder().encode("VP8L"), 12);
    lossless[20] = 0x2f;
    new DataView(lossless.buffer).setUint32(21, (1919 & 0x3fff) | (1079 << 14), true);
    expect(readWebp(lossless)).toEqual({ width: 1920, height: 1080 });
    const extended = webp();
    extended.set(new TextEncoder().encode("VP8X"), 12);
    extended.set([0x10, 0, 0, 0, 0x7f, 0x07, 0, 0x37, 0x04, 0], 20);
    expect(readWebp(extended)).toEqual({ width: 1920, height: 1080 });
    expect(readWebp(webp(0, 10))).toBeNull();
  });
});
