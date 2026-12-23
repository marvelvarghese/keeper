// Telling the speakers of a one-source recording apart (keeper-transcripts
// KV-8, design §5).
//
// A phone on a table, or a laptop in a room: nothing but a model can separate
// the voices, and its numbers restart with each request. So one request hears
// the whole recording, once it has stopped and is transcribed:
//
//   chunks in R2 ─ joined into one WebM ─▶ Nova-3, diarize ─▶ s1, s2… replace
//   the transcript; the names a member gave stay ─▶ the audio is deleted
//
// It runs in the meeting's Durable Object, before its automatic notes
// (auto-notes.ts). However it ends, the audio is given up: a pass that fails,
// or a recording it cannot take, leaves the transcript as it was, without
// speakers. The sweeper asks again for a pass that never ran, and gives the
// audio up 24 hours after Stop whatever happened.

import { MEETING_SPEAKER_SECONDS_METRIC } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createMeetingsRepository, createSpeechRepository, type FinalPassAudio, type MeetingsRepository } from "@saas/db/meetings";
import { joinWebm } from "./audio/webm.js";
import { resolveAudioStore, type AudioStore } from "./audio/store.js";
import type { Env } from "./env.js";
import { meetingPublicId } from "./ids.js";
import { isUnknownLanguage, novaOptions, parseNovaOutput, runNova } from "./stt/nova.js";
import { resolveTranscriber, type AiBinding, type TranscribedSegment } from "./stt/transcriber.js";
import { speechOptions, withoutNumbers } from "./transcription.js";

/** Kept audio is given up this long after Stop, at the latest. */
export const FINAL_PASS_KEEP_MS = 24 * 60 * 60_000;
/** A pass that has not begun this long after Stop is asked for again. */
export const FINAL_PASS_ASK_AFTER_MS = 60_000;
/** The worker holds the joined recording twice: about two and a half hours of the apps' audio. */
export const FINAL_PASS_MAX_BYTES = 32 * 1024 * 1024;
/** Less than this is no conversation. */
export const FINAL_PASS_MIN_MS = 10_000;
/** Passes begun for one recording: one that dies midway (memory, a deploy) is begun once more. */
export const FINAL_PASS_TRIES = 2;
/** The pass heard less than this share of the transcript there is, or stopped this long before its end: it is not put in its place. */
const MIN_TEXT_SHARE = 0.7;
const MAX_MISSING_END_MS = 60_000;
const DELETE_BATCH = 500;

export function speakerPassOn(env: Env): boolean {
  return env.MEETINGS_SPEAKER_PASS === "nova-3" && env.AI !== undefined;
}

export type FinalPassOutcome =
  /** No audio waits, or the meeting is not transcribed yet. */
  | "not_due"
  | "separated"
  /** One voice, or a recording the pass cannot take: the transcript stays. */
  | "kept"
  | "failed";

function log(level: "info" | "warn", msg: string, fields: Record<string, unknown>): void {
  // eslint-disable-next-line no-console -- structured operational line; ids and counts only, never audio or text
  console[level](JSON.stringify({ level, msg, ...fields }));
}

export async function runFinalPass(
  env: Env,
  target: { orgId: Uuid; meetingId: Uuid },
  now: () => Date,
): Promise<FinalPassOutcome> {
  const store = resolveAudioStore(env);
  if (!env.PLATFORM_DB || !store) return "not_due";
  const { orgId, meetingId } = target;
  const repo = createMeetingsRepository(createSqlExecutor(env.PLATFORM_DB));
  const meeting = await repo.getMeetingById(orgId, meetingId);
  if (!meeting.ok || meeting.value.state !== "ready" || !meeting.value.finalPassWaits) return "not_due";
  const audio = await repo.listFinalPassAudio(orgId, meetingId);
  if (!audio.ok) return "not_due";

  let outcome: FinalPassOutcome = "failed";
  let reason: string | undefined;
  try {
    reason = speakerPassOn(env) ? unsuitable(audio.value) : "off";
    // Counted before a byte is read: what kills the worker here cannot do it for ever.
    if (reason === undefined) {
      const begun = await repo.beginFinalPass(orgId, meetingId, FINAL_PASS_TRIES);
      if (!begun.ok) return "not_due";
      if (!begun.value) reason = "tried";
    }
    outcome = reason === undefined ? await separate(env, env.AI!, env.PLATFORM_DB, repo, store, target, audio.value, now) : "kept";
  } catch (error) {
    // The error's name and nothing of its text: a provider may quote its input.
    reason = isUnknownLanguage(error) ? "language" : error instanceof Error ? error.name : "unknown";
  }
  await repo.endFinalPass(orgId, meetingId);
  await deleteGivenUpAudio(repo, store, now(), target);
  log(outcome === "failed" ? "warn" : "info", "meetings.final_pass", { meetingId: meetingPublicId(meetingId), outcome, ...(reason ? { reason } : {}) });
  return outcome;
}

/** Why the pass cannot take the recording, if it cannot. */
function unsuitable(audio: readonly FinalPassAudio[]): string | undefined {
  // A chunk that knew its sources, or was transcribed on the device.
  if (audio.some((chunk) => chunk.finalPass !== "waiting")) return "not_one_source";
  if (audio.reduce((total, chunk) => total + chunk.bytes, 0) > FINAL_PASS_MAX_BYTES) return "too_long";
  if (audio.reduce((total, chunk) => total + chunk.durationMs, 0) < FINAL_PASS_MIN_MS) return "too_short";
  return undefined;
}

