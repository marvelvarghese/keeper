// The `MeetingSession` Durable Object (KG-6, design §3): one per meeting,
// named by the meeting's UUID. It holds the meeting's live sockets, turns the
// writer's audio into transcript segments, stores the finals in
// `kg_transcript_segments` with `source = 'live'`, and sends them to every
// socket. The worker authorizes and forwards the upgrade (src/handlers/live.ts);
// nothing reaches this object any other way.
//
// Sockets use the hibernation API (`state.acceptWebSocket`): the first writer
// socket is tagged `writer`, every other one `viewer` and may only receive.
// While audio flows the object stays in memory (the windower and the queue live
// there); after a 2 s pause the partial window is cut, so an object that
// hibernates has nothing buffered. What must survive — the meeting, the audio
// clock, the live seq counter, the session's start and last audio — is in
// storage.
//
// Limits: a session (from its first socket until its last closes) is closed
// after 4 hours, and after 2 minutes with no audio; an alarm checks both. One
// window is transcribed at a time; the next waits, and past MAX_QUEUED_MS
// the oldest is dropped (`behind`) — a gap the batch chunks fill.

import {
  MEETING_LIVE_CLOSE_CODES,
  MEETING_LIVE_IDLE_MS,
  MEETING_LIVE_MAX_FRAME_BYTES,
  MEETING_LIVE_MAX_SESSION_MS,
  MEETING_LIVE_PROTOCOL,
  MEETING_LIVE_SAMPLE_RATE,
  type MeetingLiveCloseReason,
  type MeetingLiveErrorCode,
  type MeetingLiveRole,
  type MeetingLiveServerMessage,
} from "@saas/contracts/meetings-live";
import { speakerOf, type AudioActivity, type AudioSource } from "@saas/contracts/meetings-activity";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createLiveTranscriptRepository, createMeetingsRepository, createSpeechRepository, type LiveSegmentRow } from "@saas/db/meetings";
import { hideLive, hideNumbers, opensIn, type LiveTexts } from "../hide-numbers.js";
import { runFinalPass } from "../final-pass.js";
import { writeAutoNotes, type AutoNotesMember, type AutoNotesRequest } from "../auto-notes.js";
import type { Env } from "../env.js";
import { meetingPublicId } from "../ids.js";
import { mayRecord, refuses, RULES_CACHED_MS } from "../rules.js";
import { mayReadTranscript } from "../workspace-choices.js";
import { resolveLiveProvider, type LiveProvider, type StreamSegment, type TranscriberStream } from "../stt/stream.js";
import type { Transcriber } from "../stt/transcriber.js";
import { speechOptions } from "../transcription.js";
import { nextLiveSeq, type LiveSeqState } from "./coverage.js";
import { encodeWav, msToSamples, pcmFromBytes, PcmWindower, samplesToMs, WINDOW_MAX_MS, type PcmWindow } from "./pcm.js";

/** Headers the worker sets on the forwarded upgrade. */
export const LIVE_ORG_HEADER = "x-live-org-id";
export const LIVE_MEETING_HEADER = "x-live-meeting-id";
export const LIVE_ROLE_HEADER = "x-live-role";
export const LIVE_SUBJECT_HEADER = "x-live-subject";
/** The host of the worker's calls to the object. */
export const LIVE_SESSION_HOST = "https://meeting-session.internal";

/** A pause in the audio this long cuts the partial window. */
export const PARTIAL_FLUSH_MS = 2_000;
/**
 * Audio waiting behind the window in flight before the oldest is dropped: six
 * of the longest windows. By length, not by count: a quick exchange between
 * two people is cut into many short ones (KV-2).
 */
export const MAX_QUEUED_MS = 6 * WINDOW_MAX_MS;
/** KV-2: a change of speaker cuts the window once it holds this much. */
export const SPEAKER_CUT_MIN_MS = 1_500;
/** KV-3: how long the language and terms read are used before they are read again. */
const SPEECH_SETTINGS_MS = 30_000;
/** KW-5: a piece once hidden stays so, unless it is found to be a part of a whole number. */
const bringsBack = (hidden: string, text: string): boolean =>
  hidden.includes("[number]") && !/\[[a-z ]+\]/i.test(text) && text !== hidden.replace("[number]", "").replace(/ {2,}/g, " ").trim() && text !== "";
/** KW-5: how much of the recording is read again with what follows it, for numbers said in pieces. */
const RECENT_MS = 45_000;
/** …and how long one number may take to say, with the okays between. */
const NUMBER_MAX_MS = 120_000;
/** …and after how long without words a number is taken to be over. */
const NUMBER_OVER_MS = 8_000;
/** KV-2: how far back intervals are kept: longer than any audio waits for its text. */
const ACTIVITY_KEPT_MS = 5 * 60_000;
/** KG-7: at most 30 s of a stream's unfinalised audio is kept for the fallback (16 kHz × 2 bytes × 30 s). */
export const MAX_STREAM_PENDING_BYTES = 16_000 * 2 * 30;
/** How long a stop waits for the last windows to be transcribed. */
export const STOP_DRAIN_MS = 15_000;

