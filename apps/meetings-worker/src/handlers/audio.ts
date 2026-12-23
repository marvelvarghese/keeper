// Audio, Stop and the transcript (KG-3, design §2 steps 3–5).
//
//   PUT  …/meetings/{id}/audio/{seq}   store a chunk; transcribe it in the background
//   POST …/meetings/{id}/stop          end the recording; transcribe what is left
//   GET  …/meetings/{id}/transcript    the segments, in order, paged
//
// Every route answers a meeting the actor may not see exactly as one that does
// not exist: 404 `not_found`, after the policy check and the page check.

import {
  MEETING_AUDIO_CONTENT_TYPES,
  MEETING_AUDIO_DURATION_HEADER,
  MEETING_AUDIO_MAX_BYTES,
  MEETING_AUDIO_MAX_DURATION_MS,
  MEETING_AUDIO_MAX_SEQ,
  MEETING_AUDIO_SOURCES_PARAM,
  MEETING_ERROR_CODES,
  TRANSCRIPT_DEFAULT_LIMIT,
  TRANSCRIPT_MAX_LIMIT,
  type GetTranscriptResponse,
  type PublicAudioChunk,
  type StopMeetingResponse,
  type TranscriptSegment,
  type TranscriptSource,
  type UploadAudioChunkResponse,
} from "@saas/contracts/meetings";
import { AUDIO_ACTIVITY_PARAM, parseActivity } from "@saas/contracts/meetings-activity";
import { fitsCall, MEETING_NAMES_HEADER, parseSpokenNames } from "@saas/contracts/meetings-names";
import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import {
  createLiveTranscriptRepository,
  createMeetingsRepository,
  createSpeechRepository,
  type AudioChunk,
  type Meeting,
  type MeetingsRepository,
} from "@saas/db/meetings";
import { requestAutoNotes, type AutoNotesMember } from "../auto-notes.js";
import { audioKey, resolveAudioStore, type AudioStore } from "../audio/store.js";
import { eventBy, isAllowed, mayBeGuest, notFoundResponse, requireBindings, type ActorContext, type MeetingRouteEnv } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { hideNumbers } from "../hide-numbers.js";
import { speakerPassOn } from "../final-pass.js";
import { LIVE_STOP_BUDGET_MS, stopLiveSession } from "../live/client.js";
import { canEditPage, canReadPage } from "../pages-client.js";
import { toPublicMeeting } from "../present.js";
import { refusedByRule } from "../rules.js";
import { mayReadTranscript, openToGuests, turnedOff } from "../workspace-choices.js";
import { meetNamesOn } from "../spoken-names.js";
import { resolveTranscriber } from "../stt/transcriber.js";
import { transcribePending, transcribeUploadedChunk, type TranscriptionDeps } from "../transcription.js";
import { unavailable, withRepository, type RouteContext } from "./meetings.js";

/** How long Stop transcribes before it answers; the sweeper does the rest. */
export const STOP_TRANSCRIBE_BUDGET_MS = 20_000;

const STOP_BODY_MAX_CHARS = 2_000;

const SEQ_RE = /^(0|[1-9][0-9]{0,4})$/;
const DURATION_RE = /^[1-9][0-9]{0,5}$/;
const TAKES_AUDIO: ReadonlySet<string> = new Set(["idle", "recording"]);

function toPublicChunk(chunk: AudioChunk): PublicAudioChunk {
  return {
    seq: chunk.seq,
    bytes: chunk.bytes,
    durationMs: chunk.durationMs,
    receivedAt: chunk.receivedAt.toISOString(),
    transcribed: chunk.deletedAt !== null,
  };
}

/** Whether the meeting takes no recording now; what refuses it if so. */
export function refusesRecording(requestId: string, meeting: Meeting): Response | null {
  if (TAKES_AUDIO.has(meeting.state) && !meeting.participantStopped) return null;
  return meetingClosed(requestId, meeting);
}

export function meetingClosed(requestId: string, meeting: Meeting): Response {
  if (meeting.participantStopped) {
    return errorResponse(MEETING_ERROR_CODES.RECORDING_STOPPED, "Someone in the meeting stopped this recording", 409, requestId, { state: meeting.state });
  }
  return errorResponse("conflict", "The meeting is not recording", 409, requestId, { state: meeting.state });
}

function tooLarge(requestId: string): Response {
  return errorResponse("validation_failed", "Audio chunk too large", 422, requestId, {
    fields: { body: [`Must be at most ${MEETING_AUDIO_MAX_BYTES} bytes`] },
    maxBytes: MEETING_AUDIO_MAX_BYTES,
  });
}

/** `audio/webm;codecs=opus` → `audio/webm`, if it is one this route takes. */
function parseAudioType(header: string | null): string | null {
  const type = header?.split(";")[0]?.trim().toLowerCase() ?? "";
  return (MEETING_AUDIO_CONTENT_TYPES as readonly string[]).includes(type) ? type : null;
}

