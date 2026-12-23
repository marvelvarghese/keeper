/**
 * A meeting on this device before the server has all of it (keeper-meetings
 * KG-10, design §10): the rules the app follows while a meeting's ops wait
 * in the outbox. Pure TypeScript, no DOM; tested in tests/web-console-next.
 *
 *   overlayMeeting   what the meeting bar shows: the server's meeting (or,
 *                    before its create lands, one made from the op) with
 *                    the ops still waiting laid over it — a queued Stop reads
 *                    `transcribing`, a queued chunk `recording`
 *   deferRecording   whether a recording's chunks go to the device (the
 *                    audio store and the outbox) rather than straight up
 *   messages         the one toast a refused meeting op says
 */

import type { PublicMeeting } from "@saas/contracts/meetings";
import { recordingRefusal, refusedLine, type RecordingRefusal } from "./rules";
import { isChunkOp, isMeetingOp, type MeetingOutboxOp, type OutboxEntry } from "../outbox";

/** `Meeting 2026-12-16`: the day, in UTC — what meetings-worker names a meeting made without a title. */
export function defaultMeetingTitle(now: Date): string {
  return `Meeting ${now.toISOString().slice(0, 10)}`;
}

/** A meeting as this device knows it before the server answers for it. */
export function localMeeting(args: {
  id: string;
  pageId: string;
  title: string;
  userId: string | null;
  createdAt: string;
  calendarEvent?: PublicMeeting["calendarEvent"];
}): PublicMeeting {
  return {
    id: args.id,
    pageId: args.pageId,
    title: args.title,
    state: "idle",
    templateId: null,
    startedAt: null,
    endedAt: null,
    language: null,
    createdBy: args.userId ?? "",
    calendarEvent: args.calendarEvent ?? null,
    createdAt: args.createdAt,
    updatedAt: args.createdAt,
  };
}

/** The meeting ops waiting for a page, oldest first. */
export function meetingOpsFor(entries: readonly OutboxEntry[], pageId: string): Array<OutboxEntry & { op: MeetingOutboxOp }> {
  return entries.filter((e): e is OutboxEntry & { op: MeetingOutboxOp } => isMeetingOp(e.op) && e.op.pageId === pageId);
}

/**
 * The meeting a page shows: `server` (null when the server has none for the
 * page, or was not asked) with the ops still waiting laid over it.
 */
export function overlayMeeting(
  server: PublicMeeting | null,
  entries: readonly OutboxEntry[],
  pageId: string,
  userId: string | null = null,
): PublicMeeting | null {
  const ops = meetingOpsFor(entries, pageId);
  let meeting = server;
  if (!meeting) {
    const create = ops.find((e) => e.op.kind === "meeting.create");
    if (!create) return null;
    meeting = localMeeting({
      id: create.op.id,
      pageId,
      title: create.context.label ?? "",
      userId,
      createdAt: new Date(create.createdAt).toISOString(),
    });
  }
  const mine = ops.filter((e) => e.op.id === meeting!.id);
  if (mine.length === 0) return meeting;
  const stopped = mine.some((e) => e.op.kind === "meeting.stop");
  // A chunk waiting (its audio, or KG-12 its device transcript) means it is recording.
  const audio = mine.some((e) => isChunkOp(e.op));
  if (stopped && (meeting.state === "idle" || meeting.state === "recording")) return { ...meeting, state: "transcribing" };
  if (audio && meeting.state === "idle") return { ...meeting, state: "recording" };
  return meeting;
}

/** The highest chunk seq waiting for a meeting, or -1. */
export function maxPendingSeq(entries: readonly OutboxEntry[], meetingId: string): number {
  let max = -1;
  for (const e of entries) if (isChunkOp(e.op) && e.op.id === meetingId && e.op.seq > max) max = e.op.seq;
  return max;
}

/** Whether an Enhance for the meeting already waits (a second press adds none). */
export function hasPendingEnhance(entries: readonly OutboxEntry[], meetingId: string): boolean {
  return entries.some((e) => e.op.kind === "meeting.enhance" && e.op.id === meetingId);
}