/** What the runtime gives the object; a seam so tests can run it in Node. */
export interface LiveRuntime {
  pair(): { client: WebSocket; server: WebSocket };
  /** The 101 answer carrying the client end, with the accepted subprotocol if any. */
  upgrade(client: WebSocket, protocol: string | null): Response;
  now(): number;
  /** Run `fn` after `ms`; answers a cancel. */
  setTimer(fn: () => void, ms: number): () => void;
}

export const workersRuntime: LiveRuntime = {
  pair() {
    const pair = new WebSocketPair();
    return { client: pair[0], server: pair[1] };
  },
  upgrade(client, protocol) {
    const headers = new Headers();
    if (protocol) headers.set("sec-websocket-protocol", protocol);
    return new Response(null, { status: 101, webSocket: client, headers });
  },
  now: () => Date.now(),
  setTimer(fn, ms) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

interface Meta {
  orgId: string;
  meetingId: string;
}

interface Clock {
  /** The audio clock in samples: where the next audio starts. */
  samples: number;
  seq: LiveSeqState;
}

interface SessionTimes {
  startedAt: number;
  lastAudioAt: number;
}

interface Attachment {
  role: MeetingLiveRole;
  /** This socket has sent audio (a `resume` after that is refused). */
  heardAudio: boolean;
  /** KV-2: the source the writer last said its audio comes from; absent until it says one. */
  source?: AudioSource | null;
  /** KW-4: whose socket it is. */
  subjectId?: string;
}

function log(level: "warn" | "error", msg: string, fields: Record<string, unknown>): void {
  // eslint-disable-next-line no-console -- structured operational line; ids only, never audio or text
  console[level](JSON.stringify({ level, msg, ...fields }));
}

function attachmentOf(ws: WebSocket): Attachment {
  const raw = ws.deserializeAttachment() as Partial<Attachment> | null;
  return {
    role: raw?.role === "writer" ? "writer" : "viewer",
    heardAudio: raw?.heardAudio === true,
    ...(raw?.source !== undefined ? { source: raw.source } : {}),
    ...(typeof raw?.subjectId === "string" ? { subjectId: raw.subjectId } : {}),
  };
}

function send(ws: WebSocket, message: MeetingLiveServerMessage): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // The socket is closing; its close handler tidies up.
  }
}

export class MeetingSession {
  private readonly rt: LiveRuntime;
  private loaded = false;
  /** KW-2: someone in the meeting stopped the recording. */
  private halted = false;
  /** KW-3: a rule refused the recording: what still arrives is dropped, until the route lets a writer in again. */
  private refused = false;
  /** KW-3: when the workspace's rules were last asked about; the route just did, when it is loaded. */
  private rulesAt: number;
  private meta: Meta | null = null;
  private clock: Clock = { samples: 0, seq: { bucket: -1, next: 0 } };
  private times: SessionTimes | null = null;

  private windower: PcmWindower | null = null;
  private readonly queue: PcmWindow[] = [];
  private draining: Promise<void> | null = null;
  private cancelPartialFlush: (() => void) | null = null;

  /** KV-3. */
  private speech: { readAt: number; options: { language?: string; keyterms?: string[] }; hide: boolean | null } | null = null;
  /**
   * KW-5: the last finals with words, while numbers are hidden. Each is stored
   * at once, without a number that may still go on. `raw` is read again with
   * the next, and is only ever here.
   */
  private recent: Array<LiveSegmentRow & { raw: string }> = [];
  /** KW-5: the first of them follows a break in what was heard, so a number may begin in its middle. */
  private cut = false;
  /** …and the next one will. */
  private broken = false;
  /** Finals are stored one after another. */
  private storing: Promise<void> = Promise.resolve();

  /** KV-2: which source was active when, on the meeting's clock; and the last one that was. */
  private activity: AudioActivity[] = [];
  private lastSource: AudioSource | null = null;

