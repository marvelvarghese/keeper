import type { MeetingEventBy } from "./events.js";
import type { FinalPassRepository } from "./final-pass.js";
import type { MeetingSharingRepository } from "./sharing.js";
import type { SpokenNamesRepository } from "./spoken-names.js";
import type { TranscriptRepository } from "./transcripts.js";
import type { Uuid } from "../ids/index.js";

export type MeetingsRepositoryError =
  | { kind: "not_found" }
  /**
   * A guarded write found nothing to write to. `entity` says which guard:
   * `page` — the meeting's page is not a live page of the organization;
   * `meeting` — the page already has a meeting;
   * `answer` — the chat is still answering (KH-1).
   */
  | { kind: "conflict"; entity: "page" | "meeting" | "answer" }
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
  /** KV-3: who first recorded it (a public subject id); null before that. */
  recordedBy: string | null;
  /** KV-4: when its transcript was deleted; null while it is kept. */
  transcriptDeletedAt: Date | null;
  /** KV-6: days its transcript is kept: the shorter of its recorder's and the workspace's; null keeps it. */
  transcriptDays: number | null;
  /** KV-8: its audio is kept until its speakers are told apart. */
  finalPassWaits: boolean;
  /** KW-2: someone in the meeting stopped its recording: it takes no more, whatever its state. */
  participantStopped: boolean;
  /** KW-4: its transcript is for its maker and its recorder alone. */
  transcriptPrivate: boolean;
  /** KX-4: guests of the page may read its transcript, unless `transcriptPrivate`. */
  transcriptForGuests: boolean;
  /** KT-5: the workspace takes guests now. */
  guestsAllowed: boolean;
  /**
   * The calendar event the meeting was made from (KG-15), parsed from
   * `kg_meetings.calendar_event`; null for other meetings. Its shape is the
   * contract's `MeetingCalendarEvent`, validated by meetings-worker on write.
   */
  calendarEvent: unknown;
  /** `provider:eventId`, or null. */
  calendarEventKey: string | null;
  /** KG-24: when the latest Enhance run that succeeded finished; null when none has. */
  notesAt: Date | null;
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
  /** KG-15: the event this meeting is for, as validated JSON-able data, with its key. */
  calendarEvent?: { key: string; event: unknown };
  /** KX-1: for `meeting.created`, appended with the row. */
  by: MeetingEventBy;
}

export interface MeetingTimeCursor {
  /** ISO-8601 instant of `created_at`. */
  at: string;
  id: string;
}

/** KG-25: a member's meeting settings in one workspace. */
export interface MemberPrefs {
  /** `off`, or `accepted`: record every calendar event at least one other person accepted. */
  autoRecord: "off" | "accepted";
  /** `builtin:<slug>` or `tpl_<hex>`; null means General. */
  defaultTemplateId: string | null;
  /** Home writes the member's day (KG-28). */
  dayBrief: boolean;
  /** KV-3: the language of the meetings they record; null detects it. */
  language: string | null;
  /** KV-5: write the notes as soon as a recording of theirs is transcribed. */
  autoEnhance: boolean;
  /** KV-6: days the transcripts of their recordings are kept; null keeps them. */
  transcriptDays: number | null;
  /** KW-1: offer the notice to paste when a recording with others starts. */
  noticeOffer: boolean;
  /** KW-1: the member's own text of it; null uses the app's. */
  noticeText: string | null;
  /** KW-5: take card, bank and ID numbers out of the transcripts of meetings they made or recorded. */
  hideNumbers: boolean;
  updatedAt: Date | null;
}

/** KG-25: what a member chose for one calendar event. */
export interface EventPrefs {
  eventKey: string;
  /** true record it, false do not, null follow the member's rule. */
  autoRecord: boolean | null;
  templateId: string | null;
}

