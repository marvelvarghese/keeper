// Notes that write themselves (keeper-transcripts KV-5, design §4).
//
// When a recording is transcribed, one Enhance runs as the member who
// recorded it, unless they turned that off, less than a minute was said, or
// the meeting was enhanced before. It is the ordinary Enhance, with the
// ordinary checks: a member who can no longer edit the page gets nothing.
//
//   Stop ──┐                          ┌─ alarm: writeAutoNotes
//          ├─▶ MeetingSession /notes ─┤    (15 minutes to do it in)
//   sweep ─┘                          └─ storage: the member's day and names
//
// It runs in the meeting's Durable Object, from its alarm: a language model
// takes longer than a request may work after it has answered. Stop asks at
// once; the sweeper asks for whatever is still due (it finds a meeting due
// until it has a run). Asking twice is harmless: the run's id is made from
// the meeting's, and it is only written as the meeting's first run. A run
// that fails is not tried again: the app shows Enhance and the reason.

import type { Uuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingsRepository } from "@saas/db/meetings";
import type { Env } from "./env.js";
import { enhanceMeeting } from "./handlers/enhance.js";
import { generateRequestId, meetingPublicId, orgPublicId } from "./ids.js";
import { LIVE_SESSION_HOST } from "./live/session.js";
import { speakerPassOn } from "./final-pass.js";
import { resolveNotesModel } from "./llm/model.js";

/** Less speech than this is not a meeting: no notes. */
export const AUTO_NOTES_MIN_SPEECH_MS = 60_000;
/** A recording that ended longer ago is not picked up: its member has moved on. */
export const AUTO_NOTES_WITHIN_MS = 60 * 60_000;

/** What Stop knows about the member that nobody knows later. */
export interface AutoNotesMember {
  subjectId: string;
  email: string | null;
  /** YYYY-MM-DD, their own. */
  day: string;
  names: string[];
}

export interface AutoNotesRequest {
  orgId: string;
  meetingId: string;
  /** False: only remember the member; the transcript is not finished yet. */
  run: boolean;
  member?: AutoNotesMember;
}

/** Ask the meeting's object to tell its speakers apart (KV-8) and then write its notes, whichever are due. Never throws. */
export async function requestAutoNotes(env: Env, request: AutoNotesRequest): Promise<void> {
  const sessions = env.MEETING_SESSION;
  if (!sessions || (!resolveNotesModel(env) && !speakerPassOn(env))) return;
  try {
    const stub = sessions.get(sessions.idFromName(request.meetingId));
    const response = await stub.fetch(
      new Request(`${LIVE_SESSION_HOST}/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) }),
    );
    await response.body?.cancel();
  } catch {
    // The sweeper asks again while the notes are due.
  }
}

/** The id of a meeting's automatic run: the same however often it is asked for. */
export async function autoRunId(meetingId: string): Promise<Uuid> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`auto-notes:${meetingId}`)));
  const hex = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // Shaped as a version 8 UUID, the version for ids made one's own way.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}` as Uuid;
}

/** Write the meeting's notes if they are due. Returns whether a run was made. */
export async function writeAutoNotes(
  env: Env,
  target: { orgId: string; meetingId: string },
  member: AutoNotesMember | null,
  now: Date,
): Promise<boolean> {
  if (!env.PLATFORM_DB || !resolveNotesModel(env)) return false;
  const orgId = target.orgId as Uuid;
  const meetingId = target.meetingId as Uuid;
  const due = await createMeetingsRepository(createSqlExecutor(env.PLATFORM_DB)).listMeetingsDueNotes(
    new Date(now.getTime() - AUTO_NOTES_WITHIN_MS),
    AUTO_NOTES_MIN_SPEECH_MS,
    1,
    { orgId, meetingId },
  );
  const meeting = due.ok ? due.value[0] : undefined;
  if (!meeting) return false;
  // Someone else may have pressed Stop: their day and names are not the recorder's.
  const known = member?.subjectId === meeting.recordedBy ? member : null;
  const response = await enhanceMeeting(
    {
      request: new Request(`https://meetings.internal/auto-notes/${meetingPublicId(meetingId)}`),
      env,
      requestId: generateRequestId(),
      actor: { subjectId: meeting.recordedBy, subjectType: "user", email: known?.email ?? null },
      orgId,
      orgPublicId: orgPublicId(orgId),
      waitUntil: () => undefined,
    },
    meetingId,
    {
      confirm: false,
      requestedTemplate: null,
      todoDay: known?.day ?? now.toISOString().slice(0, 10),
      names: known?.names ?? [],
      automatic: { runId: await autoRunId(meetingId) },
    },
  );
  await response.body?.cancel();
  return true;
}
