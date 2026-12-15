// Meetings (keeper-meetings, KG-2): a meeting is a page plus one row.
//
// Access to a meeting is access to its page: meetings-worker asks
// pages-worker whether the actor may open the page before it answers anything
// about the meeting. A meeting the actor may not see, and one that does not
// exist, answer with the same 404 `not_found`.

/** Where a meeting is in its life: recorded, then transcribed, then ready. */
export const MEETING_STATES = ["idle", "recording", "transcribing", "ready", "failed"] as const;

export type MeetingState = (typeof MEETING_STATES)[number];

/** Policy actions meetings-worker authorizes against (see `@saas/policy-engine`). */
export const MEETING_ACTIONS = ["meeting.read", "meeting.write", "meeting.enhance"] as const;

export type MeetingAction = (typeof MEETING_ACTIONS)[number];

/** The longest title a meeting (and so its page) may carry. */
export const MEETING_TITLE_MAX_LENGTH = 500;

export interface PublicMeeting {
  /** `mtg_<32 hex>` */
  id: string;
  /** `pg_<32 hex>` — the page that holds the meeting's notes. */
  pageId: string;
  /** The page's title. */
  title: string;
  state: MeetingState;
  /** The Enhance template; null until templates exist (KG3). */
  templateId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** BCP 47; null means detect it from the audio. */
  language: string | null;
  /** Public subject id of the actor (`usr_…`, or a service principal's). */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMeetingRequest {
  /** Defaults to `Meeting <ISO date>`. */
  title?: string;
  /** Create the meeting's page under this page (`pg_…`); default is the top level. */
  parentId?: string;
}

export interface CreateMeetingResponse {
  meeting: PublicMeeting;
}

export interface GetMeetingResponse {
  meeting: PublicMeeting;
}

export interface ListMeetingsResponse {
  /** Newest first. */
  meetings: PublicMeeting[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}
