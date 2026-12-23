// keeper-knowledge KE-2 (design §2): which meetings have been read for the
// member's people and companies (kg_meeting_fills, migration 690).

import type { SqlExecutor } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface MeetingToFill {
  id: string;
  orgId: string;
  pageId: string;
  createdBy: string;
  endedAt: string;
  /** As stored; meetings-worker checks its shape. */
  calendarEvent: string;
  past: boolean;
  tries: number;
}

export type FillState = "waiting" | "done" | "off" | "failed";

/** A recording that is over, of a calendar event, by a person. */
const FINISHED = `m.state IN ('ready', 'failed') AND m.ended_at IS NOT NULL AND m.calendar_event IS NOT NULL AND m.created_by LIKE 'usr_%'`;
const LIVE_PAGE = `EXISTS (SELECT 1 FROM kp_pages p WHERE p.org_id = m.org_id AND p.id = m.page_id AND p.trashed_at IS NULL)`;

export interface MeetingFillsRepository {
  /** Meetings (or `only` that one) to read now: ended since `since` and never asked about, or waiting for another try. */
  due(since: Date, now: Date, limit: number, only?: string): Promise<MeetingToFill[]>;
  record(meeting: Pick<MeetingToFill, "id" | "orgId" | "past">, state: FillState, tries: number, nextAt: Date, now: Date): Promise<void>;
  /** The member's own: past meetings they could still use, and those waiting. */
  counts(orgId: string, member: string): Promise<{ past: number; waiting: number }>;
  /** The member said yes: every past meeting of theirs that has not been read is waiting. */
  usePast(orgId: string, member: string, now: Date): Promise<void>;
}

export function createMeetingFillsRepository(executor: SqlExecutor): MeetingFillsRepository {
  return {
    async due(since, now, limit, only) {
      const one = only ? " AND m.id = $3" : "";
      const select = `SELECT m.id, m.org_id, m.page_id, m.created_by, m.ended_at, m.calendar_event, f.past, f.tries FROM kg_meetings m`;
      // New ones first: a member's years of past meetings do not hold up everyone's today. Some room is kept for those that wait.
      const fresh = await executor.execute<Row>(
        `${select} LEFT JOIN kg_meeting_fills f ON f.meeting_id = m.id WHERE f.meeting_id IS NULL AND m.ended_at >= $1 AND ${FINISHED}${one} ORDER BY m.ended_at LIMIT $2`,
        [since.toISOString(), Math.ceil(limit * 0.75), ...(only ? [only] : [])],
      );
      const waiting = await executor.execute<Row>(
        `${select} JOIN kg_meeting_fills f ON f.meeting_id = m.id WHERE f.state = 'waiting' AND f.next_at <= $1 AND ${FINISHED}${one} ORDER BY f.past, f.next_at LIMIT $2`,
        [now.toISOString(), limit - fresh.rows.length, ...(only ? [only] : [])],
      );
      return [...fresh.rows, ...waiting.rows].map((r) => ({
        id: String(r.id),
        orgId: String(r.org_id),
        pageId: String(r.page_id),
        createdBy: String(r.created_by),
        endedAt: String(r.ended_at),
        calendarEvent: String(r.calendar_event),
        past: Number(r.past ?? 0) === 1,
        tries: Number(r.tries ?? 0),
      }));
    },

    async record(meeting, state, tries, nextAt, now) {
      await executor.execute(
        `INSERT INTO kg_meeting_fills (meeting_id, org_id, state, past, tries, next_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (meeting_id) DO UPDATE SET state = excluded.state, past = excluded.past, tries = excluded.tries, next_at = excluded.next_at, updated_at = excluded.updated_at
          WHERE NOT (kg_meeting_fills.past = 1 AND excluded.past = 0)`,
        [meeting.id, meeting.orgId, state, meeting.past ? 1 : 0, tries, nextAt.toISOString(), now.toISOString()],
      );
    },

    async counts(orgId, member) {
      const { rows } = await executor.execute<Row>(
        `SELECT SUM(CASE WHEN f.meeting_id IS NULL OR f.state IN ('off', 'failed') THEN 1 ELSE 0 END) AS past, SUM(CASE WHEN f.state = 'waiting' THEN 1 ELSE 0 END) AS waiting
           FROM kg_meetings m LEFT JOIN kg_meeting_fills f ON f.meeting_id = m.id
          WHERE m.org_id = $1 AND m.created_by = $2 AND ${FINISHED} AND ${LIVE_PAGE}`,
        [orgId, member],
      );
      return { past: Number(rows[0]?.past ?? 0), waiting: Number(rows[0]?.waiting ?? 0) };
    },

    async usePast(orgId, member, now) {
      await executor.execute(
        `INSERT INTO kg_meeting_fills (meeting_id, org_id, state, past, tries, next_at, updated_at)
         SELECT m.id, m.org_id, 'waiting', 1, 0, $3, $3 FROM kg_meetings m
          WHERE m.org_id = $1 AND m.created_by = $2 AND ${FINISHED} AND ${LIVE_PAGE}
         ON CONFLICT (meeting_id) DO UPDATE SET state = 'waiting', past = 1, tries = 0, next_at = excluded.next_at, updated_at = excluded.updated_at
          WHERE kg_meeting_fills.state IN ('off', 'failed')`,
        [orgId, member, now.toISOString()],
      );
    },
  };
}
