// Meetings (keeper-meetings, KG-2): a meeting is a page plus one row.
//
// Access to a meeting is access to its page: meetings-worker asks
// pages-worker whether the actor may open the page before it answers anything
// about the meeting. A meeting the actor may not see, and one that does not
// exist, answer with the same 404 `not_found`.

import type { MeetingCalendarEvent } from "./calendar.js";
import type { AudioActivity } from "./meetings-activity.js";

/** Where a meeting is in its life: recorded, then transcribed, then ready. */
export const MEETING_STATES = ["idle", "recording", "transcribing", "ready", "failed"] as const;

export type MeetingState = (typeof MEETING_STATES)[number];

/** Policy actions meetings-worker authorizes against (see `@saas/policy-engine`). */
export const MEETING_ACTIONS = [
  "meeting.read",
  "meeting.write",
  "meeting.enhance",
  /** KG-8: add, edit and delete a workspace's meeting templates (owner and admin). */
  "meeting.template.manage",
] as const;

export type MeetingAction = (typeof MEETING_ACTIONS)[number];

/** The longest title a meeting (and so its page) may carry. */
export const MEETING_TITLE_MAX_LENGTH = 500;

/** KG-32: the page a meeting's page is under. */
export interface MeetingFiledUnder {
  /** `pg_<32 hex>` */
  pageId: string;
  title: string;
}

/** KG-33: where a meeting's page is. Both null at the top of the workspace section, and equally under a page the caller cannot open. */
export interface MeetingPagePlace {
  parentId: string | null;
  teamspaceId: string | null;
  icon: string | null;
  hasChildren: boolean;
}

