import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { recordingStopped, type MeetingEventBy } from "./events.js";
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
  /** When something of it last arrived; `since` when nothing has. */
  heardAt: Date;
  /** The meeting is being recorded, as far as the server knows. */
  recording: boolean;
  /** KY-1: pictures of what is shown are kept too: there is one. */
  pictures: boolean;
  /** Someone in the meeting stopped it, with this link or another of its links. */
  stoppedAt: Date | null;
}

export interface ParticipantLinksRepository {
  /** False when the meeting is not one that can be recorded now, or has its fill of links. */
  createLink(input: { tokenHash: string; orgId: Uuid; meetingId: Uuid; actor: string; at: Date }): Promise<MeetingsResult<boolean>>;
  findLink(tokenHash: string): Promise<MeetingsResult<ParticipantLink | null>>;
  /**
   * End the recording with a link, in one batch: the link is marked and the
   * meeting stops, both or neither, and with it any other its maker has open
   * for the same calendar event. Answers those that stopped; none when the
   * link is unknown or its recording is over.
   */
  stopWithLink(tokenHash: string, at: Date, by: MeetingEventBy): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid }>>>;
}

/** Meeting `o` is `m`, or another its maker has for the same calendar event. */
const SAME_MEETING = `o.org_id = m.org_id AND o.created_by = m.created_by AND o.calendar_event_key = m.calendar_event_key`;

/**
 * Whether someone in meeting `m` stopped its recording, as SQL. Another
 * meeting its maker has for the same calendar event is the same meeting:
 * making a second one does not start over. CROSS JOIN fixes the order: the
 * event's few meetings, then their links, not every stop the workspace had.
 */
export const PARTICIPANT_STOPPED = `(
    EXISTS (SELECT 1 FROM kw_session_links l WHERE l.org_id = m.org_id AND l.meeting_id = m.id AND l.stopped_at IS NOT NULL)
    OR (m.calendar_event_key IS NOT NULL AND EXISTS (
      SELECT 1 FROM kg_meetings o CROSS JOIN kw_session_links l ON l.org_id = o.org_id AND l.meeting_id = o.id AND l.stopped_at IS NOT NULL
      WHERE ${SAME_MEETING}))
  )`;

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

/** The meetings a link stops, once it is marked with the time. Two halves: an OR would look at every meeting of the workspace. */
const withLink = (token: string, at: string) => `
  SELECT l.meeting_id FROM kw_session_links l WHERE l.token_hash = ${token} AND l.stopped_at = ${at}
  UNION
  SELECT o.id FROM kw_session_links l
  JOIN kg_meetings m ON m.org_id = l.org_id AND m.id = l.meeting_id
  JOIN kg_meetings o ON ${SAME_MEETING}
  WHERE l.token_hash = ${token} AND l.stopped_at = ${at}`;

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
          `SELECT k.org_id, k.meeting_id, k.created_by, COALESCE(m.started_at, k.created_at) AS since,
             (SELECT MAX(c.received_at) FROM kg_audio_chunks c WHERE c.org_id = k.org_id AND c.meeting_id = k.meeting_id) AS heard_at,
             (${OPEN} AND NOT ${PARTICIPANT_STOPPED}) AS recording,
             EXISTS (SELECT 1 FROM kg_snapshots s WHERE s.org_id = k.org_id AND s.meeting_id = k.meeting_id AND s.deleted_at IS NULL) AS pictures,
             (SELECT MIN(l.stopped_at) FROM kg_meetings o CROSS JOIN kw_session_links l ON l.org_id = o.org_id AND l.meeting_id = o.id
               WHERE o.org_id = m.org_id AND (o.id = m.id OR (${SAME_MEETING}))) AS stopped_at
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
            heardAt: new Date(Math.max(Date.parse(String(row.since)), row.heard_at ? Date.parse(String(row.heard_at)) : 0)),
            recording: Number(row.recording) === 1,
            pictures: Number(row.pictures) === 1,
            stoppedAt: row.stopped_at ? new Date(String(row.stopped_at)) : null,
          },
        };
      } catch {
        return internal("Failed to read a participant link");
      }
    },

    async stopWithLink(tokenHash, at, by) {
      const now = at.toISOString();
      try {
        const [, , stopped] = await executeBatch(executor, [
          {
            text: `UPDATE kw_session_links SET stopped_at = $2
                   WHERE token_hash = $1 AND stopped_at IS NULL
                     AND EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = kw_session_links.org_id AND m.id = kw_session_links.meeting_id AND ${OPEN})`,
            params: [tokenHash, now],
          },
          recordingStopped(by, `m.id IN (${withLink("$6", "$7")})`, [tokenHash, now]),
          {
            text: `UPDATE kg_meetings SET state = 'transcribing', ended_at = $2, updated_at = $2
                   WHERE state IN ('idle', 'recording')
                     AND id IN (${withLink("$1", "$2")})
                   RETURNING org_id, id`,
            params: [tokenHash, now],
          },
        ]);
        const rows = (stopped?.rows ?? []) as Array<{ org_id: unknown; id: unknown }>;
        return { ok: true, value: rows.map((row) => ({ orgId: String(row.org_id) as Uuid, meetingId: String(row.id) as Uuid })) };
      } catch {
        return internal("Failed to stop the recording");
      }
    },
  };
}
