import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import { isUniqueViolation } from "../d1/errors.js";
import type { Uuid } from "../ids/index.js";
import { meetingEventStatement, recordingStopped } from "./events.js";
import { queueNotePosts } from "../databases/note-posts.js";
import { createMeetingSharingRepository } from "./sharing.js";
import { settingOn } from "../pages/workspace-settings.js";
import type {
  CreateMeetingTemplateInput,
  EventPrefs,
  MemberPrefs,
  DayBrief,
  DayChange,
  Todo,
  CreateMeetingTemplateOutcome,
  MeetingTemplate,
  UpdateMeetingTemplateInput,
  EnhanceRun,
  FinalPass,
  FailEnhanceRunInput,
  StartEnhanceRunInput,
  StartEnhanceRunOutcome,
  SucceedEnhanceRunInput,
  AudioChunk,
  PendingAudioChunk,
  PutAudioChunkInput,
  PutAudioChunkOutcome,
  StoreChunkTranscriptInput,
  StoreDeviceTranscriptInput,
  StoreDeviceTranscriptOutcome,
  TranscriptPage,
  TranscriptPageParams,
  TranscriptSegmentRow,
  CreateMeetingInput,
  ListMeetingsParams,
  Meeting,
  MeetingRef,
  MeetingsPage,
  PagePlace,
  MeetingsRepository,
  MeetingsResult,
  MeetingTimeCursor,
} from "./types.js";
import { createFinalPassRepository } from "./final-pass.js";
import { PARTICIPANT_STOPPED } from "./participant-links.js";
import { createSpokenNamesRepository } from "./spoken-names.js";
import { createTranscriptRepository, TRANSCRIPT_DAYS, TRANSCRIPT_PRIVATE } from "./transcripts.js";

type Row = Record<string, unknown>;

// A meeting is read with its page: the title lives on the page, and a meeting
// whose page was purged is not a meeting any more. The page is another
// context's table in the same database; it is read here, never written.
const MEETING_SELECT = `SELECT m.*, p.title AS page_title, p.trashed_at AS page_trashed_at,
  (SELECT MAX(r.updated_at) FROM kg_enhance_runs r
    WHERE r.org_id = m.org_id AND r.meeting_id = m.id AND r.state = 'succeeded') AS notes_at,
  ${TRANSCRIPT_DAYS} AS transcript_days,
  EXISTS (SELECT 1 FROM kg_audio_chunks c WHERE c.org_id = m.org_id AND c.meeting_id = m.id AND c.final_pass = 'waiting') AS final_pass_waits,
  ${PARTICIPANT_STOPPED} AS participant_stopped,
  ${TRANSCRIPT_PRIVATE} AS transcript_private,
  ${settingOn("guests_allowed", "m.org_id")} AS guests_allowed
  FROM kg_meetings m
  JOIN kp_pages p ON p.org_id = m.org_id AND p.id = m.page_id`;

/** The list's conditions after `$1` (the organization) and `$2` (one row over the limit). */
function listWhere(orgId: Uuid, params: ListMeetingsParams): { extra: string; values: unknown[] } {
  const values: unknown[] = [orgId, params.limit + 1];
  let extra = "";
  if (params.cursor) {
    extra = ` AND (m.created_at, m.id) < ($3, $4)`;
    values.push(params.cursor.at, params.cursor.id);
  }
  if (params.from) {
    values.push(params.from.toISOString());
    extra += ` AND COALESCE(m.started_at, m.created_at) >= $${values.length}`;
  }
  if (params.to) {
    values.push(params.to.toISOString());
    extra += ` AND COALESCE(m.started_at, m.created_at) < $${values.length}`;
  }
  if (params.mineOf !== undefined) {
    values.push(params.mineOf);
    extra += ` AND (m.created_by = $${values.length} OR m.recorded_by = $${values.length})`;
  }
  return { extra, values };
}

function date(value: unknown): Date | null {
  return value ? new Date(String(value)) : null;
}

