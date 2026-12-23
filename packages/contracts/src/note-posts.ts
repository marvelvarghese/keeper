/**
 * KX-6 (keeper-followup design §6): a meeting's notes posted to one of the
 * workspace's Slack channels (KU-6) when they are ready: the title, up to five
 * points and a link. For a teamspace, or a member's own recurring meeting.
 */

/** `teamspace=prj_…` or `series=<provider>:<seriesId>` in the query, or as fields of the body. */
export type NotePostScope = { teamspace: string } | { series: string };

export type NotePostStatus = "queued" | "running" | "sent" | "failed" | "skipped";

export interface PublicNotePost {
  id: string;
  /** `pg_…`; null when the caller cannot open it. */
  pageId: string | null;
  title: string | null;
  status: NotePostStatus;
  /** Why it was not posted, or what went wrong the last time, in words. */
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/**
 * Nothing is posted until the channel is chosen again: it was given a new
 * webhook, so it may be another channel, or the teamspace is less open than
 * it was.
 */
export type NotePostsPaused = "channel" | "teamspace";

/** `GET …/note-posts?…` and `PUT …/note-posts`. */
export interface NotePostsResponse {
  /** The channel; null when nothing is posted. */
  destinationId: string | null;
  canEdit: boolean;
  paused: NotePostsPaused | null;
  /** The latest first. */
  posts: PublicNotePost[];
}

/** `PUT …/note-posts`: whoever sends it is who the posts are made as. Null stops them; the same channel again agrees to it as it is now. */
export type PutNotePostsRequest = NotePostScope & { destinationId: string | null };

export const SERIES_KEY_RE = /^(google|microsoft):.{1,1024}$/;
