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
//   6. finished meetings whose notes are due → written (KV-5);
//   7. transcripts kept as long as was chosen → deleted (KV-6);
//   8. audio kept for telling speakers apart → the pass asked for again, given
//      up 24 hours after Stop at the latest, and deleted (KV-8);
//   9. chat answers whose run is gone → failed; the conversations of people
//      removed from the workspace → deleted (KH-1, risk KH-F);
//  10. finished meetings of a calendar event → their people, to the member's
//      own People and Companies (KE-2);
//  11. points written for meetings long past → deleted (KE-6);
//  12. drafts of follow-ups past their time → deleted (KX-2);
//  13. pictures of what was shown, deleted with their transcript or by
//      themselves → their files (KY-1);
//  14. notes to post to Slack whose wake was lost → pages-worker woken (KX-6).

import { createSqlExecutor } from "@saas/db/d1";
import { workspacesWithOverduePosts } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createChatRepository, createFollowUpsRepository, createMeetingBriefsRepository, createLiveTranscriptRepository, createMeetingSearch, createMeetingsRepository, createSnapshotsRepository, createSpeechRepository } from "@saas/db/meetings";
import { AUTO_NOTES_MIN_SPEECH_MS, AUTO_NOTES_WITHIN_MS, requestAutoNotes } from "./auto-notes.js";
import { BRIEF_KEEP_MS } from "./handlers/brief.js";
import { fillPeople } from "./fill-people.js";
import { resolveAudioStore } from "./audio/store.js";
import type { Env } from "./env.js";
import { deleteGivenUpAudio, FINAL_PASS_ASK_AFTER_MS, FINAL_PASS_KEEP_MS, speakerPassOn } from "./final-pass.js";
import { generateRequestId, orgPublicId } from "./ids.js";
import { resolveNotesModel } from "./llm/model.js";
import { wakeNotePosts } from "./pages-client.js";
import { deleteGoneSnapshots } from "./snapshots/files.js";
import { meetNamesOn, useSpokenNames } from "./spoken-names.js";
import { resolveTranscriber } from "./stt/transcriber.js";
import { transcribeChunk, transcribeIfInOrder, type ChunkOutcome, type TranscriptionDeps } from "./transcription.js";

export const SWEEP_CHUNK_MIN_AGE_MS = 60_000;
export const SWEEP_STUCK_AFTER_MS = 30 * 60_000;
/** How long a chunk waits for one missing before it: under FINAL_PASS_KEEP_MS. */
export const SWEEP_GAP_AFTER_MS = 22 * 60 * 60_000;
export const SWEEP_NAMES_KEEP_MS = 48 * 60 * 60_000;
export const SWEEP_MAX_CHUNKS = 25;
export const SWEEP_MAX_MEETINGS = 100;
export const SWEEP_MAX_INDEXED = 20;
export const SWEEP_MAX_NOTES = 20;
export const SWEEP_MAX_EXPIRED = 50;
/** A meeting is indexed once nothing about it has changed for this long. */
export const SWEEP_INDEX_AFTER_MS = 60_000;
/** Longer than any answer: 13 turns of at most five minutes, each tried three times, never take this long. */
export const SWEEP_CHAT_STALE_MS = 4 * 60 * 60_000;
export const SWEEP_MAX_CHATS = 200;
/** A post to Slack this overdue has lost its wake. */
export const SWEEP_POSTS_AFTER_MS = 5 * 60_000;
export const SWEEP_MAX_POSTS = 5;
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
  notes: number;
  expired: number;
  chats: number;
  people: number;
  pictures: number;
}

