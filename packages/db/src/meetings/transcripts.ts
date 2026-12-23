import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { meetingEventStatement, type MeetingEventBy } from "./events.js";
import type { MeetingsResult } from "./types.js";

// What a member does with a transcript once it exists (keeper-transcripts
// KV-4): name its speakers, and delete it.

export type SpeakerNameSource = "member" | "app" | "calendar";

export interface SpeakerName {
  /** What `kg_transcript_segments.speaker` holds: `me`, `them`, `s1`… */
  key: string;
  name: string;
  source: SpeakerNameSource;
}

export type DeleteTranscriptOutcome =
  | "deleted"
  /** It is not finished, or not begun: nothing was deleted. */
  | "unfinished";

/** KV-7: a meeting made from a transcript the member brought. */
export interface ImportMeetingInput {
  id: Uuid;
  orgId: Uuid;
  pageId: Uuid;
  actor: string;
  at: Date;
  /** KX-1: for `meeting.created`. */
  by: MeetingEventBy;
  segments: ReadonlyArray<{ startMs: number; endMs: number; speaker: string | null; text: string }>;
  speakers: ReadonlyArray<{ key: string; name: string }>;
}

/** `kg_workspace_prefs`: a workspace's meeting settings. */
export interface WorkspaceMeetingPrefs {
  /** KV-6: days it keeps transcripts; null keeps them. */
  transcriptDays: number | null;
  /** KW-1: the notice is offered at every recording, whatever its member chose. */
  noticeRequired: boolean;
  /** KW-1: the notice's text, before any member's; null leaves it to them. */
  noticeText: string | null;
  /** KW-4: Enhance, automatic notes, and a model's brief of the day. */
  aiNotes: boolean;
  /** KW-4: questions a model answers. */
  aiChat: boolean;
  /** KW-4: pictures of a shared tab or window may be kept (KY-1). */
  snapshots: boolean;
  /** KW-4: `page`: whoever can open the page reads the transcript. `recorder`: only who made or recorded the meeting. */
  transcriptSharing: "page" | "recorder";
  /** KW-5: take card, bank and ID numbers out of every transcript, whatever its members chose. */
  hideNumbers: boolean;
  /** KH-7: what every question in the chat is asked at; null leaves it to who asks. */
  chatDepth: "fast" | "deep" | null;
}

export interface TranscriptRepository {
  /**
   * KV-7: a finished meeting on the page, with its transcript and its
   * speakers' names, all or nothing. False when the page is gone.
   */
  importMeeting(input: ImportMeetingInput): Promise<MeetingsResult<boolean>>;
  listSpeakerNames(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<SpeakerName[]>>;
  /**
   * Name a speaker for the whole meeting; `null` takes the name away. A name
   * from the meeting app or the calendar never replaces a member's.
   */
  nameSpeaker(
    orgId: Uuid,
    meetingId: Uuid,
    key: string,
    name: string | null,
    source: SpeakerNameSource,
    at: Date,
  ): Promise<MeetingsResult<void>>;
  /**
   * Delete a meeting's transcript: its segments, its speakers' names, its
   * place in the search index and its snapshots (KY-1), in one batch. The page and its notes stay.
   */
  deleteTranscript(orgId: Uuid, meetingId: Uuid, at: Date): Promise<MeetingsResult<DeleteTranscriptOutcome>>;
  /** What the workspace chose for everyone's meetings; the defaults when it chose nothing. */
  getWorkspacePrefs(orgId: Uuid): Promise<MeetingsResult<WorkspaceMeetingPrefs>>;
  /** Change those named; the others stay as they are. `record` (the audit entry) lands with it, or neither does. */
  putWorkspacePrefs(orgId: Uuid, patch: Partial<WorkspaceMeetingPrefs>, at: Date, record?: readonly SqlStatement[]): Promise<MeetingsResult<void>>;
  /** KV-6, all organizations: transcripts kept longer than was chosen, the oldest first. */
  listExpiredTranscripts(at: Date, limit: number): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid }>>>;
}

/**
 * How many days meeting `m` keeps its transcript, as SQL: the shorter of what
 * whoever recorded it chose and what the workspace did. NULL keeps it.
 */
export const TRANSCRIPT_DAYS = `(SELECT MIN(k.days) FROM (
    SELECT p.transcript_days AS days FROM kg_member_prefs p WHERE p.org_id = m.org_id AND p.user_id = COALESCE(m.recorded_by, m.created_by)
    UNION ALL SELECT w.transcript_days FROM kg_workspace_prefs w WHERE w.org_id = m.org_id
  ) k)`;

/** Whether meeting `m`'s transcript is for its maker and its recorder alone (KW-4), as SQL. */
export const TRANSCRIPT_PRIVATE = `EXISTS (SELECT 1 FROM kg_workspace_prefs tp WHERE tp.org_id = m.org_id AND tp.transcript_sharing <> 'page')`;