/**
 * The meeting, if it is the organization's and the actor may open its page,
 * or edit it for what writes to the meeting (KT-2 review).
 * The policy check comes before this. Anything else — no such meeting,
 * another organization's, a page the actor cannot open — answers 404.
 */
export async function accessibleMeeting(
  ctx: RouteContext,
  bindings: MeetingRouteEnv,
  repo: MeetingsRepository,
  meetingId: Uuid,
  need: "read" | "write",
): Promise<Meeting | "not_found" | "unavailable"> {
  const found = await repo.getMeetingById(ctx.orgId, meetingId);
  if (!found.ok) return found.error.kind === "not_found" ? "not_found" : "unavailable";
  const ask = need === "write" ? canEditPage : canReadPage;
  const allowed = await ask(bindings.pages, ctx.orgPublicId, pagePublicId(found.value.pageId), ctx.actor, ctx.requestId);
  if (allowed === null) return "unavailable";
  return allowed ? found.value : "not_found";
}

/** The body, counted as it arrives: the bytes, or a refusal past the cap. */
export async function readCapped(request: Request, maxBytes: number): Promise<Uint8Array | "too_large" | "unreadable"> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return "too_large";
      }
      parts.push(value);
    }
  } catch {
    return "unreadable";
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

/**
 * KV-3: whoever sends a meeting's first audio recorded it: their language and
 * terms apply. Best effort; the next chunk tries again.
 */
export async function noteRecorder(db: D1Database, meeting: Meeting, actor: ActorContext): Promise<void> {
  if (meeting.recordedBy) return;
  const noted = await createSpeechRepository(createSqlExecutor(db)).noteRecorder(meeting.orgId as Uuid, meeting.id as Uuid, actor.subjectId);
  if (noted.ok) meeting.recordedBy = actor.subjectId;
}

export function transcriptionDeps(db: D1Database, store: AudioStore, env: Env): TranscriptionDeps | null {
  const transcriber = resolveTranscriber(env);
  if (!transcriber) return null;
  return {
    repo: createMeetingsRepository(createSqlExecutor(db)),
    live: createLiveTranscriptRepository(createSqlExecutor(db)),
    speech: createSpeechRepository(createSqlExecutor(db)),
    names: meetNamesOn(env),
    store,
    transcriber,
    now: () => new Date(),
  };
}

// ── PUT /meetings/{id}/audio/{seq} ───────────────────────────

export async function handleUploadAudio(ctx: RouteContext, meetingId: Uuid, rawSeq: string): Promise<Response> {
  const { requestId, orgId, actor, request } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const store = resolveAudioStore(ctx.env);
  if (!store) return unavailable(requestId);

  // The request's shape first: none of it says anything about the meeting.
  if (!SEQ_RE.test(rawSeq) || Number(rawSeq) > MEETING_AUDIO_MAX_SEQ) {
    return validationError(requestId, { seq: [`Must be an integer from 0 to ${MEETING_AUDIO_MAX_SEQ}`] });
  }
  const seq = Number(rawSeq);
  const contentType = parseAudioType(request.headers.get("content-type"));
  if (!contentType) {
    return errorResponse(PAGE_ERROR_CODES.UNSUPPORTED_MEDIA, "Content-Type must be audio/webm or audio/ogg", 415, requestId, {
      accepted: [...MEETING_AUDIO_CONTENT_TYPES],
    });
  }
  const rawDuration = request.headers.get(MEETING_AUDIO_DURATION_HEADER) ?? "";
  const durationMs = DURATION_RE.test(rawDuration) ? Number(rawDuration) : 0;
  if (durationMs < 1 || durationMs > MEETING_AUDIO_MAX_DURATION_MS) {
    return validationError(requestId, {
      [MEETING_AUDIO_DURATION_HEADER]: [`Must be an integer from 1 to ${MEETING_AUDIO_MAX_DURATION_MS}`],
    });
  }
  // KV-2: which source was loud when. Absent: one source, so no labels. One
  // that cannot be read costs the labels, never the audio: the app drops a
  // chunk the server refuses.
  const query = new URL(request.url).searchParams;
  const sentActivity = query.get(AUDIO_ACTIVITY_PARAM);
  const oneSource = query.get(MEETING_AUDIO_SOURCES_PARAM) === "1" && sentActivity === null;
  const activity = sentActivity !== null && parseActivity(sentActivity, durationMs) ? sentActivity : null;
  const sentNames = meetNamesOn(ctx.env) && activity !== null ? request.headers.get(MEETING_NAMES_HEADER) : null;
  const parsedNames = sentNames !== null ? parseSpokenNames(sentNames, durationMs) : null;
  // Those of a call that is not the one recorded are left out.
  const names = parsedNames && fitsCall(parsedNames, parseActivity(activity!, durationMs)!, durationMs) ? parsedNames : null;
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > MEETING_AUDIO_MAX_BYTES) return tooLarge(requestId);

  // Then who is asking, before a byte of the body is read.
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const refused = refusesRecording(requestId, meeting);
    if (refused) return refused;
    // KW-3: before a byte of it is read, so what is refused is never kept.
    const notAllowed = await refusedByRule(bindings.db, meeting, requestId);
    if (notAllowed) return notAllowed;

    const existing = await repo.getAudioChunk(orgId, meetingId, seq);
    if (!existing.ok) return unavailable(requestId);
    if (existing.value?.deletedAt) {
      // Already transcribed (a retried upload whose answer was lost): the
      // same seq again is the same chunk. Its body is not kept.
      await request.body?.cancel().catch(() => undefined);
      const data: UploadAudioChunkResponse = { chunk: toPublicChunk(existing.value), meeting: toPublicMeeting(meeting, ctx.actor.subjectId) };
      return successResponse(data, requestId, 200);
    }

    const body = await readCapped(request, MEETING_AUDIO_MAX_BYTES);
    if (body === "too_large") return tooLarge(requestId);
    if (body === "unreadable" || body.byteLength === 0) {
      return validationError(requestId, { body: ["Must be a non-empty audio chunk"] });
    }

    const key = audioKey(orgId, meetingId, seq, contentType);
    try {
      await store.put(key, body, contentType, activity);
    } catch {
      return unavailable(requestId);
    }

    const put = await repo.putAudioChunk({
      orgId,
      meetingId,
      seq,
      r2Key: key,
      bytes: body.byteLength,
      durationMs,
      // KV-8: one source, whose speakers only a model can tell apart, once it
      // can hear the whole recording. Only when the app says so: an app that
      // says nothing may have recorded a call, whose audio is not kept.
      finalPass: speakerPassOn(ctx.env) && oneSource && contentType === "audio/webm",
      receivedAt: new Date(),
    });
    if (!put.ok || put.value.kind !== "stored") {
      // Take back the object just written, unless a row points at its key: an
      // earlier copy of this chunk, whose audio waits to be transcribed or
      // (KV-8) for its speakers.
      const row = await repo.getAudioChunk(orgId, meetingId, seq);
      const known = row.ok ? row.value : existing.value;
      const needed = known?.r2Key === key && (known.deletedAt === null || known.finalPass === "waiting");
      if (!needed) await store.delete([key]).catch(() => undefined);
      if (!put.ok) return unavailable(requestId);
      if (put.value.kind === "not_found") return notFoundResponse(requestId);
      if (put.value.kind === "closed") return meetingClosed(requestId, put.value.meeting);
      const data: UploadAudioChunkResponse = {
        chunk: toPublicChunk(put.value.chunk),
        meeting: toPublicMeeting(put.value.meeting, ctx.actor.subjectId),
      };
      return successResponse(data, requestId, 200);
    }

    const { chunk } = put.value;
    await noteRecorder(bindings.db, put.value.meeting, ctx.actor);
    // KV-9: who the call showed speaking. Kept before the chunk is
    // transcribed; without them its lines say Them.
    if (names && names.length > 0) {
      // KW-5: someone who dialled in shows their number as their name. Not known whether to hide it: no names.
      const hide = await createSpeechRepository(createSqlExecutor(bindings.db)).hidesNumbers(orgId, [ctx.actor.subjectId, put.value.meeting.createdBy, put.value.meeting.recordedBy]);
      const kept = hide.ok && hide.value ? names.map((shown) => ({ ...shown, name: hideNumbers([shown.name])[0]! })) : names;
      if (hide.ok) await repo.putSpokenNames(orgId, meetingId, seq, kept, new Date());
    }
    // A replacement sent as the other media type lives under another key.
    if (existing.value && existing.value.r2Key !== key) {
      await store.delete([existing.value.r2Key]).catch(() => undefined);
    }

    const deps = transcriptionDeps(bindings.db, store, ctx.env);
    if (deps) {
      ctx.waitUntil(transcribeUploadedChunk(deps, chunk).catch(() => undefined));
    }

    const data: UploadAudioChunkResponse = { chunk: toPublicChunk(chunk), meeting: toPublicMeeting(put.value.meeting, ctx.actor.subjectId) };
    return successResponse(data, requestId, existing.value ? 200 : 201);
  });
}

