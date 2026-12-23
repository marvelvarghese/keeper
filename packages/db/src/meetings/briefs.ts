// keeper-knowledge KE-6 (design §5): the points of a brief, one row for a
// member and a calendar event (kg_meeting_briefs, migration 720).

import type { SqlExecutor } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface StoredBrief {
  inviteHash: string;
  /** JSON, or null: being written, or that failed. */
  points: string | null;
  claimedAt: string;
}

export interface BriefKey {
  orgId: string;
  member: string;
  eventKey: string;
}

export interface MeetingBriefsRepository {
  get(key: BriefKey): Promise<StoredBrief | null>;
  /**
   * Takes the writing of these points on: true for one caller only. There is
   * something to write when the invite is new or changed, or when an earlier
   * try, begun before `retryBefore`, left none.
   */
  claim(key: BriefKey, inviteHash: string, startsAt: string, now: Date, retryBefore: Date): Promise<boolean>;
  /** Kept only while the invite is still the one they were written for. */
  save(key: BriefKey, inviteHash: string, points: string): Promise<void>;
  /** How often the model was asked for this member since then. */
  writesSince(orgId: string, member: string, since: Date): Promise<number>;
  deleteBefore(startsBefore: Date): Promise<void>;
}

export function createMeetingBriefsRepository(executor: SqlExecutor): MeetingBriefsRepository {
  return {
    async get({ orgId, member, eventKey }) {
      const { rows } = await executor.execute<Row>(
        `SELECT invite_hash, points, claimed_at FROM kg_meeting_briefs WHERE org_id = $1 AND member = $2 AND event_key = $3`,
        [orgId, member, eventKey],
      );
      const r = rows[0];
      return r ? { inviteHash: String(r.invite_hash), points: r.points == null ? null : String(r.points), claimedAt: String(r.claimed_at) } : null;
    },

    async claim({ orgId, member, eventKey }, inviteHash, startsAt, now, retryBefore) {
      const { rows } = await executor.execute<Row>(
        `INSERT INTO kg_meeting_briefs (org_id, member, event_key, invite_hash, points, starts_at, claimed_at, writes) VALUES ($1, $2, $3, $4, NULL, $5, $6, 1)
         ON CONFLICT (org_id, member, event_key) DO UPDATE SET invite_hash = excluded.invite_hash, points = NULL, starts_at = excluded.starts_at,
             claimed_at = excluded.claimed_at, writes = kg_meeting_briefs.writes + 1
          WHERE kg_meeting_briefs.invite_hash <> excluded.invite_hash OR (kg_meeting_briefs.points IS NULL AND kg_meeting_briefs.claimed_at < $7)
         RETURNING writes`,
        [orgId, member, eventKey, inviteHash, startsAt, now.toISOString(), retryBefore.toISOString()],
      );
      return rows.length > 0;
    },

    async save({ orgId, member, eventKey }, inviteHash, points) {
      await executor.execute(
        `UPDATE kg_meeting_briefs SET points = $5 WHERE org_id = $1 AND member = $2 AND event_key = $3 AND invite_hash = $4`,
        [orgId, member, eventKey, inviteHash, points],
      );
    },

    async writesSince(orgId, member, since) {
      const { rows } = await executor.execute<Row>(
        `SELECT COALESCE(SUM(writes), 0) AS n FROM kg_meeting_briefs WHERE org_id = $1 AND member = $2 AND claimed_at >= $3`,
        [orgId, member, since.toISOString()],
      );
      return Number(rows[0]?.n ?? 0);
    },

    async deleteBefore(startsBefore) {
      await executor.execute(`DELETE FROM kg_meeting_briefs WHERE starts_at < $1`, [startsBefore.toISOString()]);
    },
  };
}