/** Rows are sent as JSON. D1 binds no string over 2 MB, and a character is up to 3 bytes. */
const IMPORT_JSON_CHARS = 300_000;

export function jsonParts(rows: readonly unknown[]): string[] {
  const parts: string[] = [];
  let part: string[] = [];
  let size = 0;
  for (const row of rows) {
    const json = JSON.stringify(row);
    if (part.length > 0 && size + json.length > IMPORT_JSON_CHARS) {
      parts.push(`[${part.join(",")}]`);
      part = [];
      size = 0;
    }
    part.push(json);
    size += json.length + 1;
  }
  if (part.length > 0) parts.push(`[${part.join(",")}]`);
  return parts;
}

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

/**
 * The statements that delete one transcript ($1 org, $2 meeting, $3 now), for
 * a member's delete and for retention (KV-6). The first marks the meeting, if
 * its recording is over and transcribed; the others follow the mark, so a
 * transcript goes whole or not at all. Again on a marked meeting, they take
 * whatever is there and the first time stays.
 */
export function deleteTranscriptStatements(orgId: string, meetingId: string, at: Date): SqlStatement[] {
  const params = [orgId, meetingId];
  const marked = `EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $1 AND id = $2 AND transcript_deleted_at IS NOT NULL)`;
  const doc = `SELECT rid FROM kg_search_docs WHERE org_id = $1 AND meeting_id = $2`;
  return [
    {
      text: `UPDATE kg_meetings SET transcript_deleted_at = COALESCE(transcript_deleted_at, $3), updated_at = $3
             WHERE org_id = $1 AND id = $2 AND state IN ('ready', 'failed')
             RETURNING id`,
      params: [...params, at.toISOString()],
    },
    { text: `DELETE FROM kg_search_fts WHERE rowid IN (${doc}) AND ${marked}`, params },
    { text: `DELETE FROM kg_search_docs WHERE org_id = $1 AND meeting_id = $2 AND ${marked}`, params },
    { text: `DELETE FROM kg_transcript_segments WHERE org_id = $1 AND meeting_id = $2 AND ${marked}`, params },
    { text: `DELETE FROM kg_meeting_speakers WHERE org_id = $1 AND meeting_id = $2 AND ${marked}`, params },
    // KV-8: and the audio kept for telling its speakers apart.
    { text: `UPDATE kg_audio_chunks SET final_pass = 'over' WHERE org_id = $1 AND meeting_id = $2 AND final_pass = 'waiting' AND ${marked}`, params },
    // KY-1: and the pictures of what was shown. Their files follow (meetings-worker).
    { text: `UPDATE kg_snapshots SET deleted_at = $3 WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL AND ${marked}`, params: [...params, at.toISOString()] },
  ];
}

