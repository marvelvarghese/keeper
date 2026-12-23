// KG-3: audio chunks, Stop, the transcript, the sweeper and metering — the
// worker's real router, repository and transcription pass on node:sqlite,
// with R2 an in-memory store and speech-to-text the fake transcriber.

import {
  MEETING_AUDIO_MAX_BYTES,
  MEETING_AUDIO_SECONDS_METRIC,
  type PublicMeeting,
  type TranscriptSegment,
} from "@saas/contracts/meetings";
import type { Env } from "@meetings-worker/env";
import { createFakeTranscriber } from "@meetings-worker/stt/fake";
import { resolveTranscriber } from "@meetings-worker/stt/transcriber";
import { parseWhisperOutput, toBase64, WHISPER_MODEL, createWorkersAiTranscriber } from "@meetings-worker/stt/workers-ai";
import { sweep } from "@meetings-worker/sweeper";
import { transcribeChunk } from "@meetings-worker/transcription";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingsRepository, createSpeechRepository } from "@saas/db/meetings";
import { createWorld, ORG_A, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
const realWarn = console.warn;

beforeEach(() => {
  world = createWorld();
  // The pass logs a structured line per failed or missing chunk; several tests make one on purpose.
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

function upload(
  meeting: PublicMeeting,
  seq: number | string,
  audio: Uint8Array | string,
  opts: { durationMs?: number | string | null; contentType?: string | null; actor?: Actor } = {},
) {
  const headers: Record<string, string> = {};
  const contentType = opts.contentType === undefined ? "audio/webm;codecs=opus" : opts.contentType;
  if (contentType !== null) headers["content-type"] = contentType;
  const duration = opts.durationMs === undefined ? 30000 : opts.durationMs;
  if (duration !== null) headers["x-audio-duration-ms"] = String(duration);
  return world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, {
    bytes: audio,
    headers,
    ...(opts.actor ? { actor: opts.actor } : {}),
  });
}

/** Run `body` with no transcriber, so uploads leave their chunks pending. */
async function withoutTranscriber<T>(body: () => Promise<T>): Promise<T> {
  const saved = world.env.TRANSCRIBER!;
  delete world.env.TRANSCRIBER;
  world.env.MEETINGS_STT_PROVIDER = "none";
  try {
    return await body();
  } finally {
    world.env.TRANSCRIBER = saved;
    delete world.env.MEETINGS_STT_PROVIDER;
  }
}

interface ChunkRow {
  seq: number;
  bytes: number;
  duration_ms: number;
  r2_key: string;
  deleted_at: string | null;
}

function chunkRows(meeting: PublicMeeting): ChunkRow[] {
  return world.database.db
    .prepare(`SELECT seq, bytes, duration_ms, r2_key, deleted_at FROM kg_audio_chunks WHERE meeting_id = ? ORDER BY seq`)
    .all(uuidOf(meeting.id)) as unknown as ChunkRow[];
}

function usageRows(): Array<{ org_id: string; metric: string; quantity: number; idempotency_key: string; resource_id: string }> {
  return world.database.db
    .prepare(`SELECT org_id, metric, quantity, idempotency_key, resource_id FROM metering_usage_records ORDER BY idempotency_key`)
    .all() as never;
}

async function transcript(meeting: PublicMeeting, query = ""): Promise<{ status: number; segments: TranscriptSegment[]; nextCursor: string | null }> {
  const res = await world.call("GET", `/meetings/${meeting.id}/transcript${query}`);
  return { status: res.status, segments: res.body.data?.segments ?? [], nextCursor: res.body.data?.nextCursor ?? null };
}

// ── Upload ───────────────────────────────────────────────────

describe("PUT /meetings/{id}/audio/{seq}", () => {
  it("stores the chunk, writes its row and moves the meeting to recording", async () => {
    const meeting = await createMeeting();
    const res = await withoutTranscriber(() => upload(meeting, 0, "hello|world"));
    expect(res.status).toBe(201);
    expect(res.body.data.chunk).toMatchObject({ seq: 0, bytes: 11, durationMs: 30000, transcribed: false });
    expect(res.body.data.meeting.state).toBe("recording");
    expect(res.body.data.meeting.startedAt).not.toBeNull();

    const key = `meetings/${ORG_A}/${uuidOf(meeting.id)}/0.webm`;
    expect(world.audio.objects.get(key)?.contentType).toBe("audio/webm");
    expect(new TextDecoder().decode(world.audio.objects.get(key)!.bytes)).toBe("hello|world");
    expect(chunkRows(meeting)).toEqual([{ seq: 0, bytes: 11, duration_ms: 30000, r2_key: key, deleted_at: null }]);
    // The key never leaves the worker.
    expect(JSON.stringify(res.body)).not.toContain("meetings/");
  });

  it("the same seq twice replaces the chunk: one row, one object", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(async () => {
      expect((await upload(meeting, 3, "first")).status).toBe(201);
      const again = await upload(meeting, 3, "second!", { durationMs: 20000 });
      expect(again.status).toBe(200);
    });
    expect(chunkRows(meeting)).toEqual([
      expect.objectContaining({ seq: 3, bytes: 7, duration_ms: 20000, deleted_at: null }),
    ]);
    expect(world.audio.objects.size).toBe(1);
    expect(new TextDecoder().decode([...world.audio.objects.values()][0]!.bytes)).toBe("second!");
  });

  it("a replacement sent as audio/ogg drops the webm object", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(async () => {
      await upload(meeting, 0, "x");
      await upload(meeting, 0, "y", { contentType: "audio/ogg" });
    });
    expect([...world.audio.objects.keys()]).toEqual([`meetings/${ORG_A}/${uuidOf(meeting.id)}/0.ogg`]);
  });

  it("transcribes the first chunk in the background, then deletes its audio", async () => {
    const meeting = await createMeeting();
    expect((await upload(meeting, 0, "hello|world")).status).toBe(201);
    await world.settle();
    expect(world.audio.objects.size).toBe(0);
    expect(chunkRows(meeting)[0]!.deleted_at).not.toBeNull();
    const { segments } = await transcript(meeting);
    expect(segments.map((s) => s.text)).toEqual(["hello", "world"]);
    // Still recording: only Stop ends a meeting.
    expect((await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting.state).toBe("recording");
  });

  it("defers a chunk that arrives before the one ahead of it", async () => {
    const meeting = await createMeeting();
    await upload(meeting, 1, "later");
    await world.settle();
    expect(world.transcriber.calls).toBe(0);
    expect(chunkRows(meeting)[0]!.deleted_at).toBeNull();
  });

  it("a chunk already transcribed answers 200 and stores nothing", async () => {
    const meeting = await createMeeting();
    await upload(meeting, 0, "once");
    await world.settle();
    const again = await upload(meeting, 0, "twice");
    expect(again.status).toBe(200);
    expect(again.body.data.chunk.transcribed).toBe(true);
    expect(world.audio.objects.size).toBe(0);
    await world.settle();
    expect(world.transcriber.calls).toBe(1);
  });

  it.each([
    ["text/plain", 415],
    ["application/octet-stream", 415],
    [null, 415],
    ["audio/ogg; codecs=opus", 201],
    ["AUDIO/WEBM", 201],
  ] as const)("content-type %s answers %s", async (contentType, status) => {
    const meeting = await createMeeting();
    const res = await withoutTranscriber(() => upload(meeting, 0, "x", { contentType }));
    expect(res.status).toBe(status);
    if (status === 415) {
      expect(res.body.error?.code).toBe("unsupported_media");
      expect(world.audio.objects.size).toBe(0);
    }
  });

  it.each([null, "", "0", "60001", "1.5", "-3", "abc"])("x-audio-duration-ms %s answers 422", async (duration) => {
    const meeting = await createMeeting();
    const res = await upload(meeting, 0, "x", { durationMs: duration });
    expect(res.status).toBe(422);
    expect(res.body.error?.details.fields).toHaveProperty("x-audio-duration-ms");
    expect(chunkRows(meeting)).toEqual([]);
  });

  it("accepts a 60-second chunk", async () => {
    const meeting = await createMeeting();
    expect((await withoutTranscriber(() => upload(meeting, 0, "x", { durationMs: 60000 }))).status).toBe(201);
  });

  it.each(["100000", "01", "-1", "x"])("seq %s answers 422", async (seq) => {
    const meeting = await createMeeting();
    const res = await upload(meeting, seq, "x");
    expect(res.status).toBe(422);
    expect(res.body.error?.details.fields).toHaveProperty("seq");
  });

  it("a body over 4 MiB answers 422, counted as it streams; nothing is stored", async () => {
    const meeting = await createMeeting();
    const res = await upload(meeting, 0, new Uint8Array(MEETING_AUDIO_MAX_BYTES + 1));
    expect(res.status).toBe(422);
    expect(res.body.error?.details.maxBytes).toBe(MEETING_AUDIO_MAX_BYTES);
    expect(world.audio.objects.size).toBe(0);
    expect(chunkRows(meeting)).toEqual([]);
  });

  it("exactly 4 MiB is accepted", async () => {
    const meeting = await createMeeting();
    const res = await withoutTranscriber(() => upload(meeting, 0, new Uint8Array(MEETING_AUDIO_MAX_BYTES)));
    expect(res.status).toBe(201);
  });

  it("an empty body answers 422", async () => {
    const meeting = await createMeeting();
    expect((await upload(meeting, 0, "")).status).toBe(422);
  });

  it("no access answers 404 and stores nothing: another org's member, a viewer, an unreadable page, no meeting", async () => {
    const meeting = await createMeeting();
    expect((await upload(meeting, 0, "x", { actor: OUTSIDER })).status).toBe(404);
    // A viewer reads meetings but may not write them.
    expect((await upload(meeting, 0, "x", { actor: VIEWER })).status).toBe(404);
    world.pages.unreadable.add(meeting.pageId);
    expect((await upload(meeting, 0, "x")).status).toBe(404);
    world.pages.unreadable.clear();
    const ghost = { ...meeting, id: "mtg_0123456789abcdef0123456789abcdef" };
    expect((await upload(ghost, 0, "x")).status).toBe(404);
    expect(world.audio.objects.size).toBe(0);
    expect(chunkRows(meeting)).toEqual([]);
  });

  it("answers 409 once the meeting has stopped", async () => {
    const meeting = await createMeeting();
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).status).toBe(202);
    const res = await upload(meeting, 0, "x");
    expect(res.status).toBe(409);
    expect(res.body.error?.details.state).toBe("ready");
    expect(world.audio.objects.size).toBe(0);
  });

  it("503 when R2 refuses the object, and no row is written", async () => {
    const meeting = await createMeeting();
    world.audio.failPut = true;
    expect((await upload(meeting, 0, "x")).status).toBe(503);
    expect(chunkRows(meeting)).toEqual([]);
  });

  it("PUT is the only method on the audio path", async () => {
    const meeting = await createMeeting();
    expect((await world.call("POST", `/meetings/${meeting.id}/audio/0`)).status).toBe(405);
    expect((await world.call("PUT", `/meetings/${meeting.id}/audio`)).status).toBe(404);
  });
});

