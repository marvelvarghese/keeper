import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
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

export interface TranscriptRepository {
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
   * Delete a meeting's transcript: its segments, its speakers' names and its
   * place in the search index, in one batch. The page and its notes stay.
   */
  deleteTranscript(orgId: Uuid, meetingId: Uuid, at: Date): Promise<MeetingsResult<DeleteTranscriptOutcome>>;
  /** KV-6: days the workspace keeps transcripts; null keeps them. */
  getWorkspaceTranscriptDays(orgId: Uuid): Promise<MeetingsResult<number | null>>;
  setWorkspaceTranscriptDays(orgId: Uuid, days: number | null, at: Date): Promise<MeetingsResult<void>>;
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
  ];
}

export function createTranscriptRepository(executor: SqlExecutor): TranscriptRepository {
  return {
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

    async getWorkspaceTranscriptDays(orgId) {
      try {
        const result = await executor.execute<{ transcript_days: number | null }>(`SELECT transcript_days FROM kg_workspace_prefs WHERE org_id = $1`, [orgId]);
        return { ok: true, value: result.rows[0]?.transcript_days ?? null };
      } catch {
        return internal("Failed to read the workspace's transcript retention");
      }
    },

    async setWorkspaceTranscriptDays(orgId, days, at) {
      try {
        await executor.execute(
          `INSERT INTO kg_workspace_prefs (org_id, transcript_days, updated_at) VALUES ($1, $2, $3)
           ON CONFLICT (org_id) DO UPDATE SET transcript_days = excluded.transcript_days, updated_at = excluded.updated_at`,
          [orgId, days, at.toISOString()],
        );
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to save the workspace's transcript retention");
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