export function createTranscriptRepository(executor: SqlExecutor): TranscriptRepository {
  return {
    async importMeeting(input) {
      const at = input.at.toISOString();
      const made = `EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $1 AND id = $2)`;
      const key = [input.orgId, input.id, at];
      try {
        const [meeting] = await executeBatch(executor, [
          {
            // ended_at is when it was brought in: retention counts from there.
            // started_at stays NULL, as the text does not say which day it was.
            text: `INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, ended_at, created_at, updated_at)
                   SELECT $2, $1, $4, 'ready', $5, $3, $3, $3
                   WHERE EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $1 AND id = $4 AND trashed_at IS NULL)
                   RETURNING id`,
            params: [...key, input.pageId, input.actor],
          },
          ...jsonParts(input.segments.map((s, seq) => [seq, s.startMs, s.endMs, s.speaker, s.text])).map((rows) => ({
            text: `INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text, source, created_at)
                   SELECT $2, value ->> 0, $1, value ->> 1, value ->> 2, value ->> 3, value ->> 4, 'import', $3
                   FROM json_each($4) WHERE ${made}`,
            params: [...key, rows],
          })),
          ...jsonParts(input.speakers.map((s) => [s.key, s.name])).map((rows) => ({
            text: `INSERT INTO kg_meeting_speakers (meeting_id, key, org_id, name, source, updated_at)
                   SELECT $2, value ->> 0, $1, value ->> 1, 'app', $3 FROM json_each($4) WHERE ${made}`,
            params: [...key, rows],
          })),
          meetingEventStatement({ type: "meeting.created", by: input.by, where: "m.org_id = $6 AND m.id = $7", params: [input.orgId, input.id] }),
        ]);
        return { ok: true, value: (meeting?.rowCount ?? 0) > 0 };
      } catch {
        return internal("Failed to import the transcript");
      }
    },

    async listSpeakerNames(orgId, meetingId) {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT key, name, source FROM kg_meeting_speakers WHERE org_id = $1 AND meeting_id = $2 ORDER BY key`,
          [orgId, meetingId],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({ key: String(row.key), name: String(row.name), source: String(row.source) as SpeakerNameSource })),
        };
      } catch {
        return internal("Failed to read speaker names");
      }
    },

    async nameSpeaker(orgId, meetingId, key, name, source, at) {
      try {
        if (name === null) {
          await executor.execute(`DELETE FROM kg_meeting_speakers WHERE org_id = $1 AND meeting_id = $2 AND key = $3`, [orgId, meetingId, key]);
        } else {
          await executor.execute(
            `INSERT INTO kg_meeting_speakers (meeting_id, key, org_id, name, source, updated_at)
             SELECT $2, $3, $1, $4, $5, $6
             WHERE EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $1 AND id = $2 AND transcript_deleted_at IS NULL)
             ON CONFLICT (meeting_id, key) DO UPDATE SET
               name = excluded.name, source = excluded.source, updated_at = excluded.updated_at
             WHERE excluded.source = 'member' OR kg_meeting_speakers.source <> 'member'`,
            [orgId, meetingId, key, name, source, at.toISOString()],
          );
        }
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to name a speaker");
      }
    },

    async deleteTranscript(orgId, meetingId, at) {
      try {
        const results = await executeBatch(executor, deleteTranscriptStatements(orgId, meetingId, at));
        return { ok: true, value: (results[0]?.rowCount ?? 0) > 0 ? "deleted" : "unfinished" };
      } catch {
        return internal("Failed to delete the transcript");
      }
    },

    async getWorkspacePrefs(orgId) {
      try {
        const result = await executor.execute<{
          transcript_days: number | null; notice_required: number; notice_text: string | null;
          ai_notes: number; ai_chat: number; snapshots: number; transcript_sharing: string; hide_numbers: number; chat_depth: string | null;
        }>(
          `SELECT * FROM kg_workspace_prefs WHERE org_id = $1`,
          [orgId],
        );
        const row = result.rows[0];
        return {
          ok: true,
          value: {
            transcriptDays: row?.transcript_days ?? null,
            noticeRequired: Number(row?.notice_required ?? 0) === 1,
            noticeText: row?.notice_text ?? null,
            aiNotes: Number(row?.ai_notes ?? 1) === 1,
            aiChat: Number(row?.ai_chat ?? 1) === 1,
            snapshots: Number(row?.snapshots ?? 1) === 1,
            // A value this code does not know is read as the narrower one.
            transcriptSharing: (row?.transcript_sharing ?? "page") === "page" ? "page" : "recorder",
            hideNumbers: Number(row?.hide_numbers ?? 0) === 1,
            chatDepth: row?.chat_depth === "fast" || row?.chat_depth === "deep" ? row.chat_depth : null,
          },
        };
      } catch {
        return internal("Failed to read the workspace's meeting settings");
      }
    },

    async putWorkspacePrefs(orgId, patch, at, record = []) {
      const named: Array<[column: string, value: unknown]> = [];
      if (patch.transcriptDays !== undefined) named.push(["transcript_days", patch.transcriptDays]);
      if (patch.noticeRequired !== undefined) named.push(["notice_required", patch.noticeRequired ? 1 : 0]);
      if (patch.noticeText !== undefined) named.push(["notice_text", patch.noticeText]);
      if (patch.aiNotes !== undefined) named.push(["ai_notes", patch.aiNotes ? 1 : 0]);
      if (patch.aiChat !== undefined) named.push(["ai_chat", patch.aiChat ? 1 : 0]);
      if (patch.snapshots !== undefined) named.push(["snapshots", patch.snapshots ? 1 : 0]);
      if (patch.transcriptSharing !== undefined) named.push(["transcript_sharing", patch.transcriptSharing]);
      if (patch.hideNumbers !== undefined) named.push(["hide_numbers", patch.hideNumbers ? 1 : 0]);
      if (patch.chatDepth !== undefined) named.push(["chat_depth", patch.chatDepth]);
      if (named.length === 0) return { ok: true, value: undefined };
      const columns = [...named.map(([column]) => column), "updated_at"];
      try {
        await executeBatch(executor, [
          {
            text: `INSERT INTO kg_workspace_prefs (org_id, ${columns.join(", ")}) VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")})
                   ON CONFLICT (org_id) DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
            params: [orgId, ...named.map(([, value]) => value), at.toISOString()],
          },
          ...record,
        ]);
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to save the workspace's meeting settings");
      }
    },

    async listExpiredTranscripts(at, limit) {
      try {
        const result = await executor.execute<{ id: string; org_id: string }>(
          `SELECT m.id, m.org_id FROM kg_meetings m
           WHERE m.state IN ('ready', 'failed') AND m.transcript_deleted_at IS NULL AND m.ended_at IS NOT NULL
             AND julianday(m.ended_at) + ${TRANSCRIPT_DAYS} <= julianday($1)
           ORDER BY m.ended_at LIMIT $2`,
          [at.toISOString(), limit],
        );
        return { ok: true, value: result.rows.map((row) => ({ orgId: row.org_id as Uuid, meetingId: row.id as Uuid })) };
      } catch {
        return internal("Failed to list expired transcripts");
      }
    },
  };
}
