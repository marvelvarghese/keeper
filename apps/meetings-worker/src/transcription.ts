// Transcribing a chunk (design §2 step 5), shared by the upload's background
// pass, Stop and the cron sweeper.
//
// A chunk is read from R2, sent to the transcriber, and its segments are
// written with offsets shifted by where the chunk starts in the recording —
// the sum of the `duration_ms` of the meeting's chunks before it (cumulative
// durations, not seq × 30 s, so chunks of uneven length line up). Segment
// seqs are `chunk seq × 1000 + index`, which keeps the transcript in order
// across chunks. The segments, the chunk's `deleted_at` and its usage record
// are written in one D1 batch that only applies while the chunk is pending;
// then the audio is deleted from R2. A chunk already transcribed is skipped,
// so transcribing twice is a no-op.

import { MEETING_AUDIO_SECONDS_METRIC } from "@saas/contracts/meetings";
import type { Uuid } from "@saas/db/ids";
import type { AudioChunk, MeetingsRepository, TranscriptSegmentRow } from "@saas/db/meetings";
import type { AudioStore } from "./audio/store.js";
import { meetingPublicId } from "./ids.js";
import type { Transcriber } from "./stt/transcriber.js";

/**
 * Whether a transcribed chunk's audio is kept. Design §2 makes this a
 * workspace setting, "Keep recordings", off by default; there is no setting
 * store yet, so it is this constant.
 * TODO(design §2, Keep recordings): read the workspace setting. Turning it on
 * also needs a `transcribed_at` column: `deleted_at` doubles as the
 * "transcribed" marker today.
 */
export const KEEP_RECORDINGS_DEFAULT = false;

/** Segment seq = chunk seq × this + index; a chunk keeps at most this many segments. */
export const SEGMENTS_PER_CHUNK = 1000;

export interface TranscriptionDeps {
  repo: MeetingsRepository;
  store: AudioStore;
  transcriber: Transcriber;
  now: () => Date;
}

export type ChunkOutcome =
  /** Segments stored, audio deleted, usage recorded. */
  | "transcribed"
  /** Someone else transcribed it first; nothing written. */
  | "already"
  /** Its audio was not in R2: marked deleted with no segments. */
  | "missing"
  /** The transcriber or the database failed; the chunk stays pending. */
  | "failed";

function log(level: "warn" | "error", msg: string, fields: Record<string, unknown>): void {
  // eslint-disable-next-line no-console -- structured operational line; ids only, never audio or text
  console[level](JSON.stringify({ level, msg, ...fields }));
}

export async function transcribeChunk(
  deps: TranscriptionDeps,
  chunk: AudioChunk,
  language: string | null,
): Promise<ChunkOutcome> {
  if (chunk.deletedAt) return "already";
  const orgId = chunk.orgId as Uuid;
  const meetingId = chunk.meetingId as Uuid;
  const ids = { meetingId: meetingPublicId(meetingId), seq: chunk.seq };

  let object;
  try {
    object = await deps.store.get(chunk.r2Key);
  } catch {
    log("warn", "meetings.audio.read_failed", ids);
    return "failed";
  }
  if (!object) {
    // Nothing to transcribe will ever arrive under this key; a chunk left
    // pending would hold its meeting in `transcribing` until it fails.
    const marked = await deps.repo.markChunkDeleted(orgId, meetingId, chunk.seq, deps.now());
    log("warn", "meetings.audio.missing", ids);
    return marked.ok ? "missing" : "failed";
  }

  let result;
  try {
    result = await deps.transcriber.transcribe(object.bytes, {
      contentType: object.contentType ?? "audio/webm",
      ...(language ? { language } : {}),
    });
  } catch {
    log("warn", "meetings.stt.failed", ids);
    return "failed";
  }

  const offset = await deps.repo.chunkOffset(orgId, meetingId, chunk.seq);
  if (!offset.ok) return "failed";

  const segments: TranscriptSegmentRow[] = result.segments.slice(0, SEGMENTS_PER_CHUNK).map((segment, index) => ({
    seq: chunk.seq * SEGMENTS_PER_CHUNK + index,
    startMs: offset.value.offsetMs + segment.startMs,
    endMs: offset.value.offsetMs + Math.max(segment.startMs, segment.endMs),
    speaker: segment.speaker ?? null,
    text: segment.text,
    source: "batch",
  }));

  const stored = await deps.repo.storeChunkTranscript({
    orgId,
    meetingId,
    chunkSeq: chunk.seq,
    segments,
    deletedAt: deps.now(),
    usage: {
      id: crypto.randomUUID(),
      metric: MEETING_AUDIO_SECONDS_METRIC,
      quantity: Math.ceil(chunk.durationMs / 1000),
      idempotencyKey: `${MEETING_AUDIO_SECONDS_METRIC}:${ids.meetingId}:${chunk.seq}`,
      resourceId: ids.meetingId,
      metadata: { meetingId: ids.meetingId, seq: chunk.seq },
    },
  });
  if (!stored.ok) return "failed";
  if (!stored.value) return "already";

  if (!KEEP_RECORDINGS_DEFAULT) {
    // After the batch, not before: a failed write must leave the audio to
    // retry from. A failed delete leaves an object no row points at as
    // pending; it is logged.
    try {
      await deps.store.delete([chunk.r2Key]);
    } catch {
      log("error", "meetings.audio.delete_failed", ids);
    }
  }
  return "transcribed";
}

/**
 * The upload's background pass: transcribe the chunk now only when every
 * chunk before it has arrived, so its offset is final. Otherwise it waits for
 * Stop or the sweeper, which take chunks in order.
 */
export async function transcribeIfInOrder(
  deps: TranscriptionDeps,
  chunk: AudioChunk,
  language: string | null,
): Promise<ChunkOutcome | "deferred"> {
  const offset = await deps.repo.chunkOffset(chunk.orgId as Uuid, chunk.meetingId as Uuid, chunk.seq);
  if (!offset.ok) return "failed";
  if (offset.value.before !== chunk.seq) return "deferred";
  return transcribeChunk(deps, chunk, language);
}

/**
 * Transcribe a meeting's pending chunks in order until `budgetMs` runs out,
 * then move it to `ready` if none is left. Returns how many remain.
 */
export async function transcribePending(
  deps: TranscriptionDeps,
  orgId: Uuid,
  meetingId: Uuid,
  language: string | null,
  budgetMs: number,
): Promise<{ remaining: number }> {
  const started = Date.now();
  const pending = await deps.repo.listPendingChunks(orgId, meetingId);
  if (!pending.ok) return { remaining: -1 };
  let remaining = pending.value.length;
  for (const chunk of pending.value) {
    if (Date.now() - started >= budgetMs) break;
    const outcome = await transcribeChunk(deps, chunk, language);
    if (outcome !== "failed") remaining -= 1;
  }
  if (remaining === 0) await deps.repo.finishIfTranscribed(orgId, meetingId, deps.now());
  return { remaining };
}
