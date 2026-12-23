// KG-12: a chunk transcribed on the device — PUT …/transcript/device/{chunkSeq}
// — through the worker's real router and repository on node:sqlite: stored
// with source "device", not metered, the chunk recorded as done with its
// duration (offsets, `ready` on Stop), idempotent, access as for an upload,
// no agent, and Enhance working from the device's text.

import { MEETING_AUDIO_SECONDS_METRIC, type PublicMeeting, type TranscriptSegment } from "@saas/contracts/meetings";
import { deviceSegmentRows, parseDeviceTranscript } from "@meetings-worker/handlers/device-transcript";
import { createWorld, ORG_A, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
const realWarn = console.warn;

beforeEach(() => {
  world = createWorld();
  console.warn = () => undefined;
});

afterEach(() => {
  world.close();
  console.warn = realWarn;
});

async function createMeeting(): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body: { title: "Standup" } });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}

interface Seg {
  startMs: number;
  endMs: number;
  text: string;
}

function sendDevice(
  meeting: PublicMeeting,
  seq: number | string,
  segments: Seg[] | unknown,
  opts: { durationMs?: unknown; actor?: Actor; headers?: Record<string, string> } = {},
) {
  return world.call("PUT", `/meetings/${meeting.id}/transcript/device/${seq}`, {
    body: { durationMs: opts.durationMs === undefined ? 30000 : opts.durationMs, segments },
    ...(opts.actor ? { actor: opts.actor } : {}),
    ...(opts.headers ? { headers: opts.headers } : {}),
  });
}

function upload(meeting: PublicMeeting, seq: number, audio: string, durationMs = 30000) {
  return world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, {
    bytes: audio,
    headers: { "content-type": "audio/webm", "x-audio-duration-ms": String(durationMs) },
  });
}

function chunkRows(meeting: PublicMeeting): Array<{ seq: number; bytes: number; duration_ms: number; r2_key: string; deleted_at: string | null }> {
  return world.database.db
    .prepare(`SELECT seq, bytes, duration_ms, r2_key, deleted_at FROM kg_audio_chunks WHERE meeting_id = ? ORDER BY seq`)
    .all(uuidOf(meeting.id)) as never;
}

function usageCount(): number {
  return world.database.count("metering_usage_records");
}

async function transcript(meeting: PublicMeeting): Promise<TranscriptSegment[]> {
  const res = await world.call("GET", `/meetings/${meeting.id}/transcript`);
  expect(res.status).toBe(200);
  return res.body.data.segments as TranscriptSegment[];
}

