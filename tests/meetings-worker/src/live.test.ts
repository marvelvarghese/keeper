// KG-6: the live transcript. The `MeetingSession` Durable Object runs in Node
// with a fake state (hibernation API, storage, alarm), fake sockets and a
// manual clock, against the harness's real router, repository and SQLite. The
// transcriber is a fake whose answers the test releases, so "one window in
// flight" can be watched. Then the batch path's gap-fill rule.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PublicMeeting } from "@saas/contracts/meetings";
import {
  MEETING_LIVE_CLOSE_CODES,
  MEETING_LIVE_IDLE_MS,
  MEETING_LIVE_MAX_SESSION_MS,
  type MeetingLiveServerMessage,
} from "@saas/contracts/meetings-live";
import { isAgentRoute } from "@meetings-worker/agent";
import type { Env } from "@meetings-worker/env";
import { coveredShare, nextLiveSeq } from "@meetings-worker/live/coverage";
import { encodeWav, PcmWindower, WAV_HEADER_BYTES } from "@meetings-worker/live/pcm";
import { MeetingSession, type LiveRuntime } from "@meetings-worker/live/session";
import { route } from "@meetings-worker/router";
import { createFluxReader, fluxProblem } from "@meetings-worker/stt/workers-ai-stream";
import { resolveLiveProvider } from "@meetings-worker/stt/stream";
import type { Transcriber, TranscriptionResult } from "@meetings-worker/stt/transcriber";
import { sweep } from "@meetings-worker/sweeper";
import { createSqlExecutor } from "@saas/db/d1";
import { createLiveTranscriptRepository } from "@saas/db/meetings";
import { ADMIN, BUILDER, createWorld, ORG_A, ORG_A_PUBLIC, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

// ── Fakes: sockets, the object's state, the runtime ──────────

class FakeSocket {
  sent: Array<string | ArrayBuffer> = [];
  closed: { code: number; reason: string } | null = null;
  private attachment: unknown = null;
  send(data: string | ArrayBuffer): void {
    if (this.closed) throw new Error("closed");
    this.sent.push(data);
  }
  close(code: number, reason: string): void {
    this.closed ??= { code, reason };
  }
  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
  messages(): MeetingLiveServerMessage[] {
    return this.sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m) as MeetingLiveServerMessage);
  }
}

class FakeState {
  sockets: Array<{ ws: FakeSocket; tags: string[] }> = [];
  data = new Map<string, unknown>();
  alarm: number | null = null;
  storage = {
    get: <T>(key: string) => Promise.resolve(structuredClone(this.data.get(key)) as T | undefined),
    put: (key: string, value: unknown) => {
      this.data.set(key, structuredClone(value));
      return Promise.resolve();
    },
    delete: (key: string) => Promise.resolve(this.data.delete(key)),
    setAlarm: (at: number) => {
      this.alarm = at;
      return Promise.resolve();
    },
    deleteAlarm: () => {
      this.alarm = null;
      return Promise.resolve();
    },
  };
  acceptWebSocket(ws: FakeSocket, tags: string[]): void {
    this.sockets.push({ ws, tags });
  }
  getWebSockets(tag?: string): FakeSocket[] {
    return this.sockets.filter((s) => !s.ws.closed && (tag === undefined || s.tags.includes(tag))).map((s) => s.ws);
  }
}

interface Timer {
  fn: () => void;
  at: number;
  cancelled: boolean;
}

interface TestRuntime extends LiveRuntime {
  time: number;
  timers: Timer[];
  /** Fire the timers due by now (the partial-window flush). */
  fire(): void;
}

function testRuntime(): TestRuntime {
  const rt: TestRuntime = {
    time: Date.parse("2026-12-15T10:00:00Z"),
    timers: [],
    pair: () => ({ client: new FakeSocket() as unknown as WebSocket, server: new FakeSocket() as unknown as WebSocket }),
    upgrade: (client, protocol) =>
      ({
        status: 101,
        webSocket: client,
        headers: new Headers(protocol ? { "sec-websocket-protocol": protocol } : {}),
      }) as unknown as Response,
    now: () => rt.time,
    setTimer(fn, ms) {
      const timer = { fn, at: rt.time + ms, cancelled: false };
      rt.timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    fire() {
      for (const timer of rt.timers.splice(0)) {
        if (!timer.cancelled && timer.at <= rt.time) timer.fn();
        else if (!timer.cancelled) rt.timers.push(timer);
      }
    },
  };
  return rt;
}

/** A transcriber whose answers the test releases, one per call. */
interface GatedTranscriber extends Transcriber {
  calls: Array<{ audio: ArrayBuffer; contentType: string; release(text?: string): void; fail(): void }>;
  /** Answer every call at once, with `window N`. */
  auto: boolean;
}

function gatedTranscriber(): GatedTranscriber {
  const t: GatedTranscriber = {
    calls: [],
    auto: false,
    transcribe(audio, opts) {
      return new Promise<TranscriptionResult>((resolve, reject) => {
        const n = t.calls.length;
        const release = (text = `window ${n}`): void =>
          resolve({ segments: text ? [{ startMs: 0, endMs: 1000, text }] : [] });
        t.calls.push({ audio, contentType: opts.contentType, release, fail: () => reject(new Error("stt down")) });
        if (t.auto) release();
      });
    },
  };
  return t;
}

/** A Durable Object namespace that runs MeetingSession in this process. */
function sessionNamespace(env: Env): DurableObjectNamespace & { states: Map<string, FakeState>; objects: Map<string, MeetingSession> } {
  const states = new Map<string, FakeState>();
  const objects = new Map<string, MeetingSession>();
  const ns = {
    states,
    objects,
    idFromName: (name: string) => ({ name }),
    get(id: { name: string }) {
      return {
        fetch: (request: Request) => {
          let object = objects.get(id.name);
          if (!object) {
            const state = new FakeState();
            states.set(id.name, state);
            object = new MeetingSession(state as unknown as DurableObjectState, env);
            objects.set(id.name, object);
          }
          return object.fetch(request);
        },
      };
    },
  };
  return ns as unknown as DurableObjectNamespace & typeof ns;
}

// ── PCM ──────────────────────────────────────────────────────

/** `ms` of a 440 Hz tone at `amplitude` (0–1), PCM16LE mono 16 kHz. */
function tone(ms: number, amplitude = 0.3): ArrayBuffer {
  const samples = (ms * 16) | 0;
  const buffer = new ArrayBuffer(samples * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * amplitude * 32767), true);
  }
  return buffer;
}

function silence(ms: number): ArrayBuffer {
  return new ArrayBuffer(((ms * 16) | 0) * 2);
}

/** Let queued promise work run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

// ── The world ────────────────────────────────────────────────

let world: World;
let rt: TestRuntime;
let stt: GatedTranscriber;
let sessions: ReturnType<typeof sessionNamespace>;
const QUIET = ["warn", "info"] as const;
const saved = QUIET.map((level) => Reflect.get(console, level) as unknown);

beforeEach(() => {
  world = createWorld();
  rt = testRuntime();
  stt = gatedTranscriber();
  // The live session's transcriber; uploads in these tests use the harness's own.
  world.env.LIVE_RUNTIME = rt;
  sessions = sessionNamespace(world.env);
  world.env.MEETING_SESSION = sessions;
  for (const level of QUIET) Reflect.set(console, level, () => undefined);
});

afterEach(() => {
  world.close();
  QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

/** Give the live session (not uploads) the gated transcriber. */
function liveUsesGated(): void {
  const batch = world.env.TRANSCRIBER!;
  world.env.TRANSCRIBER = {
    transcribe: (audio, opts) => (opts.contentType === "audio/wav" ? stt.transcribe(audio, opts) : batch.transcribe(audio, opts)),
  };
}

