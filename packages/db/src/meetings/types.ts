import type { Uuid } from "../ids/index.js";

export type MeetingsRepositoryError =
  | { kind: "not_found" }
  /**
   * A guarded write found nothing to write to. `entity` says which guard:
   * `page` — the meeting's page is not a live page of the organization;
   * `meeting` — the page already has a meeting.
   */
  | { kind: "conflict"; entity: "page" | "meeting" }
  | { kind: "internal"; message: string };

export type MeetingsResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MeetingsRepositoryError };

/** `idle | recording | transcribing | ready | failed` — not CHECKed in SQL. */
export type MeetingStateValue = string;

/** A `kg_meetings` row with its page's title and trash state. */
export interface Meeting {
  id: string;
  orgId: string;
  pageId: string;
  /** The page's title, read from `kp_pages` in the same query. */
  title: string;
  /** Set while the meeting's page is in the trash. */
  pageTrashedAt: Date | null;
  state: MeetingStateValue;
  templateId: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  language: string | null;
  /** Public subject id (`usr_…`), not a UUID. */
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMeetingInput {
  id: Uuid;
  orgId: Uuid;
  pageId: Uuid;
  /** Public subject id of the creating actor. */
  actor: string;
  createdAt: Date;
}

export interface MeetingTimeCursor {
  /** ISO-8601 instant of `created_at`. */
  at: string;
  id: string;
}

export interface ListMeetingsParams {
  limit: number;
  cursor: MeetingTimeCursor | null;
}

export interface MeetingsPage {
  items: Meeting[];
  nextCursor: MeetingTimeCursor | null;
}

export interface MeetingsRepository {
  /**
   * Insert a meeting in state `idle` for a live page of the organization.
   * `conflict/page` when the page is not live in the organization,
   * `conflict/meeting` when the page already has a meeting.
   */
  createMeeting(input: CreateMeetingInput): Promise<MeetingsResult<Meeting>>;
  /** A meeting of the organization whose page still exists (trashed or not). */
  getMeetingById(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Meeting>>;
  getMeetingByPageId(orgId: Uuid, pageId: Uuid): Promise<MeetingsResult<Meeting>>;
  /** Newest first; meetings whose page is trashed or gone are left out. */
  listMeetings(orgId: Uuid, params: ListMeetingsParams): Promise<MeetingsResult<MeetingsPage>>;
}