describe("PUT /meetings/{id}/transcript/device/{chunkSeq}", () => {
  it("stores the segments as device text on the meeting's clock, records the chunk done, and meters nothing", async () => {
    const meeting = await createMeeting();
    const res = await sendDevice(meeting, 0, [
      { startMs: 0, endMs: 1500, text: " Hello there. " },
      { startMs: 1500, endMs: 4000, text: "Let us start." },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.data.chunk).toMatchObject({ seq: 0, bytes: 0, durationMs: 30000, transcribed: true });
    expect(res.body.data.meeting.state).toBe("recording");
    expect(res.body.data.meeting.startedAt).not.toBeNull();

    expect(chunkRows(meeting)).toEqual([
      { seq: 0, bytes: 0, duration_ms: 30000, r2_key: "", deleted_at: expect.any(String) },
    ]);
    // No audio stored, none sent to the transcriber, nothing metered.
    expect(world.audio.objects.size).toBe(0);
    expect(world.transcriber.calls).toBe(0);
    expect(usageCount()).toBe(0);

    expect(await transcript(meeting)).toEqual([
      { seq: 0, startMs: 0, endMs: 1500, speaker: null, text: "Hello there.", source: "device" },
      { seq: 1, startMs: 1500, endMs: 4000, speaker: null, text: "Let us start.", source: "device" },
    ]);
  });

  it("shifts a later chunk by the durations before it, uploaded or device, and numbers it chunkSeq × 1000 + i", async () => {
    const meeting = await createMeeting();
    expect((await sendDevice(meeting, 0, [{ startMs: 0, endMs: 1000, text: "zero" }], { durationMs: 30000 })).status).toBe(201);
    expect((await upload(meeting, 1, "audio-one", 20000)).status).toBe(201);
    await world.settle();
    expect((await sendDevice(meeting, 2, [{ startMs: 500, endMs: 2500, text: "two" }], { durationMs: 12000 })).status).toBe(201);

    const segments = await transcript(meeting);
    const device = segments.filter((s) => s.source === "device");
    expect(device).toEqual([
      { seq: 0, startMs: 0, endMs: 1000, speaker: null, text: "zero", source: "device" },
      { seq: 2000, startMs: 50_500, endMs: 52_500, speaker: null, text: "two", source: "device" },
    ]);
    // The uploaded chunk was metered; the device ones were not.
    const usage = world.database.db.prepare("SELECT metric, quantity FROM metering_usage_records").all() as Array<{
      metric: string;
      quantity: number;
    }>;
    expect(usage).toEqual([{ metric: MEETING_AUDIO_SECONDS_METRIC, quantity: 20 }]);
  });

  it("is idempotent per chunk: the same chunk again answers 200 and writes nothing", async () => {
    const meeting = await createMeeting();
    expect((await sendDevice(meeting, 3, [{ startMs: 0, endMs: 900, text: "first" }])).status).toBe(201);
    const again = await sendDevice(meeting, 3, [{ startMs: 0, endMs: 900, text: "different" }]);
    expect(again.status).toBe(200);
    expect(again.body.data.chunk).toMatchObject({ seq: 3, transcribed: true });
    expect((await transcript(meeting)).map((s) => s.text)).toEqual(["first"]);
    expect(chunkRows(meeting)).toHaveLength(1);
    expect(usageCount()).toBe(0);
  });

  it("a chunk already transcribed from its audio is not written again", async () => {
    const meeting = await createMeeting();
    expect((await upload(meeting, 0, "spoken words")).status).toBe(201);
    await world.settle();
    const before = await transcript(meeting);
    expect(before.length).toBeGreaterThan(0);
    const res = await sendDevice(meeting, 0, [{ startMs: 0, endMs: 900, text: "device words" }]);
    expect(res.status).toBe(200);
    expect(await transcript(meeting)).toEqual(before);
  });

  it("wins over a waiting upload of the same chunk: its text is stored, the audio deleted, nothing metered", async () => {
    const meeting = await createMeeting();
    const saved = world.env.TRANSCRIBER!;
    delete world.env.TRANSCRIBER;
    world.env.MEETINGS_STT_PROVIDER = "none";
    try {
      expect((await upload(meeting, 0, "audio")).status).toBe(201);
    } finally {
      world.env.TRANSCRIBER = saved;
      delete world.env.MEETINGS_STT_PROVIDER;
    }
    expect(world.audio.objects.size).toBe(1);
    const res = await sendDevice(meeting, 0, [{ startMs: 100, endMs: 900, text: "from the device" }]);
    expect(res.status).toBe(201);
    expect(world.audio.objects.size).toBe(0);
    expect(chunkRows(meeting)[0]).toMatchObject({ seq: 0, bytes: 5, deleted_at: expect.any(String) });
    expect((await transcript(meeting)).map((s) => [s.text, s.source])).toEqual([["from the device", "device"]]);
    expect(usageCount()).toBe(0);
  });

  it("takes an empty transcript (no speech heard): the chunk is done with no segments", async () => {
    const meeting = await createMeeting();
    const res = await sendDevice(meeting, 0, [{ startMs: 0, endMs: 10, text: "   " }]);
    expect(res.status).toBe(201);
    expect(await transcript(meeting)).toEqual([]);
    expect(chunkRows(meeting)[0]!.deleted_at).not.toBeNull();
  });

  it("a meeting whose chunks were all transcribed on the device is ready on Stop", async () => {
    const meeting = await createMeeting();
    await sendDevice(meeting, 0, [{ startMs: 0, endMs: 1000, text: "one" }]);
    await sendDevice(meeting, 1, [{ startMs: 0, endMs: 1000, text: "two" }], { durationMs: 4000 });
    const stop = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(stop.status).toBe(202);
    expect(stop.body.data.meeting.state).toBe("ready");
    expect(world.transcriber.calls).toBe(0);
    expect(usageCount()).toBe(0);
  });

  it("answers 409 once the meeting no longer takes chunks", async () => {
    const meeting = await createMeeting();
    await sendDevice(meeting, 0, [{ startMs: 0, endMs: 1000, text: "one" }]);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const late = await sendDevice(meeting, 1, [{ startMs: 0, endMs: 1000, text: "late" }]);
    expect(late.status).toBe(409);
    expect(late.body.error?.code).toBe("conflict");
    expect(late.body.error?.details).toMatchObject({ state: "ready" });
    // A chunk it already has is still answered as done.
    expect((await sendDevice(meeting, 0, [{ startMs: 0, endMs: 1000, text: "one" }])).status).toBe(200);
  });

  it("lets Enhance write from the device's text", async () => {
    const meeting = await createMeeting();
    await sendDevice(meeting, 0, [{ startMs: 65_000 - 30_000, endMs: 37_000, text: "Ship the beta on Friday." }], {
      durationMs: 40_000,
    });
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const res = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} });
    expect(res.status).toBe(200);
    expect(res.body.data.run.state).toBe("succeeded");
    expect(world.notes.inputs[0]!.user).toContain("Ship the beta on Friday.");
  });

  it("refuses a malformed body with 422 and writes nothing", async () => {
    const meeting = await createMeeting();
    const cases: Array<[unknown, unknown]> = [
      [0, []],
      [60_001, []],
      ["30000", []],
      [30000, "nope"],
      [30000, [{ startMs: 5, endMs: 1, text: "backwards" }]],
      [30000, [{ startMs: -1, endMs: 1, text: "negative" }]],
      [30000, [{ startMs: 31_000, endMs: 32_000, text: "past the chunk" }]],
      [30000, [{ startMs: 0, endMs: 1, text: 7 }]],
      [30000, [{ startMs: 0, endMs: 1, text: "x".repeat(2001) }]],
      [30000, Array.from({ length: 1001 }, () => ({ startMs: 0, endMs: 1, text: "x" }))],
      [30000, [null]],
    ];
    for (const [durationMs, segments] of cases) {
      const res = await sendDevice(meeting, 0, segments, { durationMs });
      expect(res.status).toBe(422);
      expect(res.body.error?.code).toBe("validation_failed");
    }
    for (const seq of ["x", "-1", "01", "100000"]) {
      expect((await sendDevice(meeting, seq, [])).status).toBe(422);
    }
    expect(chunkRows(meeting)).toEqual([]);
  });

  it("no access answers 404 and writes nothing: another org's member, a viewer, an unreadable page, no meeting", async () => {
    const meeting = await createMeeting();
    const body: Seg[] = [{ startMs: 0, endMs: 1, text: "x" }];
    expect((await sendDevice(meeting, 0, body, { actor: OUTSIDER })).status).toBe(404);
    expect((await sendDevice(meeting, 0, body, { actor: VIEWER })).status).toBe(404);
    world.pages.unreadable.add(meeting.pageId);
    expect((await sendDevice(meeting, 0, body)).status).toBe(404);
    world.pages.unreadable.clear();
    const missing = { ...meeting, id: "mtg_00000000000000000000000000000000" };
    expect((await sendDevice(missing, 0, body)).status).toBe(404);
    expect(chunkRows(meeting)).toEqual([]);
    expect(world.policy.actions).toContain("meeting.write");
    expect((await sendDevice(meeting, 0, body, { actor: OWNER })).status).toBe(201);
  });

  it("is no agent's: an MCP connection gets 404", async () => {
    const meeting = await createMeeting();
    const id = crypto.randomUUID();
    world.database.db
      .prepare(
        `INSERT INTO kp_agent_connections (id, org_id, user_id, name, access, root_page_id, via, created_at, revoked_at)
         VALUES (?, ?, ?, 'Claude', 'write', NULL, 'token', ?, NULL)`,
      )
      .run(id, ORG_A, OWNER.subjectId, new Date().toISOString());
    const conn = `agc_${id.replace(/-/g, "")}`;
    const res = await sendDevice(meeting, 0, [{ startMs: 0, endMs: 1, text: "x" }], {
      headers: { "x-agent-connection-id": conn, "x-internal-caller": "mcp-worker" },
    });
    expect(res.status).toBe(404);
    expect(chunkRows(meeting)).toEqual([]);
  });

  it("answers 405 to another method", async () => {
    const meeting = await createMeeting();
    const res = await world.call("POST", `/meetings/${meeting.id}/transcript/device/0`, { body: {} });
    expect(res.status).toBe(405);
  });
});

describe("the device body and rows", () => {
  it("holds an end that runs past the chunk to the chunk, and trims text", () => {
    const parsed = parseDeviceTranscript({ durationMs: 1000, segments: [{ startMs: 900, endMs: 1300, text: " hi " }] });
    expect(parsed).toEqual({ ok: true, durationMs: 1000, segments: [{ startMs: 900, endMs: 1000, text: "hi" }], activity: null });
  });

  it("numbers rows chunkSeq × 1000 + index, drops empty text, shifts by the offset", () => {
    const rows = deviceSegmentRows(4, 120_000, [
      { startMs: 0, endMs: 10, text: "" },
      { startMs: 10, endMs: 20, text: "a" },
      { startMs: 30, endMs: 25, text: "b" },
    ]);
    expect(rows).toEqual([
      { seq: 4000, startMs: 120_010, endMs: 120_020, speaker: null, text: "a", source: "device" },
      { seq: 4001, startMs: 120_030, endMs: 120_030, speaker: null, text: "b", source: "device" },
    ]);
  });
});