// ── POST /meetings/{id}/stop ─────────────────────────────────

/** KV-5: whoever stops it, with the day and the names their app sent; a body that is not that is no body. */
async function readStopMember(ctx: RouteContext): Promise<AutoNotesMember> {
  let body: Record<string, unknown> = {};
  try {
    const text = await ctx.request.text();
    if (text.length > 0 && text.length <= STOP_BODY_MAX_CHARS) body = (JSON.parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    // Stop stops, whatever came with it.
  }
  return {
    subjectId: ctx.actor.subjectId,
    email: ctx.actor.email,
    day: typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : new Date().toISOString().slice(0, 10),
    names: (Array.isArray(body.names) ? body.names : []).filter((n): n is string => typeof n === "string" && n.length > 0 && n.length <= 80).slice(0, 5),
  };
}

export async function handleStopMeeting(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);

    const member = await readStopMember(ctx);
    const stopped = await repo.stopMeeting(orgId, meetingId, new Date(), eventBy(ctx));
    if (!stopped.ok) return unavailable(requestId);
    const state = stopped.value.meeting.state;
    // Stop again on a meeting already transcribing retries what is left; on a
    // ready one it is a no-op. A failed meeting is not restarted.
    if (state === "failed") return meetingClosed(requestId, stopped.value.meeting);

    if (state === "transcribing") {
      // KG-6: the live session transcribes its last audio and closes first,
      // so the pass below sees every live segment it will skip chunks for.
      await stopLiveSession(ctx.env, meetingId, LIVE_STOP_BUDGET_MS);
      const store = resolveAudioStore(ctx.env);
      const deps = store ? transcriptionDeps(bindings.db, store, ctx.env) : null;
      if (deps) {
        await transcribePending(deps, orgId, meetingId, STOP_TRANSCRIBE_BUDGET_MS);
      } else {
        // No transcriber here: a meeting with no audio is still ready.
        await repo.finishIfTranscribed(orgId, meetingId, new Date());
      }
    }

    const after = await repo.getMeetingById(orgId, meetingId);
    if (!after.ok) return unavailable(requestId);
    // KV-5: the notes, now or (still transcribing) once the sweeper is done.
    if (stopped.value.kind === "stopped") {
      ctx.waitUntil(requestAutoNotes(ctx.env, { orgId, meetingId, run: after.value.state === "ready", member }));
    }
    const data: StopMeetingResponse = { meeting: toPublicMeeting(after.value, ctx.actor.subjectId) };
    return successResponse(data, requestId, 202);
  });
}