export interface PublicMeeting {
  /**
   * KG-33, in the list only: where the page is. With neither a parent nor a
   * teamspace the meeting is unfiled. Absent for an agent, from every other
   * answer and from older servers.
   */
  page?: MeetingPagePlace;
  /**
   * KG-32, in the list only: the page this meeting is filed under. Null when
   * it is under none, and equally when the caller cannot open that page.
   * Absent from every other answer, a lookup by `pageId` or `calendarEvent`
   * included, and from older servers.
   */
  filedUnder?: MeetingFiledUnder | null;
  /**
   * KG-24: when notes were last written by Enhance (its latest successful
   * run); null while the meeting has none. Absent from older servers.
   */
  notesAt?: string | null;
  /** `mtg_<32 hex>` */
  id: string;
  /** `pg_<32 hex>` — the page that holds the meeting's notes. */
  pageId: string;
  /** The page's title. */
  title: string;
  state: MeetingState;
  /**
   * The template Enhance uses by default (KG-8): `builtin:<slug>` or
   * `tpl_<32 hex>`; null means General. Set by `PATCH …/meetings/{id}`, and
   * by an Enhance that names a template.
   */
  templateId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /**
   * One of MEETING_LANGUAGES, chosen for this meeting; null follows the
   * default of the member who records it, else detects it from the audio.
   */
  language: string | null;
  /** Public subject id of the actor (`usr_…`, or a service principal's). */
  createdBy: string;
  /** KV-3: who recorded it (`usr_…`), the `me` of its transcript; null until it is recorded. Absent from older servers. */
  recordedBy?: string | null;
  /** KX-4: guests of its page may read its transcript. Absent from older servers. */
  transcriptForGuests?: boolean;
  /** KV-4: when its transcript was deleted; null while it is kept. Absent from older servers. */
  transcriptDeletedAt?: string | null;
  /** KV-6: when its transcript will be deleted; null when it is kept, not finished, or gone. Absent from older servers. */
  transcriptDeletesAt?: string | null;
  /** KV-8: the transcript is there, and its speakers are still being told apart. Absent from older servers. */
  separatingSpeakers?: boolean;
  /** KW-2: someone in the meeting stopped the recording: it cannot be resumed. Absent from older servers. */
  stoppedByParticipant?: boolean;
  /** KW-4: false: the workspace keeps transcripts to who made or recorded the meeting, and the caller is neither. Absent from older servers. */
  transcriptShared?: boolean;
  /** The calendar event the meeting was made from (KG-15), else null. */
  calendarEvent: MeetingCalendarEvent | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A meeting id a client may choose (KG-10, as KN-1's `CLIENT_PAGE_ID_PATTERN`):
 * a version 4 UUID as `mtg_<32 lowercase hex>`, so it is as unguessable as
 * one the server makes.
 */
export const CLIENT_MEETING_ID_PATTERN = /^mtg_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

/** Whether `value` is a meeting id a client may choose (`CLIENT_MEETING_ID_PATTERN`). */
export function isClientMeetingId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_MEETING_ID_PATTERN.test(value);
}

export interface CreateMeetingRequest {
  /**
   * The meeting's id, chosen by the client (KG-10): a v4 UUID as
   * `mtg_<32 hex>` (`isClientMeetingId`); anything else answers 422. Omit it
   * and the server makes one. It grants nothing.
   *
   * The same create again — the same `id` and the same `pageId` — answers 200
   * with the meeting that exists (a replay). The id with another page, without
   * a `pageId`, or taken in another workspace answers 409 `conflict`.
   */
  id?: string;
  /**
   * Attach the meeting to this page (`pg_…`) instead of making one (KG-10: a
   * meeting made offline, whose page was created first by the outbox's
   * `page.create`). The page must exist, be live and be one the actor may read
   * and update (else 404), and hold no other meeting (else 409). Needs `id`;
   * `title` and `parentId` are refused with it (the page has its own).
   */
  pageId?: string;
  /** Defaults to `Meeting <ISO date>`. */
  title?: string;
  /** Create the meeting's page under this page (`pg_…`); default is the top level. */
  parentId?: string;
  /**
   * The calendar event this meeting is for (KG-15). One meeting per member
   * and event: a second create for the same event answers 409 `conflict`
   * with the existing meeting's id in `details.meetingId`. Find it first
   * with `GET …/meetings?calendarEvent=<provider>:<eventId>`.
   */
  calendarEvent?: MeetingCalendarEvent;
}

/** `PATCH …/meetings/{id}`: at least one of these. */
export interface UpdateMeetingRequest {
  /** KG-8: the meeting's default template; null clears it (General). */
  templateId?: string | null;
  /** KV-3: one of MEETING_LANGUAGES; null follows the recorder's default. Applies to what is transcribed from then on. */
  language?: string | null;
}

export interface UpdateMeetingResponse {
  meeting: PublicMeeting;
}

export interface CreateMeetingResponse {
  meeting: PublicMeeting;
}

export interface GetMeetingResponse {
  meeting: PublicMeeting;
}

/**
 * `GET …/meetings` lists newest first. With `?pageId=pg_…` (KG-5) it answers
 * the meeting that page holds as a list of zero or one (`nextCursor` null):
 * how the app tells a meeting page from an ordinary one. With
 * `?calendarEvent=<provider>:<eventId>` (KG-15) it answers the actor's own
 * meeting for that event, again as zero or one.
 *
 * With `?mine=1` (KG-32) it lists only the meetings the actor made or
 * recorded; for an agent, those its member did. Any other value of `mine` is
 * 422. It goes with `limit`, `cursor`, `from` and `to`, and is ignored with
 * `pageId` or `calendarEvent`.
 */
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

/**
 * KV-8: `?sources=1` on a chunk's upload: the recording has one source, the
 * microphone, so its speakers can only be told apart from the whole of it,
 * and its audio is kept until then. Absent: it is deleted once transcribed.
 */
export const MEETING_AUDIO_SOURCES_PARAM = "sources";

/** KV-8: seconds of audio whose speakers were told apart, on top of `meeting.audio_seconds`. */
export const MEETING_SPEAKER_SECONDS_METRIC = "meeting.speaker_seconds";

/** `GET …/transcript` page size: default and maximum. */
export const TRANSCRIPT_DEFAULT_LIMIT = 500;
export const TRANSCRIPT_MAX_LIMIT = 2000;

/** Where a segment came from: the server's batch pass, the live stream (KG2) or the device (KG4; KG-12's desktop whisper.cpp), or a file or text the member brought (KV-7). */
export type TranscriptSource = "batch" | "live" | "device" | "import";

export interface TranscriptSegment {
  /** Orders the transcript; not contiguous (chunk seq × 1000 + index in the chunk). */
  seq: number;
  /** Milliseconds from the start of the recording. */
  startMs: number;
  endMs: number;
  /**
   * Who spoke: `me` (the member who recorded) or `them` (the call), from
   * which source was loud (KV-2, meetings-activity.ts), or null when nothing
   * tells: a recording of one source, or both at once.
   */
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

/** `POST …/meetings/{id}/stop`; the body is optional. */
export interface StopMeetingRequest {
  /** KV-5: the member's own day (YYYY-MM-DD) and the names they go by, for notes that write themselves: as in EnhanceMeetingRequest. */
  day?: string;
  names?: string[];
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
  /** KV-4: the speakers that have a name, for the whole transcript; absent from older servers. */
  speakers?: TranscriptSpeaker[];
}

/** A speaker of a transcript, by name (KV-4). */
export interface TranscriptSpeaker {
  /** What `TranscriptSegment.speaker` holds: `me`, `them`, `s1`… */
  key: string;
  name: string;
}

/** A speaker key that can be named: `me`, `them`, or a voice the model told apart. */
export const SPEAKER_KEY_PATTERN = /^(me|them|s[1-9][0-9]{0,2})$/;

/** The longest name a speaker can have. */
export const SPEAKER_NAME_MAX_LENGTH = 80;

/** `PUT …/meetings/{id}/speakers/{key}`: name a speaker, in the whole transcript; null takes the name away. */
export interface NameSpeakerRequest {
  name: string | null;
}

export interface NameSpeakerResponse {
  speakers: TranscriptSpeaker[];
}

/**
 * `DELETE …/meetings/{id}/transcript`: the text, the speakers' names, the
 * transcript's place in search and the snapshots (KY-1), for good. The page
 * and its notes stay. 409
 * while the meeting is recorded or transcribed.
 */
export interface DeleteTranscriptResponse {
  meeting: PublicMeeting;
}

// ── What was on screen (keeper-capture KY-1) ─────────────────
//
// While a shared tab or window is recorded, and the member asked for it, the
// app keeps a picture of each slide:
//
//   POST   …/meetings/{id}/snapshots?atMs=…&hash=…   one picture, as image/webp
//   GET    …/meetings/{id}/snapshots                 in the order they were shown
//   DELETE …/meetings/{id}/snapshots/{snapshotId}    with ?notes=1 when the page shows it
//
// Each is a file of the meeting's page, with its access, trash and purge. A
// workspace can switch them off (KW-4), and then they answer 403; whatever
// refuses a recording's audio refuses its pictures.

/** The most pictures a meeting has. One more answers 409 `snapshot_limit_reached`. */
export const SNAPSHOTS_MAX_PER_MEETING = 100;

/** The largest picture taken, in bytes. The app aims at 150 KB. */
export const SNAPSHOT_MAX_BYTES = 1024 * 1024;

/** The longest side of a picture, in pixels. */
export const SNAPSHOT_MAX_SIDE = 1920;

/** The latest moment a picture can be of: 24 hours. */
export const SNAPSHOT_MAX_AT_MS = 24 * 60 * 60_000;

/** `hash`: hex, of the picture drawn small and grey. */
export const SNAPSHOT_HASH_PATTERN = /^[0-9a-f]{16,128}$/;

export interface PublicSnapshot {
  /** `snp_<32 hex>` */
  id: string;
  /** `keeper://file/file_…`, as an image block names it. */
  url: string;
  /** When it came on screen, from the start of the recording, as the transcript's times. */
  atMs: number;
  width: number;
  height: number;
  /** KY-2: the meeting's page shows it. Deleting it then needs `?notes=1`, and takes it out of the page. */
  inNotes?: boolean;
}

export interface AddSnapshotResponse {
  snapshot: PublicSnapshot;
}

export interface ListSnapshotsResponse {
  snapshots: PublicSnapshot[];
}

export interface DeleteSnapshotResponse {
  deleted: true;
}

// ── A transcript from elsewhere (KV-7) ───────────────────────

/** A transcript to bring in, in UTF-8 bytes. */
export const IMPORT_TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * `POST …/meeting-imports`: a finished meeting, and its page, from the text of
 * a .vtt or .srt file, or plain text with or without `Name:` in front of what
 * was said. What the text is, is read from the text. 201 with the meeting;
 * 422 with the reason, and nothing made, when it cannot be read.
 */
export interface ImportTranscriptRequest {
  text: string;
  title?: string;
}

/** Whether a transcript says when things were said: imported plain text may not, and is then all at 0. */
export function hasTimes(segments: readonly { endMs: number; source: string }[]): boolean {
  return segments.some((s) => s.source !== "import" || s.endMs > 0);
}

// ── Transcribed on the device (KG-12) ────────────────────────
//
// The desktop app can transcribe a chunk itself (whisper.cpp, on the
// member's computer). It then sends the chunk's text, not its audio:
// `PUT …/meetings/{id}/transcript/device/{chunkSeq}` stores the segments with
// `source: "device"` and records the chunk as received and transcribed, with
// its duration, so later chunks' offsets and the meeting's `ready` work as if
// its audio had been uploaded. The audio never leaves the device. The same
// chunk again (or one the server already transcribed from audio) is a no-op
// answering 200, so a retry is safe. Device transcription is not metered.

/** At most this many segments per chunk (the chunk's segment seqs are `chunkSeq × 1000 + index`). */
export const DEVICE_TRANSCRIPT_MAX_SEGMENTS = 1000;

/** A device segment's text is at most this many characters. */
export const DEVICE_TRANSCRIPT_MAX_TEXT = 2000;

/** The largest request body accepted, in bytes (256 KiB). */
export const DEVICE_TRANSCRIPT_MAX_BYTES = 256 * 1024;

/** One segment as the device heard it: milliseconds from the start of its chunk. */
export interface DeviceTranscriptSegment {
  /** From 0 to the chunk's `durationMs`. */
  startMs: number;
  endMs: number;
  text: string;
}

export interface PutDeviceTranscriptRequest {
  /** The chunk's length in milliseconds, 1 to MEETING_AUDIO_MAX_DURATION_MS. */
  durationMs: number;
  /**
   * In order; may be empty (the device heard no speech). Times are relative
   * to the chunk: the server shifts them by where the chunk starts in the
   * recording, exactly as it does for a chunk it transcribed itself.
   */
  segments: DeviceTranscriptSegment[];
  /**
   * KV-2: which source was active when, relative to the chunk. Only for a
   * recording of two sources; without it the segments get no speaker.
   */
  activity?: AudioActivity[];
}

export interface PutDeviceTranscriptResponse {
  chunk: PublicAudioChunk;
  meeting: PublicMeeting;
}

// ── Enhance (KG-4) ───────────────────────────────────────────
//
// `POST …/meetings/{id}/enhance` turns the member's notes and the transcript
// into notes in a fixed outline and writes them into the meeting's page,
// under a heading "Enhanced notes", after the member's notes. The member's
// notes are never rewritten. The write goes through pages-worker as the
// member, attributed to meetings-worker, so the page's versions show it and
// keep the version before it. Running Enhance again replaces the blocks the
// last successful run wrote; if the member edited them since, the answer is
// 409 `enhanced_notes_edited` unless the request says `confirm: true`.

/** The heading Enhance writes above its notes. */
export const ENHANCED_NOTES_HEADING = "Enhanced notes";

/** The usage metric recorded per successful run: input + output tokens, per workspace. */
export const MEETING_LLM_TOKENS_METRIC = "meeting.llm_tokens";

/** Where an Enhance run is. A run that cannot finish is `failed` with an error code. */
export const ENHANCE_RUN_STATES = ["running", "succeeded", "failed"] as const;

export type EnhanceRunState = (typeof ENHANCE_RUN_STATES)[number];

/** Error codes the meetings routes answer with, beyond the baseline's. */
export const MEETING_ERROR_CODES = {
  /** 409: someone in the meeting stopped its recording (KW-2). No more of it is taken. */
  RECORDING_STOPPED: "recording_stopped",
  /** 409: a rule of the workspace does not let this meeting be recorded (KW-3). `details.rule` is a RecordingVerdict. */
  RECORDING_BLOCKED: "recording_blocked",
  /** 409: a rule asks for a confirmation before this meeting is recorded, and there is none. `details.rule` as above. */
  RECORDING_UNCONFIRMED: "recording_unconfirmed",
  /** 503 — no LLM key (`MEETINGS_LLM_API_KEY`) or an unknown provider in this environment. */
  LLM_NOT_CONFIGURED: "llm_not_configured",
  /** 422 — the meeting has no transcript and the page no notes: nothing to write from. */
  NOTHING_TO_ENHANCE: "nothing_to_enhance",
  /** 409 — the member edited the last run's Enhanced notes; send again with `confirm: true` to replace them. */
  ENHANCED_NOTES_EDITED: "enhanced_notes_edited",
  /** 409: the transcript was deleted, so the Enhanced notes on the page could not be written as well again. */
  TRANSCRIPT_DELETED: "transcript_deleted",
  /** 409 — another Enhance run of this meeting is still running. */
  ENHANCE_IN_PROGRESS: "enhance_in_progress",
  /** 502 — the model failed, refused, or wrote something that could not go in the page. The run says why. */
  ENHANCE_FAILED: "enhance_failed",
  /** 422 — the template named (or the meeting's, since deleted) is not a built-in or a template of this workspace. */
  UNKNOWN_TEMPLATE: "unknown_template",
  /** 422 — the workspace already has `MEETING_TEMPLATES_MAX_PER_WORKSPACE` templates. */
  TEMPLATE_LIMIT_REACHED: "template_limit_reached",
  /** 409: the meeting has `SNAPSHOTS_MAX_PER_MEETING` pictures (KY-1). */
  SNAPSHOT_LIMIT_REACHED: "snapshot_limit_reached",
  /** 409: the meeting's page shows this picture: send `?notes=1` to delete it there too (KY-2). */
  SNAPSHOT_IN_NOTES: "snapshot_in_notes",
  /** 502 — the model failed or refused a question across meetings (`details.reason` says why). */
  ASK_FAILED: "ask_failed",
} as const;

export type MeetingErrorCode = (typeof MEETING_ERROR_CODES)[keyof typeof MEETING_ERROR_CODES];

/** Why a run failed (`PublicEnhanceRun.error`; a refusal may carry `:<category>`). */
export const ENHANCE_RUN_ERRORS = [
  /** The model declined (a safety refusal, after the server-side fallback). */
  "refusal",
  /** The notes did not fit the output limit. */
  "output_too_long",
  "rate_limited",
  /** The provider rejected the key. */
  "auth_failed",
  "provider_error",
  /** The model answered with no text. */
  "empty_output",
  /** The Markdown could not be turned into blocks within the limits. */
  "output_invalid",
  /** pages-worker refused or failed the write. */
  "page_write_failed",
] as const;

export type EnhanceRunError = (typeof ENHANCE_RUN_ERRORS)[number];

export interface PublicEnhanceRun {
  /** `enh_<32 hex>` */
  id: string;
  /** `mtg_<32 hex>` */
  meetingId: string;
  state: EnhanceRunState;
  /** The model that wrote the notes, as the provider reports it, or the one asked for. */
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  /** The page version the write made (`ver_…`); restore the one before it to undo Enhance. */
  pageVersion: string | null;
  /** The top-level blocks the run wrote, heading first; empty unless it succeeded. */
  blockIds: string[];
  /** The template the run followed (`builtin:<slug>` or `tpl_…`); null for runs before KG-8. */
  templateId: string | null;
  /** Set when `failed`: one of `ENHANCE_RUN_ERRORS`, or `refusal:<category>`. */
  error: string | null;
  /** Public subject id of the member who ran it. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnhanceMeetingRequest {
  /** Replace the last run's Enhanced notes even though the member edited them. */
  confirm?: boolean;
  /**
   * KG-8: the template to follow (`builtin:<slug>` or `tpl_…`); it becomes
   * the meeting's default. Without it: the meeting's template, else General.
   * An unknown or deleted template answers 422 `unknown_template`.
   */
  templateId?: string;
  /** KG-27: the member's own day (YYYY-MM-DD): the action items naming them become their to-dos for it. */
  day?: string;
  /** KG-27: names the member goes by (at most 5), to find the action items that name them. */
  names?: string[];
}

export interface EnhanceMeetingResponse {
  run: PublicEnhanceRun;
  meeting: PublicMeeting;
}

/** How many runs `GET …/enhance-runs` returns. */
export const ENHANCE_RUNS_LIST_LIMIT = 20;

export interface ListEnhanceRunsResponse {
  /** Newest first, at most `ENHANCE_RUNS_LIST_LIMIT`. */
  runs: PublicEnhanceRun[];
}

// ── Templates (KG-8) ─────────────────────────────────────────
//
// A template is a name plus Markdown instructions: the sections Enhance
// writes after Summary, Decisions and Action items, and what goes in each.
// Keeper ships five built-ins (ids `builtin:<slug>`, in code, the same in
// every workspace); a workspace's owners and admins add their own
// (`tpl_<32 hex>`, `meeting.template.manage`). Everyone who may read meetings
// may list them. A template's instructions shape the sections; they never
// override Enhance's fixed rules (the notes and transcript are data).

/** The prefix of a built-in template's id. */
export const BUILTIN_TEMPLATE_ID_PREFIX = "builtin:";

/** The template Enhance uses when neither the request nor the meeting names one. */
export const DEFAULT_MEETING_TEMPLATE_ID = "builtin:general";

/** The longest template name. */
export const MEETING_TEMPLATE_NAME_MAX_LENGTH = 80;

/** The longest template instructions. */
export const MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH = 8000;

/** The most templates one workspace may have (built-ins not counted). */
export const MEETING_TEMPLATES_MAX_PER_WORKSPACE = 50;

export interface PublicMeetingTemplate {
  /** `builtin:<slug>` or `tpl_<32 hex>`. */
  id: string;
  name: string;
  /** Markdown: the sections Enhance writes after the fixed ones, and what goes in each. */
  instructions: string;
  /** True for Keeper's own templates, which cannot be edited or deleted. */
  builtIn: boolean;
  /** Public subject id of who added it; null for a built-in. */
  createdBy: string | null;
  /** Null for a built-in. */
  createdAt: string | null;
  updatedAt: string | null;
}

/** `GET …/meeting-templates`: the built-ins first, then the workspace's, oldest first. */
export interface ListMeetingTemplatesResponse {
  templates: PublicMeetingTemplate[];
}

export interface CreateMeetingTemplateRequest {
  /** 1–80 characters, not blank. */
  name: string;
  /** 1–8000 characters, not blank. */
  instructions: string;
}

/** At least one field. */
export interface UpdateMeetingTemplateRequest {
  name?: string;
  instructions?: string;
}

export interface MeetingTemplateResponse {
  template: PublicMeetingTemplate;
}

export interface DeleteMeetingTemplateResponse {
  /** `tpl_<32 hex>` */
  id: string;
  deleted: true;
}

// ── Meeting settings (KG-25) ─────────────────────────────────

/** Record automatically: never, or every calendar event at least one other person accepted. */
export const AUTO_RECORD_RULES = ["off", "accepted"] as const;
export type AutoRecordRule = (typeof AUTO_RECORD_RULES)[number];

/** A member's meeting settings in one workspace. */
export interface PublicMeetingPrefs {
  autoRecord: AutoRecordRule;
  /** `builtin:<slug>` or `tpl_<hex>`; null means General. */
  defaultTemplateId: string | null;
  /** Home writes the member's day (KG-28). */
  dayBrief: boolean;
  /** KV-3: the language of the meetings they record, one of MEETING_LANGUAGES; null detects it. */
  language: string | null;
  /** KV-5: notes are written as soon as a recording of theirs is transcribed. */
  autoEnhance: boolean;
  /** KV-6: days the transcripts of their recordings are kept, one of TRANSCRIPT_DAYS_CHOICES; null keeps them. */
  transcriptDays: number | null;
  /** KW-1: offer a notice to paste when a recording with others starts. */
  noticeOffer: boolean;
  /** KW-1: their own text of it, with `RECORDING_NOTICE_LINK` where the participants' link goes; null uses the app's. */
  noticeText: string | null;
  /** KW-5: card, bank and ID numbers, phone numbers and addresses are taken out of the transcripts of meetings they made or recorded, before they are stored. */
  hideNumbers: boolean;
}

/** KW-1: the longest text of a recording notice. */
export const RECORDING_NOTICE_MAX_LENGTH = 1000;

/** KW-1: what the link for the people in the meeting takes the place of, in a notice's own text; without it the link goes at the end. */
export const RECORDING_NOTICE_LINK = "{link}";

// ── The people in the meeting (KW-2) ─────────────────────────
//
// A member who records can give the others a link. Whoever has it sees,
// signed out, who records and since when, and nothing of the meeting, and can
// stop it for good:
//
//   POST …/meetings/{id}/participant-link     a new link, while it can be recorded
//   GET  /v1/public/recordings/{token}        who, since when
//   POST /v1/public/recordings/{token}/stop
//
// Unknown and finished recordings answer the same 404.

/** 22 base62 characters, from 128 random bits. */
export const PARTICIPANT_TOKEN_PATTERN = /^[0-9A-Za-z]{22}$/;

export interface ParticipantLinkResponse {
  /** Shown once: the server keeps its hash. */
  token: string;
}

/** `GET /v1/public/recordings/{token}` */
export type PublicRecordingResponse =
  | {
      state: "recording";
      /** The name of the member who records; null when they gave none. */
      recorder: string | null;
      since: string;
      /** When something of it last reached the server: long ago, and it may be over. */
      heardAt: string;
      /** KY-1: pictures of what is shown are kept too. Absent from older servers. */
      pictures?: boolean;
    }
  /** Someone in the meeting stopped it, less than a day ago. */
  | { state: "stopped" };

/** `POST /v1/public/recordings/{token}/stop` */
export interface StopPublicRecordingResponse {
  state: "stopped";
}

/** What meetings-worker answers api-edge, which puts the name in the place of the id. */
export type InternalRecordingResponse = { state: "recording"; recorderId: string; since: string; heardAt: string; pictures?: boolean } | { state: "stopped" };

// ── What may be recorded (KW-3) ──────────────────────────────
//
// An owner or admin says which meetings the workspace's people may record.
// The server checks when a recording starts and on what arrives; the strictest
// rule that matches applies. It knows who was invited, not who came, and it
// cannot stop another app.
//
//   GET    …/recording-rules                       owners and admins, as the rest
//   POST   …/recording-rules
//   PATCH  …/recording-rules/{id}
//   DELETE …/recording-rules/{id}
//   GET    …/meetings/{id}/recording-check         what applies to this meeting now
//   POST   …/meetings/{id}/recording-check         { ruleId, version }: the member confirms

/** From the mildest: say something, ask for a confirmation, do not record. */
export const RECORDING_RULE_ACTIONS = ["warn", "confirm", "block"] as const;
export type RecordingRuleAction = (typeof RECORDING_RULE_ACTIONS)[number];

/** When a rule applies. */
export type RecordingRuleWhen =
  /** Someone invited is neither a member of the workspace nor on a domain it has verified. */
  | { kind: "outside" }
  /** Someone invited has an address on one of these domains, or below one. */
  | { kind: "domain"; domains: string[] }
  /** The meeting's or its event's title has one of these words or phrases in it, as whole words. */
  | { kind: "title"; words: string[] }
  /** The meeting was not made from a calendar event. */
  | { kind: "no_event" };

export const RECORDING_RULES_MAX = 50;
/** Domains or words in one rule. */
export const RECORDING_RULE_TERMS_MAX = 50;
export const RECORDING_RULE_WORD_MAX_LENGTH = 80;
export const RECORDING_RULE_MESSAGE_MAX_LENGTH = 500;

export interface PublicRecordingRule {
  /** `rul_<32 hex>` */
  id: string;
  action: RecordingRuleAction;
  when: RecordingRuleWhen;
  /** What the member reads, in the admin's words; null uses the app's. */
  message: string | null;
  /** `usr_…`, who made or last changed it. */
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListRecordingRulesResponse {
  rules: PublicRecordingRule[];
}

export interface CreateRecordingRuleRequest {
  action: RecordingRuleAction;
  when: RecordingRuleWhen;
  message?: string | null;
}

/** The fields named change. */
export type UpdateRecordingRuleRequest = Partial<CreateRecordingRuleRequest>;

export interface RecordingRuleResponse {
  rule: PublicRecordingRule;
}

export interface DeleteRecordingRuleResponse {
  id: string;
  deleted: true;
}

/** The rule that applies to a meeting: the strictest that matches. One already confirmed is passed over. */
export interface RecordingVerdict {
  ruleId: string;
  action: RecordingRuleAction;
  message: string | null;
  /** Which wording of the rule this is: what is confirmed is what was read. */
  version: string;
}

export interface RecordingCheckResponse {
  /** Null: record away. */
  rule: RecordingVerdict | null;
}

export interface ConfirmRecordingRequest {
  ruleId: string;
  /** The verdict's. When the rule has changed since, nothing is confirmed and the answer is the rule as it is. */
  version: string;
}

/**
 * KV-6: how long transcripts can be kept, in days from the end of the
 * recording. A member chooses for the meetings they record and an owner or
 * admin for the workspace; the shorter applies, to transcripts that exist
 * already too. The notes and the page are never deleted by it.
 */
export const TRANSCRIPT_DAYS_CHOICES = [1, 7, 30, 90, 365] as const;

/**
 * The languages a meeting can be set to (KV-3): the ones Whisper transcribes
 * well enough to be worth choosing, as ISO 639-1 codes.
 */
export const MEETING_LANGUAGES = [
  "af", "ar", "az", "be", "bg", "bn", "bs", "ca", "cs", "cy", "da", "de", "el", "en", "es", "et", "eu", "fa", "fi", "fr",
  "gl", "gu", "he", "hi", "hr", "hu", "hy", "id", "is", "it", "ja", "ka", "kk", "kn", "ko", "lt", "lv", "mk", "ml", "mr",
  "ms", "ne", "nl", "no", "pa", "pl", "pt", "ro", "ru", "sk", "sl", "sq", "sr", "sv", "sw", "ta", "te", "th", "tl", "tr",
  "uk", "ur", "vi", "zh",
] as const;

export function isMeetingLanguage(value: unknown): value is string {
  return (MEETING_LANGUAGES as readonly unknown[]).includes(value);
}

// ── Vocabulary (KV-3) ────────────────────────────────────────
//
// Names and terms to spell as given: a member's own, for the meetings they
// record, and the workspace's, for everyone's. They reach the speech model
// and Enhance as data.
//
//   GET …/meeting-vocabulary             both lists
//   PUT …/meeting-vocabulary/own         replace the member's
//   PUT …/meeting-vocabulary/workspace   replace the workspace's (owner, admin)

export const VOCABULARY_OWN_MAX = 50;
export const VOCABULARY_WORKSPACE_MAX = 100;
export const VOCABULARY_TERM_MAX_LENGTH = 60;

export interface PutVocabularyRequest {
  /** Each cleaned of line breaks, blanks and repeats dropped; too many or too long answers 422. */
  terms: string[];
}

export interface VocabularyResponse {
  own: string[];
  workspace: string[];
  /** The caller may replace the workspace's. */
  canEditWorkspace: boolean;
}

/** What a member chose for one calendar event. */
export interface PublicEventPrefs {
  /** `<provider>:<eventId>` */
  eventKey: string;
  /** true record it, false do not, null follow the member's rule. */
  autoRecord: boolean | null;
  templateId: string | null;
}

/** KW-4: who may read the transcripts of a workspace's meetings. */
export const TRANSCRIPT_SHARING = ["page", "recorder"] as const;
export type TranscriptSharing = (typeof TRANSCRIPT_SHARING)[number];

/** `GET …/meeting-prefs[?events=<key>,<key>]` */
export interface GetMeetingPrefsResponse {
  prefs: PublicMeetingPrefs;
  /** KV-6: what the workspace chose, and whether the caller may change it. Absent from older servers. */
  workspace?: {
    transcriptDays: number | null;
    /** KW-1: the notice is offered at every recording, whatever `noticeOffer` says. Absent from older servers. */
    noticeRequired?: boolean;
    /** KW-1: the notice's text for everyone, before a member's own. Absent from older servers. */
    noticeText?: string | null;
    /** KW-3: it has rules on what may be recorded. Absent from older servers. */
    hasRecordingRules?: boolean;
    /** KW-4: Enhance, notes that write themselves and the AI-written day; off refuses them with 403 `turned_off_by_workspace`. Absent from older servers. */
    aiNotes?: boolean;
    /** KW-4: questions across meetings; the same. */
    aiChat?: boolean;
    /** KW-4: pictures of what a shared tab or window shows may be kept (KY-1). */
    snapshots?: boolean;
    /** KW-4: who reads a transcript: whoever can open the page, or only who made or recorded the meeting. */
    transcriptSharing?: TranscriptSharing;
    /** KW-5: numbers are taken out of every transcript, whatever `hideNumbers` says. Absent from older servers. */
    hideNumbers?: boolean;
    /** KH-7: Fast or Deep for every question in the chat; null leaves it to who asks. Absent from older servers. */
    chatDepth?: "fast" | "deep" | null;
    canEdit: boolean;
  };
  /** KV-9: the names Google Meet shows are taken, from the browser extension. Absent from older servers. */
  meetNames?: boolean;
  /** Only events that were asked for and have a choice. */
  events: PublicEventPrefs[];
}

/** `PATCH …/meeting-prefs` */
export interface UpdateMeetingPrefsRequest extends Partial<PublicMeetingPrefs> {
  /** KV-6: the workspace's; an owner or admin only (404 to others). */
  workspaceTranscriptDays?: number | null;
  /** KW-1: the workspace's, on the same terms. */
  workspaceNoticeRequired?: boolean;
  workspaceNoticeText?: string | null;
  /** KW-4: the same. */
  workspaceAiNotes?: boolean;
  workspaceAiChat?: boolean;
  workspaceSnapshots?: boolean;
  workspaceTranscriptSharing?: TranscriptSharing;
  /** KW-5: the same. */
  workspaceHideNumbers?: boolean;
  /** KH-7: the same. */
  workspaceChatDepth?: "fast" | "deep" | null;
}

/** `PUT …/meeting-prefs/events/{eventKey}` (the key URL-encoded); both null clears it. */
export interface PutEventPrefsRequest {
  autoRecord: boolean | null;
  templateId: string | null;
}

export interface PutEventPrefsResponse {
  event: PublicEventPrefs | null;
}

// ── To-dos (KG-27) ───────────────────────────────────────────

/** One of a member's to-dos. */
export interface PublicTodo {
  /** `todo_<32 hex>` */
  id: string;
  text: string;
  /** `enhance`: an action item from a meeting that named the member; `member`: added by them. */
  origin: "enhance" | "member";
  /** Where it came from: the meeting's page, its title, and the moment cited. */
  source: { meetingId: string | null; pageId: string; title: string; ms: number | null } | null;
  /** YYYY-MM-DD, the member's own calendar day. Null only with `all=1`: a task without a date. */
  dueDay: string | null;
  doneAt: string | null;
  createdAt: string;
  /** KE-5: the row it is, and the database it is in. Left out for one that is still on the plain list. */
  task?: { pageId: string; databaseId: string; databaseTitle: string; /** In the member's own Tasks. */ own: boolean };
}

/**
 * `GET …/todos?day=YYYY-MM-DD&tz=<minutes>`: open and due by the day, and those
 * done that day. With `all=1` also the open tasks due later or without a date:
 * then it is every open task that names the member, from every database (KE-5).
 */
export interface ListTodosResponse {
  todos: PublicTodo[];
}

/** `POST …/todos` */
export interface CreateTodoRequest {
  text: string;
  dueDay: string;
}

/** `PATCH …/todos/{id}` */
export interface UpdateTodoRequest {
  text?: string;
  dueDay?: string;
  done?: boolean;
}

export interface TodoResponse {
  todo: PublicTodo;
}

// ── Your day (KG-28) ─────────────────────────────────────────

/** `POST …/day`: the member's day, their offset, and today's calendar events (the app reads the calendar). */
export interface DayRequest {
  /** YYYY-MM-DD, the member's own day. */
  day: string;
  /** Minutes east of UTC where the member is. */
  tz: number;
  events: Array<{ key: string; title: string; startsAt: string; endsAt: string; others: number }>;
  /** A connected calendar could not be read, or not all of it: `events` may be missing some. */
  calendarUnread?: boolean;
}

/** A piece of a brief's sentence: text, or text that links to a page. */
export type DayBriefPart = { text: string } | { text: string; pageId: string };

export interface DayResponse {
  /** The member left "Write my day" on (KG-25's setting). */
  enabled: boolean;
  /** The brief, current as of what it was written from; null when switched off. */
  brief: { sentences: DayBriefPart[][]; source: "llm" | "template"; writtenAt: string } | null;
  /** What changed today, newest first. */
  changes: Array<{ text: string; at: string }>;
  /** The next meeting with other people, and what it decided the last time it met. */
  next: {
    key: string;
    title: string;
    startsAt: string;
    lastTime: { pageId: string; title: string; decisions: string[] } | null;
  } | null;
  /** Yesterday's recorded meetings: their summary when they have notes. */
  yesterday: Array<{ meetingId: string; pageId: string; title: string; summary: string | null; hasNotes: boolean }>;
}

// ── Ask your meetings (KG-17) ────────────────────────────────

export const MEETING_QUESTION_MAX_LENGTH = 500;

/** `POST …/meeting-questions`: a question across the meetings the member can open. */
export interface AskMeetingsRequest {
  question: string;
  /** YYYY-MM-DD, the member's own day, so "last week" means theirs. */
  day?: string;
}

/** A meeting an answer cites; `[n]` in the answer. */
export interface MeetingAnswerSource {
  n: number;
  meetingId: string;
  pageId: string;
  title: string;
  /** YYYY-MM-DD (UTC). */
  date: string;
}

export interface AskMeetingsResponse {
  /** Plain text with `[n]` after what comes from `sources[n - 1]`; null when the member has no meeting to answer from. */
  answer: string | null;
  sources: MeetingAnswerSource[];
}

// ── Sharing with the people who were there (keeper-followup KX-4) ──

/**
 * `POST …/meetings/{id}/share`, after each person was given the page through
 * `PUT …/pages/{id}/grants`: who they are, for the event and nothing else, and
 * whether guests of the page may read the transcript. Needs full access on the page.
 */
export interface ShareMeetingRequest {
  people?: Array<{ userId: string } | { email: string }>;
  /** Absent leaves it as it is. It holds for every guest of the page, also those of before. */
  transcript?: boolean;
}

export interface ShareMeetingResponse {
  meeting: PublicMeeting;
}

/** The most people one share names: as many as a meeting keeps of its invite. */
export const SHARE_MEETING_PEOPLE_MAX = 100;

// ── Recurring meetings (keeper-followup KX-5) ──

/** A page, or the top of a teamspace, that the member may put pages in. */
export interface PublicPlace {
  pageId: string | null;
  teamspaceId: string | null;
  title: string;
  /** Someone else can open what is there. */
  others: boolean;
}

/** `GET`, `PUT` and `DELETE …/meetings/{id}/series`. Null for a meeting that is not one of a series, and for anyone but its maker. */
export interface SeriesResponse {
  series: {
    /** What the calendar calls it. */
    title: string;
    /** Where this one is filed; null at the top of the workspace, or where nothing can be put. */
    here: PublicPlace | null;
    /** Where the next ones go; null when none is remembered, or it is gone or no longer theirs to edit. */
    place: PublicPlace | null;
    /** `shared`: this one stayed at the top, as others can read in the place now and the member was not told. */
    state: "none" | "here" | "elsewhere" | "gone" | "shared";
  } | null;
}

/** `PUT …/meetings/{id}/series`. */
export interface RememberSeriesRequest {
  /** What the member was shown: others can read there. Left out, or false, a place that others can read later is asked about again. */
  others?: boolean;
}
