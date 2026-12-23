// What a workspace chose for its meetings (keeper-consent KW-4, design §4):
// whether AI writes notes and answers questions, and who reads a transcript.
// Read from the database by each act it governs, so a choice holds at once.
//
// Whatever new here sends text to a model must ask `aiNotes` or `aiChat`, and
// whatever shows or uses a transcript must ask `mayReadTranscript`.

import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import type { SqlStatement } from "@saas/db/d1";
import { eventWithAuditStatements } from "@saas/db/events";
import type { WorkspaceMeetingPrefs } from "@saas/db/meetings";
import type { RouteContext } from "./handlers/meetings.js";
import { errorResponse } from "./http.js";
import { orgPublicId } from "./ids.js";

interface Kept {
  transcriptPrivate: boolean;
  createdBy: string;
  recordedBy: string | null;
}

/**
 * Whether someone who can open the meeting's page may read its transcript.
 * One with no recorder may still have text, brought from elsewhere (KV-7) or
 * from before recorders were noted: then it is its maker's alone.
 */
export function mayReadTranscript(meeting: Kept, subjectId: string): boolean {
  return !meeting.transcriptPrivate || meeting.recordedBy === subjectId || meeting.createdBy === subjectId;
}

/**
 * KX-4: whether someone with no role in the workspace, whom the page itself is
 * shared with, may read the transcript: it was ticked, and the workspace does
 * not keep transcripts to who recorded, and takes guests at all (turning them
 * off leaves guests the pages they have, KT-5, but not this). Only a finished
 * one, whose page is not in the trash: a guest never reads along. That the page is open to them is asked apart from this.
 */
export function openToGuests(meeting: { transcriptForGuests: boolean; transcriptPrivate: boolean; transcriptDeletedAt: Date | null; guestsAllowed: boolean; pageTrashedAt: Date | null; state: string }): boolean {
  return meeting.transcriptForGuests && !meeting.transcriptPrivate && meeting.transcriptDeletedAt === null && meeting.guestsAllowed && meeting.pageTrashedAt === null && meeting.state === "ready";
}

/** Nobody has recorded it: there is nothing to keep from anyone yet, and whoever starts is its recorder. */
export function isUnrecorded(meeting: Kept & { state: string }): boolean {
  return meeting.state === "idle" && meeting.recordedBy === null;
}

const TURNED_OFF = {
  aiNotes: "This workspace has turned AI notes off",
  aiChat: "This workspace has turned AI questions off",
  snapshots: "This workspace has turned pictures of the shared screen off",
  transcriptSharing: "This workspace keeps transcripts to who recorded the meeting",
} as const;

export function turnedOff(requestId: string, setting: keyof typeof TURNED_OFF): Response {
  return errorResponse(PAGE_ERROR_CODES.TURNED_OFF, TURNED_OFF[setting], 403, requestId, { setting });
}

/** What of `wanted` is not so already. */
export function changed(before: WorkspaceMeetingPrefs, wanted: Partial<WorkspaceMeetingPrefs>): Partial<WorkspaceMeetingPrefs> {
  return Object.fromEntries(Object.entries(wanted).filter(([key, value]) => before[key as keyof WorkspaceMeetingPrefs] !== value)) as Partial<WorkspaceMeetingPrefs>;
}

function describe(changes: Partial<WorkspaceMeetingPrefs>): string {
  const on = (value: boolean) => (value ? "on" : "off");
  const parts: string[] = [];
  if (changes.transcriptDays !== undefined) {
    parts.push(changes.transcriptDays === null ? "kept transcripts for good" : `set transcripts to be deleted after ${changes.transcriptDays} ${changes.transcriptDays === 1 ? "day" : "days"}`);
  }
  if (changes.aiNotes !== undefined) parts.push(`turned AI notes ${on(changes.aiNotes)}`);
  if (changes.aiChat !== undefined) parts.push(`turned AI questions ${on(changes.aiChat)}`);
  if (changes.snapshots !== undefined) parts.push(`turned screen pictures ${on(changes.snapshots)}`);
  if (changes.transcriptSharing !== undefined) {
    parts.push(changes.transcriptSharing === "page" ? "let everyone who can open a meeting's page read its transcript" : "kept transcripts to who made or recorded the meeting");
  }
  if (changes.hideNumbers !== undefined) parts.push(`turned hiding card, bank and ID numbers in transcripts ${on(changes.hideNumbers)}`);
  if (changes.chatDepth !== undefined) parts.push(changes.chatDepth === null ? "let each member choose Fast or Deep in the chat" : `set the chat to ${changes.chatDepth === "deep" ? "Deep" : "Fast"} for everyone`);
  if (changes.noticeRequired !== undefined) parts.push(changes.noticeRequired ? "had the recording notice offered at every recording" : "left the recording notice to each member");
  if (changes.noticeText !== undefined) parts.push(changes.noticeText === null ? "removed the workspace's recording notice" : "changed the workspace's recording notice");
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The audit entry of a change, to land with it. */
export function auditChoices(ctx: Pick<RouteContext, "actor" | "orgId" | "requestId">, before: WorkspaceMeetingPrefs, changes: Partial<WorkspaceMeetingPrefs>): readonly SqlStatement[] {
  const was = Object.fromEntries(Object.keys(changes).map((key) => [key, before[key as keyof WorkspaceMeetingPrefs]]));
  return eventWithAuditStatements({
    event: {
      id: crypto.randomUUID(),
      type: "workspace.meeting_settings.updated",
      version: 1,
      source: "meetings-worker",
      occurredAt: new Date(),
      actorType: ctx.actor.subjectType,
      actorId: ctx.actor.subjectId,
      orgId: ctx.orgId,
      subjectKind: "organization",
      subjectId: ctx.orgId,
      subjectName: null,
      requestId: ctx.requestId,
      payload: { orgId: orgPublicId(ctx.orgId), before: was, after: changes },
    },
    audit: { id: crypto.randomUUID(), category: "security", description: describe(changes) },
  });
}
