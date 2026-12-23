import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MeetingsResult } from "./types.js";

// Links for the people in a meeting (keeper-consent KW-2): see who records,
// and stop it for good. Tokens are known by their hash only.

/** Links one meeting can have: a new one is made each time the app has lost the last. */
export const PARTICIPANT_LINKS_MAX = 50;

export interface ParticipantLink {
  orgId: Uuid;
  meetingId: Uuid;
  /** The member the page names: a public subject id. */
  createdBy: string;
  /** When the recording began, or the link was made if nothing has arrived yet. */
  since: Date;
  /** The meeting is being recorded, as far as the server knows. */
  recording: boolean;
  /** Someone in the meeting stopped it, with this link or another of its links. */
  stoppedAt: Date | null;
}

export interface ParticipantLinksRepository {
  /** False when the meeting is not one that can be recorded now, or has its fill of links. */
  createLink(input: { tokenHash: string; orgId: Uuid; meetingId: Uuid; actor: string; at: Date }): Promise<MeetingsResult<boolean>>;
  findLink(tokenHash: string): Promise<MeetingsResult<ParticipantLink | null>>;
  /**
   * End the recording with a link, in one batch: the link is marked and the
   * meeting stops, both or neither. Null when the link is unknown or its
   * recording is over.
   */
  stopWithLink(tokenHash: string, at: Date): Promise<MeetingsResult<{ orgId: Uuid; meetingId: Uuid } | null>>;
}

/**
 * Whether someone in meeting `m` stopped its recording, as SQL. Another
 * meeting its maker has for the same calendar event is the same meeting:
 * making a second one does not start over.
 */
export const PARTICIPANT_STOPPED = `(
    EXISTS (SELECT 1 FROM kw_session_links l WHERE l.org_id = m.org_id AND l.meeting_id = m.id AND l.stopped_at IS NOT NULL)
    OR (m.calendar_event_key IS NOT NULL AND EXISTS (
      SELECT 1 FROM kg_meetings o JOIN kw_session_links l ON l.org_id = o.org_id AND l.meeting_id = o.id AND l.stopped_at IS NOT NULL
      WHERE o.org_id = m.org_id AND o.created_by = m.created_by AND o.calendar_event_key = m.calendar_event_key))
  )`;

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

const OPEN = `m.state IN ('idle', 'recording')`;

export function createParticipantLinksRepository(executor: SqlExecutor): ParticipantLinksRepository {
  return {
    async createLink({ tokenHash, orgId, meetingId, actor, at }) {
      try {
        const result = await executor.execute(
          `INSERT INTO kw_session_links (token_hash, org_id, meeting_id, created_by, created_at)
           SELECT $1, $2, $3, $4, $5
           WHERE EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = $2 AND m.id = $3 AND ${OPEN} AND NOT ${PARTICIPANT_STOPPED})
             AND (SELECT COUNT(*) FROM kw_session_links WHERE org_id = $2 AND meeting_id = $3) < $6
           RETURNING meeting_id`,
          [tokenHash, orgId, meetingId, actor, at.toISOString(), PARTICIPANT_LINKS_MAX],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to make a participant link");
      }
    },

    async findLink(tokenHash) {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT k.org_id, k.meeting_id, k.created_by, COALESCE(m.started_at, k.created_at) AS since, ${OPEN} AS recording,
             (SELECT MIN(l.stopped_at) FROM kw_session_links l WHERE l.org_id = k.org_id AND l.meeting_id = k.meeting_id) AS stopped_at
           FROM kw_session_links k
           JOIN kg_meetings m ON m.org_id = k.org_id AND m.id = k.meeting_id
           WHERE k.token_hash = $1`,
          [tokenHash],
        );
        const row = result.rows[0];
        if (!row) return { ok: true, value: null };
        return {
          ok: true,
          value: {
            orgId: String(row.org_id) as Uuid,
            meetingId: String(row.meeting_id) as Uuid,
            createdBy: String(row.created_by),
            since: new Date(String(row.since)),
            recording: Number(row.recording) === 1,
            stoppedAt: row.stopped_at ? new Date(String(row.stopped_at)) : null,
          },
        };
      } catch {
        return internal("Failed to read a participant link");
      }
    },

    async stopWithLink(tokenHash, at) {
      const now = at.toISOString();
      try {
        const [marked] = await executeBatch(executor, [
          {
            text: `UPDATE kw_session_links SET stopped_at = $2
                   WHERE token_hash = $1 AND stopped_at IS NULL
                     AND EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = kw_session_links.org_id AND m.id = kw_session_links.meeting_id AND ${OPEN})
                   RETURNING org_id, meeting_id`,
            params: [tokenHash, now],
          },
          {
            text: `UPDATE kg_meetings SET state = 'transcribing', ended_at = $2, updated_at = $2
                   WHERE state IN ('idle', 'recording')
                     AND EXISTS (SELECT 1 FROM kw_session_links l
                                 WHERE l.token_hash = $1 AND l.stopped_at = $2 AND l.org_id = kg_meetings.org_id AND l.meeting_id = kg_meetings.id)`,
            params: [tokenHash, now],
          },
        ]);
        const row = marked?.rows[0] as { org_id?: unknown; meeting_id?: unknown } | undefined;
        return { ok: true, value: row ? { orgId: String(row.org_id) as Uuid, meetingId: String(row.meeting_id) as Uuid } : null };
      } catch {
        return internal("Failed to stop the recording");
      }
    },
  };
}