async function createMeeting(): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body: { title: "Standup" } });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}

interface Opened {
  status: number;
  response: Response;
  socket: FakeSocket | null;
}

async function openLive(
  meeting: PublicMeeting,
  opts: { actor?: Actor; role?: string; upgrade?: boolean; protocol?: string | null; headers?: Record<string, string> } = {},
): Promise<Opened> {
  const actor = opts.actor ?? OWNER;
  const headers: Record<string, string> = {
    "x-request-id": "req_live",
    "x-actor-subject-id": actor.subjectId,
    "x-actor-subject-type": actor.subjectType,
    ...(opts.upgrade === false ? {} : { upgrade: "websocket" }),
    ...(opts.protocol === null ? {} : { "sec-websocket-protocol": opts.protocol ?? "keeper.v1" }),
    ...(opts.headers ?? {}),
  };
  const query = opts.role !== undefined ? `?role=${opts.role}` : "";
  const response = await route(
    new Request(`https://meetings.internal/v1/organizations/${ORG_A_PUBLIC}/meetings/${meeting.id}/live${query}`, { headers }),
    world.env,
    { waitUntil: () => undefined },
  );
  const client = (response as unknown as { webSocket?: FakeSocket }).webSocket ?? null;
  // The server end is what the object holds: the last socket it accepted.
  const state = sessions.states.get(uuidOf(meeting.id));
  const socket = client && state ? state.sockets[state.sockets.length - 1]!.ws : null;
  return { status: response.status, response, socket };
}

function objectOf(meeting: PublicMeeting): MeetingSession {
  return sessions.objects.get(uuidOf(meeting.id))!;
}

function stateOf(meeting: PublicMeeting): FakeState {
  return sessions.states.get(uuidOf(meeting.id))!;
}

async function sendAudio(meeting: PublicMeeting, socket: FakeSocket, audio: ArrayBuffer, frameMs = 250): Promise<void> {
  const frameBytes = frameMs * 32;
  for (let offset = 0; offset < audio.byteLength; offset += frameBytes) {
    await objectOf(meeting).webSocketMessage(socket as unknown as WebSocket, audio.slice(offset, offset + frameBytes));
  }
}

interface LiveRow {
  seq: number;
  start_ms: number;
  end_ms: number;
  text: string;
  source: string;
}

function liveRows(meeting: PublicMeeting): LiveRow[] {
  return world.database.db
    .prepare(`SELECT seq, start_ms, end_ms, text, source FROM kg_transcript_segments WHERE meeting_id = ? ORDER BY seq`)
    .all(uuidOf(meeting.id)) as unknown as LiveRow[];
}

function meetingRow(meeting: PublicMeeting): { state: string; started_at: string | null } {
  return world.database.db
    .prepare(`SELECT state, started_at FROM kg_meetings WHERE id = ?`)
    .get(uuidOf(meeting.id)) as { state: string; started_at: string | null };
}

// ── The route ────────────────────────────────────────────────

describe("GET …/meetings/{id}/live", () => {
  it("upgrades the writer, answers keeper.v1, and moves an idle meeting to recording", async () => {
    const meeting = await createMeeting();
    expect(meetingRow(meeting).state).toBe("idle");
    const opened = await openLive(meeting, { protocol: "keeper.v1" });
    expect(opened.status).toBe(101);
    expect(opened.response.headers.get("sec-websocket-protocol")).toBe("keeper.v1");
    expect(meetingRow(meeting).state).toBe("recording");
    expect(meetingRow(meeting).started_at).not.toBeNull();
    expect(opened.socket!.messages()).toEqual([{ type: "ready", role: "writer", clockMs: 0 }]);
  });

  it("426 without an Upgrade header, 422 for an unknown role", async () => {
    const meeting = await createMeeting();
    const plain = await openLive(meeting, { upgrade: false });
    expect(plain.status).toBe(426);
    const bogus = await openLive(meeting, { role: "admin" });
    expect(bogus.status).toBe(422);
    expect(meetingRow(meeting).state).toBe("idle");
  });

  it("a member who may not write gets 404 as writer, and a read-only socket as viewer", async () => {
    const meeting = await createMeeting();
    const writer = await openLive(meeting, { actor: VIEWER });
    expect(writer.status).toBe(404);
    expect(meetingRow(meeting).state).toBe("idle");
    const viewer = await openLive(meeting, { actor: VIEWER, role: "viewer" });
    expect(viewer.status).toBe(101);
    expect(viewer.socket!.messages()[0]).toEqual({ type: "ready", role: "viewer", clockMs: 0 });
    // A viewer does not start the recording.
    expect(meetingRow(meeting).state).toBe("idle");
  });

  it("someone outside the organization, or who cannot open the page, gets 404", async () => {
    const meeting = await createMeeting();
    expect((await openLive(meeting, { actor: OUTSIDER })).status).toBe(404);
    expect((await openLive(meeting, { actor: OUTSIDER, role: "viewer" })).status).toBe(404);
    world.pages.unreadable.add(meeting.pageId);
    expect((await openLive(meeting, { actor: BUILDER, role: "viewer" })).status).toBe(404);
  });

  it("a stopped meeting refuses a writer (409) and still takes a viewer", async () => {
    const meeting = await createMeeting();
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    const writer = await openLive(meeting);
    expect(writer.status).toBe(409);
    expect((await openLive(meeting, { role: "viewer" })).status).toBe(101);
  });

  it("503 without the Durable Object binding", async () => {
    const meeting = await createMeeting();
    delete world.env.MEETING_SESSION;
    expect((await openLive(meeting)).status).toBe(503);
  });

  it("agents never reach it", async () => {
    expect(isAgentRoute("GET", ["mtg_x", "live"])).toBe(false);
    const meeting = await createMeeting();
    const res = await openLive(meeting, {
      headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef", "x-internal-caller": "mcp-worker" },
    });
    expect(res.status).toBe(404);
  });

  it("does not echo a subprotocol the client did not offer", async () => {
    const meeting = await createMeeting();
    const opened = await openLive(meeting, { protocol: null });
    expect(opened.status).toBe(101);
    expect(opened.response.headers.get("sec-websocket-protocol")).toBeNull();
  });
});

// ── PCM and WAV ──────────────────────────────────────────────

