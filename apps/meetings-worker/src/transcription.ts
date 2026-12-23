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
//
// KG-6: when the meeting has a live transcript, a chunk whose range the live
// segments cover (≥ 90 %, src/live/coverage.ts) is not sent to the
// transcriber: it is finished with no segments — audio deleted, seconds
// metered — and answers `covered`. A chunk covered less is transcribed whole,
// as before. The upload's background pass defers while a meeting has live
// segments; Stop and the sweeper make the call once the live session has
// caught up.

import { MEETING_AUDIO_SECONDS_METRIC } from "@saas/contracts/meetings";
import { labelSegments, parseActivity } from "@saas/contracts/meetings-activity";
import type { Uuid } from "@saas/db/ids";
import type { AudioChunk, LiveTranscriptRepository, MeetingsRepository, SpeechRepository, SpeechSettings, TranscriptSegmentRow } from "@saas/db/meetings";
import { hideNumbers, type HideOptions } from "./hide-numbers.js";
import type { AudioStore } from "./audio/store.js";
import { meetingPublicId } from "./ids.js";
import { useSpokenNames } from "./spoken-names.js";
import { coveredShare, LIVE_COVERAGE_THRESHOLD } from "./live/coverage.js";
import type { TranscribedSegment, Transcriber } from "./stt/transcriber.js";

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
  /** KV-3: the meeting's language and the terms to spell as given. */
  speech: Pick<SpeechRepository, "getSpeechSettings">;
  /**
   * KG-6: the live segments. With it, a chunk the live transcript already
   * covers is not transcribed again (src/live/coverage.ts); without it every
   * chunk is.
   */
  live?: LiveTranscriptRepository;
  /** KV-9: names from the call's app are used. */
  names?: boolean;
}

export type ChunkOutcome =
  /** Segments stored, audio deleted, usage recorded. */
  | "transcribed"
  /** KG-6: the live transcript covers it: no segments, audio deleted, usage recorded. */
  | "covered"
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

/** The settings as a transcriber takes them. */
export function speechOptions(settings: SpeechSettings | null): { language?: string; keyterms?: string[] } {
  return {
    ...(settings?.language ? { language: settings.language } : {}),
    ...(settings && settings.keyterms.length > 0 ? { keyterms: settings.keyterms } : {}),
  };
}

/** KW-5: what was said, without the numbers in it; what held nothing else goes. */
export function withoutNumbers<T extends { text: string }>(said: readonly T[], options?: HideOptions): T[] {
  const texts = hideNumbers(said.map((segment) => segment.text), options);
  return said.map((segment, i) => ({ ...segment, text: texts[i]! })).filter((segment, i) => segment.text !== "" || said[i]!.text === "");
}

export async function transcribeChunk(
  deps: TranscriptionDeps,
  chunk: AudioChunk,
): Promise<ChunkOutcome> {
  if (chunk.deletedAt) return "already";
  const orgId = chunk.orgId as Uuid;
  const meetingId = chunk.meetingId as Uuid;
  const ids = { meetingId: meetingPublicId(meetingId), seq: chunk.seq };

  if (deps.live) {
    const covered = await liveCovers(deps, deps.live, chunk);
    if (covered === "failed") return "failed";
    if (covered) {
      const done = await finishChunk(deps, chunk, []);
      return done === "transcribed" ? "covered" : done;
    }
  }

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

  const settings = await deps.speech.getSpeechSettings(orgId, meetingId);
  if (!settings.ok) return "failed";
  let result;
  try {
    result = await deps.transcriber.transcribe(object.bytes, {
      contentType: object.contentType ?? "audio/webm",
      ...speechOptions(settings.value),
    });
  } catch {
    log("warn", "meetings.stt.failed", ids);
    return "failed";
  }

  const offset = await deps.repo.chunkOffset(orgId, meetingId, chunk.seq);
  if (!offset.ok) return "failed";

  // KV-2: Me and Them, for a recording of two sources.
  const activity = object.activity === null ? null : parseActivity(object.activity, chunk.durationMs);
  const heard: ReadonlyArray<Omit<TranscribedSegment, "speaker"> & { speaker?: string | null }> = activity ? labelSegments(result.segments, activity) : result.segments;
  // KW-5: a chunk is cut from the talk by the clock, so a number may be cut too.
  const kept = settings.value?.hideNumbers ? withoutNumbers(heard, { cutAtStart: chunk.seq > 0, cutAtEnd: true }) : heard;
  const segments: TranscriptSegmentRow[] = kept.slice(0, SEGMENTS_PER_CHUNK).map((segment, index) => ({
    seq: chunk.seq * SEGMENTS_PER_CHUNK + index,
    startMs: offset.value.offsetMs + segment.startMs,
    endMs: offset.value.offsetMs + Math.max(segment.startMs, segment.endMs),
    speaker: segment.speaker ?? null,
    text: segment.text,
    source: "batch",
  }));

  // A chunk transcribed whole beside live segments replaces their text in
  // its range (KG-7), so a reconnect gap does not list that stretch twice.
  return finishChunk(deps, chunk, segments, {
    fromMs: offset.value.offsetMs,
    toMs: offset.value.offsetMs + chunk.durationMs,
  });
}