/**
 * Whether a recording's next chunk goes to the device instead of straight to
 * the server: once one chunk has (`latched`), all the rest do, so Stop can
 * follow them through the outbox; and from the start when the device is
 * offline or the meeting's create has not landed.
 */
export function deferRecording(s: { online: boolean; meetingPending: boolean; latched: boolean }): boolean {
  return s.latched || s.meetingPending || !s.online;
}

/** An error that means "no network" (fetch threw), not a server's answer. */
export function isNetworkError(err: unknown): boolean {
  const e = (err ?? {}) as { status?: unknown; code?: unknown };
  if (typeof e.status === "number") return false;
  return e.code === undefined || e.code === "network_error";
}

/** The one line a refused meeting op says. */
export function meetingRefusalMessage(failed: OutboxEntry, dropped: readonly OutboxEntry[], error?: unknown): string {
  const name = failed.context.label?.trim() ? `'${failed.context.label.trim()}'` : "the meeting";
  const code = (error as { code?: unknown } | null)?.code;
  const op = failed.op;
  // KW-2, KW-3: said once for the chunk and those after it: none of them is
  // kept, from before a stop or after: the server cannot tell.
  const refusal = recordingRefusal(error);
  if (refusal) return refusedLine(refusal, name);
  let line: string;
  switch (op.kind) {
    case "meeting.create":
      line = `Couldn't make ${name} a meeting. Its notes are kept as a page`;
      break;
    case "audio.upload":
      line =
        code === "audio_missing"
          ? `Part of the recording of ${name} was lost on this device`
          : `Part of the recording of ${name} couldn't be uploaded`;
      break;
    case "transcript.device":
      line = `Part of the transcript of ${name} couldn't be saved`;
      break;
    case "meeting.confirm":
      line = `Couldn't confirm the recording of ${name}`;
      break;
    case "meeting.stop":
      line = `Couldn't finish the recording of ${name}`;
      break;
    case "meeting.enhance":
      if (code === "llm_not_configured") return "Enhance isn't set up for this workspace yet.";
      if (code === "enhanced_notes_edited") line = `You edited the Enhanced notes of ${name}. Press Enhance to replace them`;
      else if (code === "turned_off_by_workspace") line = `Your workspace doesn't allow AI notes for ${name}`;
      else if (code === "transcript_deleted") line = `The transcript of ${name} was deleted, so its notes are kept`;
      else if (code === "enhance_failed") line = `Enhance couldn't write the notes for ${name}`;
      else if (code === "transcript_not_ready") line = `The transcript of ${name} took too long. Press Enhance again later`;
      else line = `Couldn't enhance ${name}`;
      break;
    default:
      line = `Couldn't save a change to ${name}`;
  }
  const parts = dropped.filter((d) => isChunkOp(d.op)).length;
  const others = dropped.length - parts;
  if (parts === 1) line += " or 1 part after it";
  else if (parts > 1) line += ` or ${parts} parts after it`;
  if (others === 1) line += parts > 0 ? " and 1 change" : " or 1 change after it";
  else if (others > 1) line += parts > 0 ? ` and ${others} changes` : ` or ${others} changes after it`;
  return line;
}

// --- The outbox's meeting results, to the app -------------------------------------

type Listener = (event: { kind: MeetingOutboxOp["kind"]; meetingId: string; pageId: string }) => void;
const listeners = new Set<Listener>();

/** Hear about meeting ops the outbox has applied (the meeting bar refreshes its page after an Enhance). */
export function onMeetingOpApplied(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitMeetingOpApplied(op: MeetingOutboxOp): void {
  for (const fn of [...listeners]) fn({ kind: op.kind, meetingId: op.id, pageId: op.pageId });
}

type RefusedListener = (event: { meetingId: string; refusal: RecordingRefusal }) => void;
const refusedListeners = new Set<RefusedListener>();

/** Hear that the server takes no more of a recording whose chunks go through the outbox (KW-2, KW-3). */
export function onRecordingRefused(fn: RefusedListener): () => void {
  refusedListeners.add(fn);
  return () => void refusedListeners.delete(fn);
}

export function emitRecordingRefused(meetingId: string, refusal: RecordingRefusal): void {
  for (const fn of [...refusedListeners]) fn({ meetingId, refusal });
}