describe("PCM windows and WAV", () => {
  it("writes a 44-byte RIFF/WAVE PCM header for mono 16-bit 16 kHz", () => {
    const samples = new Int16Array([0, 1, -1, 32767, -32768]);
    const wav = encodeWav(samples);
    const view = new DataView(wav);
    const ascii = (offset: number, length: number): string =>
      String.fromCharCode(...new Uint8Array(wav, offset, length));
    expect(wav.byteLength).toBe(WAV_HEADER_BYTES + 10);
    expect(ascii(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 10);
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(10);
    expect(view.getInt16(44 + 6, true)).toBe(32767);
    expect(view.getInt16(44 + 8, true)).toBe(-32768);
  });

  it("cuts continuous speech at 6 s, and at the first quiet frame after 4 s", () => {
    const loud = new PcmWindower();
    const toneSamples = (ms: number) => new Int16Array(tone(ms));
    expect(loud.push(toneSamples(5_000))).toHaveLength(0);
    const cut = loud.push(toneSamples(2_000));
    expect(cut.map((w) => [w.startMs, w.endMs])).toEqual([[0, 6000]]);
    expect(cut[0]!.silent).toBe(false);

    const paused = new PcmWindower();
    paused.push(toneSamples(4_500));
    const windows = paused.push(new Int16Array(silence(500)));
    expect(windows.map((w) => [w.startMs, w.endMs])).toEqual([[0, 4600]]);
    expect(paused.flush()!.startMs).toBe(4600);
  });
});

// ── The session ──────────────────────────────────────────────

describe("MeetingSession", () => {
  it("transcribes 4–6 s windows one at a time and stores them as live segments on the meeting clock", async () => {
    liveUsesGated();
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    const viewer = (await openLive(meeting, { role: "viewer" })).socket!;

    await sendAudio(meeting, writer, tone(13_000));
    await settle();
    // Two windows are cut (0–6 s, 6–12 s); only the first is in flight.
    expect(stt.calls).toHaveLength(1);
    expect(stt.calls[0]!.contentType).toBe("audio/wav");
    const wav = new DataView(stt.calls[0]!.audio);
    expect(wav.getUint32(40, true)).toBe(6_000 * 16 * 2);

    stt.calls[0]!.release("hello there");
    await settle();
    expect(stt.calls).toHaveLength(2);
    stt.calls[1]!.release("general kenobi");
    await settle();

    expect(liveRows(meeting)).toEqual([
      { seq: 500, start_ms: 0, end_ms: 6000, text: "hello there", source: "live" },
      { seq: 501, start_ms: 6000, end_ms: 12000, text: "general kenobi", source: "live" },
    ]);
    const segments = viewer.messages().filter((m) => m.type === "segment");
    expect(segments).toEqual([
      { type: "segment", seq: 500, startMs: 0, endMs: 6000, text: "hello there", speaker: null, source: "live" },
      { type: "segment", seq: 501, startMs: 6000, endMs: 12000, text: "general kenobi", speaker: null, source: "live" },
    ]);
    expect(writer.messages().filter((m) => m.type === "segment")).toHaveLength(2);

    // The transcript route lists them.
    const transcript = await world.call("GET", `/meetings/${meeting.id}/transcript`);
    expect(transcript.body.data.segments.map((s: { text: string; source: string }) => [s.text, s.source])).toEqual([
      ["hello there", "live"],
      ["general kenobi", "live"],
    ]);
  });

  describe("two sources (KV-2)", () => {
    const say = (meeting: PublicMeeting, socket: FakeSocket, source: unknown) =>
      objectOf(meeting).webSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type: "source", source }));
    const rows = (meeting: PublicMeeting) =>
      world.database.db
        .prepare(`SELECT start_ms, end_ms, speaker FROM kg_transcript_segments WHERE meeting_id = ? ORDER BY seq`)
        .all(uuidOf(meeting.id)) as Array<{ start_ms: number; end_ms: number; speaker: string | null }>;

    it("cuts a window where the other person starts, and says who spoke in each", async () => {
      liveUsesGated();
      stt.auto = true;
      const meeting = await createMeeting();
      const writer = (await openLive(meeting)).socket!;
      await say(meeting, writer, "mic");
      await sendAudio(meeting, writer, tone(3_000));
      await say(meeting, writer, "call");
      await sendAudio(meeting, writer, tone(2_000));
      await say(meeting, writer, null);
      await sendAudio(meeting, writer, silence(500));
      await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "stop" }));
      await settle();
      expect(rows(meeting)).toEqual([
        { start_ms: 0, end_ms: 3000, speaker: "me" },
        { start_ms: 3000, end_ms: 5500, speaker: "them" },
      ]);
      expect(writer.messages().filter((m) => m.type === "segment").map((m) => m.speaker)).toEqual(["me", "them"]);
    });

    it("does not cut a window too short to transcribe: it goes to who spoke most of it", async () => {
      liveUsesGated();
      stt.auto = true;
      const meeting = await createMeeting();
      const writer = (await openLive(meeting)).socket!;
      await say(meeting, writer, "mic");
      await sendAudio(meeting, writer, tone(500));
      await say(meeting, writer, "call");
      await sendAudio(meeting, writer, tone(5_500));
      await settle();
      expect(rows(meeting)).toEqual([{ start_ms: 0, end_ms: 6000, speaker: "them" }]);
    });

    it("refuses a source that is not one, and a viewer's", async () => {
      const meeting = await createMeeting();
      const writer = (await openLive(meeting)).socket!;
      const viewer = (await openLive(meeting, { role: "viewer" })).socket!;
      await say(meeting, writer, "tab");
      await say(meeting, viewer, "mic");
      expect(writer.messages().at(-1)).toEqual({ type: "error", code: "bad_message" });
      expect(viewer.messages().at(-1)).toEqual({ type: "error", code: "read_only" });
    });
  });

  it("a silent window is not transcribed: an empty marker is stored and never listed", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    await sendAudio(meeting, writer, silence(4_500));
    await settle();
    expect(stt.calls).toHaveLength(0);
    expect(liveRows(meeting)).toEqual([{ seq: 500, start_ms: 0, end_ms: 4000, text: "", source: "live" }]);
    expect(writer.messages().some((m) => m.type === "segment")).toBe(false);
    const transcript = await world.call("GET", `/meetings/${meeting.id}/transcript`);
    expect(transcript.body.data.segments).toEqual([]);
  });

  it("a second writer is attached read-only; viewers cannot send audio or stop", async () => {
    liveUsesGated();
    const meeting = await createMeeting();
    const first = (await openLive(meeting)).socket!;
    const second = (await openLive(meeting)).socket!;
    expect(first.messages()[0]).toMatchObject({ role: "writer" });
    expect(second.messages()[0]).toMatchObject({ role: "viewer" });

    await objectOf(meeting).webSocketMessage(second as unknown as WebSocket, tone(250));
    await objectOf(meeting).webSocketMessage(second as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    expect(second.messages().slice(1)).toEqual([
      { type: "error", code: "read_only" },
      { type: "error", code: "read_only" },
    ]);
    expect(second.closed).toBeNull();
    expect(first.closed).toBeNull();
  });

  it("refuses malformed frames and messages without closing", async () => {
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    const object = objectOf(meeting);
    await object.webSocketMessage(writer as unknown as WebSocket, new ArrayBuffer(3));
    await object.webSocketMessage(writer as unknown as WebSocket, new ArrayBuffer(64_002));
    await object.webSocketMessage(writer as unknown as WebSocket, "not json");
    await object.webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "dance" }));
    expect(writer.messages().slice(1).map((m) => (m.type === "error" ? m.code : m.type))).toEqual([
      "bad_frame",
      "bad_frame",
      "bad_message",
      "bad_message",
    ]);
    expect(writer.closed).toBeNull();
  });

  it("stop transcribes the partial window, then closes every socket with stopped", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    const viewer = (await openLive(meeting, { role: "viewer" })).socket!;
    await sendAudio(meeting, writer, tone(2_000));
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    expect(liveRows(meeting)).toEqual([{ seq: 500, start_ms: 0, end_ms: 2000, text: "window 0", source: "live" }]);
    for (const socket of [writer, viewer]) {
      expect(socket.messages().at(-1)).toEqual({ type: "closed", reason: "stopped" });
      expect(socket.closed).toEqual({ code: MEETING_LIVE_CLOSE_CODES.stopped, reason: "stopped" });
    }
    expect(stateOf(meeting).alarm).toBeNull();
  });

  it("POST …/stop ends the live session before the batch pass", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    await sendAudio(meeting, writer, tone(1_000));
    const res = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(res.status).toBe(202);
    expect(writer.closed?.reason).toBe("stopped");
    expect(liveRows(meeting)).toHaveLength(1);
  });

  it("KW-2: a participant's stop closes every socket at once and drops what was not yet written down, for good", async () => {
    liveUsesGated();
    const meeting = await createMeeting();
    const { socket } = await openLive(meeting);
    const viewer = (await openLive(meeting, { role: "viewer" })).socket!;
    await sendAudio(meeting, socket!, tone(6000));
    await settle();
    stt.calls[0]!.release("before");
    await settle();
    await sendAudio(meeting, socket!, tone(7000));
    await settle();
    expect(stt.calls).toHaveLength(2);

    const { token } = (await world.call("POST", `/meetings/${meeting.id}/participant-link`)).body.data as { token: string };
    const waiting: Promise<unknown>[] = [];
    const stopped = await route(
      new Request(`https://meetings.internal/v1/public/recordings/${token}/stop`, { method: "POST", headers: { "x-internal-caller": "api-edge" } }),
      world.env,
      { waitUntil: (promise) => void waiting.push(promise) },
    );
    expect(stopped.status).toBe(200);
    for (const ws of [socket!, viewer]) {
      expect(ws.closed).toEqual({ code: MEETING_LIVE_CLOSE_CODES.participant_stopped, reason: "participant_stopped" });
      expect(ws.messages().at(-1)).toEqual({ type: "closed", reason: "participant_stopped" });
    }
    // The window being written down, and frames still on their way, come to nothing.
    stt.calls[1]!.release("after");
    await objectOf(meeting).webSocketMessage(socket as unknown as WebSocket, tone(250));
    await settle();
    await Promise.all(waiting);
    expect(liveRows(meeting).map((row) => row.text).filter(Boolean)).toEqual(["before"]);
    expect(stt.calls).toHaveLength(2);

    const again = await openLive(meeting);
    expect(again.status).toBe(409);
    expect(((await again.response.json()) as { error: { code: string } }).error.code).toBe("recording_stopped");
    // And past the worker's check, from the object, which remembers after a restart too.
    const restarted = new MeetingSession(stateOf(meeting) as unknown as DurableObjectState, world.env);
    const upgrade = await restarted.fetch(
      new Request("https://meeting-session.internal/live", {
        headers: { upgrade: "websocket", "x-live-org-id": ORG_A, "x-live-meeting-id": uuidOf(meeting.id), "x-live-role": "writer" },
      }),
    );
    expect(upgrade.status).toBe(409);
  });

  it("KW-3: a rule made while it records closes the session within a minute, and refuses the next", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const { socket } = await openLive(meeting);
    await sendAudio(meeting, socket!, tone(6000));
    const added = await world.call("POST", "/recording-rules", { body: { action: "block", when: { kind: "no_event" } } });
    expect(added.status).toBe(201);
    rt.time += 59_000;
    await sendAudio(meeting, socket!, tone(250));
    await settle();
    expect(socket!.closed).toBeNull();
    rt.time += 1_000;
    await sendAudio(meeting, socket!, tone(250));
    await settle();
    expect(socket!.closed).toEqual({ code: MEETING_LIVE_CLOSE_CODES.recording_refused, reason: "recording_refused" });
    expect((await openLive(meeting)).status).toBe(409);
    // A client that goes on sending, and does not answer the close, is not heard.
    const [heard, rows] = [stt.calls.length, liveRows(meeting).length];
    for (let ms = 0; ms < 8_000; ms += 250) await objectOf(meeting).webSocketMessage(socket as unknown as WebSocket, tone(250));
    await settle();
    expect([stt.calls.length, liveRows(meeting).length]).toEqual([heard, rows]);
    // Not for good, as a participant's stop is: the rule goes, and it may go on.
    await world.call("DELETE", `/recording-rules/${(added.body.data.rule as { id: string }).id}`);
    const next = await openLive(meeting);
    expect(next.status).toBe(101);
    await sendAudio(meeting, next.socket!, tone(6_000));
    await settle();
    expect(liveRows(meeting).length).toBeGreaterThan(rows);
  });

  it("KW-3: what was being written down when a rule refused is not kept; rules that cannot be read end nothing", async () => {
    liveUsesGated();
    const meeting = await createMeeting();
    const { socket } = await openLive(meeting);
    world.database.intercept = (query) => {
      if (query.includes("kw_rules")) throw new Error("d1 down");
    };
    rt.time += 61_000;
    await sendAudio(meeting, socket!, tone(6_000));
    await settle();
    expect(socket!.closed).toBeNull();
    expect(stt.calls).toHaveLength(1);
    world.database.intercept = null;
    await world.call("POST", "/recording-rules", { body: { action: "block", when: { kind: "no_event" } } });
    rt.time += 61_000;
    await sendAudio(meeting, socket!, tone(250));
    await settle();
    expect(socket!.closed?.reason).toBe("recording_refused");
    stt.calls[0]!.release("after");
    await settle();
    expect(liveRows(meeting).map((row) => row.text).filter(Boolean)).toEqual([]);
  });

  it("KW-4: once transcripts are kept to who recorded, others stop hearing it within a minute, and none come", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const early = await openLive(meeting, { role: "viewer", actor: VIEWER });
    const { socket } = await openLive(meeting);
    await sendAudio(meeting, socket!, tone(6_000));
    await settle();
    expect(early.socket!.messages().some((m) => m.type === "segment")).toBe(true);
    await world.call("PATCH", "/meeting-prefs", { body: { workspaceTranscriptSharing: "recorder" } });
    rt.time += 60_000;
    await sendAudio(meeting, socket!, tone(250));
    await settle();
    expect(early.socket!.closed).toEqual({ code: MEETING_LIVE_CLOSE_CODES.transcript_private, reason: "transcript_private" });
    const heard = early.socket!.messages().length;
    await sendAudio(meeting, socket!, tone(6_000));
    await settle();
    expect(early.socket!.messages()).toHaveLength(heard);
    expect(socket!.closed).toBeNull();
    expect((await openLive(meeting, { role: "viewer", actor: VIEWER })).status).toBe(403);
    // Someone else may start one nobody has recorded, and is its recorder; if that cannot be noted, it does not start.
    const theirs = await createMeeting();
    world.database.intercept = (query) => {
      if (query.includes("SET recorded_by")) throw new Error("d1 down");
    };
    expect((await openLive(theirs, { actor: ADMIN })).status).toBe(503);
    expect(meetingRow(theirs).state).toBe("idle");
    world.database.intercept = null;
    expect((await openLive(theirs, { actor: ADMIN })).status).toBe(101);
    // Waiting on one nobody has recorded yet is refused too; its maker may.
    const idle = await createMeeting();
    expect((await openLive(idle, { role: "viewer", actor: VIEWER })).status).toBe(403);
    expect((await openLive(idle, { role: "viewer" })).status).toBe(101);
  });

  it("a 2 s pause in the frames cuts the partial window", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    await sendAudio(meeting, writer, tone(1_500));
    rt.time += 2_000;
    rt.fire();
    await settle();
    expect(liveRows(meeting)).toEqual([{ seq: 500, start_ms: 0, end_ms: 1500, text: "window 0", source: "live" }]);
    // The clock goes on from there.
    await sendAudio(meeting, writer, tone(1_000));
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    expect(liveRows(meeting).map((r) => [r.start_ms, r.end_ms])).toEqual([
      [0, 1500],
      [1500, 2500],
    ]);
  });

  it("closes the session after 2 minutes without audio", async () => {
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    const state = stateOf(meeting);
    expect(state.alarm).toBe(rt.time + MEETING_LIVE_IDLE_MS);

    rt.time += 60_000;
    await sendAudio(meeting, writer, silence(250));
    rt.time += 90_000; // 90 s since the last audio: not yet
    await objectOf(meeting).alarm();
    expect(writer.closed).toBeNull();
    expect(state.alarm).toBe(rt.time - 90_000 + MEETING_LIVE_IDLE_MS);

    rt.time += 30_000;
    await objectOf(meeting).alarm();
    expect(writer.messages().at(-1)).toEqual({ type: "closed", reason: "idle" });
    expect(writer.closed).toEqual({ code: MEETING_LIVE_CLOSE_CODES.idle, reason: "idle" });
  });

  it("caps a session at 4 hours, audio or not", async () => {
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    const viewer = (await openLive(meeting, { role: "viewer" })).socket!;
    // Audio every minute for four hours: never idle.
    for (let minute = 1; minute <= 240; minute++) {
      rt.time += 60_000;
      await sendAudio(meeting, writer, silence(250));
      if (minute < 240) {
        await objectOf(meeting).alarm();
        expect(writer.closed).toBeNull();
      }
    }
    expect(rt.time - Date.parse("2026-12-15T10:00:00Z")).toBe(MEETING_LIVE_MAX_SESSION_MS);
    await objectOf(meeting).alarm();
    for (const socket of [writer, viewer]) {
      expect(socket.closed).toEqual({ code: MEETING_LIVE_CLOSE_CODES.max_duration, reason: "max_duration" });
    }
  });

  it("resume moves the clock forward before the first frame, and is refused after audio", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "resume", offsetMs: 60_000 }));
    await sendAudio(meeting, writer, tone(1_000));
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "resume", offsetMs: 90_000 }));
    expect(writer.messages().at(-1)).toEqual({ type: "error", code: "bad_resume" });
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    // Bucket 2 (60–90 s): seq 2500.
    expect(liveRows(meeting)).toEqual([{ seq: 2500, start_ms: 60_000, end_ms: 61_000, text: "window 0", source: "live" }]);
  });

  it("a reconnecting writer continues the clock where the last session left it", async () => {
    liveUsesGated();
    stt.auto = true;
    const meeting = await createMeeting();
    const first = (await openLive(meeting)).socket!;
    await sendAudio(meeting, first, tone(2_000));
    await objectOf(meeting).webSocketClose(first as unknown as WebSocket, 1006, "", false);
    first.close(1006, "gone");
    const again = (await openLive(meeting)).socket!;
    expect(again.messages()[0]).toEqual({ type: "ready", role: "writer", clockMs: 2000 });
    await sendAudio(meeting, again, tone(1_000));
    await objectOf(meeting).webSocketMessage(again as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    expect(liveRows(meeting).map((r) => [r.seq, r.start_ms, r.end_ms])).toEqual([
      [500, 0, 2000],
      [501, 2000, 3000],
    ]);
  });

  it("a failed window is not stored: the error goes to the sockets and the next window goes on", async () => {
    liveUsesGated();
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    await sendAudio(meeting, writer, tone(12_000));
    await settle();
    stt.calls[0]!.fail();
    await settle();
    expect(writer.messages().some((m) => m.type === "error" && m.code === "transcription_failed")).toBe(true);
    stt.calls[1]!.release("second");
    await settle();
    expect(liveRows(meeting).map((r) => [r.start_ms, r.text])).toEqual([[6000, "second"]]);
  });

  it("drops the oldest window when transcription falls more than six windows behind", async () => {
    liveUsesGated();
    const meeting = await createMeeting();
    const writer = (await openLive(meeting)).socket!;
    // 8 windows of 6 s: one in flight, six queued, one dropped.
    await sendAudio(meeting, writer, tone(48_000));
    await settle();
    expect(writer.messages().filter((m) => m.type === "error" && m.code === "behind")).toHaveLength(1);
    stt.auto = true;
    for (let i = 0; i < 10 && stt.calls.length > 0; i++) {
      stt.calls.forEach((call) => call.release());
      await settle();
    }
    // The 6–12 s window, the oldest queued, was dropped.
    expect(liveRows(meeting).map((r) => r.start_ms)).toEqual([0, 12_000, 18_000, 24_000, 30_000, 36_000, 42_000]);
  });
});

