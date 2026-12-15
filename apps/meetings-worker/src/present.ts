import type { MeetingState, PublicMeeting } from "@saas/contracts/meetings";
import type { Meeting } from "@saas/db/meetings";
import { meetingPublicId, pagePublicId } from "./ids.js";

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
    createdAt: meeting.createdAt.toISOString(),
    updatedAt: meeting.updatedAt.toISOString(),
  };
}
