// A chunk transcribed on the device (KG-12, design §8).
//
//   PUT …/meetings/{id}/transcript/device/{chunkSeq}
//       { durationMs, segments: [{ startMs, endMs, text }], activity?: [{ fromMs, toMs, source }] }
//
// The desktop app transcribes each chunk itself (whisper.cpp) when the member
// turned that on, and then sends this INSTEAD of the chunk's audio: the audio
// never leaves the device. The chunk is recorded as received and already
// transcribed — a `kg_audio_chunks` row with no object (`r2_key` empty, 0
// bytes) and its duration — so the offsets of later chunks (cumulative
// durations, transcription.ts) and the meeting's `ready` on Stop work exactly
// as for an uploaded chunk. The segments are stored with `source = 'device'`
// under the batch numbering, `chunkSeq × 1000 + index`, their times shifted by
// where the chunk starts in the recording, as the server's own pass shifts its
// own. Not metered: the device did the work (design §9).
//
// Idempotent per chunk: the same chunk again — or one the server already
// transcribed from an uploaded copy of its audio — answers 200 and writes
// nothing. A device transcript of a chunk whose audio was uploaded and still
// waits wins: its segments are stored and the waiting audio is deleted, and
// the server's pass then finds the chunk done.
//
// Access as for an upload: `meeting.write`, and a page the actor can open;
// anything else is 404. Agents cannot call it (agent.ts lists no such route).

import {
  DEVICE_TRANSCRIPT_MAX_BYTES,
  DEVICE_TRANSCRIPT_MAX_SEGMENTS,
  DEVICE_TRANSCRIPT_MAX_TEXT,
  MEETING_AUDIO_MAX_DURATION_MS,
  MEETING_AUDIO_MAX_SEQ,
  type DeviceTranscriptSegment,
  type PublicAudioChunk,
  type PutDeviceTranscriptResponse,
} from "@saas/contracts/meetings";
import {
  AUDIO_ACTIVITY_MAX_LENGTH,
  AUDIO_SOURCES,
  encodeActivity,
  parseActivity,
  speakerOf,
  type AudioActivity,
} from "@saas/contracts/meetings-activity";
import type { Uuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createSpeechRepository, type AudioChunk, type TranscriptSegmentRow } from "@saas/db/meetings";
import { resolveAudioStore } from "../audio/store.js";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { toPublicMeeting } from "../present.js";
import { refusedByRule } from "../rules.js";
import { SEGMENTS_PER_CHUNK, withoutNumbers } from "../transcription.js";
import { accessibleMeeting, meetingClosed, noteRecorder } from "./audio.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

const SEQ_RE = /^(0|[1-9][0-9]{0,4})$/;

function toPublicChunk(chunk: AudioChunk): PublicAudioChunk {
  return {
    seq: chunk.seq,
    bytes: chunk.bytes,
    durationMs: chunk.durationMs,
    receivedAt: chunk.receivedAt.toISOString(),
    transcribed: chunk.deletedAt !== null,
  };
}

function isMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readActivity(raw: unknown, durationMs: number): AudioActivity[] | null {
  if (!Array.isArray(raw) || raw.length > AUDIO_ACTIVITY_MAX_LENGTH) return null;
  for (const item of raw as unknown[]) {
    const interval = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (!isMs(interval.fromMs) || !isMs(interval.toMs)) return null;
    if (!(AUDIO_SOURCES as readonly unknown[]).includes(interval.source)) return null;
  }
  return parseActivity(encodeActivity(raw as AudioActivity[]), durationMs);
}

/** The body, checked: the chunk's duration and its segments; or the fields that are wrong. */
export function parseDeviceTranscript(
  body: Record<string, unknown>,
):
  | { ok: true; durationMs: number; segments: DeviceTranscriptSegment[]; activity: AudioActivity[] | null }
  | { ok: false; fields: Record<string, string[]> } {
  const fields: Record<string, string[]> = {};
  const durationMs = body.durationMs;
  if (!isMs(durationMs) || durationMs < 1 || durationMs > MEETING_AUDIO_MAX_DURATION_MS) {
    fields.durationMs = [`Must be an integer from 1 to ${MEETING_AUDIO_MAX_DURATION_MS}`];
  }
  const raw = body.segments;
  const segments: DeviceTranscriptSegment[] = [];
  if (!Array.isArray(raw)) {
    fields.segments = ["Must be an array"];
  } else if (raw.length > DEVICE_TRANSCRIPT_MAX_SEGMENTS) {
    fields.segments = [`Must have at most ${DEVICE_TRANSCRIPT_MAX_SEGMENTS} segments`];
  } else {
    const limit = isMs(durationMs) ? durationMs : MEETING_AUDIO_MAX_DURATION_MS;
    raw.forEach((item: unknown, index) => {
      const s = (item ?? {}) as Record<string, unknown>;
      const problems: string[] = [];
      if (typeof item !== "object" || item === null || Array.isArray(item)) problems.push("Must be an object");
      else {
        if (!isMs(s.startMs) || !isMs(s.endMs) || s.endMs < s.startMs) {
          problems.push("startMs and endMs must be integers with 0 <= startMs <= endMs");
        } else if (s.startMs > limit) {
          problems.push("startMs must be within the chunk");
        }
        if (typeof s.text !== "string" || s.text.length > DEVICE_TRANSCRIPT_MAX_TEXT) {
          problems.push(`text must be a string of at most ${DEVICE_TRANSCRIPT_MAX_TEXT} characters`);
        }
      }
      if (problems.length > 0) {
        fields[`segments[${index}]`] = problems;
        return;
      }
      // A decoder's last timestamp may run a little past the audio: held to the chunk.
      segments.push({
        startMs: s.startMs as number,
        endMs: Math.min(s.endMs as number, limit),
        text: (s.text as string).trim(),
      });
    });
  }
  // KV-2: read through the same codec as an uploaded chunk's, so the same limits
  // hold; and, as there, one that cannot be read costs the labels, not the text.
  const activity = readActivity(body.activity, isMs(durationMs) ? durationMs : MEETING_AUDIO_MAX_DURATION_MS);
  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, durationMs: durationMs as number, segments, activity };
}

