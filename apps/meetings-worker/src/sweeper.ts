// The cron sweeper (KG-3), every two minutes in stage and prod.
//
// Stands in for the Cloudflare Queue of design §2 step 4 (see the epic's
// IMPLEMENTATION-STATUS, "Departures"): it finishes what the upload's
// background pass and Stop did not. Each run, bounded:
//
//   1. pending chunks received over a minute ago, of meetings recording or
//      transcribing → transcribe (a recording meeting's chunk only once every
//      chunk before it has arrived, so its offset is final);
//   2. meetings transcribing with no pending chunk → ready;
//   3. meetings transcribing for over 30 minutes since Stop → failed;
//   4. pending chunks of failed meetings → their audio deleted, not kept;
//   5. finished meetings → their transcripts searchable, for questions across
//      meetings (KG-17); trashed ones taken out;
//   6. chat answers whose run is gone → failed; the conversations of people
//      removed from the workspace → deleted (KH-1, risk KH-F).

import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createChatRepository, createLiveTranscriptRepository, createMeetingSearch, createMeetingsRepository } from "@saas/db/meetings";
import { resolveAudioStore } from "./audio/store.js";
import type { Env } from "./env.js";
import { resolveTranscriber } from "./stt/transcriber.js";
import { transcribeChunk, transcribeIfInOrder, type ChunkOutcome, type TranscriptionDeps } from "./transcription.js";

export const SWEEP_CHUNK_MIN_AGE_MS = 60_000;
export const SWEEP_STUCK_AFTER_MS = 30 * 60_000;
export const SWEEP_MAX_CHUNKS = 25;
export const SWEEP_MAX_MEETINGS = 100;
export const SWEEP_MAX_INDEXED = 20;
/** A meeting is indexed once nothing about it has changed for this long. */
export const SWEEP_INDEX_AFTER_MS = 60_000;
/** Longer than any answer: 13 turns of at most five minutes, each tried three times, never take this long. */
export const SWEEP_CHAT_STALE_MS = 4 * 60 * 60_000;
export const SWEEP_MAX_CHATS = 200;
/** Stop taking new chunks after this much of a run: a cron run is not a queue. */
export const SWEEP_BUDGET_MS = 60_000;

export interface SweepSummary {
  transcribed: number;
  deferred: number;
  failed: number;
  ready: number;
  failedMeetings: number;
  purged: number;
  indexed: number;
  chats: number;
}

export async function sweep(env: Env, now: () => Date = () => new Date()): Promise<SweepSummary> {
  const summary: SweepSummary = { transcribed: 0, deferred: 0, failed: 0, ready: 0, failedMeetings: 0, purged: 0, indexed: 0, chats: 0 };
  if (!env.PLATFORM_DB) return summary;
  const repo = createMeetingsRepository(createSqlExecutor(env.PLATFORM_DB));
  const store = resolveAudioStore(env);
  const transcriber = resolveTranscriber(env);
  const started = Date.now();

  // 1. Transcribe what was left.
  if (store && transcriber) {
    const live = createLiveTranscriptRepository(createSqlExecutor(env.PLATFORM_DB));
    const deps: TranscriptionDeps = { repo, store, transcriber, now, live };
    const stale = await repo.listStalePendingChunks(new Date(now().getTime() - SWEEP_CHUNK_MIN_AGE_MS), SWEEP_MAX_CHUNKS);
    if (stale.ok) {
      for (const chunk of stale.value) {
        if (Date.now() - started >= SWEEP_BUDGET_MS) break;
        const outcome: ChunkOutcome | "deferred" =
          chunk.meetingState === "recording"
            ? await transcribeIfInOrder(deps, chunk, chunk.meetingLanguage)
            : await transcribeChunk(deps, chunk, chunk.meetingLanguage);
        if (outcome === "deferred") summary.deferred += 1;
        else if (outcome === "failed") summary.failed += 1;
        else summary.transcribed += 1;
      }
    }
  }

  // 2. Finished.
  const ready = await repo.finishTranscribedMeetings(now(), SWEEP_MAX_MEETINGS);
  if (ready.ok) summary.ready = ready.value;

  // 3. Stuck.
  const stuck = await repo.failStuckMeetings(new Date(now().getTime() - SWEEP_STUCK_AFTER_MS), now(), SWEEP_MAX_MEETINGS);
  if (stuck.ok) summary.failedMeetings = stuck.value;

  // 4. Audio is transient: a failed meeting's chunks are not kept for later.
  if (store) {
    const orphans = await repo.listPendingChunksOfFailedMeetings(SWEEP_MAX_MEETINGS);
    if (orphans.ok) {
      for (const chunk of orphans.value) {
        try {
          await store.delete([chunk.r2Key]);
        } catch {
          continue;
        }
        const marked = await repo.markChunkDeleted(chunk.orgId as Uuid, chunk.meetingId as Uuid, chunk.seq, now());
        if (marked.ok && marked.value) summary.purged += 1;
      }
    }
  }

  // 5. Searchable.
  const indexed = await createMeetingSearch(createSqlExecutor(env.PLATFORM_DB)).indexPending(
    SWEEP_MAX_INDEXED,
    new Date(now().getTime() - SWEEP_INDEX_AFTER_MS),
  );
  if (indexed.ok) summary.indexed = indexed.value.indexed;
  const unindexed = indexed.ok ? indexed.value.failed : ["*"];
  for (const meetingId of unindexed) {
    // eslint-disable-next-line no-console -- structured operational line; an id only
    console.warn(JSON.stringify({ level: "warn", msg: "meetings.index.failed", meetingId }));
  }

  // 6. The chat.
  const chats = createChatRepository(createSqlExecutor(env.PLATFORM_DB));
  const stale = await chats.failStale(new Date(now().getTime() - SWEEP_CHAT_STALE_MS));
  const former = await chats.removeFormerMembers(SWEEP_MAX_CHATS);
  summary.chats = (stale.ok ? stale.value : 0) + (former.ok ? former.value : 0);

  return summary;
}
