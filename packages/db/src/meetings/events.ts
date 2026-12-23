// The events a meeting appends (keeper-followup KX-1), for webhooks and
// automations. Each is one statement that goes in the batch of the change it
// reports, so neither lands without the other, and what it says is read by
// the database at that moment. No audit entry: the page's own is there.
//
// An event names the page and the meeting, never what was said nor who was
// invited: whoever receives it reads the page with their own access.

import type { KeeperEventType } from "@saas/contracts/keeper-events";
import type { SqlStatement } from "../d1/executor.js";
import { PAGE_CLOSED, PAGE_RESTRICTED } from "../pages/hidden.js";

export type MeetingEventType = Extract<KeeperEventType, `meeting.${string}`>;

/** Who did what an event reports, and in which request. */
export interface MeetingEventBy {
  actorType: string;
  actorId: string;
  requestId: string;
}

export interface MeetingEventInput {
  type: MeetingEventType;
  by: MeetingEventBy;
  /**
   * Which meetings, on `m` (kg_meetings) and `p` (its page). Its placeholders
   * start at `$6`. Name them on `m` itself: what is only inside an EXISTS has
   * every page of the workspace looked at.
   */
  where: string;
  params: unknown[];
  /** More of `data`: names, and SQL for their values, on `m` and the same params. */
  data?: Record<string, string>;
}

/** A public id's 32 hex digits. */
const hex = (column: string) => `replace(${column}, '-', '')`;
/** A version 4 UUID, one per row: one act can stop several meetings. */
const UUID = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

/** The length of the audio that arrived. */
const RECORDED_MS = `(SELECT COALESCE(SUM(c.duration_ms), 0) FROM kg_audio_chunks c WHERE c.org_id = m.org_id AND c.meeting_id = m.id)`;

/** `meeting.recording_stopped` for those of `where` being recorded; one never recorded has nothing to stop. */
export function recordingStopped(by: MeetingEventBy, where: string, params: unknown[]): SqlStatement {
  return meetingEventStatement({ type: "meeting.recording_stopped", by, where: `m.state = 'recording' AND ${where}`, params, data: { durationMs: RECORDED_MS } });
}

/**
 * One event for each meeting that `where` finds. Put it before the change
 * when `where` is how things were, after it when the change makes the row.
 */
export function meetingEventStatement({ type, by, where, params, data = {} }: MeetingEventInput): SqlStatement {
  const closed = PAGE_CLOSED("p.org_id", "p.id");
  const restricted = PAGE_RESTRICTED("p.org_id", "p.id");
  const more = Object.entries(data).map(([name, sql]) => `, '${name}', ${sql}`).join("");
  return {
    // The time is the database's, as it writes: a webhook run passes over what is stamped long before it is written.
    text: `INSERT INTO events_event_log
             (id, type, version, source, occurred_at, actor_type, actor_id, org_id,
              subject_kind, subject_id, subject_name, request_id, payload, redact_paths)
           SELECT ${UUID}, $1, 1, $2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), $3, $4, e.org_id, 'page', e.page_id,
                  CASE WHEN e.closed THEN 'In a teamspace' WHEN e.restricted THEN 'A restricted page' WHEN e.title = '' THEN 'Untitled' ELSE e.title END,
                  $5,
                  json_set(e.data, '$.title', CASE WHEN e.closed OR e.restricted THEN NULL ELSE e.title END),
                  '[]'
           FROM (
             SELECT m.org_id, m.page_id, p.title, ${closed} AS closed, ${restricted} AS restricted,
                    json_object('orgId', 'org_' || ${hex("m.org_id")}, 'meetingId', 'mtg_' || ${hex("m.id")}, 'pageId', 'pg_' || ${hex("m.page_id")}, 'title', NULL${more}) AS data
             FROM kg_meetings m JOIN kp_pages p ON p.org_id = m.org_id AND p.id = m.page_id
             WHERE ${where}
           ) e`,
    params: [type, "meetings-worker", by.actorType, by.actorId, by.requestId, ...params],
  };
}