// ── Providers ────────────────────────────────────────────────

describe("live providers", () => {
  it("defaults to whisper-window; workers-ai-stream only when asked and the transcriber streams", () => {
    const env = { ENVIRONMENT: "test", TRANSCRIBER: { transcribe: () => Promise.resolve({ segments: [] }) } } as unknown as Env;
    expect(resolveLiveProvider(env)?.kind).toBe("window");
    expect(resolveLiveProvider({ ...env, MEETINGS_LIVE_PROVIDER: "workers-ai-stream" })?.kind).toBe("window");
    const streaming = { ...env, MEETINGS_LIVE_PROVIDER: "workers-ai-stream" } as Env;
    streaming.TRANSCRIBER = { transcribe: env.TRANSCRIBER!.transcribe, stream: () => Promise.reject(new Error("x")) };
    expect(resolveLiveProvider(streaming)?.kind).toBe("stream");
    expect(resolveLiveProvider({ ENVIRONMENT: "stage" } as Env)).toBeNull();
  });

  it("reads Flux turns: updates are interim, EndOfTurn is final from the turn's start", () => {
    const read = createFluxReader();
    expect(read({ event: "StartOfTurn", turn_index: 0, audio_window_start: 1.2, audio_window_end: 1.4, transcript: "" })).toBeNull();
    expect(read(JSON.stringify({ event: "Update", turn_index: 0, audio_window_start: 1.4, audio_window_end: 2, transcript: "hel" }))).toEqual({
      startMs: 1200,
      endMs: 2000,
      text: "hel",
      final: false,
    });
    expect(read({ event: "EndOfTurn", turn_index: 0, audio_window_start: 2, audio_window_end: 3.5, transcript: " hello " })).toEqual({
      startMs: 1200,
      endMs: 3500,
      text: "hello",
      final: true,
    });
    expect(read("not json")).toBeNull();
  });

  it("a streaming provider's interims are sent, its finals stored, and silence between turns covered", async () => {
    const meeting = await createMeeting();
    let options: Parameters<NonNullable<Transcriber["stream"]>>[0] | null = null;
    const sent: number[] = [];
    world.env.MEETINGS_LIVE_PROVIDER = "workers-ai-stream";
    world.env.TRANSCRIBER = {
      transcribe: () => Promise.resolve({ segments: [] }),
      stream: (opts) => {
        options = opts;
        return Promise.resolve({ send: (pcm: ArrayBuffer) => void sent.push(pcm.byteLength), finish: () => Promise.resolve() });
      },
    };
    const writer = (await openLive(meeting)).socket!;
    await sendAudio(meeting, writer, tone(5_000));
    expect(sent).toHaveLength(20);
    options!.onSegment({ startMs: 1000, endMs: 1500, text: "hel", final: false });
    options!.onSegment({ startMs: 1000, endMs: 2500, text: "hello", final: true });
    await settle();
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    expect(writer.messages().filter((m) => m.type === "interim")).toEqual([{ type: "interim", startMs: 1000, endMs: 1500, text: "hel" }]);
    expect(liveRows(meeting).map((r) => [r.start_ms, r.end_ms, r.text])).toEqual([
      [0, 1000, ""],
      [1000, 2500, "hello"],
      [2500, 5000, ""],
    ]);
  });

  describe("KW-5: numbers hidden", () => {
    const hide = () => world.call("PATCH", "/meeting-prefs", { body: { hideNumbers: true } });
    const sentTo = (socket: FakeSocket) => JSON.stringify(socket.messages());

    /** Each text said for six seconds, one after another; "" is silence. */
    async function talk(meeting: PublicMeeting, socket: FakeSocket, says: string[]): Promise<void> {
      for (const text of says) {
        const before = stt.calls.length;
        await sendAudio(meeting, socket, text === "" ? silence(6_000) : tone(6_000));
        await settle();
        if (text !== "") stt.calls[before]!.release(text);
        await settle();
      }
    }
    const texts = (meeting: PublicMeeting) => liveRows(meeting).map((row) => row.text);
    const stop = (meeting: PublicMeeting, socket: FakeSocket) => objectOf(meeting).webSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    async function begin(): Promise<{ meeting: PublicMeeting; socket: FakeSocket }> {
      await hide();
      liveUsesGated();
      const meeting = await createMeeting();
      return { meeting, socket: (await openLive(meeting)).socket! };
    }

    it("one said across several windows is in neither the store nor what the app is sent; every line is there at once", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["We agreed. It is four two four two,"]);
      expect(texts(meeting)).toEqual(["We agreed. It is …,"]);
      await talk(meeting, socket, ["4242 4242", "4242, and it's Jo", "Call 415 555"]);
      await stop(meeting, socket);
      expect(texts(meeting)).toEqual(["We agreed. It is [card number]", "", ", and it's Jo", "Call [number]"]);
      expect(liveRows(meeting).map((row) => row.start_ms)).toEqual([0, 6_000, 12_000, 18_000]);
      expect(sentTo(socket)).not.toMatch(/\d{4} \d{4}|four two|415/);
      expect(sentTo(socket)).toContain("[card number]");
    });

    it("read out in pieces, with okays between and an um at the end, it is found", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["It is 4242 4242 uh", "Okay.", "4242 4242", "Thanks."]);
      expect(texts(meeting)).toEqual(["It is [card number] uh", "Okay.", "", "Thanks."]);
      expect(sentTo(socket)).not.toMatch(/4242/);
    });

    // Each plays a minute or more of talk.
    it.each([
      [["call me on 415 555", "0123 thanks"], ["call me on [phone number]", "thanks"]],
      [["it's 4242 4242 4242", "4242 thanks"], ["it's [card number]", "thanks"]],
      [["my card is", "4242", "4242", "4242", "4242 thanks"], ["my card is", "[card number]", "", "", "thanks"]],
      // Read out over a minute.
      [["it's 4242", "Yes.", "Okay.", "4242", "Yes.", "Okay.", "4242", "Yes.", "Okay.", "4242 thanks"], ["it's [card number]", "Yes.", "Okay.", "", "Yes.", "Okay.", "", "Yes.", "Okay.", "thanks"]],
    ])("long into a talk it is the same: %j", async (says, stored) => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, [...Array.from({ length: 9 }, () => "So we go on about the plan"), ...says]);
      expect(texts(meeting).slice(9)).toEqual(stored);
      expect(sentTo(socket)).not.toMatch(/4242|415|0123/);
    }, 30_000);

    it("a piece hidden after a silence stays hidden, unless the rest makes it a whole", async () => {
      for (const [rest, stored] of [
        [["let me find the rest"], ["it's [number]", "let me find the rest"]],
        [["4242 4242 thanks"], ["it's [card number]", "thanks"]],
      ] as const) {
        const { meeting, socket } = await begin();
        await talk(meeting, socket, ["it's 4242 4242", "", "", ...rest]);
        expect(texts(meeting).filter(Boolean)).toEqual(stored);
        expect(sentTo(socket)).not.toMatch(/4242/);
      }
    }, 30_000);

    it("one the audio is cut in, and misheard, leaves neither piece, as seen on stage", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["And my phone number is 4143", "I'm, I'm, I'm, I'm, 0, 1, 2, 3.", "We sold 4143 of them, in room 4143"]);
      await stop(meeting, socket);
      expect(texts(meeting)).toEqual(["And my phone number is [number]", "I'm, I'm, I'm, I'm, [number].", "We sold 4143 of them, in room 4143"]);
      expect(sentTo(socket)).not.toMatch(/is 4143|0, 1/);
    });

    it.each([
      [["The new phone number is 999", "dollars at launch"]],
      [["Call me on 12 5", "2026 in the morning"]],
      [["My number is 450", "for the quarter"]],
      [["On mobile it's 400", "milliseconds slower"]],
    ])("an ordinary number is written out once the next line tells: %j", async (says) => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, says);
      expect(texts(meeting)).toEqual(says);
      expect(sentTo(socket)).not.toContain("[number]");
    });

    it("digits without an end are in neither", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, [...Array.from({ length: 25 }, () => "4242 4242"), "thanks"]);
      expect(texts(meeting).join()).not.toMatch(/\d/);
      expect(sentTo(socket)).not.toMatch(/4242/);
    }, 30_000);

    it("turned on in the middle of one, what is left of it is hidden", async () => {
      liveUsesGated();
      const meeting = await createMeeting();
      const { socket } = await openLive(meeting);
      await talk(meeting, socket!, ["it's 4242 4242"]);
      await hide();
      rt.time += 31_000;
      await talk(meeting, socket!, ["4242 4242 thanks"]);
      expect(texts(meeting)).toEqual(["it's 4242 4242", "[number] thanks"]);
    });

    it("what was said in the window before tells what a number is", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["My mobile number is", "555 0123 thanks", "write to jo dot smith at", "acme dot com please"]);
      expect(texts(meeting)).toEqual(["My mobile number is", "[phone number] thanks", "write to [email address]", "please"]);
    });

    it("a number that is none is said as soon as something follows, or nothing does", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["We sold it in 2026"]);
      expect(texts(meeting)).toEqual(["We sold it in …"]);
      await talk(meeting, socket, ["to Acme", "for the year 2027", "", ""]);
      expect(texts(meeting).filter(Boolean)).toEqual(["We sold it in 2026", "to Acme", "for the year 2027"]);
      const last = socket.messages().filter((m) => m.type === "segment").map((m) => (m as { text: string }).text);
      expect(last).toEqual(["We sold it in …", "to Acme", "We sold it in 2026", "for the year …", "for the year 2027"]);
    });

    it("a pause leaves nothing waiting: an object that is put to sleep and woken loses no text and no time", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["Hello there", "we sold 2026", "and 415"]);
      for (let n = 0; n < 2; n += 1) {
        expect(texts(meeting).at(-1)).toBe("and …");
        rt.time += 6_000;
        rt.fire();
        await settle();
      }
      expect(texts(meeting)).toEqual(["Hello there", "we sold 2026", "and 415"]);
      const woken = new MeetingSession(stateOf(meeting) as unknown as DurableObjectState, world.env);
      sessions.objects.set(uuidOf(meeting.id), woken);
      await talk(meeting, socket, ["after the pause"]);
      expect(liveRows(meeting).at(-1)).toMatchObject({ start_ms: 18_000, text: "after the pause" });
    });

    it("a meeting that begins with a number is written down once, not by the batch pass too", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["Testing, one two, one two", "", "", "", ""]);
      const put = await world.call("PUT", `/meetings/${meeting.id}/audio/0`, { bytes: "Testing, one two, one two", headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } });
      expect(put.status).toBe(201);
      await world.settle();
      await talk(meeting, socket, ["Shall we begin?"]);
      await stop(meeting, socket);
      expect(liveRows(meeting).filter((row) => row.text.startsWith("Testing")).map((row) => row.source)).toEqual(["live"]);
    });

    it("turned on while it records, and then not to be read: nothing more is stored", async () => {
      liveUsesGated();
      const meeting = await createMeeting();
      const { socket } = await openLive(meeting);
      await talk(meeting, socket!, ["Hello"]);
      await hide();
      rt.time += 40_000;
      world.database.intercept = (query) => {
        if (query.includes("hide_numbers")) throw new Error("d1 down");
      };
      await talk(meeting, socket!, ["4242 4242 4242 4242"]);
      expect(texts(meeting)).toEqual(["Hello"]);
      expect(sentTo(socket!)).not.toMatch(/4242/);
      world.database.intercept = null;
    });

    it("a stream's unfinished text shows no part of one", async () => {
      await hide();
      const meeting = await createMeeting();
      let options: Parameters<NonNullable<Transcriber["stream"]>>[0] | null = null;
      world.env.MEETINGS_LIVE_PROVIDER = "workers-ai-stream";
      world.env.TRANSCRIBER = {
        transcribe: () => Promise.resolve({ segments: [] }),
        stream: (opts) => {
          options = opts;
          return Promise.resolve({ send: () => undefined, finish: () => Promise.resolve() });
        },
      };
      const writer = (await openLive(meeting)).socket!;
      await sendAudio(meeting, writer, tone(5_000));
      options!.onSegment({ startMs: 0, endMs: 1_000, text: "it's 4242 42", final: false });
      options!.onSegment({ startMs: 0, endMs: 2_000, text: "it's 4242 4242", final: true });
      await settle();
      options!.onSegment({ startMs: 2_000, endMs: 3_000, text: "4242 4242 yes thanks", final: false });
      options!.onSegment({ startMs: 2_000, endMs: 4_000, text: "4242 4242 yes thanks", final: true });
      await settle();
      options!.onSegment({ startMs: 4_000, endMs: 5_000, text: "my mobile number is", final: true });
      options!.onSegment({ startMs: 5_000, endMs: 6_000, text: "555 0123 thanks", final: false });
      await settle();
      expect(writer.messages().filter((m) => m.type === "interim").map((m) => (m as { text: string }).text)).toEqual(["it's …", "yes thanks", "[phone number] thanks"]);
      expect(liveRows(meeting).map((r) => r.text)).toEqual(["it's [card number]", "yes thanks", "my mobile number is"]);
    });

    it("while it cannot be read whether to, nothing is stored or shown: the chunks are transcribed instead", async () => {
      liveUsesGated();
      stt.auto = true;
      const meeting = await createMeeting();
      world.database.intercept = (query) => {
        if (query.includes("hide_numbers")) throw new Error("d1 down");
      };
      const { socket } = await openLive(meeting);
      await sendAudio(meeting, socket!, tone(6_000));
      await settle();
      expect(liveRows(meeting)).toEqual([]);
      expect(socket!.messages().filter((m) => m.type === "segment")).toEqual([]);
      world.database.intercept = null;
      await sendAudio(meeting, socket!, tone(6_000));
      await settle();
      expect(liveRows(meeting)).toHaveLength(1);
    });

    it("an unfinished number stays unsaid when someone in the meeting stops it", async () => {
      const { meeting, socket } = await begin();
      await talk(meeting, socket, ["The code is 4242"]);
      const { token } = (await world.call("POST", `/meetings/${meeting.id}/participant-link`)).body.data as { token: string };
      await route(new Request(`https://meetings.internal/v1/public/recordings/${token}/stop`, { method: "POST", headers: { "x-internal-caller": "api-edge" } }), world.env, { waitUntil: () => undefined });
      await settle();
      expect(texts(meeting)).toEqual(["The code is …"]);
    });
  });

  it("KG-7: a stream that dies mid-turn hands its unfinalised audio to the windows, with the reason", async () => {
    const meeting = await createMeeting();
    let options: Parameters<NonNullable<Transcriber["stream"]>>[0] | null = null;
    const windowed: number[] = [];
    world.env.MEETINGS_LIVE_PROVIDER = "workers-ai-stream";
    world.env.TRANSCRIBER = {
      transcribe: (audio: ArrayBuffer) => {
        windowed.push(audio.byteLength);
        return Promise.resolve({ segments: [{ startMs: 0, endMs: 1, text: "from the window" }] });
      },
      stream: (opts) => {
        options = opts;
        return Promise.resolve({ send: () => undefined, finish: () => Promise.resolve() });
      },
    };
    const writer = (await openLive(meeting)).socket!;
    await sendAudio(meeting, writer, tone(2_000));
    options!.onSegment({ startMs: 0, endMs: 1_000, text: "first turn", final: true });
    await settle();
    await sendAudio(meeting, writer, tone(4_000));
    // Flux closes before finalising 1–6 s.
    options!.onError("closed:1011:test");
    await settle();
    await objectOf(meeting).webSocketMessage(writer as unknown as WebSocket, JSON.stringify({ type: "stop" }));
    await settle();
    expect(writer.messages().find((m) => m.type === "error")).toEqual({
      type: "error",
      code: "transcription_failed",
      detail: "closed:1011:test",
    });
    const rows = liveRows(meeting).map((r) => [r.start_ms, r.end_ms, r.text]);
    expect(rows[0]).toEqual([0, 1000, "first turn"]);
    // Nothing between the last final (1 s) and the end of the audio (6 s) is lost.
    expect(rows.slice(1).map((r) => r[0])[0]).toBe(1000);
    expect(rows[rows.length - 1]![1]).toBe(6000);
    expect(rows.some((r) => r[2] === "from the window")).toBe(true);
    expect(windowed.length).toBeGreaterThan(0);
  });

  it("KG-7: a Flux error message ends the stream with its reason", () => {
    expect(fluxProblem(JSON.stringify({ type: "Error", code: "BAD_AUDIO", description: "unsupported" }))).toBe(
      "provider_error:BAD_AUDIO:unsupported",
    );
    expect(fluxProblem(JSON.stringify({ event: "Update", transcript: "hi" }))).toBeNull();
    expect(fluxProblem("not json")).toBeNull();
  });
});