// ── Stop ─────────────────────────────────────────────────────

describe("POST /meetings/{id}/stop", () => {
  async function recordThree(meeting: PublicMeeting): Promise<void> {
    await withoutTranscriber(async () => {
      // Out of order on purpose, and of uneven length.
      expect((await upload(meeting, 2, "d|e", { durationMs: 30000 })).status).toBe(201);
      expect((await upload(meeting, 0, "a|b", { durationMs: 30000 })).status).toBe(201);
      expect((await upload(meeting, 1, "c", { durationMs: 25000 })).status).toBe(201);
    });
  }

  it("transcribes every pending chunk in order, shifts offsets, deletes the audio and becomes ready", async () => {
    const meeting = await createMeeting();
    await recordThree(meeting);
    expect(world.audio.objects.size).toBe(3);

    const res = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(res.status).toBe(202);
    expect(res.body.data.meeting.state).toBe("ready");
    expect(res.body.data.meeting.endedAt).not.toBeNull();

    const { segments } = await transcript(meeting);
    expect(segments).toEqual([
      { seq: 0, startMs: 0, endMs: 1000, speaker: null, text: "a", source: "batch" },
      { seq: 1, startMs: 1000, endMs: 2000, speaker: null, text: "b", source: "batch" },
      { seq: 1000, startMs: 30000, endMs: 31000, speaker: null, text: "c", source: "batch" },
      { seq: 2000, startMs: 55000, endMs: 56000, speaker: null, text: "d", source: "batch" },
      { seq: 2001, startMs: 56000, endMs: 57000, speaker: null, text: "e", source: "batch" },
    ]);
    expect(world.audio.objects.size).toBe(0);
    expect(world.audio.deleted).toHaveLength(3);
    expect(chunkRows(meeting).every((row) => row.deleted_at !== null)).toBe(true);
  });

  it("meters meeting.audio_seconds once per chunk, per workspace", async () => {
    const meeting = await createMeeting();
    await recordThree(meeting);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const usage = usageRows();
    expect(usage).toEqual(
      [0, 1, 2].map((seq) => ({
        org_id: ORG_A,
        metric: MEETING_AUDIO_SECONDS_METRIC,
        quantity: seq === 1 ? 25 : 30,
        idempotency_key: `meeting.audio_seconds:${meeting.id}:${seq}`,
        resource_id: meeting.id,
      })),
    );
  });

  it("transcribing again is a no-op: no transcriber call, no new segment, no new usage", async () => {
    const meeting = await createMeeting();
    await recordThree(meeting);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const calls = world.transcriber.calls;
    const segments = world.database.count("kg_transcript_segments");

    const again = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(again.status).toBe(202);
    expect(again.body.data.meeting.state).toBe("ready");

    // The pass itself, handed a chunk that is already done.
    const repo = createMeetingsRepository(createSqlExecutor(world.database.binding));
    const chunk = await repo.getAudioChunk(ORG_A, uuidOf(meeting.id), 0);
    const outcome = await transcribeChunk(
      { repo, store: world.audio, transcriber: world.transcriber, now: () => new Date(), speech: createSpeechRepository(createSqlExecutor(world.database.binding)) },
      chunk.ok ? chunk.value! : (null as never),
    );
    expect(outcome).toBe("already");
    expect(world.transcriber.calls).toBe(calls);
    expect(world.database.count("kg_transcript_segments")).toBe(segments);
    expect(usageRows()).toHaveLength(3);
  });

  it("two passes over one pending chunk write it once (the guard is in the batch)", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(() => upload(meeting, 0, "a|b"));
    const repo = createMeetingsRepository(createSqlExecutor(world.database.binding));
    const chunk = await repo.getAudioChunk(ORG_A, uuidOf(meeting.id), 0);
    const deps = { repo, store: world.audio, transcriber: world.transcriber, now: () => new Date(), speech: createSpeechRepository(createSqlExecutor(world.database.binding)) };
    const outcomes = await Promise.all([
      transcribeChunk(deps, chunk.ok ? chunk.value! : (null as never)),
      transcribeChunk(deps, chunk.ok ? chunk.value! : (null as never)),
    ]);
    expect(outcomes.sort()).toEqual(["already", "transcribed"].sort());
    expect(world.database.count("kg_transcript_segments")).toBe(2);
    expect(usageRows()).toHaveLength(1);
  });

  it("a meeting with no audio is ready at once", async () => {
    const meeting = await createMeeting();
    const res = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(res.body.data.meeting.state).toBe("ready");
  });

  it("leaves the meeting transcribing when speech-to-text fails, and keeps the audio", async () => {
    const meeting = await createMeeting();
    await recordThree(meeting);
    world.transcriber.fail = true;
    const res = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(res.status).toBe(202);
    expect(res.body.data.meeting.state).toBe("transcribing");
    expect(world.audio.objects.size).toBe(3);
    expect(usageRows()).toHaveLength(0);
  });

  it("a chunk whose audio is gone is marked deleted with no segments", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(async () => {
      await upload(meeting, 0, "a");
      await upload(meeting, 1, "b");
    });
    world.audio.objects.delete(`meetings/${ORG_A}/${uuidOf(meeting.id)}/0.webm`);
    const res = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(res.body.data.meeting.state).toBe("ready");
    const { segments } = await transcript(meeting);
    expect(segments.map((s) => [s.seq, s.startMs, s.text])).toEqual([[1000, 30000, "b"]]);
    expect(usageRows()).toHaveLength(1);
  });

  it("no access answers 404 and stops nothing", async () => {
    const meeting = await createMeeting();
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`, { actor: VIEWER })).status).toBe(404);
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`, { actor: OUTSIDER })).status).toBe(404);
    world.pages.unreadable.add(meeting.pageId);
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).status).toBe(404);
    world.pages.unreadable.clear();
    expect((await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting.state).toBe("idle");
  });

  it("a failed meeting is not restarted: 409", async () => {
    const meeting = await createMeeting();
    world.database.db.prepare(`UPDATE kg_meetings SET state = 'failed' WHERE id = ?`).run(uuidOf(meeting.id));
    expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).status).toBe(409);
  });
});