async function separate(
  env: Env,
  ai: AiBinding,
  db: D1Database,
  repo: MeetingsRepository,
  store: AudioStore,
  { orgId, meetingId }: { orgId: Uuid; meetingId: Uuid },
  audio: readonly FinalPassAudio[],
  now: () => Date,
): Promise<FinalPassOutcome> {
  const joined = await joinWebm(audio, async (chunk) => {
    const object = await store.get(chunk.r2Key);
    if (!object) throw new Error("A chunk is gone");
    return new Uint8Array(object.bytes);
  });
  const settings = await createSpeechRepository(createSqlExecutor(db)).getSpeechSettings(orgId, meetingId);
  if (!settings.ok) throw new Error("No settings");
  const speech = speechOptions(settings.value);
  if (!speech.language && (await isEnglish(env, store, audio))) speech.language = "en";
  const inputs = novaOptions({ contentType: "audio/webm", ...speech, diarize: true });
  const ask = async () => parseNovaOutput(await runNova(ai, joined.stream(), "audio/webm", inputs));
  const { segments: heard } = await ask().catch((error: unknown) => {
    if (isUnknownLanguage(error)) throw error;
    return ask();
  });

  // KW-5: before anything is measured: what it replaces was without them too.
  const segments = settings.value?.hideNumbers ? withoutNumbers(heard) : heard;
  const speakers = new Set(segments.map((segment) => segment.speaker).filter((speaker) => speaker !== undefined));
  if (speakers.size < 2) return "kept";
  const before = await repo.measureTranscript(orgId, meetingId);
  if (!before.ok) throw new Error("No transcript");
  const { chars, endMs } = before.value;
  if (textLength(segments) < chars * MIN_TEXT_SHARE) return "kept";
  if (Math.max(...segments.slice(-1).map((segment) => segment.endMs)) < endMs - MAX_MISSING_END_MS) return "kept";

  const seconds = Math.ceil(audio.reduce((total, chunk) => total + chunk.durationMs, 0) / 1000);
  const publicId = meetingPublicId(meetingId);
  const replaced = await repo.replaceTranscript({
    orgId,
    meetingId,
    at: now(),
    segments: segments.map((segment, seq) => ({
      seq,
      startMs: segment.startMs,
      endMs: Math.max(segment.startMs, segment.endMs),
      speaker: segment.speaker ?? null,
      text: segment.text,
      source: "batch",
    })),
    usage: {
      id: crypto.randomUUID(),
      metric: MEETING_SPEAKER_SECONDS_METRIC,
      quantity: seconds,
      idempotencyKey: `${MEETING_SPEAKER_SECONDS_METRIC}:${publicId}`,
      resourceId: publicId,
      metadata: { meetingId: publicId },
    },
  });
  if (!replaced.ok) throw new Error("Not stored");
  // False: the transcript was deleted meanwhile, and stays deleted.
  return replaced.value ? "separated" : "kept";
}

/**
 * Whether the recording is in English, asked of the ordinary transcriber at
 * three places in it. Nova's English model tells voices apart better than the
 * one it detects languages with, and does not say what it detected. Any doubt
 * is a no.
 */
async function isEnglish(env: Env, store: AudioStore, audio: readonly FinalPassAudio[]): Promise<boolean> {
  const transcriber = resolveTranscriber(env);
  if (!transcriber) return false;
  const places = new Set([0.2, 0.5, 0.8].map((share) => Math.floor(audio.length * share)));
  try {
    const heard = await Promise.all(
      [...places].map(async (place) => {
        const object = await store.get(audio[place]!.r2Key);
        if (!object) return undefined;
        const { segments, language } = await transcriber.transcribe(object.bytes, { contentType: "audio/webm" });
        // Silence has no language to go by, whatever the model says.
        return segments.length > 0 ? language : null;
      }),
    );
    const spoken = heard.filter((language) => language !== null);
    return spoken.length > 0 && spoken.every((language) => language === "en");
  } catch {
    return false;
  }
}

function textLength(segments: readonly TranscribedSegment[]): number {
  return segments.reduce((total, segment) => total + segment.text.length, 0);
}

/** Delete audio that was given up, a meeting's or anyone's. What fails stays listed. Returns how many went. */
export async function deleteGivenUpAudio(
  repo: MeetingsRepository,
  store: AudioStore,
  at: Date,
  only?: { orgId: Uuid; meetingId: Uuid },
): Promise<number> {
  let deleted = 0;
  for (;;) {
    const listed = await repo.listAudioToDelete(DELETE_BATCH, new Date(at.getTime() - FINAL_PASS_KEEP_MS), only);
    if (!listed.ok || listed.value.length === 0) return deleted;
    try {
      await store.delete(listed.value.map((chunk) => chunk.r2Key));
    } catch {
      log("warn", "meetings.audio.delete_failed", { chunks: listed.value.length });
      return deleted;
    }
    const meetings = new Map<string, { orgId: Uuid; meetingId: Uuid; seqs: number[] }>();
    for (const { orgId, meetingId, seq } of listed.value) {
      const entry = meetings.get(meetingId) ?? { orgId, meetingId, seqs: [] };
      entry.seqs.push(seq);
      meetings.set(meetingId, entry);
    }
    for (const { orgId, meetingId, seqs } of meetings.values()) {
      if (!(await repo.audioDeleted(orgId, meetingId, seqs, at)).ok) return deleted;
      deleted += seqs.length;
    }
  }
}