/** The chunk's segments as rows on the meeting's clock: `chunkSeq × 1000 + index`, shifted by `offsetMs`. */
export function deviceSegmentRows(
  chunkSeq: number,
  offsetMs: number,
  segments: readonly DeviceTranscriptSegment[],
  activity: readonly AudioActivity[] | null = null,
): TranscriptSegmentRow[] {
  return segments
    .filter((s) => s.text.length > 0)
    .slice(0, SEGMENTS_PER_CHUNK)
    .map((s, index) => ({
      seq: chunkSeq * SEGMENTS_PER_CHUNK + index,
      startMs: offsetMs + s.startMs,
      endMs: offsetMs + Math.max(s.startMs, s.endMs),
      speaker: activity ? speakerOf(activity, s.startMs, Math.max(s.startMs, s.endMs)) : null,
      text: s.text,
      source: "device",
    }));
}

export async function handlePutDeviceTranscript(ctx: RouteContext, meetingId: Uuid, rawSeq: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!SEQ_RE.test(rawSeq) || Number(rawSeq) > MEETING_AUDIO_MAX_SEQ) {
    return validationError(requestId, { chunkSeq: [`Must be an integer from 0 to ${MEETING_AUDIO_MAX_SEQ}`] });
  }
  const chunkSeq = Number(rawSeq);

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  const body = await readJsonObject(ctx.request, requestId, DEVICE_TRANSCRIPT_MAX_BYTES);
  if (body instanceof Response) return body;
  const parsed = parseDeviceTranscript(body);
  if (!parsed.ok) return validationError(requestId, parsed.fields);
  const { durationMs, segments, activity } = parsed;

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);

    const existing = await repo.getAudioChunk(orgId, meetingId, chunkSeq);
    if (!existing.ok) return unavailable(requestId);
    if (existing.value?.deletedAt) {
      // Sent before, or transcribed from its audio: the same chunk again.
      const data: PutDeviceTranscriptResponse = { chunk: toPublicChunk(existing.value), meeting: toPublicMeeting(meeting, ctx.actor.subjectId) };
      return successResponse(data, requestId, 200);
    }

    if (meeting.participantStopped) return meetingClosed(requestId, meeting);
    const notAllowed = await refusedByRule(bindings.db, meeting, requestId);
    if (notAllowed) return notAllowed;

    // Where the chunk starts: the durations of the chunks before it, as the
    // server's own pass computes it.
    const offset = await repo.chunkOffset(orgId, meetingId, chunkSeq);
    if (!offset.ok) return unavailable(requestId);
    // KW-5: not known is not stored: the app sends it again.
    const hide = await createSpeechRepository(createSqlExecutor(bindings.db)).hidesNumbers(orgId, [actor.subjectId, meeting.createdBy, meeting.recordedBy]);
    if (!hide.ok) return unavailable(requestId);
    const said = hide.value ? withoutNumbers(segments, { cutAtStart: chunkSeq > 0, cutAtEnd: true }) : segments;
    const rows = deviceSegmentRows(chunkSeq, offset.value.offsetMs, said, activity);
    const length = existing.value?.durationMs ?? durationMs;

    const stored = await repo.storeDeviceTranscript({
      orgId,
      meetingId,
      chunkSeq,
      durationMs,
      segments: rows,
      at: new Date(),
      replaceLiveRange: { fromMs: offset.value.offsetMs, toMs: offset.value.offsetMs + length },
    });
    if (!stored.ok) return unavailable(requestId);
    const outcome = stored.value;
    if (outcome.kind === "not_found") return notFoundResponse(requestId);
    if (outcome.kind === "closed") {
      return meetingClosed(requestId, outcome.meeting);
    }
    if (outcome.kind === "transcribed") {
      const data: PutDeviceTranscriptResponse = { chunk: toPublicChunk(outcome.chunk), meeting: toPublicMeeting(outcome.meeting, ctx.actor.subjectId) };
      return successResponse(data, requestId, 200);
    }

    await noteRecorder(bindings.db, outcome.meeting, actor);
    if (outcome.replacedKey) {
      // The audio of this chunk had been uploaded too and was still waiting:
      // the device's text stands, the audio goes.
      const store = resolveAudioStore(ctx.env);
      await store?.delete([outcome.replacedKey]).catch(() => undefined);
    }
    const data: PutDeviceTranscriptResponse = { chunk: toPublicChunk(outcome.chunk), meeting: toPublicMeeting(outcome.meeting, ctx.actor.subjectId) };
    return successResponse(data, requestId, 201);
  });
}