// ── The sweeper ──────────────────────────────────────────────

describe("the cron sweeper", () => {
  function age(meeting: PublicMeeting, minutes: number): void {
    const past = new Date(Date.now() - minutes * 60_000).toISOString();
    world.database.db.prepare(`UPDATE kg_audio_chunks SET received_at = ? WHERE meeting_id = ?`).run(past, uuidOf(meeting.id));
  }

  it("finishes a meeting Stop left transcribing", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(async () => {
      await upload(meeting, 0, "a");
      await upload(meeting, 1, "b");
    });
    world.transcriber.fail = true;
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    world.transcriber.fail = false;

    // Too fresh: the sweeper leaves a chunk alone for its first minute.
    let summary = await sweep(world.env);
    expect(summary.transcribed).toBe(0);

    age(meeting, 2);
    summary = await sweep(world.env);
    expect(summary).toMatchObject({ transcribed: 2, ready: 1, failedMeetings: 0 });
    expect((await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting.state).toBe("ready");
    expect((await transcript(meeting)).segments.map((s) => s.text)).toEqual(["a", "b"]);
    expect(world.audio.objects.size).toBe(0);
  });

  it("transcribes a recording meeting's chunks in order and defers one with a gap ahead of it", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(async () => {
      await upload(meeting, 0, "a");
      await upload(meeting, 2, "c");
    });
    age(meeting, 2);
    const summary = await sweep(world.env);
    expect(summary).toMatchObject({ transcribed: 1, deferred: 1, ready: 0 });
    expect(chunkRows(meeting).map((row) => row.deleted_at !== null)).toEqual([true, false]);
  });

  it("fails a meeting stuck transcribing for 30 minutes and deletes its audio", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(() => upload(meeting, 0, "a"));
    world.transcriber.fail = true;
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    world.database.db
      .prepare(`UPDATE kg_meetings SET ended_at = ? WHERE id = ?`)
      .run(new Date(Date.now() - 31 * 60_000).toISOString(), uuidOf(meeting.id));
    age(meeting, 31);

    const summary = await sweep(world.env);
    expect(summary).toMatchObject({ failedMeetings: 1, purged: 1, ready: 0 });
    expect((await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting.state).toBe("failed");
    expect(world.audio.objects.size).toBe(0);
    expect(chunkRows(meeting)[0]!.deleted_at).not.toBeNull();
    expect(usageRows()).toHaveLength(0);
  });

  it("a meeting transcribing for less than 30 minutes is left alone", async () => {
    const meeting = await createMeeting();
    await withoutTranscriber(() => upload(meeting, 0, "a"));
    world.transcriber.fail = true;
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const summary = await sweep(world.env);
    expect(summary.failedMeetings).toBe(0);
    expect((await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting.state).toBe("transcribing");
  });

  it("does nothing without a database", async () => {
    const summary = await sweep({ ENVIRONMENT: "test" } as Env);
    expect(Object.values(summary).every((n) => n === 0)).toBe(true);
  });
});

