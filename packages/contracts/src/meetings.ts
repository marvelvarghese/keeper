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

// ── Audio and the transcript (KG-3) ──────────────────────────
//
// The app records in chunks of about 30 seconds and uploads each one with
// `PUT …/meetings/{id}/audio/{seq}` while the meeting is `idle` or
// `recording`. Each chunk is transcribed on the server, its segments are
// stored, and its audio is deleted. `POST …/meetings/{id}/stop` ends the
// recording; the meeting is `ready` once every chunk is transcribed.

/** The largest chunk body accepted, in bytes (4 MiB). Larger answers 422. */
export const MEETING_AUDIO_MAX_BYTES = 4 * 1024 * 1024;

/** The longest chunk accepted, in milliseconds. Longer answers 422. */
export const MEETING_AUDIO_MAX_DURATION_MS = 60_000;

/** Chunk sequence numbers run from 0 to this, inclusive. */
export const MEETING_AUDIO_MAX_SEQ = 99_999;

/** The media types a chunk may be sent as (parameters such as `codecs` are allowed). */
export const MEETING_AUDIO_CONTENT_TYPES = ["audio/webm", "audio/ogg"] as const;

export type MeetingAudioContentType = (typeof MEETING_AUDIO_CONTENT_TYPES)[number];

/** The request header that carries a chunk's duration in milliseconds (1..60000). */
export const MEETING_AUDIO_DURATION_HEADER = "x-audio-duration-ms";

/** The usage metric recorded per transcribed chunk, in whole seconds, per workspace. */
export const MEETING_AUDIO_SECONDS_METRIC = "meeting.audio_seconds";

/** `GET …/transcript` page size: default and maximum. */
export const TRANSCRIPT_DEFAULT_LIMIT = 500;
export const TRANSCRIPT_MAX_LIMIT = 2000;

/** Where a segment came from: the server's batch pass, the live stream (KG2) or the device (KG4). */
export type TranscriptSource = "batch" | "live" | "device";

export interface TranscriptSegment {
  /** Orders the transcript; not contiguous (chunk seq × 1000 + index in the chunk). */
  seq: number;
  /** Milliseconds from the start of the recording. */
  startMs: number;
  endMs: number;
  /** A label such as `speaker 1`, or null when the provider gives none. */
  speaker: string | null;
  text: string;
  source: TranscriptSource;
}

export interface PublicAudioChunk {
  seq: number;
  bytes: number;
  durationMs: number;
  receivedAt: string;
  /** True once the chunk's segments are stored (and its audio deleted). */
  transcribed: boolean;
}

export interface UploadAudioChunkResponse {
  chunk: PublicAudioChunk;
  meeting: PublicMeeting;
}

export interface StopMeetingResponse {
  /** `transcribing` while chunks remain, `ready` when the transcript is complete. */
  meeting: PublicMeeting;
}

export interface GetTranscriptResponse {
  /** In order. */
  segments: TranscriptSegment[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}