/**
 * Whether the live segments cover at least LIVE_COVERAGE_THRESHOLD of the
 * chunk's range on the meeting's audio clock.
 */
async function liveCovers(
  deps: TranscriptionDeps,
  live: LiveTranscriptRepository,
  chunk: AudioChunk,
): Promise<boolean | "failed"> {
  const orgId = chunk.orgId as Uuid;
  const meetingId = chunk.meetingId as Uuid;
  const offset = await deps.repo.chunkOffset(orgId, meetingId, chunk.seq);
  if (!offset.ok) return "failed";
  const fromMs = offset.value.offsetMs;
  const toMs = fromMs + chunk.durationMs;
  const ranges = await live.listLiveRanges(orgId, meetingId, fromMs, toMs);
  if (!ranges.ok) return "failed";
  return coveredShare(ranges.value, fromMs, toMs) >= LIVE_COVERAGE_THRESHOLD;
}

/**
 * The segments, the chunk's `deleted_at` and its usage in one batch, then the
 * audio deleted. A chunk is metered once, whichever path wrote its text.
 */
async function finishChunk(
  deps: TranscriptionDeps,
  chunk: AudioChunk,
  segments: TranscriptSegmentRow[],
  replaceLiveRange?: { fromMs: number; toMs: number },
): Promise<"transcribed" | "already" | "failed"> {
  const orgId = chunk.orgId as Uuid;
  const meetingId = chunk.meetingId as Uuid;
  const ids = { meetingId: meetingPublicId(meetingId), seq: chunk.seq };
  const stored = await deps.repo.storeChunkTranscript({
    orgId,
    meetingId,
    chunkSeq: chunk.seq,
    segments,
    ...(replaceLiveRange ? { replaceLiveRange } : {}),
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

  // KV-8: a recording of one source keeps its audio for the final pass.
  if (!KEEP_RECORDINGS_DEFAULT && chunk.finalPass !== "waiting") {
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
): Promise<ChunkOutcome | "deferred"> {
  const offset = await deps.repo.chunkOffset(chunk.orgId as Uuid, chunk.meetingId as Uuid, chunk.seq);
  if (!offset.ok) return "failed";
  if (offset.value.before !== chunk.seq) return "deferred";
  return transcribeChunk(deps, chunk);
}

/**
 * The upload's background pass (KG-6): while a meeting has a live transcript,
 * a chunk waits for Stop or the sweeper — by then the live segments for its
 * last seconds are written, and only the gaps they left are transcribed.
 */
export async function transcribeUploadedChunk(
  deps: TranscriptionDeps,
  chunk: AudioChunk,
): Promise<ChunkOutcome | "deferred"> {
  if (deps.live) {
    const live = await deps.live.hasLiveSegments(chunk.orgId as Uuid, chunk.meetingId as Uuid);
    if (!live.ok) return "failed";
    if (live.value) return "deferred";
  }
  return transcribeIfInOrder(deps, chunk);
}

/**
 * Transcribe a meeting's pending chunks in order until `budgetMs` runs out,
 * then move it to `ready` if none is left. Returns how many remain.
 */
export async function transcribePending(
  deps: TranscriptionDeps,
  orgId: Uuid,
  meetingId: Uuid,
  budgetMs: number,
): Promise<{ remaining: number }> {
  const started = Date.now();
  const pending = await deps.repo.listPendingChunks(orgId, meetingId);
  if (!pending.ok) return { remaining: -1 };
  let remaining = pending.value.length;
  for (const chunk of pending.value) {
    if (Date.now() - started >= budgetMs) break;
    const outcome = await transcribeChunk(deps, chunk);
    if (outcome !== "failed") remaining -= 1;
  }
  // KV-9: before it is ready, so that notes know who spoke.
  if (remaining === 0) await useSpokenNames(deps.repo, orgId, meetingId, deps.names ?? false, deps.now());
  if (remaining === 0) await deps.repo.finishIfTranscribed(orgId, meetingId, deps.now());
  return { remaining };
}