// ── Deployment ───────────────────────────────────────────────

describe("the Durable Object's declaration", () => {
  // String-aware: a `//` inside a value is not a comment.
  function stripJsoncComments(text: string): string {
    let out = "";
    let inString = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (inString) {
        out += c;
        if (c === "\\") out += text[++i] ?? "";
        else if (c === '"') inString = false;
      } else if (c === '"') {
        inString = true;
        out += c;
      } else if (c === "/" && text[i + 1] === "/") {
        while (i < text.length && text[i] !== "\n") i++;
        out += "\n";
      } else if (c === "/" && text[i + 1] === "*") {
        i = text.indexOf("*/", i + 2) + 1;
      } else {
        out += c;
      }
    }
    return out;
  }

  const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps/meetings-worker");
  const raw = readFileSync(resolve(dir, "wrangler.template.jsonc"), "utf-8");
  const template = JSON.parse(stripJsoncComments(raw)) as {
    env: Record<
      string,
      {
        vars?: Record<string, string>;
        durable_objects?: { bindings: Array<{ name: string; class_name: string }> };
        migrations?: Array<{ tag: string; new_sqlite_classes?: string[] }>;
      }
    >;
  };

  // KG-7: Flux was tried on stage and rejected (the binding's KeepAlive); both run whisper-window.
  it.each([
    ["stage", "whisper-window"],
    ["prod", "whisper-window"],
  ])("%s binds the SQLite-backed MeetingSession and Conversation, live provider %s", (name, provider) => {
    const env = template.env[name]!;
    expect(env.durable_objects?.bindings).toEqual([
      { name: "MEETING_SESSION", class_name: "MeetingSession" },
      { name: "CONVERSATION", class_name: "Conversation" },
    ]);
    expect(env.migrations).toEqual([
      { tag: "v1", new_sqlite_classes: ["MeetingSession"] },
      { tag: "v2", new_sqlite_classes: ["Conversation"] },
    ]);
    expect(env.vars?.MEETINGS_LIVE_PROVIDER).toBe(provider);
  });

  it("asks for no new secret: no streaming vendor key anywhere", () => {
    expect(raw).not.toContain("MEETINGS_STT_API_KEY");
    expect(readFileSync(resolve(dir, "component.yaml"), "utf-8")).not.toContain("MEETINGS_STT_API_KEY");
  });

  it("the worker entry exports the class", () => {
    expect(readFileSync(resolve(dir, "src/index.ts"), "utf-8")).toContain('export { MeetingSession } from "./live/session.js";');
  });
});

