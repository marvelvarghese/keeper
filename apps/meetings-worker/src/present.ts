import type { EnhanceRunState, MeetingState, PublicEnhanceRun, PublicMeeting } from "@saas/contracts/meetings";
import type { EnhanceRun, Meeting } from "@saas/db/meetings";
import { storedCalendarEvent } from "./calendar-event.js";
import { isUnrecorded, mayReadTranscript } from "./workspace-choices.js";
import { enhanceRunPublicId, meetingPublicId, pagePublicId } from "./ids.js";

export function toPublicEnhanceRun(run: EnhanceRun): PublicEnhanceRun {
  return {
    id: enhanceRunPublicId(run.id),
    meetingId: meetingPublicId(run.meetingId),
    state: run.state as EnhanceRunState,
    model: run.model,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    pageVersion: run.pageVersion,
    blockIds: run.blockIds,
    templateId: run.templateId,
    error: run.error,
    createdBy: run.createdBy,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
  };
}

/**
 * `viewer` is the caller's public subject id. The calendar event (KG-15) is
 * the creator's own calendar data, attendee addresses included: it is shown
 * to the creator only, and null to everyone else (and where no caller is named).
 */
export function toPublicMeeting(meeting: Meeting, viewer?: string): PublicMeeting {
  const finished = meeting.state === "ready" || meeting.state === "failed";
  const deletes = finished && !meeting.transcriptDeletedAt && meeting.transcriptDays !== null && meeting.endedAt;
  return {
    id: meetingPublicId(meeting.id),
    pageId: pagePublicId(meeting.pageId),
    title: meeting.title,
    state: meeting.state as MeetingState,
    templateId: meeting.templateId,
    startedAt: meeting.startedAt?.toISOString() ?? null,
    endedAt: meeting.endedAt?.toISOString() ?? null,
    language: meeting.language,
    createdBy: meeting.createdBy,
    recordedBy: meeting.recordedBy,
    transcriptDeletedAt: meeting.transcriptDeletedAt?.toISOString() ?? null,
    separatingSpeakers: meeting.state === "ready" && meeting.finalPassWaits,
    transcriptDeletesAt: deletes ? new Date(deletes.getTime() + meeting.transcriptDays! * 86_400_000).toISOString() : null,
    stoppedByParticipant: meeting.participantStopped,
    ...(viewer !== undefined ? { transcriptShared: mayReadTranscript(meeting, viewer) || isUnrecorded(meeting) } : {}),
    transcriptForGuests: meeting.transcriptForGuests,
    calendarEvent: viewer !== undefined && viewer === meeting.createdBy ? storedCalendarEvent(meeting.calendarEvent) : null,
    notesAt: meeting.notesAt ? meeting.notesAt.toISOString() : null,
    createdAt: meeting.createdAt.toISOString(),
    updatedAt: meeting.updatedAt.toISOString(),
  };
}