export async function sweep(env: Env, now: () => Date = () => new Date()): Promise<SweepSummary> {
  const summary: SweepSummary = { transcribed: 0, deferred: 0, failed: 0, ready: 0, failedMeetings: 0, purged: 0, indexed: 0, notes: 0, expired: 0, chats: 0, people: 0, pictures: 0 };
  if (!env.PLATFORM_DB) return summary;
  const repo = createMeetingsRepository(createSqlExecutor(env.PLATFORM_DB));
  const store = resolveAudioStore(env);
  const transcriber = resolveTranscriber(env);
  const started = Date.now();

  // 1. Transcribe what was left.
  if (store && transcriber) {
    const live = createLiveTranscriptRepository(createSqlExecutor(env.PLATFORM_DB));
    const deps: TranscriptionDeps = { repo, store, transcriber, now, live, speech: createSpeechRepository(createSqlExecutor(env.PLATFORM_DB)) };
    const stale = await repo.listStalePendingChunks(new Date(now().getTime() - SWEEP_CHUNK_MIN_AGE_MS), SWEEP_MAX_CHUNKS);
    if (stale.ok) {
      for (const chunk of stale.value) {
        if (Date.now() - started >= SWEEP_BUDGET_MS) break;
        const outcome: ChunkOutcome | "deferred" =
          // A gap before it that a day has not filled is not going to be: it is
          // written down where it stands, while its audio may still be kept.
          chunk.meetingState === "recording" && now().getTime() - chunk.receivedAt.getTime() < SWEEP_GAP_AFTER_MS
            ? await transcribeIfInOrder(deps, chunk)
            : await transcribeChunk(deps, chunk);
        if (outcome === "deferred") summary.deferred += 1;
        else if (outcome === "failed") summary.failed += 1;
        else summary.transcribed += 1;
      }
    }
  }

  // 2. Finished. First the names their calls showed (KV-9).
  const named = await repo.listMeetingsToName(SWEEP_MAX_MEETINGS);
  for (const { orgId, meetingId } of named.ok ? named.value : []) {
    if (Date.now() - started >= SWEEP_BUDGET_MS) break;
    await useSpokenNames(repo, orgId, meetingId, meetNamesOn(env), now());
  }
  const ready = await repo.finishTranscribedMeetings(now(), SWEEP_MAX_MEETINGS);
  if (ready.ok) summary.ready = ready.value;

  // 3. Stuck.
  const stuck = await repo.failStuckMeetings(new Date(now().getTime() - SWEEP_STUCK_AFTER_MS), now(), SWEEP_MAX_MEETINGS);
  if (stuck.ok) summary.failedMeetings = stuck.value;

  // KV-9: names of meetings that are over, or that nobody stopped.
  await repo.dropSpokenNames(new Date(now().getTime() - SWEEP_NAMES_KEEP_MS));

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

  // 8. Audio kept for the final pass (KV-8).
  // With the pass switched off nothing waits for it.
  const given = await repo.expireFinalPasses(new Date(now().getTime() - (speakerPassOn(env) ? FINAL_PASS_KEEP_MS : 0)));
  if (!given.ok) {
    // eslint-disable-next-line no-console -- structured operational line: the 24-hour promise depends on it
    console.error(JSON.stringify({ level: "error", msg: "meetings.final_pass.expire_failed" }));
  }
  if (store) summary.purged += await deleteGivenUpAudio(repo, store, now());
  if (env.MEETING_SESSION && speakerPassOn(env)) {
    const waiting = await repo.listFinalPassesDue(new Date(now().getTime() - FINAL_PASS_ASK_AFTER_MS), SWEEP_MAX_NOTES);
    await Promise.all((waiting.ok ? waiting.value : []).map(({ orgId, meetingId }) => requestAutoNotes(env, { orgId, meetingId, run: true })));
  }

  // 7. Transcripts kept as long as their member or workspace chose (KV-6).
  const snapshots = createSnapshotsRepository(createSqlExecutor(env.PLATFORM_DB));
  const expired = await repo.listExpiredTranscripts(now(), SWEEP_MAX_EXPIRED);
  for (const { orgId, meetingId } of expired.ok ? expired.value : []) {
    const deleted = await repo.deleteTranscript(orgId, meetingId, now());
    if (deleted.ok && deleted.value === "deleted") summary.expired += 1;
  }

  // 13. Pictures of meetings nobody stopped, kept as long as a transcript would
  // be; then the files of all that were deleted or never kept (KY-1).
  const old = await snapshots.listExpired(now(), SWEEP_MAX_EXPIRED);
  for (const { orgId, meetingId } of old.ok ? old.value : []) await snapshots.removeAll(orgId, meetingId, now());
  summary.pictures = await deleteGoneSnapshots(env, snapshots, generateRequestId(), now());

  // 6. Notes that write themselves (KV-5): what Stop could not ask for yet.
  if (env.MEETING_SESSION && resolveNotesModel(env)) {
    const due = await repo.listMeetingsDueNotes(new Date(now().getTime() - AUTO_NOTES_WITHIN_MS), AUTO_NOTES_MIN_SPEECH_MS, SWEEP_MAX_NOTES);
    if (due.ok) {
      await Promise.all(due.value.map(({ orgId, meetingId }) => requestAutoNotes(env, { orgId, meetingId, run: true })));
      summary.notes = due.value.length;
    }
  }

  // 10. Who was there (KE-2). Its trouble is its own: the rest of the run goes on.
  summary.people = await fillPeople(env, now(), () => Date.now() - started >= SWEEP_BUDGET_MS).catch(() => 0);

  // 11. Points written for meetings long past (KE-6).
  await createMeetingBriefsRepository(createSqlExecutor(env.PLATFORM_DB)).deleteBefore(new Date(now().getTime() - BRIEF_KEEP_MS)).catch(() => undefined);

  // 12. Drafts past their 30 days, or of a page deleted for good (KX-2), once an hour.
  if (now().getUTCMinutes() < 2) await createFollowUpsRepository(createSqlExecutor(env.PLATFORM_DB)).deleteOld(now()).catch(() => undefined);

  // 14. Notes to post to Slack that nobody was told of (KX-6).
  if (env.PAGES_WORKER) {
    const overdue = await workspacesWithOverduePosts(createSqlExecutor(env.PLATFORM_DB), new Date(now().getTime() - SWEEP_POSTS_AFTER_MS).toISOString(), SWEEP_MAX_POSTS).catch(() => []);
    for (const orgId of overdue) await wakeNotePosts(env.PAGES_WORKER, orgPublicId(orgId), generateRequestId());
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

  // 9. The chat.
  const chats = createChatRepository(createSqlExecutor(env.PLATFORM_DB));
  const stale = await chats.failStale(new Date(now().getTime() - SWEEP_CHAT_STALE_MS));
  const former = await chats.removeFormerMembers(SWEEP_MAX_CHATS);
  summary.chats = (stale.ok ? stale.value : 0) + (former.ok ? former.value : 0);

  return summary;
}