// ── The transcript ───────────────────────────────────────────

describe("GET /meetings/{id}/transcript", () => {
  it("pages the segments in order", async () => {
    const meeting = await createMeeting();
    await upload(meeting, 0, "one|two|three");
    await world.settle();
    await upload(meeting, 1, "four|five");
    await world.settle();

    const texts: string[] = [];
    let query = "?limit=2";
    for (let page = 0; page < 5; page++) {
      const res = await transcript(meeting, query);
      expect(res.status).toBe(200);
      texts.push(...res.segments.map((s) => s.text));
      if (!res.nextCursor) break;
      query = `?limit=2&cursor=${encodeURIComponent(res.nextCursor)}`;
    }
    expect(texts).toEqual(["one", "two", "three", "four", "five"]);
  });

  it("is empty before anything is transcribed", async () => {
    const meeting = await createMeeting();
    expect(await transcript(meeting)).toEqual({ status: 200, segments: [], nextCursor: null });
  });

  it.each(["?limit=0", "?limit=2001", "?limit=x", "?cursor=nope"])("%s answers 422", async (query) => {
    const meeting = await createMeeting();
    expect((await transcript(meeting, query)).status).toBe(422);
  });

  it("a viewer reads it; another org's member and an unreadable page get 404", async () => {
    const meeting = await createMeeting();
    expect((await world.call("GET", `/meetings/${meeting.id}/transcript`, { actor: VIEWER })).status).toBe(200);
    expect((await world.call("GET", `/meetings/${meeting.id}/transcript`, { actor: OUTSIDER })).status).toBe(404);
    world.pages.unreadable.add(meeting.pageId);
    expect((await world.call("GET", `/meetings/${meeting.id}/transcript`, { actor: OWNER })).status).toBe(404);
  });
});