// ── GET /meetings/{id}/transcript ────────────────────────────

const CURSOR_VERSION = 1;

export function encodeSegmentCursor(afterSeq: number): string {
  return btoa(JSON.stringify({ v: CURSOR_VERSION, s: afterSeq }));
}

export function decodeSegmentCursor(raw: string): number | null {
  try {
    const parsed = JSON.parse(atob(raw)) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (record.v !== CURSOR_VERSION || typeof record.s !== "number") return null;
    return Number.isSafeInteger(record.s) && record.s >= 0 ? record.s : null;
  } catch {
    return null;
  }
}

export async function handleGetTranscript(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const url = new URL(ctx.request.url);
  let limit = TRANSCRIPT_DEFAULT_LIMIT;
  const limitParam = url.searchParams.get("limit");
  if (limitParam !== null) {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > TRANSCRIPT_MAX_LIMIT) {
      return validationError(requestId, { limit: [`Must be an integer between 1 and ${TRANSCRIPT_MAX_LIMIT}`] });
    }
    limit = parsed;
  }
  let afterSeq: number | null = null;
  const cursorParam = url.searchParams.get("cursor");
  if (cursorParam !== null) {
    afterSeq = decodeSegmentCursor(cursorParam);
    if (afterSeq === null) return validationError(requestId, { cursor: ["Invalid cursor"] });
  }

  const role = await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId);
  if (!role && !mayBeGuest(actor)) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "read");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    // KX-4: a guest of the page, where it was opened to them.
    if (!role && !openToGuests(meeting)) return notFoundResponse(requestId);
    if (!mayReadTranscript(meeting, actor.subjectId)) return turnedOff(requestId, "transcriptSharing");

    const [page, names] = await Promise.all([
      repo.listTranscript(orgId, meetingId, { limit, afterSeq }),
      repo.listSpeakerNames(orgId, meetingId),
    ]);
    if (!page.ok || !names.ok) return unavailable(requestId);
    const segments: TranscriptSegment[] = page.value.items.map((row) => ({
      seq: row.seq,
      startMs: row.startMs,
      endMs: row.endMs,
      speaker: row.speaker,
      text: row.text,
      source: row.source as TranscriptSource,
    }));
    const data: GetTranscriptResponse = {
      segments,
      nextCursor: page.value.nextAfterSeq !== null ? encodeSegmentCursor(page.value.nextAfterSeq) : null,
      speakers: names.value.map(({ key, name }) => ({ key, name })),
    };
    return successResponse(data, requestId);
  });
}