  private stream: TranscriberStream | null = null;
  /** Where the open stream's offsets start on the meeting clock, and the end of its last final. */
  private streamBase = 0;
  private streamCovered = 0;
  private streamFailed = false;
  /**
   * KG-7: the PCM sent to the stream since its last final, so a stream that
   * dies mid-turn hands that audio to the window fallback instead of losing it.
   * Capped (MAX_STREAM_PENDING_BYTES); the oldest bytes go first.
   */
  private streamPending: Uint8Array[] = [];
  private streamPendingBytes = 0;
  /** Where `streamPending` starts on the meeting clock, in samples. */
  private streamPendingStart = 0;
  private provider: LiveProvider | null | undefined;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    this.rt = env.LIVE_RUNTIME ?? workersRuntime;
    this.rulesAt = this.rt.now();
  }

  // ── Entry points ──

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    await this.load();
    if (url.pathname === "/live" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return this.accept(request);
    }
    if (url.pathname === "/stop" && request.method === "POST") {
      await this.stop("stopped");
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/halt" && request.method === "POST") {
      await this.halt();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/notes" && request.method === "POST") {
      return this.noteAutoNotes((await request.json()) as AutoNotesRequest);
    }
    return new Response("not found", { status: 404 });
  }

  /**
   * KW-2: someone in the meeting stopped it. Nothing more is heard: what is
   * buffered or being transcribed is dropped (the store refuses it too), and
   * every socket closes at once. For good.
   */
  private async halt(): Promise<void> {
    this.halted = true;
    await this.state.storage.put("halted", true);
    this.dropHeard();
    this.closeAll("participant_stopped");
    await this.endSession();
  }

  /** Forget everything heard and not yet stored. */
  private dropHeard(): void {
    this.queue.length = 0;
    this.windower = null;
    const stream = this.stream;
    this.stream = null;
    this.streamPending = [];
    this.streamPendingBytes = 0;
    this.recent = [];
    this.broken = true;
    void stream?.finish().catch(() => undefined);
  }

  /**
   * KW-3: a rule made while it records ends the session. KW-4: and whoever the
   * transcript is no longer for stops hearing it. The route checked when they
   * came; from then on, once a minute.
   */
  private async checkRules(): Promise<void> {
    if (!this.meta || !this.env.PLATFORM_DB) return;
    const executor = createSqlExecutor(this.env.PLATFORM_DB);
    try {
      const meeting = await createMeetingsRepository(executor).getMeetingById(this.meta.orgId as Uuid, this.meta.meetingId as Uuid);
      if (!meeting.ok) return;
      for (const ws of this.state.getWebSockets()) {
        if (!mayReadTranscript(meeting.value, attachmentOf(ws).subjectId ?? "")) this.closeOne(ws, "transcript_private");
      }
      const rule = await mayRecord(this.env.PLATFORM_DB, meeting.value, true);
      // Not known: the last answer stands, and it is asked again in a minute.
      if (rule === "unavailable" || !refuses(rule)) return;
      // A socket is still heard until its client answers the close, and one
      // may never: nothing of it counts from here.
      this.refused = true;
      this.dropHeard();
      this.closeAll("recording_refused");
      await this.endSession();
    } finally {
      await executor.dispose();
    }
  }

  /** KV-5: remember who stopped the recording, and (`run`) write its notes from the alarm. */
  private async noteAutoNotes(request: AutoNotesRequest): Promise<Response> {
    if (request.member) await this.state.storage.put("notesMember", request.member);
    if (request.run) {
      await this.state.storage.put("notesDue", { orgId: request.orgId, meetingId: request.meetingId });
      await this.state.storage.setAlarm(this.rt.now());
    }
    return new Response(null, { status: 204 });
  }

  private async writeDueNotes(): Promise<void> {
    const due = await this.state.storage.get<{ orgId: string; meetingId: string }>("notesDue");
    if (!due) return;
    // Forgotten before it runs: an alarm that fails is run again, a run is not.
    // The sweeper asks again when none was made.
    await this.state.storage.delete("notesDue");
    const member = await this.state.storage.get<AutoNotesMember>("notesMember");
    try {
      // KV-8: first who said what, so the notes can say it.
      await runFinalPass(this.env, { orgId: due.orgId as Uuid, meetingId: due.meetingId as Uuid }, () => new Date(this.rt.now()));
      if (await writeAutoNotes(this.env, due, member ?? null, new Date(this.rt.now()))) await this.state.storage.delete("notesMember");
    } catch {
      log("warn", "meetings.auto_notes.failed", { meetingId: meetingPublicId(due.meetingId as Uuid) });
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.load();
    const attachment = attachmentOf(ws);

    if (typeof message === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch {
        parsed = null;
      }
      const type = parsed && typeof parsed === "object" ? (parsed as { type?: unknown }).type : undefined;
      if (type !== "stop" && type !== "resume" && type !== "source") return this.error(ws, "bad_message");
      if (attachment.role !== "writer") return this.error(ws, "read_only");
      if (type === "stop") return this.stop("stopped");
      if (type === "source") return this.source(ws, attachment, (parsed as { source?: unknown }).source);
      return this.resume(ws, attachment, (parsed as { offsetMs?: unknown }).offsetMs);
    }

    if (attachment.role !== "writer") return this.error(ws, "read_only");
    if (message.byteLength === 0 || message.byteLength % 2 !== 0 || message.byteLength > MEETING_LIVE_MAX_FRAME_BYTES) {
      return this.error(ws, "bad_frame");
    }
    if (!attachment.heardAudio) {
      attachment.heardAudio = true;
      ws.serializeAttachment(attachment);
    }
    await this.audio(message, attachment.source);
  }

  async webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    await this.load();
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "closing");
    } catch {
      // Already closed.
    }
    const others = this.state.getWebSockets().filter((other) => other !== ws);
    if (attachmentOf(ws).role === "writer") {
      // The writer left: transcribe what it sent; viewers stay until the idle close.
      await this.endAudio();
      await this.drained(STOP_DRAIN_MS);
    }
    if (others.length === 0) await this.endSession();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    await this.webSocketClose(ws, 1011, "error", false);
  }

  async alarm(): Promise<void> {
    await this.writeDueNotes();
    await this.load();
    if (this.state.getWebSockets().length === 0) {
      await this.endSession();
      return;
    }
    const now = this.rt.now();
    if (!this.times) {
      // Sockets without a session record (lost storage): start the clocks now.
      this.times = { startedAt: now, lastAudioAt: now };
      await this.state.storage.put("session", this.times);
    }
    if (now - this.times.startedAt >= MEETING_LIVE_MAX_SESSION_MS) return this.stop("max_duration");
    if (now - this.times.lastAudioAt >= MEETING_LIVE_IDLE_MS) return this.stop("idle");
    await this.state.storage.setAlarm(this.nextCheck());
  }

  // ── Sockets ──

  private async accept(request: Request): Promise<Response> {
    const orgId = request.headers.get(LIVE_ORG_HEADER);
    const meetingId = request.headers.get(LIVE_MEETING_HEADER);
    if (!orgId || !meetingId) return new Response("missing meeting", { status: 400 });
    if (this.halted) return new Response("recording stopped", { status: 409 });
    if (this.meta && (this.meta.meetingId !== meetingId || this.meta.orgId !== orgId)) {
      return new Response("another meeting's session", { status: 409 });
    }
    if (!this.meta) {
      this.meta = { orgId, meetingId };
      await this.state.storage.put("meta", this.meta);
    }

    const wantsWriter = request.headers.get(LIVE_ROLE_HEADER) === "writer";
    if (wantsWriter && this.refused) {
      this.refused = false;
      this.rulesAt = this.rt.now();
      // One left from before the refusal, whose client never closed it, is not heard again.
      for (const old of this.state.getWebSockets("writer")) old.serializeAttachment({ ...attachmentOf(old), role: "viewer", heardAudio: true } satisfies Attachment);
    }
    const role: MeetingLiveRole = wantsWriter && !this.state.getWebSockets("writer").some((ws) => attachmentOf(ws).role === "writer") ? "writer" : "viewer";
    const { client, server } = this.rt.pair();
    const openBefore = this.state.getWebSockets().length;
    this.state.acceptWebSocket(server, [role]);
    const subjectId = request.headers.get(LIVE_SUBJECT_HEADER);
    server.serializeAttachment({ role, heardAudio: false, ...(subjectId ? { subjectId } : {}) } satisfies Attachment);

    const now = this.rt.now();
    if (!this.times || openBefore === 0) {
      this.times = { startedAt: now, lastAudioAt: now };
      await this.state.storage.put("session", this.times);
      await this.state.storage.setAlarm(this.nextCheck());
    } else if (role === "writer") {
      // A writer (re)joining starts the idle clock again.
      this.times = { ...this.times, lastAudioAt: now };
      await this.state.storage.put("session", this.times);
    }

    send(server, { type: "ready", role, clockMs: samplesToMs(this.clock.samples) });
    const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
    return this.rt.upgrade(client, offered.includes(MEETING_LIVE_PROTOCOL) ? MEETING_LIVE_PROTOCOL : null);
  }

  private error(ws: WebSocket, code: MeetingLiveErrorCode): void {
    send(ws, { type: "error", code });
  }

  private broadcast(message: MeetingLiveServerMessage): void {
    for (const ws of this.state.getWebSockets()) send(ws, message);
  }

  /** Close every socket with `reason`, after the last audio is transcribed. */
  private async stop(reason: MeetingLiveCloseReason): Promise<void> {
    await this.endAudio();
    await this.drained(STOP_DRAIN_MS);
    this.closeAll(reason);
    await this.endSession();
  }

  private closeAll(reason: MeetingLiveCloseReason): void {
    for (const ws of this.state.getWebSockets()) this.closeOne(ws, reason);
  }

  private closeOne(ws: WebSocket, reason: MeetingLiveCloseReason): void {
    send(ws, { type: "closed", reason });
    try {
      ws.close(MEETING_LIVE_CLOSE_CODES[reason], reason);
    } catch {
      // Already closed.
    }
  }

  private async endSession(): Promise<void> {
    this.cancelPartialFlush?.();
    this.cancelPartialFlush = null;
    this.times = null;
    await this.state.storage.delete("session");
    await this.state.storage.deleteAlarm();
  }

  private nextCheck(): number {
    const times = this.times!;
    return Math.min(times.startedAt + MEETING_LIVE_MAX_SESSION_MS, times.lastAudioAt + MEETING_LIVE_IDLE_MS);
  }

  // ── Audio ──

  private async resume(ws: WebSocket, attachment: Attachment, offsetMs: unknown): Promise<void> {
    if (
      attachment.heardAudio ||
      typeof offsetMs !== "number" ||
      !Number.isFinite(offsetMs) ||
      offsetMs < 0 ||
      offsetMs > samplesToMs(this.clock.samples) + MEETING_LIVE_MAX_SESSION_MS
    ) {
      return this.error(ws, "bad_resume");
    }
    await this.endAudio();
    this.clock = { ...this.clock, samples: Math.max(this.clock.samples, msToSamples(offsetMs)) };
    this.windower = null;
    await this.state.storage.put("clock", this.clock);
  }

  /**
   * KV-2: the audio that follows comes from this source. When the other person
   * starts, the window buffered so far is cut there, so a window (and the one
   * segment it makes) holds one speaker, unless it would be too short to
   * transcribe well.
   */
  private source(ws: WebSocket, attachment: Attachment, source: unknown): void {
    if (source !== null && source !== "mic" && source !== "call") return this.error(ws, "bad_message");
    attachment.source = source;
    ws.serializeAttachment(attachment);
    if (source === null || !this.windower) return;
    const previous = this.lastSource;
    this.lastSource = source;
    if (previous === null || previous === source) return;
    if (samplesToMs(this.windower.bufferedSamples) < SPEAKER_CUT_MIN_MS) return;
    const window = this.windower.flush();
    if (window) this.enqueue(window);
  }

  /** Remember which source the next `samples` samples come from. */
  private noteSource(source: AudioSource | null, startSamples: number, samples: number): void {
    const fromMs = samplesToMs(startSamples);
    const toMs = samplesToMs(startSamples + samples);
    if (source !== null) {
      this.lastSource = source;
      const last = this.activity[this.activity.length - 1];
      if (last && last.source === source && last.toMs === fromMs) last.toMs = toMs;
      else this.activity.push({ fromMs, toMs, source });
    }
    // Nothing waits longer than the queue: older intervals label no one.
    while (this.activity.length > 0 && this.activity[0]!.toMs < fromMs - ACTIVITY_KEPT_MS) this.activity.shift();
  }

  private async audio(bytes: ArrayBuffer, source: AudioSource | null | undefined): Promise<void> {
    if (this.halted || this.refused) return;
    const now = this.rt.now();
    if (now - this.rulesAt >= RULES_CACHED_MS) {
      // Not waited for: frames are taken in the order they came.
      this.rulesAt = now;
      void this.checkRules();
    }
    if (this.times) this.times.lastAudioAt = now;
    this.cancelPartialFlush?.();
    this.cancelPartialFlush = this.rt.setTimer(() => {
      this.cancelPartialFlush = null;
      void this.endAudio().then(async () => {
        // KW-5: once it is written down, since the object may sleep after this.
        await this.draining;
        await this.storing;
        if (this.cancelPartialFlush || this.recent.length === 0) return;
        // Someone who looks for the rest of their number is quiet for a while.
        this.cancelPartialFlush = this.rt.setTimer(() => {
          this.cancelPartialFlush = null;
          void this.inTurn(() => this.numberIsOver());
        }, NUMBER_OVER_MS - PARTIAL_FLUSH_MS);
      });
    }, PARTIAL_FLUSH_MS);

    const provider = this.liveProvider();
    if (source !== undefined) this.noteSource(source, this.windower?.endSamples ?? this.clock.samples, bytes.byteLength >> 1);
    if (provider?.kind === "stream" && !this.streamFailed) {
      await this.streamAudio(provider, bytes);
      return;
    }
    const windower = (this.windower ??= new PcmWindower(this.clock.samples));
    for (const window of windower.push(pcmFromBytes(bytes))) this.enqueue(window);
  }

  /** Cut the partial window (or end the stream): the audio stopped, for now or for good. */
  private async endAudio(): Promise<void> {
    this.cancelPartialFlush?.();
    this.cancelPartialFlush = null;
    const last = this.windower?.flush();
    if (last) this.enqueue(last);
    if (this.stream) {
      const stream = this.stream;
      this.stream = null;
      await stream.finish().catch(() => undefined);
      await this.coverStreamTo(this.clock.samples);
    }
    if (this.times) await this.state.storage.put("session", this.times);
  }

  private liveProvider(): LiveProvider | null {
    if (this.provider === undefined) this.provider = resolveLiveProvider(this.env);
    return this.provider;
  }

  /**
   * KV-3: the meeting's language and terms, read again every half minute, so
   * a language chosen while it records applies to what follows. When they
   * cannot be read, the last ones known are used.
   */
  private async speechOptions(): Promise<{ language?: string; keyterms?: string[] }> {
    const now = this.rt.now();
    if (this.meta && this.env.PLATFORM_DB && (!this.speech || now - this.speech.readAt >= SPEECH_SETTINGS_MS)) {
      const executor = createSqlExecutor(this.env.PLATFORM_DB);
      try {
        const read = await createSpeechRepository(executor).getSpeechSettings(this.meta.orgId as Uuid, this.meta.meetingId as Uuid);
        this.speech = {
          // Asked again at the next text when it could not be read.
          readAt: read.ok ? now : now - SPEECH_SETTINGS_MS,
          options: read.ok ? speechOptions(read.value) : (this.speech?.options ?? {}),
          // KW-5: an old "no" is not an answer: until it is known, nothing is stored.
          hide: read.ok ? (read.value?.hideNumbers ?? false) : this.speech?.hide ? true : null,
        };
      } finally {
        await executor.dispose();
      }
    }
    return this.speech?.options ?? {};
  }

  private windowTranscriber(): Transcriber | null {
    const provider = this.liveProvider();
    if (!provider) return null;
    return provider.kind === "window" ? provider.transcriber : provider.fallback;
  }

  // ── whisper-window ──

  private enqueue(window: PcmWindow): void {
    // The clock moves as soon as a window is cut, so the next one follows it
    // even if this one is dropped or fails.
    this.clock = { ...this.clock, samples: msToSamples(window.endMs) };
    this.queue.push(window);
    let waiting = this.queue.reduce((ms, queued) => ms + queued.endMs - queued.startMs, 0);
    while (waiting > MAX_QUEUED_MS) {
      const dropped = this.queue.shift()!;
      waiting -= dropped.endMs - dropped.startMs;
      this.broadcast({ type: "error", code: "behind" });
    }
    this.draining ??= this.drain().finally(() => {
      this.draining = null;
    });
  }

  private async drain(): Promise<void> {
    for (let window = this.queue.shift(); window; window = this.queue.shift()) {
      await this.transcribeWindow(window);
    }
  }

  /** Wait for the queue to empty, at most `budgetMs`; then keep the clock. */
  private async drained(budgetMs: number): Promise<void> {
    if (this.draining) {
      let cancel = (): void => undefined;
      const timeout = new Promise<void>((resolve) => {
        cancel = this.rt.setTimer(resolve, budgetMs);
      });
      await Promise.race([this.draining, timeout]);
      cancel();
    }
    // KW-5: the audio ended, and so did a number it ended in.
    await this.inTurn(() => this.numberIsOver());
    await this.state.storage.put("clock", this.clock);
  }

  private async transcribeWindow(window: PcmWindow): Promise<void> {
    const transcriber = this.windowTranscriber();
    let text = "";
    if (!window.silent) {
      if (!transcriber) return; // Nothing can transcribe: no row, the chunks cover it.
      try {
        const result = await transcriber.transcribe(encodeWav(window.samples), {
          contentType: "audio/wav",
          ...(await this.speechOptions()),
        });
        text = result.segments.map((segment) => segment.text.trim()).filter(Boolean).join(" ");
      } catch {
        this.logIds("meetings.live.stt_failed");
        this.broadcast({ type: "error", code: "transcription_failed" });
        return;
      }
    }
    // A silent window, or one Whisper heard nothing in, is stored as an
    // empty-text marker: covered, so its chunk is not transcribed again.
    await this.storeFinal(window.startMs, window.endMs, text);
  }

  // ── workers-ai-stream ──

  private async streamAudio(provider: Extract<LiveProvider, { kind: "stream" }>, bytes: ArrayBuffer): Promise<void> {
    if (!this.stream) {
      this.streamBase = samplesToMs(this.clock.samples);
      this.streamCovered = this.streamBase;
      const { language } = await this.speechOptions();
      try {
        this.stream = await provider.transcriber.stream({
          sampleRate: MEETING_LIVE_SAMPLE_RATE,
          ...(language ? { language } : {}),
          onSegment: (segment) => void this.onStreamSegment(segment),
          onError: (detail) => this.onStreamError(detail),
        });
        this.streamPending = [];
        this.streamPendingBytes = 0;
        this.streamPendingStart = this.clock.samples;
      } catch {
        this.onStreamError("open_failed");
        const windower = (this.windower ??= new PcmWindower(this.clock.samples));
        for (const window of windower.push(pcmFromBytes(bytes))) this.enqueue(window);
        return;
      }
    }
    this.stream.send(bytes);
    this.keepPending(bytes);
    this.clock = { ...this.clock, samples: this.clock.samples + (bytes.byteLength >> 1) };
  }

  private keepPending(bytes: ArrayBuffer): void {
    this.streamPending.push(new Uint8Array(bytes.slice(0)));
    this.streamPendingBytes += bytes.byteLength;
    while (this.streamPendingBytes > MAX_STREAM_PENDING_BYTES && this.streamPending.length > 1) {
      const dropped = this.streamPending.shift()!;
      this.streamPendingBytes -= dropped.byteLength;
      this.streamPendingStart += dropped.byteLength >> 1;
    }
  }

  /** Forget the pending audio up to `endMs` on the meeting clock: a final covers it. */
  private releasePending(endMs: number): void {
    const until = msToSamples(endMs);
    while (this.streamPending.length > 0) {
      const head = this.streamPending[0]!;
      const headEnd = this.streamPendingStart + (head.byteLength >> 1);
      if (headEnd > until) break;
      this.streamPending.shift();
      this.streamPendingBytes -= head.byteLength;
      this.streamPendingStart = headEnd;
    }
  }

  private async onStreamSegment(segment: StreamSegment): Promise<void> {
    const startMs = this.streamBase + segment.startMs;
    const endMs = Math.max(startMs, this.streamBase + segment.endMs);
    if (!segment.final) {
      return this.inTurn(async () => {
        const { hide } = await this.hiding();
        if (hide === null || this.refused || this.halted) return;
        this.broadcast({ type: "interim", startMs, endMs, text: hide ? this.withRecent(segment.text).shown.at(-1)! : segment.text });
      });
    }
    // The silence before this turn is covered too: a marker over it.
    if (startMs > this.streamCovered) await this.storeFinal(this.streamCovered, startMs, "");
    this.streamCovered = Math.max(this.streamCovered, endMs);
    this.releasePending(this.streamCovered);
    await this.storeFinal(startMs, endMs, segment.text);
  }

  private onStreamError(detail?: string): void {
    this.logIds("meetings.live.stream_failed", detail ? { detail } : undefined);
    this.streamFailed = true;
    this.stream = null;
    this.broadcast({ type: "error", code: "transcription_failed", ...(detail ? { detail } : {}) });
    // The audio the stream heard but never finalised goes to the windows, from
    // where it starts: nothing between the last final and now is lost.
    if (this.streamPending.length > 0) {
      const windower = (this.windower ??= new PcmWindower(this.streamPendingStart));
      const clockAfter = this.clock.samples;
      for (const chunk of this.streamPending) {
        for (const window of windower.push(pcmFromBytes(chunk.buffer as ArrayBuffer))) this.enqueue(window);
      }
      this.streamPending = [];
      this.streamPendingBytes = 0;
      // enqueue() moves the clock to each window's end; never let it go back.
      if (this.clock.samples < clockAfter) this.clock = { ...this.clock, samples: clockAfter };
    }
  }

  private async coverStreamTo(samples: number): Promise<void> {
    const endMs = samplesToMs(samples);
    if (endMs > this.streamCovered) await this.storeFinal(this.streamCovered, endMs, "");
    this.streamCovered = endMs;
  }

  // ── Storage ──

  private storeFinal(startMs: number, endMs: number, text: string): Promise<void> {
    return this.inTurn(async () => {
      if (this.refused || this.halted || endMs <= startMs) return;
      const { hide } = await this.hiding();
      // Not known: no row, so its chunk is transcribed instead.
      if (hide === null) return;
      const speaker = speakerOf(this.activity, startMs, endMs);
      if (!hide) {
        await this.numberIsOver();
        this.recent = [];
        // Turned on in the middle of one: what is left of it is a piece.
        this.broken = true;
        await this.storeRow({ startMs, endMs, speaker, text });
        return;
      }
      if (text === "") {
        await this.storeRow({ startMs, endMs, speaker, text });
        const last = this.recent.at(-1);
        if (last && endMs - last.endMs >= NUMBER_OVER_MS) await this.numberIsOver();
        return;
      }
      await this.letGoOfOld(endMs);
      const { shown, kept } = this.withRecent(text);
      if (this.recent.length === 0) {
        this.cut = this.broken;
        this.broken = false;
      }
      const stored = await this.storeRow({ startMs, endMs, speaker, text: shown.at(-1)! });
      await this.rewriteRecent(shown);
      this.recent.forEach((row, n) => (row.raw = kept[n]!));
      if (stored) this.recent.push({ ...stored, raw: kept.at(-1)! });
    });
  }

  private withRecent(text: string): LiveTexts {
    return hideLive([...this.recent.map((row) => row.raw), text], { cutAtStart: this.recent.length > 0 ? this.cut : this.broken });
  }

  /** What was said too long ago to be a part of what comes; not the number the talk is in the middle of, nor the line before it, which may say what it is. */
  private async letGoOfOld(endMs: number): Promise<void> {
    const open = opensIn(this.recent.map((row) => row.raw));
    if (open !== null && endMs - this.recent[open]!.startMs > NUMBER_MAX_MS) {
      await this.numberIsOver();
      this.recent = [];
      this.broken = true;
      return;
    }
    const { length } = this.recent;
    this.recent = this.recent.filter((row, n) => endMs - row.startMs <= RECENT_MS || (open !== null && n >= open - 1));
    if (this.recent.length < length) this.cut = false;
  }

  private inTurn(store: () => Promise<void>): Promise<void> {
    this.storing = this.storing.then(store).catch(() => this.logIds("meetings.live.store_failed"));
    return this.storing;
  }

  private async hiding(): Promise<{ hide: boolean | null }> {
    await this.speechOptions();
    return { hide: this.speech?.hide ?? null };
  }

  /** KW-5: nothing goes on with the number the talk ended in: say it, or hide it when it is a piece of one. */
  private async numberIsOver(): Promise<void> {
    if (this.recent.length > 0) await this.rewriteRecent(hideNumbers(this.recent.map((row) => row.raw), { cutAtStart: this.cut, cutAtEnd: true, cutAtLines: true }));
  }

  private async rewriteRecent(texts: readonly string[]): Promise<void> {
    if (!this.meta || !this.env.PLATFORM_DB) return;
    for (const [n, row] of this.recent.entries()) {
      const text = texts[n]!;
      if (text === row.text || bringsBack(row.text, text)) continue;
      const executor = createSqlExecutor(this.env.PLATFORM_DB);
      try {
        const written = await createLiveTranscriptRepository(executor).rewriteLiveSegment(this.meta.orgId as Uuid, this.meta.meetingId as Uuid, row.seq, text);
        // It stays as it was shown, without the number.
        if (!written.ok || !written.value) continue;
      } finally {
        await executor.dispose();
      }
      row.text = text;
      this.broadcast({ type: "segment", seq: row.seq, startMs: row.startMs, endMs: row.endMs, text, speaker: row.speaker, source: "live" });
    }
  }

  private async storeRow({ startMs, endMs, speaker, text }: Omit<LiveSegmentRow, "seq">): Promise<LiveSegmentRow | null> {
    if (this.refused || this.halted || !this.meta || !this.env.PLATFORM_DB) return null;
    const next = nextLiveSeq(this.clock.seq, startMs);
    this.clock = { ...this.clock, seq: next.state };
    await this.state.storage.put("clock", this.clock);
    const row: LiveSegmentRow = { seq: next.seq, startMs, endMs, speaker, text };
    const executor = createSqlExecutor(this.env.PLATFORM_DB);
    let stored;
    try {
      stored = await createLiveTranscriptRepository(executor).storeLiveSegments(
        this.meta.orgId as Uuid,
        this.meta.meetingId as Uuid,
        [row],
        new Date(this.rt.now()),
      );
    } finally {
      await executor.dispose();
    }
    if (!stored.ok) {
      this.logIds("meetings.live.store_failed");
      return null;
    }
    if (stored.value === 0) return null;
    if (text.length > 0) this.broadcast({ type: "segment", seq: row.seq, startMs, endMs, text, speaker: row.speaker, source: "live" });
    return row;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const [meta, clock, times, halted] = await Promise.all([
      this.state.storage.get<Meta>("meta"),
      this.state.storage.get<Clock>("clock"),
      this.state.storage.get<SessionTimes>("session"),
      this.state.storage.get<boolean>("halted"),
    ]);
    if (this.loaded) return;
    this.meta = meta ?? null;
    if (clock) this.clock = clock;
    this.broken = this.clock.samples > 0;
    this.times = times ?? null;
    this.halted ||= halted === true;
    this.loaded = true;
  }

  private logIds(msg: string, extra?: Record<string, string>): void {
    log("warn", msg, { meetingId: this.meta ? meetingPublicId(this.meta.meetingId as Uuid) : null, ...extra });
  }
}