// ── Speech-to-text ───────────────────────────────────────────

describe("the Transcriber", () => {
  it("MEETINGS_STT_PROVIDER picks workers-ai by default, and never the fake in stage or prod", () => {
    const ai = { run: () => Promise.resolve({ text: "" }) };
    expect(resolveTranscriber({ ENVIRONMENT: "prod", AI: ai } as Env)).not.toBeNull();
    expect(resolveTranscriber({ ENVIRONMENT: "prod" } as Env)).toBeNull();
    expect(resolveTranscriber({ ENVIRONMENT: "prod", MEETINGS_STT_PROVIDER: "fake" } as Env)).toBeNull();
    expect(resolveTranscriber({ ENVIRONMENT: "stage", MEETINGS_STT_PROVIDER: "fake" } as Env)).toBeNull();
    expect(resolveTranscriber({ ENVIRONMENT: "dev", MEETINGS_STT_PROVIDER: "fake" } as Env)).not.toBeNull();
    expect(resolveTranscriber({ ENVIRONMENT: "dev", MEETINGS_STT_PROVIDER: "deepgram", AI: ai } as Env)).toBeNull();
  });

  it("workers-ai sends base64 audio and the language's primary subtag to Whisper", async () => {
    const calls: Array<{ model: string; inputs: Record<string, unknown> }> = [];
    const ai = {
      run(model: string, inputs: Record<string, unknown>) {
        calls.push({ model, inputs });
        return Promise.resolve({
          text: "hello there",
          transcription_info: { language: "en", duration: 2.5 },
          segments: [
            { start: 0, end: 1.2, text: " hello " },
            { start: 1.2, end: 2.5, text: "there" },
          ],
        });
      },
    };
    const result = await createWorkersAiTranscriber(ai).transcribe(new TextEncoder().encode("abc").buffer as ArrayBuffer, {
      contentType: "audio/webm",
      language: "en-GB",
    });
    expect(calls).toEqual([{ model: WHISPER_MODEL, inputs: { audio: "YWJj", task: "transcribe", language: "en" } }]);
    expect(result).toEqual({
      language: "en",
      segments: [
        { startMs: 0, endMs: 1200, text: "hello" },
        { startMs: 1200, endMs: 2500, text: "there" },
      ],
    });
  });

  it("reads Whisper's answer defensively", () => {
    expect(parseWhisperOutput(null)).toEqual({ segments: [] });
    expect(parseWhisperOutput({ text: "  just text ", transcription_info: { duration: 4 } })).toEqual({
      segments: [{ startMs: 0, endMs: 4000, text: "just text" }],
    });
    expect(
      parseWhisperOutput({ segments: [{ start: "x", text: "bad" }, { start: 1, text: "" }, { start: 2, end: 1, text: "ok" }] }),
    ).toEqual({ segments: [{ startMs: 2000, endMs: 2000, text: "ok" }] });
  });

  it("base64 survives a chunk bigger than one slice", () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    expect(Buffer.from(toBase64(bytes), "base64").equals(Buffer.from(bytes))).toBe(true);
  });

  it("the fake splits on |", async () => {
    const result = await createFakeTranscriber().transcribe(new TextEncoder().encode("a | b").buffer as ArrayBuffer, {
      contentType: "audio/webm",
    });
    expect(result.segments).toEqual([
      { startMs: 0, endMs: 1000, text: "a" },
      { startMs: 1000, endMs: 2000, text: "b" },
    ]);
  });
});
