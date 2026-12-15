import type { EnhanceRunState, MeetingState, PublicEnhanceRun, PublicMeeting } from "@saas/contracts/meetings";
import type { EnhanceRun, Meeting } from "@saas/db/meetings";
import { storedCalendarEvent } from "./calendar-event.js";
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

export function toPublicMeeting(meeting: Meeting): PublicMeeting {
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
    calendarEvent: storedCalendarEvent(meeting.calendarEvent),
    createdAt: meeting.createdAt.toISOString(),
    updatedAt: meeting.updatedAt.toISOString(),
  };
}