// ── Gap-fill: the batch path skips what live covered ─────────

describe("the batch path fills only the gaps", () => {
  function live(meeting: PublicMeeting, ranges: Array<[number, number, string?]>): Promise<unknown> {
    const repo = createLiveTranscriptRepository(createSqlExecutor(world.database.binding));
    return repo.storeLiveSegments(
      ORG_A,
      uuidOf(meeting.id),
      ranges.map(([startMs, endMs, text], i) => ({ seq: nextLiveSeq({ bucket: -1, next: 0 }, startMs).seq + i, startMs, endMs, speaker: null, text: text ?? "said" })),
      new Date(),
    );
  }

  async function upload(meeting: PublicMeeting, seq: number, text: string, durationMs = 30_000) {
    const res = await world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, {
      bytes: text,
      headers: { "content-type": "audio/webm", "x-audio-duration-ms": String(durationMs) },
    });
    expect([200, 201]).toContain(res.status);
    await world.settle();
  }

  function batchRows(meeting: PublicMeeting): Array<{ seq: number; text: string }> {
    return world.database.db
      .prepare(`SELECT seq, text FROM kg_transcript_segments WHERE meeting_id = ? AND source = 'batch' ORDER BY seq`)
      .all(uuidOf(meeting.id)) as Array<{ seq: number; text: string }>;
  }

  function liveRows(meeting: PublicMeeting): Array<{ start: number; text: string }> {
    return world.database.db
      .prepare(`SELECT start_ms AS start, text FROM kg_transcript_segments WHERE meeting_id = ? AND source = 'live' ORDER BY start_ms`)
      .all(uuidOf(meeting.id)) as Array<{ start: number; text: string }>;
  }

  function chunks(meeting: PublicMeeting): Array<{ seq: number; deleted: boolean }> {
    return (
      world.database.db
        .prepare(`SELECT seq, deleted_at FROM kg_audio_chunks WHERE meeting_id = ? ORDER BY seq`)
        .all(uuidOf(meeting.id)) as Array<{ seq: number; deleted_at: string | null }>
    ).map((row) => ({ seq: row.seq, deleted: row.deleted_at !== null }));
  }

  function usage(): number {
    return world.database.count("metering_usage_records", `metric = 'meeting.audio_seconds'`);
  }

  it("computes the covered share of a range", () => {
    expect(coveredShare([{ startMs: 0, endMs: 30_000 }], 0, 30_000)).toBe(1);
    expect(coveredShare([{ startMs: 0, endMs: 6_000 }, { startMs: 3_000, endMs: 9_000 }], 0, 30_000)).toBeCloseTo(0.3);
    expect(coveredShare([{ startMs: -5_000, endMs: 5_000 }, { startMs: 25_000, endMs: 40_000 }], 0, 30_000)).toBeCloseTo(1 / 3);
    expect(coveredShare([], 0, 30_000)).toBe(0);
  });

  it("numbers live seqs by 30 s bucket, above batch seqs", () => {
    let state = { bucket: -1, next: 0 };
    const seqs: number[] = [];
    for (const start of [0, 6_000, 12_000, 30_000, 36_000, 95_000]) {
      const next = nextLiveSeq(state, start);
      seqs.push(next.seq);
      state = next.state;
    }
    expect(seqs).toEqual([500, 501, 502, 1500, 1501, 3500]);
  });

  it("covered: the chunk gets no batch segments, but its audio is deleted and its seconds metered", async () => {
    const meeting = await createMeeting();
    await live(meeting, [[0, 6_000], [6_000, 12_000], [12_000, 18_000], [18_000, 24_000], [24_000, 28_000, ""]]);
    await upload(meeting, 0, "batch a|batch b");
    // The upload pass waits while the meeting has a live transcript.
    expect(chunks(meeting)).toEqual([{ seq: 0, deleted: false }]);
    const stop = await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(stop.body.data.meeting.state).toBe("ready");
    expect(batchRows(meeting)).toEqual([]);
    expect(chunks(meeting)).toEqual([{ seq: 0, deleted: true }]);
    expect(world.audio.objects.size).toBe(0);
    expect(usage()).toBe(1);
  });

  it("partly covered (under 90 %): the chunk is transcribed as before", async () => {
    const meeting = await createMeeting();
    await live(meeting, [[0, 6_000], [6_000, 12_000], [12_000, 18_000], [18_000, 24_000]]);
    await upload(meeting, 0, "batch a|batch b");
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(batchRows(meeting).map((r) => r.text)).toEqual(["batch a", "batch b"]);
    // KG-7: the batch text replaces the live text of that stretch, so it is listed once.
    expect(liveRows(meeting)).toEqual([]);
    expect(chunks(meeting)).toEqual([{ seq: 0, deleted: true }]);
    expect(usage()).toBe(1);
  });

  it("a whole chunk replaces only the live segments in its own range", async () => {
    const meeting = await createMeeting();
    // Chunk 0 (0–30 s) is half covered; chunk 1 (30–60 s) is fully covered.
    await live(meeting, [[0, 6_000], [6_000, 12_000], [30_000, 45_000], [45_000, 60_000]]);
    await upload(meeting, 0, "first");
    await upload(meeting, 1, "second");
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(batchRows(meeting)).toEqual([{ seq: 0, text: "first" }]);
    expect(liveRows(meeting).map((r) => r.start)).toEqual([30_000, 45_000]);
  });

  it("uncovered: a chunk the live session missed is transcribed, the covered one beside it is not", async () => {
    const meeting = await createMeeting();
    // Live heard the second chunk only (30–60 s).
    await live(meeting, [[30_000, 45_000], [45_000, 60_000]]);
    await upload(meeting, 0, "first");
    await upload(meeting, 1, "second");
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(batchRows(meeting)).toEqual([{ seq: 0, text: "first" }]);
    expect(chunks(meeting)).toEqual([
      { seq: 0, deleted: true },
      { seq: 1, deleted: true },
    ]);
    expect(usage()).toBe(2);
  });

  it("without live segments nothing changes: the upload pass transcribes at once", async () => {
    const meeting = await createMeeting();
    await upload(meeting, 0, "now");
    expect(batchRows(meeting)).toEqual([{ seq: 0, text: "now" }]);
  });

  it("the sweeper applies the same rule to a recording meeting's old chunks", async () => {
    const meeting = await createMeeting();
    await live(meeting, [[0, 30_000]]);
    await upload(meeting, 0, "batch");
    const later = new Date(Date.now() + 5 * 60_000);
    const summary = await sweep(world.env, () => later);
    expect(summary.transcribed).toBe(1);
    expect(batchRows(meeting)).toEqual([]);
    expect(chunks(meeting)).toEqual([{ seq: 0, deleted: true }]);
  });
});