/** KG-27: one of a member's to-dos. */
export interface Todo {
  id: string;
  orgId: string;
  userId: string;
  text: string;
  origin: "enhance" | "member";
  meetingId: string | null;
  /** The meeting's page (a UUID), where the to-do came from. */
  sourcePageId: string | null;
  sourceTitle: string | null;
  /** The moment in the meeting's transcript, when Enhance cited one. */
  sourceMs: number | null;
  /** YYYY-MM-DD, the member's own calendar day. */
  dueDay: string;
  doneAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewTodo {
  id: Uuid;
  text: string;
  dueDay: string;
  origin: "enhance" | "member";
  meetingId?: Uuid | null;
  sourcePageId?: string | null;
  sourceTitle?: string | null;
  sourceMs?: number | null;
}

/** KG-28: the brief last written for a member's day. */
export interface DayBrief {
  day: string;
  inputsHash: string;
  /** The JSON the brief was written from. */
  inputs: string;
  /** The brief as JSON. */
  brief: string;
  source: "llm" | "template";
  writtenAt: Date;
}

/** KG-28: one change to a member's day they can read. */
export interface DayChange {
  id: string;
  text: string;
  createdAt: Date;
}

/** Usage a worker records in metering's table (KG-28: the brief's tokens). */
export interface UsageRecordInput {
  id: string;
  resourceId: string;
  metric: string;
  quantity: number;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
  at: Date;
}

export interface ListMeetingsParams {
  limit: number;
  cursor: MeetingTimeCursor | null;
  /**
   * KG-24: only meetings that happened in [from, to): by when recording
   * started, or when the meeting was made if it never recorded.
   */
  from?: Date;
  to?: Date;
  /** KG-32: only meetings this subject made or recorded. */
  mineOf?: string;
}

/** KG-31: what deciding who sees a meeting, and where a page of the list ends, needs. */
export interface MeetingRef extends Pick<Meeting, "id" | "pageId" | "createdAt"> {
  /** KG-32: the page the meeting's page is under, for whoever may open that one; null at the top. */
  parentPageId: string | null;
}

/** KG-33: where a page is, and what its row in the sidebar shows. */
export interface PagePlace {
  parentId: string | null;
  teamspaceId: string | null;
  icon: string | null;
  hasChildren: boolean;
}

export interface MeetingsPage {
  items: Meeting[];
  nextCursor: MeetingTimeCursor | null;
}

// ── Audio chunks and the transcript (KG-3) ──────────────────

/** A `kg_audio_chunks` row. */
export interface AudioChunk {
  meetingId: string;
  orgId: string;
  seq: number;
  r2Key: string;
  bytes: number;
  durationMs: number;
  receivedAt: Date;
  /**
   * Set when the chunk's segments were stored and its audio deleted. While
   * "Keep recordings" does not exist (design §2), this is also the marker
   * that the chunk is transcribed.
   */
  deletedAt: Date | null;
  /** KV-8: `waiting` while the audio is kept for the final pass, `over` once it is to be deleted. */
  finalPass: FinalPass | null;
}

export type FinalPass = "waiting" | "over";

/** A pending chunk with what transcribing it needs from its meeting. */
export interface PendingAudioChunk extends AudioChunk {
  meetingState: MeetingStateValue;
}

export interface PutAudioChunkInput {
  orgId: Uuid;
  meetingId: Uuid;
  seq: number;
  r2Key: string;
  /** KV-8: keep the audio past its transcription, for the final pass. */
  finalPass?: boolean;
  bytes: number;
  durationMs: number;
  receivedAt: Date;
}

export type PutAudioChunkOutcome =
  /** Written (or replaced); the meeting is `recording`. */
  | { kind: "stored"; chunk: AudioChunk; meeting: Meeting }
  /** The chunk is already transcribed; nothing was written. */
  | { kind: "transcribed"; chunk: AudioChunk; meeting: Meeting }
  /** The meeting is not `idle` or `recording`. */
  | { kind: "closed"; meeting: Meeting }
  | { kind: "not_found" };

/**
 * KG-12: a chunk transcribed on the device. Its audio never reaches the
 * server: the chunk's row is written with no object (`r2_key` empty, 0
 * bytes) and already transcribed, so its duration counts in later chunks'
 * offsets and the meeting can become `ready`.
 */
export interface StoreDeviceTranscriptInput {
  orgId: Uuid;
  meetingId: Uuid;
  chunkSeq: number;
  durationMs: number;
  /** On the meeting's clock already (shifted by the chunk's offset), `source: "device"`. */
  segments: TranscriptSegmentRow[];
  /** When it arrived; also the transcribed marker. */
  at: Date;
  /** As in StoreChunkTranscriptInput: live text in this range gives way to the device's. */
  replaceLiveRange?: { fromMs: number; toMs: number };
}

export type StoreDeviceTranscriptOutcome =
  /**
   * Written. `replacedKey` is the object of an audio upload of the same chunk
   * that was still waiting (the device's text won): the caller deletes it.
   */
  | { kind: "stored"; chunk: AudioChunk; meeting: Meeting; replacedKey: string | null }
  /** The chunk was already transcribed (from its audio, or by an earlier send); nothing written. */
  | { kind: "transcribed"; chunk: AudioChunk; meeting: Meeting }
  /** The meeting no longer takes chunks, and has no such chunk waiting. */
  | { kind: "closed"; meeting: Meeting }
  | { kind: "not_found" };

export interface TranscriptSegmentRow {
  seq: number;
  startMs: number;
  endMs: number;
  speaker: string | null;
  text: string;
  source: string;
}

export interface ChunkUsage {
  /** `metering_usage_records.id`. */
  id: string;
  metric: string;
  quantity: number;
  /** Unique per organization: a second record with it is a no-op. */
  idempotencyKey: string;
  resourceId: string;
  metadata: Record<string, string | number>;
}

export interface StoreChunkTranscriptInput {
  orgId: Uuid;
  meetingId: Uuid;
  chunkSeq: number;
  segments: TranscriptSegmentRow[];
  /** When the chunk's audio is deleted; also the transcribed marker. */
  deletedAt: Date;
  /** Recorded in the same batch, keyed so it is recorded once. */
  usage: ChunkUsage | null;
  /**
   * KG-7: when the chunk is transcribed whole beside live segments, the live
   * segments whose midpoint falls in this range are deleted in the same batch,
   * so that stretch is not listed twice. Absent: live segments are kept.
   */
  replaceLiveRange?: { fromMs: number; toMs: number };
}

export interface TranscriptPageParams {
  limit: number;
  /** Segments after this seq; null for the first page. */
  afterSeq: number | null;
}

export interface TranscriptPage {
  items: TranscriptSegmentRow[];
  /** The last seq of this page when there is another; null otherwise. */
  nextAfterSeq: number | null;
}

// ── Enhance runs (KG-4) ─────────────────────────────────────

/** A `kg_enhance_runs` row. */
export interface EnhanceRun {
  id: string;
  meetingId: string;
  orgId: string;
  templateId: string | null;
  /** `running | succeeded | failed` — not CHECKed in SQL. */
  state: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  /** The page version the write made (`ver_…`), when pages-worker returned one. */
  pageVersion: string | null;
  error: string | null;
  /** The top-level blocks the run wrote; empty unless it succeeded. */
  blockIds: string[];
  /** SHA-256 of each block as stored, parallel to `blockIds`. */
  blockHashes: string[];
  /** Public subject id (`usr_…`), not a UUID. */
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StartEnhanceRunInput {
  id: Uuid;
  orgId: Uuid;
  meetingId: Uuid;
  templateId: string | null;
  model: string;
  actor: string;
  now: Date;
  /**
   * A run still `running` that started before this is taken as abandoned (its
   * worker died): it is failed (`abandoned`) and does not block a new one.
   */
  staleBefore: Date;
  /** KV-5: only as the meeting's first run ever; with any run before it, `in_progress` is answered and nothing is written. */
  firstOnly?: boolean;
}

export type StartEnhanceRunOutcome =
  | { kind: "started"; run: EnhanceRun }
  /** Another run of the meeting is running; nothing was written. */
  | { kind: "in_progress" };

export interface SucceedEnhanceRunInput {
  orgId: Uuid;
  meetingId: Uuid;
  runId: Uuid;
  model: string;
  inputTokens: number;
  outputTokens: number;
  pageVersion: string | null;
  blockIds: string[];
  blockHashes: string[];
  now: Date;
  /** Recorded in the same batch, only if the run moved to `succeeded`. */
  usage: ChunkUsage;
  /** KX-1: for `meeting.notes_ready`, appended in the same batch under the same condition. */
  by: MeetingEventBy;
  /** KG-34: notes nobody waited for. The member who recorded gets an inbox item with this id, in the same batch. */
  inboxItemId?: Uuid;
}

export interface FailEnhanceRunInput {
  orgId: Uuid;
  runId: Uuid;
  error: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  now: Date;
}

// ── Templates (KG-8) ────────────────────────────────────────

/** A `kg_templates` row: a workspace's own meeting template. */
export interface MeetingTemplate {
  id: string;
  orgId: string;
  name: string;
  instructions: string;
  /** Public subject id (`usr_…`), not a UUID. */
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface CreateMeetingTemplateInput {
  id: Uuid;
  orgId: Uuid;
  name: string;
  instructions: string;
  actor: string;
  now: Date;
  /** Refuse (`limit`) when the workspace already has this many live templates. */
  maxPerOrg: number;
}

export type CreateMeetingTemplateOutcome =
  | { kind: "created"; template: MeetingTemplate }
  /** The workspace has `maxPerOrg` live templates; nothing was written. */
  | { kind: "limit" };

export interface UpdateMeetingTemplateInput {
  orgId: Uuid;
  templateId: Uuid;
  name?: string;
  instructions?: string;
  now: Date;
}

export interface MeetingsRepository extends TranscriptRepository, FinalPassRepository, SpokenNamesRepository, MeetingSharingRepository {
  /**
   * Insert a meeting in state `idle` for a live page of the organization.
   * `conflict/page` when the page is not live in the organization,
   * `conflict/meeting` when the page already has a meeting.
   */
  createMeeting(input: CreateMeetingInput): Promise<MeetingsResult<Meeting>>;
  /** A meeting of the organization whose page still exists (trashed or not). */
  getMeetingById(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Meeting>>;
  getMeetingByPageId(orgId: Uuid, pageId: Uuid): Promise<MeetingsResult<Meeting>>;
  /** KG-15: the actor's live meeting made from the calendar event `key` (`provider:eventId`). */
  getMeetingByCalendarEvent(orgId: Uuid, actor: string, key: string): Promise<MeetingsResult<Meeting>>;
  /** Newest first; meetings whose page is trashed or gone are left out. */
  listMeetings(orgId: Uuid, params: ListMeetingsParams): Promise<MeetingsResult<MeetingsPage>>;
  /** KG-31: the same list as ids only, to read thousands of; `more` when it goes on. */
  listMeetingRefs(orgId: Uuid, params: ListMeetingsParams): Promise<MeetingsResult<{ items: MeetingRef[]; more: boolean }>>;
  /** These meetings in the list's order, without those whose page is trashed or gone. */
  listMeetingsByIds(orgId: Uuid, ids: readonly string[]): Promise<MeetingsResult<Meeting[]>>;
  /** KG-32: the titles of these pages by id, without those in the trash. Ask only for pages the caller may open. */
  getPageTitles(orgId: Uuid, pageIds: readonly string[]): Promise<MeetingsResult<Map<string, string>>>;
  /** KG-33: where these pages are, by id. Ask only for pages the caller may open. */
  getPagePlaces(orgId: Uuid, pageIds: readonly string[]): Promise<MeetingsResult<Map<string, PagePlace>>>;

  // ── Settings (KG-25) ──
  /** The member's settings; the defaults when they have changed none. */
  getMemberPrefs(orgId: Uuid, userId: string): Promise<MeetingsResult<MemberPrefs>>;
  /** Change some of the member's settings; `undefined` leaves one alone. */
  putMemberPrefs(
    orgId: Uuid,
    userId: string,
    patch: Partial<Pick<MemberPrefs, "autoRecord" | "defaultTemplateId" | "dayBrief" | "language" | "autoEnhance" | "transcriptDays" | "noticeOffer" | "noticeText" | "hideNumbers">>,
    at: Date,
  ): Promise<MeetingsResult<MemberPrefs>>;
  /** The member's choices for these events (at most 100 keys); events with none are left out. */
  listEventPrefs(orgId: Uuid, userId: string, eventKeys: readonly string[]): Promise<MeetingsResult<EventPrefs[]>>;
  /** Set the member's choice for one event; both null removes it. */
  putEventPrefs(orgId: Uuid, userId: string, prefs: EventPrefs, at: Date): Promise<MeetingsResult<EventPrefs | null>>;

  // ── The day (KG-28) ──
  getDayBrief(orgId: Uuid, userId: string, day: string): Promise<MeetingsResult<DayBrief | null>>;
  /** Store the day's brief and the changes it was written for, in one batch. */
  putDayBrief(
    orgId: Uuid,
    userId: string,
    brief: Omit<DayBrief, "writtenAt">,
    changes: readonly string[],
    at: Date,
  ): Promise<MeetingsResult<DayBrief>>;
  /** How many times the day's brief has been written (each write records its changes at one time). */
  countDayBriefWrites(orgId: Uuid, userId: string, day: string): Promise<MeetingsResult<number>>;
  /** The day's changes, newest first (at most 50). */
  listDayChanges(orgId: Uuid, userId: string, day: string): Promise<MeetingsResult<DayChange[]>>;
  /** Record usage in metering's table, once per idempotency key. */
  recordUsage(orgId: Uuid, usage: UsageRecordInput): Promise<MeetingsResult<void>>;

  // ── To-dos (KG-27) ──
  // KE-5: one that was moved to the member's Tasks database is there, and no longer among these.
  /** The member's to-dos open and due by `day`, and those they finished on it, oldest due first. */
  listTodos(orgId: Uuid, userId: string, day: string, doneSince: Date): Promise<MeetingsResult<Todo[]>>;
  /** KE-9: the member's to-dos that came from these pages, done or not. */
  listTodosFrom(orgId: Uuid, userId: string, pageIds: readonly string[]): Promise<MeetingsResult<Todo[]>>;
  /**
   * Add to-dos for the member. One from a meeting whose text the member
   * already has from that meeting is left out; the answer is what was added.
   */
  addTodos(orgId: Uuid, userId: string, todos: readonly NewTodo[], at: Date): Promise<MeetingsResult<Todo[]>>;
  /** Change one of the member's to-dos; `not_found` when it is not theirs. */
  updateTodo(
    orgId: Uuid,
    userId: string,
    id: Uuid,
    patch: { text?: string; dueDay?: string; done?: boolean },
    at: Date,
  ): Promise<MeetingsResult<Todo>>;
  /** KE-5: whether any is still on the plain list, whatever its day, and whether one left it since `recent`. */
  todosMoveState(orgId: Uuid, userId: string, recent: Date): Promise<MeetingsResult<{ unmoved: boolean; justMoved: boolean }>>;
  /** KE-5: the oldest that are still on the plain list and that nobody is copying (since `stopped`), for the caller to copy. */
  claimTodosToMove(orgId: Uuid, userId: string, limit: number, at: Date, stopped: Date): Promise<MeetingsResult<Todo[]>>;
  /**
   * KE-5: of these claimed ones, `there` are in Tasks. One changed since it was
   * read (`updatedAt`) stays, free to be claimed again as it is now. When the
   * copying was `answered`, one that is not there stays claimed, so that the
   * others go first; without an answer all are free again. `deleted` were removed
   * from the plain list meanwhile: their copies are not wanted.
   */
  finishTodosMove(orgId: Uuid, userId: string, claimed: ReadonlyArray<Pick<Todo, "id" | "updatedAt">>, there: ReadonlySet<string>, answered: boolean, at: Date): Promise<MeetingsResult<{ moved: number; deleted: string[] }>>;
  /** Remove one of the member's to-dos; false when there was none. */
  deleteTodo(orgId: Uuid, userId: string, id: Uuid): Promise<MeetingsResult<boolean>>;

  // ── Audio (KG-3) ──
  getAudioChunk(orgId: Uuid, meetingId: Uuid, seq: number): Promise<MeetingsResult<AudioChunk | null>>;
  /**
   * Insert or replace a chunk while the meeting is `idle` or `recording`, and
   * move an `idle` meeting to `recording` (setting `started_at`), atomically.
   * A chunk already transcribed is left as it is.
   */
  putAudioChunk(input: PutAudioChunkInput): Promise<MeetingsResult<PutAudioChunkOutcome>>;
  /** The meeting's chunks still holding audio, by seq. */
  listPendingChunks(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<AudioChunk[]>>;
  /**
   * Where a chunk starts in the recording: the sum of the durations of the
   * meeting's chunks before it, and how many there are (so a caller can tell
   * whether one is still missing).
   */
  chunkOffset(orgId: Uuid, meetingId: Uuid, seq: number): Promise<MeetingsResult<{ offsetMs: number; before: number }>>;
  /**
   * In one D1 batch: the segments, the chunk's `deleted_at`, and the usage
   * record — only if the chunk is still pending. `false` when it was already
   * transcribed (nothing written).
   */
  storeChunkTranscript(input: StoreChunkTranscriptInput): Promise<MeetingsResult<boolean>>;
  /**
   * KG-12, in one D1 batch: the chunk's row (no audio, unless an upload of it
   * is already waiting), its device segments, idle → recording, and the
   * chunk marked transcribed. No usage is recorded: the device did the work.
   */
  storeDeviceTranscript(input: StoreDeviceTranscriptInput): Promise<MeetingsResult<StoreDeviceTranscriptOutcome>>;
  /** Mark a chunk deleted with no segments (its audio is gone, or its meeting failed). */
  markChunkDeleted(orgId: Uuid, meetingId: Uuid, seq: number, at: Date): Promise<MeetingsResult<boolean>>;
  /**
   * `idle | recording` → `transcribing`, setting `ended_at`. `closed` when the
   * meeting is in another state (it is returned as it is). With it,
   * `meeting.recording_stopped` when it was being recorded (KX-1).
   */
  stopMeeting(
    orgId: Uuid,
    meetingId: Uuid,
    at: Date,
    by: MeetingEventBy,
  ): Promise<MeetingsResult<{ kind: "stopped" | "closed"; meeting: Meeting }>>;
  /** `transcribing` → `ready` when no chunk is pending. True when it moved. */
  finishIfTranscribed(orgId: Uuid, meetingId: Uuid, at: Date): Promise<MeetingsResult<boolean>>;
  listTranscript(orgId: Uuid, meetingId: Uuid, params: TranscriptPageParams): Promise<MeetingsResult<TranscriptPage>>;

  // ── The sweeper (all organizations; no actor) ──
  /**
   * Pending chunks received before `receivedBefore`, of meetings that are
   * `recording` or `transcribing`, oldest meeting first and in seq order.
   */
  listStalePendingChunks(receivedBefore: Date, limit: number): Promise<MeetingsResult<PendingAudioChunk[]>>;
  /** Meetings in `transcribing` with no pending chunk: `ready`. Returns how many moved. */
  finishTranscribedMeetings(at: Date, limit: number): Promise<MeetingsResult<number>>;
  /** Meetings in `transcribing` that ended before `endedBefore`: `failed`. Returns how many moved. */
  failStuckMeetings(endedBefore: Date, at: Date, limit: number): Promise<MeetingsResult<number>>;
  /** Pending chunks of `failed` meetings: their audio is deleted, not transcribed. */
  listPendingChunksOfFailedMeetings(limit: number): Promise<MeetingsResult<AudioChunk[]>>;

  // ── Enhance runs (KG-4) ──
  /**
   * In one D1 batch: fail the meeting's abandoned runs (running since before
   * `staleBefore`), then insert a `running` run unless another is running.
   */
  startEnhanceRun(input: StartEnhanceRunInput): Promise<MeetingsResult<StartEnhanceRunOutcome>>;
  /**
   * KV-5: recordings transcribed since `since` whose notes are to write
   * themselves: recorded by a member who has not turned that off, with
   * `minSpeechMs` of speech, and never enhanced. All organizations, or one meeting.
   */
  listMeetingsDueNotes(
    since: Date,
    minSpeechMs: number,
    limit: number,
    only?: { orgId: Uuid; meetingId: Uuid },
  ): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid; recordedBy: string }>>>;
  /**
   * In one D1 batch: `running` → `succeeded` with the tokens and the blocks,
   * and the usage record, keyed so it is recorded once. `false` when the run
   * was not running (nothing written).
   */
  /** `posts`: it queued notes to be posted to Slack (KX-6). */
  succeedEnhanceRun(input: SucceedEnhanceRunInput): Promise<MeetingsResult<{ finished: boolean; posts: boolean }>>;
  /** `running` → `failed` with an error code. `false` when it was not running. */
  failEnhanceRun(input: FailEnhanceRunInput): Promise<MeetingsResult<boolean>>;
  getEnhanceRun(orgId: Uuid, runId: Uuid): Promise<MeetingsResult<EnhanceRun>>;
  /** The meeting's newest `succeeded` run, or null. */
  getLatestSucceededEnhanceRun(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<EnhanceRun | null>>;
  /** The meeting's runs, newest first. */
  listEnhanceRuns(orgId: Uuid, meetingId: Uuid, limit: number): Promise<MeetingsResult<EnhanceRun[]>>;

  // ── Templates (KG-8) ──
  /**
   * The meeting's default template (`builtin:<slug>` or `tpl_<32 hex>`, the
   * public id; null for General). `not_found` when the meeting is not the
   * organization's.
   */
  setMeetingTemplate(orgId: Uuid, meetingId: Uuid, templateId: string | null, now: Date): Promise<MeetingsResult<Meeting>>;
  /** The workspace's live templates, oldest first. */
  listTemplates(orgId: Uuid): Promise<MeetingsResult<MeetingTemplate[]>>;
  /** A live template of the organization; `not_found` for a deleted one. */
  getTemplate(orgId: Uuid, templateId: Uuid): Promise<MeetingsResult<MeetingTemplate>>;
  /** Insert unless the workspace already has `maxPerOrg` live templates (checked in the insert). */
  createTemplate(input: CreateMeetingTemplateInput): Promise<MeetingsResult<CreateMeetingTemplateOutcome>>;
  /** Change a live template's name and/or instructions; `not_found` when it is deleted or not the organization's. */
  updateTemplate(input: UpdateMeetingTemplateInput): Promise<MeetingsResult<MeetingTemplate>>;
  /** Soft-delete a live template. `false` when there was none to delete. */
  deleteTemplate(orgId: Uuid, templateId: Uuid, now: Date): Promise<MeetingsResult<boolean>>;
}