function days(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function text(value: unknown): string | null {
  return value != null ? String(value) : null;
}

function mapMeeting(row: Row): Meeting {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    pageId: String(row.page_id),
    title: String(row.page_title ?? ""),
    pageTrashedAt: date(row.page_trashed_at),
    state: String(row.state),
    templateId: text(row.template_id),
    startedAt: date(row.started_at),
    endedAt: date(row.ended_at),
    language: text(row.language),
    createdBy: String(row.created_by),
    recordedBy: text(row.recorded_by),
    transcriptDeletedAt: date(row.transcript_deleted_at),
    transcriptDays: days(row.transcript_days),
    finalPassWaits: Number(row.final_pass_waits ?? 0) === 1,
    participantStopped: Number(row.participant_stopped ?? 0) === 1,
    transcriptPrivate: Number(row.transcript_private ?? 0) === 1,
    transcriptForGuests: Number(row.transcript_for_guests ?? 0) === 1,
    guestsAllowed: Number(row.guests_allowed ?? 0) === 1,
    calendarEvent: parseCalendarEvent(row.calendar_event),
    calendarEventKey: text(row.calendar_event_key),
    notesAt: date(row.notes_at),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapMemberPrefs(row: Row | undefined): MemberPrefs {
  if (!row) return { autoRecord: "off", defaultTemplateId: null, dayBrief: true, language: null, autoEnhance: true, transcriptDays: null, noticeOffer: true, noticeText: null, hideNumbers: false, updatedAt: null };
  return {
    autoRecord: row.auto_record === "accepted" ? "accepted" : "off",
    defaultTemplateId: text(row.default_template_id),
    dayBrief: Number(row.day_brief ?? 1) === 1,
    language: text(row.language),
    autoEnhance: Number(row.auto_enhance ?? 1) === 1,
    transcriptDays: days(row.transcript_days),
    noticeOffer: Number(row.notice_offer ?? 1) === 1,
    noticeText: text(row.notice_text),
    hideNumbers: Number(row.hide_numbers ?? 0) === 1,
    updatedAt: date(row.updated_at),
  };
}

function mapEventPrefs(row: Row): EventPrefs {
  return {
    eventKey: String(row.event_key),
    autoRecord: row.auto_record === null || row.auto_record === undefined ? null : Number(row.auto_record) === 1,
    templateId: text(row.template_id),
  };
}

function mapDayBrief(row: Row): DayBrief {
  return {
    day: String(row.day),
    inputsHash: String(row.inputs_hash),
    inputs: String(row.inputs),
    brief: String(row.brief),
    source: row.source === "llm" ? "llm" : "template",
    writtenAt: new Date(String(row.written_at)),
  };
}

/** The text a to-do is matched on: lower case, spaces collapsed. */
export function todoTextKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function mapTodo(row: Row): Todo {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    text: String(row.text),
    origin: row.origin === "enhance" ? "enhance" : "member",
    meetingId: text(row.meeting_id),
    sourcePageId: text(row.source_page_id),
    sourceTitle: text(row.source_title),
    sourceMs: row.source_ms === null || row.source_ms === undefined ? null : Number(row.source_ms),
    dueDay: String(row.due_day),
    doneAt: date(row.done_at),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function parseCalendarEvent(value: unknown): unknown {
  if (value == null) return null;
  try {
    return JSON.parse(String(value)) as unknown;
  } catch {
    return null;
  }
}

function mapChunk(row: Row): AudioChunk {
  return {
    meetingId: String(row.meeting_id),
    orgId: String(row.org_id),
    seq: Number(row.seq),
    r2Key: String(row.r2_key),
    bytes: Number(row.bytes),
    durationMs: Number(row.duration_ms),
    receivedAt: new Date(String(row.received_at)),
    deletedAt: date(row.deleted_at),
    finalPass: (row.final_pass as FinalPass | null) ?? null,
  };
}

function mapSegment(row: Row): TranscriptSegmentRow {
  return {
    seq: Number(row.seq),
    startMs: Number(row.start_ms),
    endMs: Number(row.end_ms),
    speaker: text(row.speaker),
    text: String(row.text ?? ""),
    source: String(row.source),
  };
}

/** A JSON array of strings from a TEXT column; anything else is empty. */
function stringArray(value: unknown): string[] {
  if (typeof value !== "string" || value.length === 0) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function mapEnhanceRun(row: Row): EnhanceRun {
  return {
    id: String(row.id),
    meetingId: String(row.meeting_id),
    orgId: String(row.org_id),
    templateId: text(row.template_id),
    state: String(row.state),
    model: text(row.model),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    pageVersion: text(row.page_version),
    error: text(row.error),
    blockIds: stringArray(row.block_ids),
    blockHashes: stringArray(row.block_hashes),
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapTemplate(row: Row): MeetingTemplate {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    name: String(row.name),
    instructions: String(row.instructions),
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
    deletedAt: date(row.deleted_at),
  };
}

// A chunk still holding audio: the guard every transcript write rides on, so
// a chunk transcribed twice (an upload's background pass racing Stop, or the
// sweeper) writes its segments and its usage once.
const CHUNK_PENDING = `EXISTS (
  SELECT 1 FROM kg_audio_chunks
  WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
)`;

/** KV-4: text that arrives after its transcript was deleted is not written. */
const TRANSCRIPT_KEPT = `EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $1 AND id = $2 AND transcript_deleted_at IS NULL)`;

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createMeetingsRepository(executor: SqlExecutor): MeetingsRepository {
  async function getOne(where: string, params: unknown[], what: string): Promise<MeetingsResult<Meeting>> {
    try {
      const result = await executor.execute<Row>(`${MEETING_SELECT} WHERE ${where}`, params);
      if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
      return { ok: true, value: mapMeeting(result.rows[0]!) };
    } catch {
      return internal(`Failed to read meeting by ${what}`);
    }
  }

  async function getChunk(orgId: Uuid, meetingId: Uuid, seq: number): Promise<MeetingsResult<AudioChunk | null>> {
    try {
      const result = await executor.execute<Row>(
        `SELECT * FROM kg_audio_chunks WHERE org_id = $1 AND meeting_id = $2 AND seq = $3`,
        [orgId, meetingId, seq],
      );
      return { ok: true, value: result.rows[0] ? mapChunk(result.rows[0]) : null };
    } catch {
      return internal("Failed to read audio chunk");
    }
  }

  return {
    ...createTranscriptRepository(executor),
    ...createFinalPassRepository(executor),
    ...createSpokenNamesRepository(executor),
    ...createMeetingSharingRepository(executor),

    async createMeeting(input: CreateMeetingInput): Promise<MeetingsResult<Meeting>> {
      try {
        // The page check rides in the insert: a page trashed or purged, or one
        // of another organization, gets no meeting row.
        const [inserted] = await executeBatch(executor, [{
          text: `INSERT INTO kg_meetings
             (id, org_id, page_id, state, created_by, calendar_event, calendar_event_key, created_at, updated_at)
           SELECT $1, $2, $3, 'idle', $4, $6, $7, $5, $5
           WHERE EXISTS (
             SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $3 AND trashed_at IS NULL
           )
           RETURNING id`,
          params: [
            input.id,
            input.orgId,
            input.pageId,
            input.actor,
            input.createdAt.toISOString(),
            input.calendarEvent ? JSON.stringify(input.calendarEvent.event) : null,
            input.calendarEvent ? input.calendarEvent.key : null,
          ],
        }, meetingEventStatement({ type: "meeting.created", by: input.by, // As the insert has it: a page in the trash may hold the meeting this create already made.
          where: "m.org_id = $6 AND m.id = $7 AND m.page_id = $8 AND p.trashed_at IS NULL", params: [input.orgId, input.id, input.pageId] })]);
        if ((inserted?.rowCount ?? 0) === 0) return { ok: false, error: { kind: "conflict", entity: "page" } };
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, error: { kind: "conflict", entity: "meeting" } };
        return internal("Failed to create meeting");
      }
      return getOne("m.org_id = $1 AND m.id = $2", [input.orgId, input.id], "id");
    },

    async getMeetingById(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Meeting>> {
      return getOne("m.org_id = $1 AND m.id = $2", [orgId, meetingId], "id");
    },

    async getMeetingByPageId(orgId: Uuid, pageId: Uuid): Promise<MeetingsResult<Meeting>> {
      return getOne("m.org_id = $1 AND m.page_id = $2", [orgId, pageId], "page");
    },

    async getMeetingByCalendarEvent(orgId: Uuid, actor: string, key: string): Promise<MeetingsResult<Meeting>> {
      // A meeting whose page is in the trash does not count: Take notes makes a
      // new one. Newest first, should two ever have been made at once.
      return getOne(
        "m.org_id = $1 AND m.created_by = $2 AND m.calendar_event_key = $3 AND p.trashed_at IS NULL ORDER BY m.created_at DESC LIMIT 1",
        [orgId, actor, key],
        "calendar",
      );
    },

    async listMeetings(orgId: Uuid, params: ListMeetingsParams): Promise<MeetingsResult<MeetingsPage>> {
      try {
        const { extra, values } = listWhere(orgId, params);
        const result = await executor.execute<Row>(
          `${MEETING_SELECT}
           WHERE m.org_id = $1 AND p.trashed_at IS NULL${extra}
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $2`,
          values,
        );
        const items = result.rows.map(mapMeeting);
        let nextCursor: MeetingTimeCursor | null = null;
        if (items.length > params.limit) {
          items.pop();
          const last = items[items.length - 1]!;
          nextCursor = { at: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items, nextCursor } };
      } catch {
        return internal("Failed to list meetings");
      }
    },

    async listMeetingRefs(orgId, params): Promise<MeetingsResult<{ items: MeetingRef[]; more: boolean }>> {
      try {
        const { extra, values } = listWhere(orgId, params);
        const result = await executor.execute<Row>(
          `SELECT m.id, m.page_id, m.created_at, p.parent_id FROM kg_meetings m JOIN kp_pages p ON p.org_id = m.org_id AND p.id = m.page_id
           WHERE m.org_id = $1 AND p.trashed_at IS NULL${extra}
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $2`,
          values,
        );
        const items = result.rows.map((row) => ({
          id: String(row.id),
          pageId: String(row.page_id),
          parentPageId: text(row.parent_id),
          createdAt: new Date(String(row.created_at)),
        }));
        return { ok: true, value: { items: items.slice(0, params.limit), more: items.length > params.limit } };
      } catch {
        return internal("Failed to list meetings");
      }
    },

    async listMeetingsByIds(orgId, ids): Promise<MeetingsResult<Meeting[]>> {
      if (ids.length === 0) return { ok: true, value: [] };
      try {
        const result = await executor.execute<Row>(
          `${MEETING_SELECT}
           WHERE m.org_id = $1 AND m.id IN (SELECT value FROM json_each($2)) AND p.trashed_at IS NULL
           ORDER BY m.created_at DESC, m.id DESC`,
          [orgId, JSON.stringify(ids)],
        );
        return { ok: true, value: result.rows.map(mapMeeting) };
      } catch {
        return internal("Failed to list meetings");
      }
    },

    async getPageTitles(orgId, pageIds): Promise<MeetingsResult<Map<string, string>>> {
      if (pageIds.length === 0) return { ok: true, value: new Map() };
      try {
        const result = await executor.execute<Row>(
          `SELECT id, title FROM kp_pages
           WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2)) AND trashed_at IS NULL`,
          [orgId, JSON.stringify(pageIds)],
        );
        return { ok: true, value: new Map(result.rows.map((row) => [String(row.id), String(row.title ?? "")])) };
      } catch {
        return internal("Failed to read page titles");
      }
    },

    async getPagePlaces(orgId, pageIds): Promise<MeetingsResult<Map<string, PagePlace>>> {
      if (pageIds.length === 0) return { ok: true, value: new Map() };
      try {
        const result = await executor.execute<Row>(
          `SELECT p.id, p.parent_id, p.teamspace_id, p.icon,
             EXISTS (SELECT 1 FROM kp_pages c WHERE c.org_id = p.org_id AND c.parent_id = p.id AND c.trashed_at IS NULL AND c.kind <> 'row') AS has_children
           FROM kp_pages p WHERE p.org_id = $1 AND p.id IN (SELECT value FROM json_each($2))`,
          [orgId, JSON.stringify(pageIds)],
        );
        return {
          ok: true,
          value: new Map(
            result.rows.map((row) => [
              String(row.id),
              { parentId: text(row.parent_id), teamspaceId: text(row.teamspace_id), icon: text(row.icon), hasChildren: Number(row.has_children) === 1 },
            ]),
          ),
        };
      } catch {
        return internal("Failed to read where pages are");
      }
    },

    // ── Settings (KG-25) ──

    async getMemberPrefs(orgId, userId): Promise<MeetingsResult<MemberPrefs>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT auto_record, default_template_id, day_brief, language, auto_enhance, transcript_days, notice_offer, notice_text, hide_numbers, updated_at FROM kg_member_prefs WHERE org_id = $1 AND user_id = $2`,
          [orgId, userId],
        );
        return { ok: true, value: mapMemberPrefs(result.rows[0]) };
      } catch {
        return internal("Failed to read meeting settings");
      }
    },

    async putMemberPrefs(orgId, userId, patch, at): Promise<MeetingsResult<MemberPrefs>> {
      try {
        const current = await executor.execute<Row>(
          `SELECT auto_record, default_template_id, day_brief, language, auto_enhance, transcript_days, notice_offer, notice_text, hide_numbers, updated_at FROM kg_member_prefs WHERE org_id = $1 AND user_id = $2`,
          [orgId, userId],
        );
        const before = mapMemberPrefs(current.rows[0]);
        const next = {
          autoRecord: patch.autoRecord ?? before.autoRecord,
          defaultTemplateId: patch.defaultTemplateId !== undefined ? patch.defaultTemplateId : before.defaultTemplateId,
          dayBrief: patch.dayBrief ?? before.dayBrief,
          language: patch.language !== undefined ? patch.language : before.language,
          autoEnhance: patch.autoEnhance ?? before.autoEnhance,
          transcriptDays: patch.transcriptDays !== undefined ? patch.transcriptDays : before.transcriptDays,
          noticeOffer: patch.noticeOffer ?? before.noticeOffer,
          noticeText: patch.noticeText !== undefined ? patch.noticeText : before.noticeText,
          hideNumbers: patch.hideNumbers ?? before.hideNumbers,
        };
        await executor.execute(
          `INSERT INTO kg_member_prefs (org_id, user_id, auto_record, default_template_id, day_brief, language, auto_enhance, transcript_days, notice_offer, notice_text, hide_numbers, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (org_id, user_id) DO UPDATE SET
             auto_record = excluded.auto_record,
             default_template_id = excluded.default_template_id,
             day_brief = excluded.day_brief,
             language = excluded.language,
             auto_enhance = excluded.auto_enhance,
             transcript_days = excluded.transcript_days,
             notice_offer = excluded.notice_offer,
             notice_text = excluded.notice_text,
             hide_numbers = excluded.hide_numbers,
             updated_at = excluded.updated_at`,
          [orgId, userId, next.autoRecord, next.defaultTemplateId, next.dayBrief ? 1 : 0, next.language, next.autoEnhance ? 1 : 0, next.transcriptDays, next.noticeOffer ? 1 : 0, next.noticeText, next.hideNumbers ? 1 : 0, at.toISOString()],
        );
        return { ok: true, value: { ...next, updatedAt: at } };
      } catch {
        return internal("Failed to save meeting settings");
      }
    },

    async listEventPrefs(orgId, userId, eventKeys): Promise<MeetingsResult<EventPrefs[]>> {
      if (eventKeys.length === 0) return { ok: true, value: [] };
      try {
        const result = await executor.execute<Row>(
          `SELECT event_key, auto_record, template_id FROM kg_event_prefs
           WHERE org_id = $1 AND user_id = $2 AND event_key IN (SELECT value FROM json_each($3))`,
          [orgId, userId, JSON.stringify(eventKeys.slice(0, 100))],
        );
        return { ok: true, value: result.rows.map(mapEventPrefs) };
      } catch {
        return internal("Failed to read event settings");
      }
    },

    async putEventPrefs(orgId, userId, prefs, at): Promise<MeetingsResult<EventPrefs | null>> {
      try {
        if (prefs.autoRecord === null && prefs.templateId === null) {
          await executor.execute(`DELETE FROM kg_event_prefs WHERE org_id = $1 AND user_id = $2 AND event_key = $3`, [
            orgId,
            userId,
            prefs.eventKey,
          ]);
          return { ok: true, value: null };
        }
        await executor.execute(
          `INSERT INTO kg_event_prefs (org_id, user_id, event_key, auto_record, template_id, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (org_id, user_id, event_key) DO UPDATE SET
             auto_record = excluded.auto_record,
             template_id = excluded.template_id,
             updated_at = excluded.updated_at`,
          [
            orgId,
            userId,
            prefs.eventKey,
            prefs.autoRecord === null ? null : prefs.autoRecord ? 1 : 0,
            prefs.templateId,
            at.toISOString(),
          ],
        );
        return { ok: true, value: prefs };
      } catch {
        return internal("Failed to save event settings");
      }
    },

    // ── The day (KG-28) ──

    async getDayBrief(orgId, userId, day): Promise<MeetingsResult<DayBrief | null>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_day_briefs WHERE org_id = $1 AND user_id = $2 AND day = $3`,
          [orgId, userId, day],
        );
        const row = result.rows[0];
        return { ok: true, value: row ? mapDayBrief(row) : null };
      } catch {
        return internal("Failed to read the day");
      }
    },

    async putDayBrief(orgId, userId, brief, changes, at): Promise<MeetingsResult<DayBrief>> {
      const now = at.toISOString();
      try {
        await executeBatch(executor, [
          {
            // A write that lost a race to one with the same inputs changes
            // nothing, and its changes are not recorded twice (below).
            text: `INSERT INTO kg_day_briefs (org_id, user_id, day, inputs_hash, inputs, brief, source, written_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                   ON CONFLICT (org_id, user_id, day) DO UPDATE SET
                     inputs_hash = excluded.inputs_hash,
                     inputs = excluded.inputs,
                     brief = excluded.brief,
                     source = excluded.source,
                     written_at = excluded.written_at
                   WHERE kg_day_briefs.inputs_hash <> excluded.inputs_hash
                      OR kg_day_briefs.brief <> excluded.brief`,
            params: [orgId, userId, brief.day, brief.inputsHash, brief.inputs, brief.brief, brief.source, now],
          },
          ...changes.slice(0, 20).map((text) => ({
            text: `INSERT INTO kg_day_changes (id, org_id, user_id, day, text, created_at)
                   SELECT $1, $2, $3, $4, $5, $6
                   WHERE EXISTS (
                     SELECT 1 FROM kg_day_briefs
                     WHERE org_id = $2 AND user_id = $3 AND day = $4 AND inputs_hash = $7 AND written_at = $6
                   )`,
            params: [crypto.randomUUID(), orgId, userId, brief.day, text.slice(0, 300), now, brief.inputsHash],
          })),
        ]);
        return { ok: true, value: { ...brief, writtenAt: at } };
      } catch {
        return internal("Failed to save the day");
      }
    },

    async countDayBriefWrites(orgId, userId, day): Promise<MeetingsResult<number>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT COUNT(DISTINCT created_at) AS n FROM kg_day_changes WHERE org_id = $1 AND user_id = $2 AND day = $3`,
          [orgId, userId, day],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return internal("Failed to read the day's changes");
      }
    },

    async listDayChanges(orgId, userId, day): Promise<MeetingsResult<DayChange[]>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT id, text, created_at FROM kg_day_changes
           WHERE org_id = $1 AND user_id = $2 AND day = $3
           ORDER BY created_at DESC, rowid DESC
           LIMIT 50`,
          [orgId, userId, day],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({ id: String(row.id), text: String(row.text), createdAt: new Date(String(row.created_at)) })),
        };
      } catch {
        return internal("Failed to read the day's changes");
      }
    },

    async recordUsage(orgId, usage): Promise<MeetingsResult<void>> {
      try {
        const at = usage.at.toISOString();
        await executor.execute(
          `INSERT INTO metering_usage_records
             (id, org_id, project_id, environment_id, resource_id, metric, quantity, idempotency_key, recorded_at, metadata, created_at)
           VALUES ($1, $2, NULL, NULL, $3, $4, $5, $6, $7, $8, $7)
           ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
          [usage.id, orgId, usage.resourceId, usage.metric, usage.quantity, usage.idempotencyKey, at, JSON.stringify(usage.metadata)],
        );
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to record usage");
      }
    },

    // ── To-dos (KG-27) ──

    async listTodos(orgId, userId, day, doneSince): Promise<MeetingsResult<Todo[]>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_todos
           WHERE org_id = $1 AND user_id = $2 AND moved_at IS NULL
             AND ((done_at IS NULL AND due_day <= $3) OR (done_at IS NOT NULL AND done_at >= $4))
           ORDER BY due_day ASC, created_at ASC
           LIMIT 200`,
          [orgId, userId, day, doneSince.toISOString()],
        );
        return { ok: true, value: result.rows.map(mapTodo) };
      } catch {
        return internal("Failed to list to-dos");
      }
    },

    async listTodosFrom(orgId, userId, pageIds): Promise<MeetingsResult<Todo[]>> {
      if (pageIds.length === 0) return { ok: true, value: [] };
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_todos
           WHERE org_id = $1 AND user_id = $2 AND moved_at IS NULL AND source_page_id IN (SELECT value FROM json_each($3))
           ORDER BY created_at ASC
           LIMIT 200`,
          [orgId, userId, JSON.stringify(pageIds)],
        );
        return { ok: true, value: result.rows.map(mapTodo) };
      } catch {
        return internal("Failed to list to-dos");
      }
    },

    async addTodos(orgId, userId, todos, at): Promise<MeetingsResult<Todo[]>> {
      if (todos.length === 0) return { ok: true, value: [] };
      try {
        const now = at.toISOString();
        const added: Todo[] = [];
        for (const todo of todos.slice(0, 50)) {
          const result = await executor.execute<Row>(
            `INSERT INTO kg_todos (id, org_id, user_id, text, text_key, origin, meeting_id, source_page_id, source_title, source_ms, due_day, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
             ON CONFLICT DO NOTHING
             RETURNING *`,
            [
              todo.id,
              orgId,
              userId,
              todo.text,
              todoTextKey(todo.text),
              todo.origin,
              todo.meetingId ?? null,
              todo.sourcePageId ?? null,
              todo.sourceTitle ?? null,
              todo.sourceMs ?? null,
              todo.dueDay,
              now,
            ],
          );
          const row = result.rows[0];
          if (row) added.push(mapTodo(row));
        }
        return { ok: true, value: added };
      } catch {
        return internal("Failed to add to-dos");
      }
    },

    async updateTodo(orgId, userId, id, patch, at): Promise<MeetingsResult<Todo>> {
      try {
        const sets: string[] = ["updated_at = $4"];
        const values: unknown[] = [orgId, userId, id, at.toISOString()];
        if (patch.text !== undefined) {
          values.push(patch.text);
          sets.push(`text = $${values.length}`);
          values.push(todoTextKey(patch.text));
          sets.push(`text_key = $${values.length}`);
        }
        if (patch.dueDay !== undefined) {
          values.push(patch.dueDay);
          sets.push(`due_day = $${values.length}`);
        }
        if (patch.done !== undefined) {
          values.push(patch.done ? at.toISOString() : null);
          sets.push(`done_at = $${values.length}`);
        }
        const result = await executor.execute<Row>(
          `UPDATE kg_todos SET ${sets.join(", ")} WHERE org_id = $1 AND user_id = $2 AND id = $3 AND moved_at IS NULL RETURNING *`,
          values,
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapTodo(row) };
      } catch {
        return internal("Failed to update the to-do");
      }
    },

    async todosMoveState(orgId, userId, recent): Promise<MeetingsResult<{ unmoved: boolean; justMoved: boolean }>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT EXISTS (SELECT 1 FROM kg_todos WHERE org_id = $1 AND user_id = $2 AND moved_at IS NULL) AS unmoved,
                  EXISTS (SELECT 1 FROM kg_todos WHERE org_id = $1 AND user_id = $2 AND moved_at >= $3) AS just_moved`,
          [orgId, userId, recent.toISOString()],
        );
        return { ok: true, value: { unmoved: Number(result.rows[0]?.unmoved) === 1, justMoved: Number(result.rows[0]?.just_moved) === 1 } };
      } catch {
        return internal("Failed to read to-dos");
      }
    },

    async claimTodosToMove(orgId, userId, limit, at, stopped): Promise<MeetingsResult<Todo[]>> {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_todos SET moving_at = $4
            WHERE id IN (SELECT id FROM kg_todos WHERE org_id = $1 AND user_id = $2 AND moved_at IS NULL AND (moving_at IS NULL OR moving_at < $5) ORDER BY moving_at IS NOT NULL, moving_at ASC, created_at ASC, id ASC LIMIT $3)
              AND moved_at IS NULL AND (moving_at IS NULL OR moving_at < $5)
            RETURNING *`,
          [orgId, userId, limit, at.toISOString(), stopped.toISOString()],
        );
        return { ok: true, value: result.rows.map(mapTodo).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)) };
      } catch {
        return internal("Failed to list to-dos");
      }
    },

    async finishTodosMove(orgId, userId, claimed, there, answered, at): Promise<MeetingsResult<{ moved: number; deleted: string[] }>> {
      try {
        const all = JSON.stringify(claimed.map((t) => ({ id: t.id, at: t.updatedAt.toISOString(), there: there.has(t.id) ? 1 : 0 })));
        const result = await executor.execute<Row>(
          `UPDATE kg_todos SET
                  moving_at = CASE WHEN $5 = 1 AND EXISTS (SELECT 1 FROM json_each($3) j WHERE json_extract(j.value, '$.id') = kg_todos.id AND json_extract(j.value, '$.there') = 0) THEN moving_at END,
                  moved_at = CASE WHEN EXISTS (SELECT 1 FROM json_each($3) j WHERE json_extract(j.value, '$.id') = kg_todos.id AND json_extract(j.value, '$.at') = kg_todos.updated_at AND json_extract(j.value, '$.there') = 1) THEN $4 END
            WHERE org_id = $1 AND user_id = $2 AND moved_at IS NULL AND id IN (SELECT json_extract(value, '$.id') FROM json_each($3))
            RETURNING id, moved_at`,
          [orgId, userId, all, at.toISOString(), answered ? 1 : 0],
        );
        const left = new Set(result.rows.map((r) => String(r.id)));
        const known = await executor.execute<Row>(`SELECT id FROM kg_todos WHERE org_id = $1 AND user_id = $2 AND id IN (SELECT json_extract(value, '$.id') FROM json_each($3))`, [orgId, userId, all]);
        for (const r of known.rows) left.add(String(r.id));
        return { ok: true, value: { moved: result.rows.filter((r) => r.moved_at != null).length, deleted: claimed.map((t) => t.id).filter((id) => !left.has(id)) } };
      } catch {
        return internal("Failed to mark to-dos as moved");
      }
    },

    async deleteTodo(orgId, userId, id): Promise<MeetingsResult<boolean>> {
      try {
        const result = await executor.execute<Row>(
          `DELETE FROM kg_todos WHERE org_id = $1 AND user_id = $2 AND id = $3 AND moved_at IS NULL RETURNING id`,
          [orgId, userId, id],
        );
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return internal("Failed to delete the to-do");
      }
    },

    // ── Audio (KG-3) ──

    getAudioChunk: getChunk,

    async putAudioChunk(input: PutAudioChunkInput): Promise<MeetingsResult<PutAudioChunkOutcome>> {
      const at = input.receivedAt.toISOString();
      let written = false;
      try {
        // Atomic: the chunk (only while the meeting takes audio, and never
        // over a chunk already transcribed), then idle → recording.
        const [chunkResult] = await executeBatch(executor, [
          {
            text: `INSERT INTO kg_audio_chunks (meeting_id, seq, org_id, r2_key, bytes, duration_ms, received_at, final_pass)
                   SELECT $1, $2, $3, $4, $5, $6, $7, $8
                   WHERE EXISTS (
                     SELECT 1 FROM kg_meetings
                     WHERE org_id = $3 AND id = $1 AND state IN ('idle', 'recording')
                   )
                   ON CONFLICT (meeting_id, seq) DO UPDATE SET
                     r2_key = excluded.r2_key,
                     bytes = excluded.bytes,
                     duration_ms = excluded.duration_ms,
                     received_at = excluded.received_at,
                     final_pass = excluded.final_pass
                   WHERE kg_audio_chunks.deleted_at IS NULL AND kg_audio_chunks.org_id = excluded.org_id
                   RETURNING seq`,
            params: [input.meetingId, input.seq, input.orgId, input.r2Key, input.bytes, input.durationMs, at, input.finalPass ? "waiting" : null],
          },
          {
            text: `UPDATE kg_meetings
                   SET state = 'recording', started_at = COALESCE(started_at, $3), updated_at = $3
                   WHERE org_id = $1 AND id = $2 AND state = 'idle'`,
            params: [input.orgId, input.meetingId, at],
          },
        ]);
        written = (chunkResult?.rowCount ?? 0) > 0;
      } catch {
        return internal("Failed to store audio chunk");
      }

      const meeting = await getOne("m.org_id = $1 AND m.id = $2", [input.orgId, input.meetingId], "id");
      if (!meeting.ok) return meeting.error.kind === "not_found" ? { ok: true, value: { kind: "not_found" } } : meeting;
      const chunk = await getChunk(input.orgId, input.meetingId, input.seq);
      if (!chunk.ok) return chunk;
      if (written && chunk.value) return { ok: true, value: { kind: "stored", chunk: chunk.value, meeting: meeting.value } };
      if (chunk.value?.deletedAt) {
        return { ok: true, value: { kind: "transcribed", chunk: chunk.value, meeting: meeting.value } };
      }
      return { ok: true, value: { kind: "closed", meeting: meeting.value } };
    },

    async listPendingChunks(orgId, meetingId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_audio_chunks
           WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL
           ORDER BY seq`,
          [orgId, meetingId],
        );
        return { ok: true, value: result.rows.map(mapChunk) };
      } catch {
        return internal("Failed to list pending chunks");
      }
    },

    async chunkOffset(orgId, meetingId, seq) {
      try {
        const result = await executor.execute<Row>(
          `SELECT COALESCE(SUM(duration_ms), 0) AS offset_ms, COUNT(*) AS before
           FROM kg_audio_chunks
           WHERE org_id = $1 AND meeting_id = $2 AND seq < $3`,
          [orgId, meetingId, seq],
        );
        const row = result.rows[0] ?? {};
        return { ok: true, value: { offsetMs: Number(row.offset_ms ?? 0), before: Number(row.before ?? 0) } };
      } catch {
        return internal("Failed to read chunk offset");
      }
    },

    async storeChunkTranscript(input: StoreChunkTranscriptInput): Promise<MeetingsResult<boolean>> {
      const at = input.deletedAt.toISOString();
      const key = [input.orgId, input.meetingId, input.chunkSeq] as const;
      const statements: SqlStatement[] = [];
      if (input.replaceLiveRange && input.segments.length > 0) {
        // The batch text replaces the live text of this stretch (KG-7): one
        // reading of each minute. Only when the batch has text, so a chunk
        // Whisper heard nothing in never erases what the live session heard.
        statements.push({
          text: `DELETE FROM kg_transcript_segments
                 WHERE org_id = $1 AND meeting_id = $2 AND source = 'live'
                   AND (start_ms + end_ms) / 2 >= $4 AND (start_ms + end_ms) / 2 < $5
                   AND ${CHUNK_PENDING}`,
          params: [...key, input.replaceLiveRange.fromMs, input.replaceLiveRange.toMs],
        });
      }
      statements.push(...input.segments.map((segment) => ({
        text: `INSERT INTO kg_transcript_segments
                 (meeting_id, seq, org_id, start_ms, end_ms, speaker, text, source, created_at)
               SELECT $2, $4, $1, $5, $6, $7, $8, $9, $10
               WHERE ${CHUNK_PENDING} AND ${TRANSCRIPT_KEPT}
               ON CONFLICT (meeting_id, seq) DO NOTHING`,
        params: [
          ...key,
          segment.seq,
          segment.startMs,
          segment.endMs,
          segment.speaker,
          segment.text,
          segment.source,
          at,
        ],
      })));
      if (input.usage) {
        // metering-worker's table, written the way the baseline writes audit
        // events from every worker: in the same database, in the same batch,
        // idempotent on (org_id, idempotency_key).
        statements.push({
          text: `INSERT INTO metering_usage_records
                   (id, org_id, project_id, environment_id, resource_id, metric, quantity, idempotency_key, recorded_at, metadata, created_at)
                 SELECT $4, $1, NULL, NULL, $5, $6, $7, $8, $9, $10, $9
                 WHERE ${CHUNK_PENDING}
                 ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
          params: [
            ...key,
            input.usage.id,
            input.usage.resourceId,
            input.usage.metric,
            input.usage.quantity,
            input.usage.idempotencyKey,
            at,
            JSON.stringify(input.usage.metadata),
          ],
        });
      }
      statements.push({
        text: `UPDATE kg_audio_chunks SET deleted_at = $4
               WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
               RETURNING seq`,
        params: [...key, at],
      });
      try {
        const results = await executeBatch(executor, statements);
        return { ok: true, value: (results[results.length - 1]?.rowCount ?? 0) > 0 };
      } catch {
        return internal("Failed to store transcript");
      }
    },

    async storeDeviceTranscript(input: StoreDeviceTranscriptInput): Promise<MeetingsResult<StoreDeviceTranscriptOutcome>> {
      const at = input.at.toISOString();
      const key = [input.orgId, input.meetingId, input.chunkSeq] as const;
      const before = await getChunk(input.orgId, input.meetingId, input.chunkSeq);
      if (!before.ok) return before;
      const statements: SqlStatement[] = [
        {
          // A row with no object, while the meeting takes chunks. A chunk
          // whose audio was uploaded and still waits keeps its row (and its
          // duration): the device's text is written over it below.
          text: `INSERT INTO kg_audio_chunks (meeting_id, seq, org_id, r2_key, bytes, duration_ms, received_at)
                 SELECT $2, $3, $1, '', 0, $4, $5
                 WHERE EXISTS (
                   SELECT 1 FROM kg_meetings
                   WHERE org_id = $1 AND id = $2 AND state IN ('idle', 'recording')
                 )
                 ON CONFLICT (meeting_id, seq) DO NOTHING`,
          params: [...key, input.durationMs, at],
        },
      ];
      if (input.replaceLiveRange && input.segments.length > 0) {
        // As a batch pass does (KG-7): one reading of each stretch.
        statements.push({
          text: `DELETE FROM kg_transcript_segments
                 WHERE org_id = $1 AND meeting_id = $2 AND source = 'live'
                   AND (start_ms + end_ms) / 2 >= $4 AND (start_ms + end_ms) / 2 < $5
                   AND ${CHUNK_PENDING}`,
          params: [...key, input.replaceLiveRange.fromMs, input.replaceLiveRange.toMs],
        });
      }
      statements.push(...input.segments.map((segment) => ({
        text: `INSERT INTO kg_transcript_segments
                 (meeting_id, seq, org_id, start_ms, end_ms, speaker, text, source, created_at)
               SELECT $2, $4, $1, $5, $6, $7, $8, $9, $10
               WHERE ${CHUNK_PENDING} AND ${TRANSCRIPT_KEPT}
               ON CONFLICT (meeting_id, seq) DO NOTHING`,
        params: [...key, segment.seq, segment.startMs, segment.endMs, segment.speaker, segment.text, segment.source, at],
      })));
      statements.push(
        {
          text: `UPDATE kg_meetings
                 SET state = 'recording', started_at = COALESCE(started_at, $4), updated_at = $4
                 WHERE org_id = $1 AND id = $2 AND state = 'idle' AND ${CHUNK_PENDING}`,
          params: [...key, at],
        },
        {
          text: `UPDATE kg_audio_chunks SET deleted_at = $4, final_pass = NULL
                 WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
                 RETURNING seq`,
          params: [...key, at],
        },
      );
      let written = false;
      try {
        const results = await executeBatch(executor, statements);
        written = (results[results.length - 1]?.rowCount ?? 0) > 0;
      } catch {
        return internal("Failed to store device transcript");
      }

      const meeting = await getOne("m.org_id = $1 AND m.id = $2", [input.orgId, input.meetingId], "id");
      if (!meeting.ok) return meeting.error.kind === "not_found" ? { ok: true, value: { kind: "not_found" } } : meeting;
      const chunk = await getChunk(input.orgId, input.meetingId, input.chunkSeq);
      if (!chunk.ok) return chunk;
      if (written && chunk.value) {
        const prior = before.value;
        const replacedKey = prior && prior.deletedAt === null && prior.r2Key !== "" ? prior.r2Key : null;
        return { ok: true, value: { kind: "stored", chunk: chunk.value, meeting: meeting.value, replacedKey } };
      }
      if (chunk.value?.deletedAt) {
        return { ok: true, value: { kind: "transcribed", chunk: chunk.value, meeting: meeting.value } };
      }
      return { ok: true, value: { kind: "closed", meeting: meeting.value } };
    },

    async markChunkDeleted(orgId, meetingId, seq, at) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_audio_chunks SET deleted_at = $4
           WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
           RETURNING seq`,
          [orgId, meetingId, seq, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to mark chunk deleted");
      }
    },

    async stopMeeting(orgId, meetingId, at, by) {
      let stopped = false;
      try {
        const [, result] = await executeBatch(executor, [
          recordingStopped(by, "m.org_id = $6 AND m.id = $7", [orgId, meetingId]),
          {
            text: `UPDATE kg_meetings
                   SET state = 'transcribing', ended_at = $3, updated_at = $3
                   WHERE org_id = $1 AND id = $2 AND state IN ('idle', 'recording')
                   RETURNING id`,
            params: [orgId, meetingId, at.toISOString()],
          },
        ]);
        stopped = (result?.rowCount ?? 0) > 0;
      } catch {
        return internal("Failed to stop meeting");
      }
      const meeting = await getOne("m.org_id = $1 AND m.id = $2", [orgId, meetingId], "id");
      if (!meeting.ok) return meeting;
      return { ok: true, value: { kind: stopped ? "stopped" : "closed", meeting: meeting.value } };
    },

    async finishIfTranscribed(orgId, meetingId, at) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET state = 'ready', updated_at = $3
           WHERE org_id = $1 AND id = $2 AND state = 'transcribing'
             AND NOT EXISTS (
               SELECT 1 FROM kg_audio_chunks
               WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL
             )
           RETURNING id`,
          [orgId, meetingId, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to finish meeting");
      }
    },

    async listTranscript(orgId: Uuid, meetingId: Uuid, params: TranscriptPageParams): Promise<MeetingsResult<TranscriptPage>> {
      try {
        // KG-6: a live segment with empty text is a coverage marker (live.ts),
        // never part of the transcript.
        const result = await executor.execute<Row>(
          `SELECT seq, start_ms, end_ms, speaker, text, source FROM kg_transcript_segments
           WHERE org_id = $1 AND meeting_id = $2 AND seq > $3 AND text <> ''
           ORDER BY seq
           LIMIT $4`,
          [orgId, meetingId, params.afterSeq ?? -1, params.limit + 1],
        );
        const items = result.rows.map(mapSegment);
        let nextAfterSeq: number | null = null;
        if (items.length > params.limit) {
          items.pop();
          nextAfterSeq = items[items.length - 1]!.seq;
        }
        return { ok: true, value: { items, nextAfterSeq } };
      } catch {
        return internal("Failed to list transcript");
      }
    },

    // ── The sweeper ──

    async listStalePendingChunks(receivedBefore, limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT c.*, m.state AS meeting_state
           FROM kg_audio_chunks c
           JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
           WHERE c.deleted_at IS NULL AND c.received_at < $1
             AND m.state IN ('recording', 'transcribing')
           ORDER BY m.created_at, c.meeting_id, c.seq
           LIMIT $2`,
          [receivedBefore.toISOString(), limit],
        );
        const chunks: PendingAudioChunk[] = result.rows.map((row) => ({
          ...mapChunk(row),
          meetingState: String(row.meeting_state),
        }));
        return { ok: true, value: chunks };
      } catch {
        return internal("Failed to list stale chunks");
      }
    },

    async finishTranscribedMeetings(at, limit) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET state = 'ready', updated_at = $1
           WHERE id IN (
             SELECT m.id FROM kg_meetings m
             WHERE m.state = 'transcribing'
               AND NOT EXISTS (
                 SELECT 1 FROM kg_audio_chunks c
                 WHERE c.org_id = m.org_id AND c.meeting_id = m.id AND c.deleted_at IS NULL
               )
             LIMIT $2
           ) AND state = 'transcribing'
           RETURNING id`,
          [at.toISOString(), limit],
        );
        return { ok: true, value: result.rowCount };
      } catch {
        return internal("Failed to finish meetings");
      }
    },

    async failStuckMeetings(endedBefore, at, limit) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET state = 'failed', updated_at = $2
           WHERE id IN (
             SELECT id FROM kg_meetings
             WHERE state = 'transcribing' AND ended_at < $1
             LIMIT $3
           ) AND state = 'transcribing'
           RETURNING id`,
          [endedBefore.toISOString(), at.toISOString(), limit],
        );
        return { ok: true, value: result.rowCount };
      } catch {
        return internal("Failed to fail stuck meetings");
      }
    },

    async listPendingChunksOfFailedMeetings(limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT c.* FROM kg_audio_chunks c
           JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
           WHERE c.deleted_at IS NULL AND m.state = 'failed'
           LIMIT $1`,
          [limit],
        );
        return { ok: true, value: result.rows.map(mapChunk) };
      } catch {
        return internal("Failed to list chunks of failed meetings");
      }
    },

    // ── Enhance runs (KG-4) ──

    async startEnhanceRun(input: StartEnhanceRunInput): Promise<MeetingsResult<StartEnhanceRunOutcome>> {
      const now = input.now.toISOString();
      const statements: SqlStatement[] = [
        {
          // A worker that died mid-run left it `running`; past the stale
          // cutoff it no longer holds the meeting.
          text: `UPDATE kg_enhance_runs SET state = 'failed', error = 'abandoned', updated_at = $3
                 WHERE org_id = $1 AND meeting_id = $2 AND state = 'running' AND created_at < $4`,
          params: [input.orgId, input.meetingId, now, input.staleBefore.toISOString()],
        },
        {
          // One running run per meeting. D1 runs a batch alone, so two
          // concurrent starts cannot both see "none running".
          text: `INSERT INTO kg_enhance_runs
                   (id, meeting_id, org_id, template_id, state, model, created_by, created_at, updated_at)
                 SELECT $1, $2, $3, $4, 'running', $5, $6, $7, $7
                 WHERE NOT EXISTS (
                   SELECT 1 FROM kg_enhance_runs
                   WHERE org_id = $3 AND meeting_id = $2${input.firstOnly ? "" : " AND state = 'running'"}
                 )
                 RETURNING *`,
          params: [input.id, input.meetingId, input.orgId, input.templateId, input.model, input.actor, now],
        },
      ];
      try {
        const results = await executeBatch(executor, statements);
        const row = results[1]?.rows[0];
        return { ok: true, value: row ? { kind: "started", run: mapEnhanceRun(row as Row) } : { kind: "in_progress" } };
      } catch {
        return internal("Failed to start enhance run");
      }
    },

    async listMeetingsDueNotes(since, minSpeechMs, limit, only) {
      try {
        const result = await executor.execute<Row>(
          `SELECT m.id, m.org_id, m.recorded_by FROM kg_meetings m
           LEFT JOIN kg_member_prefs p ON p.org_id = m.org_id AND p.user_id = m.recorded_by
           WHERE m.state = 'ready' AND m.ended_at >= $1 AND m.recorded_by LIKE 'usr_%' AND m.transcript_deleted_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM kg_audio_chunks c WHERE c.org_id = m.org_id AND c.meeting_id = m.id AND c.final_pass = 'waiting')
             AND COALESCE(p.auto_enhance, 1) = 1
             AND NOT EXISTS (SELECT 1 FROM kg_workspace_prefs w WHERE w.org_id = m.org_id AND w.ai_notes = 0)
             ${only ? "AND m.org_id = $4 AND m.id = $5" : ""}
             AND NOT EXISTS (SELECT 1 FROM kg_enhance_runs r WHERE r.org_id = m.org_id AND r.meeting_id = m.id)
             AND (SELECT COALESCE(SUM(s.end_ms - s.start_ms), 0) FROM kg_transcript_segments s
                   WHERE s.meeting_id = m.id AND s.text <> '') >= $2
           ORDER BY m.ended_at LIMIT $3`,
          [since.toISOString(), minSpeechMs, limit, ...(only ? [only.orgId, only.meetingId] : [])],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({
            orgId: String(row.org_id) as Uuid,
            meetingId: String(row.id) as Uuid,
            recordedBy: String(row.recorded_by),
          })),
        };
      } catch {
        return internal("Failed to list meetings due notes");
      }
    },

    async succeedEnhanceRun(input: SucceedEnhanceRunInput): Promise<MeetingsResult<{ finished: boolean; posts: boolean }>> {
      const now = input.now.toISOString();
      const statements: SqlStatement[] = [
        queueNotePosts(input.orgId, input.meetingId, input.runId, now),
        // While the run is still `running`, so it is said once, by whoever finishes it.
        meetingEventStatement({
          type: "meeting.notes_ready",
          by: input.by,
          where: "m.org_id = $6 AND m.id = $7 AND EXISTS (SELECT 1 FROM kg_enhance_runs r WHERE r.org_id = $6 AND r.id = $8 AND r.meeting_id = m.id AND r.state = 'running')",
          params: [input.orgId, input.meetingId, input.runId],
          data: { runId: "'enh_' || replace($8, '-', '')" },
        }),
        {
          text: `UPDATE kg_enhance_runs
                 SET state = 'succeeded', model = $3, input_tokens = $4, output_tokens = $5,
                     page_version = $6, block_ids = $7, block_hashes = $8, error = NULL, updated_at = $9
                 WHERE org_id = $1 AND id = $2 AND state = 'running'
                 RETURNING id`,
          params: [
            input.orgId,
            input.runId,
            input.model,
            input.inputTokens,
            input.outputTokens,
            input.pageVersion,
            JSON.stringify(input.blockIds),
            JSON.stringify(input.blockHashes),
            now,
          ],
        },
        {
          // metering-worker's table, written as KG-3 writes audio seconds: in
          // the same batch, idempotent on (org_id, idempotency_key), and only
          // for a run this batch moved to `succeeded`.
          text: `INSERT INTO metering_usage_records
                   (id, org_id, project_id, environment_id, resource_id, metric, quantity, idempotency_key, recorded_at, metadata, created_at)
                 SELECT $3, $1, NULL, NULL, $4, $5, $6, $7, $8, $9, $8
                 WHERE EXISTS (
                   SELECT 1 FROM kg_enhance_runs WHERE org_id = $1 AND id = $2 AND state = 'succeeded' AND updated_at = $8
                 )
                 ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
          params: [
            input.orgId,
            input.runId,
            input.usage.id,
            input.usage.resourceId,
            input.usage.metric,
            input.usage.quantity,
            input.usage.idempotencyKey,
            now,
            JSON.stringify(input.usage.metadata),
          ],
        },
      ];
      if (input.inboxItemId) {
        // KG-34: pages-worker's table, written for a run this batch finished: the member who recorded finds the notes in their inbox.
        statements.push({
          text: `INSERT INTO kp_inbox_items (id, org_id, user_id, kind, page_id, block_id, comment_id, actor, actor_type, created_at)
                 SELECT $3, m.org_id, m.recorded_by, 'notes', m.page_id, '', NULL, m.recorded_by, 'user', $5
                   FROM kg_meetings m
                  WHERE m.org_id = $1 AND m.id = $4 AND m.recorded_by LIKE 'usr_%'
                    AND EXISTS (SELECT 1 FROM kg_enhance_runs WHERE org_id = $1 AND id = $2 AND state = 'succeeded' AND updated_at = $5)`,
          params: [input.orgId, input.runId, input.inboxItemId, input.meetingId, now],
        });
      }
      try {
        const results = await executeBatch(executor, statements);
        return { ok: true, value: { finished: (results[2]?.rowCount ?? 0) > 0, posts: (results[0]?.rowCount ?? 0) > 0 } };
      } catch {
        return internal("Failed to finish enhance run");
      }
    },

    async failEnhanceRun(input: FailEnhanceRunInput): Promise<MeetingsResult<boolean>> {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_enhance_runs
           SET state = 'failed', error = $3, model = COALESCE($4, model),
               input_tokens = $5, output_tokens = $6, updated_at = $7
           WHERE org_id = $1 AND id = $2 AND state = 'running'
           RETURNING id`,
          [
            input.orgId,
            input.runId,
            input.error,
            input.model ?? null,
            input.inputTokens ?? 0,
            input.outputTokens ?? 0,
            input.now.toISOString(),
          ],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to fail enhance run");
      }
    },

    async getEnhanceRun(orgId, runId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_enhance_runs WHERE org_id = $1 AND id = $2`,
          [orgId, runId],
        );
        const row = result.rows[0];
        return row ? { ok: true, value: mapEnhanceRun(row) } : { ok: false, error: { kind: "not_found" } };
      } catch {
        return internal("Failed to read enhance run");
      }
    },

    async getLatestSucceededEnhanceRun(orgId, meetingId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_enhance_runs
           WHERE org_id = $1 AND meeting_id = $2 AND state = 'succeeded'
           ORDER BY updated_at DESC, id DESC
           LIMIT 1`,
          [orgId, meetingId],
        );
        return { ok: true, value: result.rows[0] ? mapEnhanceRun(result.rows[0]) : null };
      } catch {
        return internal("Failed to read the latest enhance run");
      }
    },

    async listEnhanceRuns(orgId, meetingId, limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_enhance_runs
           WHERE org_id = $1 AND meeting_id = $2
           ORDER BY created_at DESC, id DESC
           LIMIT $3`,
          [orgId, meetingId, Math.max(1, Math.floor(limit))],
        );
        return { ok: true, value: result.rows.map(mapEnhanceRun) };
      } catch {
        return internal("Failed to list enhance runs");
      }
    },

    // ── Templates (KG-8) ──

    async setMeetingTemplate(orgId, meetingId, templateId, now) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET template_id = $3, updated_at = $4
           WHERE org_id = $1 AND id = $2
           RETURNING id`,
          [orgId, meetingId, templateId, now.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
      } catch {
        return internal("Failed to set the meeting's template");
      }
      return getOne("m.org_id = $1 AND m.id = $2", [orgId, meetingId], "id");
    },

    async listTemplates(orgId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_templates
           WHERE org_id = $1 AND deleted_at IS NULL
           ORDER BY created_at ASC, id ASC`,
          [orgId],
        );
        return { ok: true, value: result.rows.map(mapTemplate) };
      } catch {
        return internal("Failed to list templates");
      }
    },

    async getTemplate(orgId, templateId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_templates WHERE org_id = $1 AND id = $2 AND deleted_at IS NULL`,
          [orgId, templateId],
        );
        const row = result.rows[0];
        return row ? { ok: true, value: mapTemplate(row) } : { ok: false, error: { kind: "not_found" } };
      } catch {
        return internal("Failed to read template");
      }
    },

    async createTemplate(input: CreateMeetingTemplateInput): Promise<MeetingsResult<CreateMeetingTemplateOutcome>> {
      try {
        // The limit rides in the insert, so two concurrent creates at 49
        // cannot both land (D1 runs each statement alone).
        const now = input.now.toISOString();
        const result = await executor.execute<Row>(
          `INSERT INTO kg_templates (id, org_id, name, instructions, created_by, created_at, updated_at)
           SELECT $1, $2, $3, $4, $5, $6, $6
           WHERE (SELECT COUNT(*) FROM kg_templates WHERE org_id = $2 AND deleted_at IS NULL) < $7
           RETURNING *`,
          [input.id, input.orgId, input.name, input.instructions, input.actor, now, input.maxPerOrg],
        );
        const row = result.rows[0];
        return { ok: true, value: row ? { kind: "created", template: mapTemplate(row) } : { kind: "limit" } };
      } catch {
        return internal("Failed to create template");
      }
    },

    async updateTemplate(input: UpdateMeetingTemplateInput): Promise<MeetingsResult<MeetingTemplate>> {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_templates
           SET name = COALESCE($3, name), instructions = COALESCE($4, instructions), updated_at = $5
           WHERE org_id = $1 AND id = $2 AND deleted_at IS NULL
           RETURNING *`,
          [input.orgId, input.templateId, input.name ?? null, input.instructions ?? null, input.now.toISOString()],
        );
        const row = result.rows[0];
        return row ? { ok: true, value: mapTemplate(row) } : { ok: false, error: { kind: "not_found" } };
      } catch {
        return internal("Failed to update template");
      }
    },

    async deleteTemplate(orgId, templateId, now) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_templates SET deleted_at = $3, updated_at = $3
           WHERE org_id = $1 AND id = $2 AND deleted_at IS NULL
           RETURNING id`,
          [orgId, templateId, now.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to delete template");
      }
    },
  };
}
