// keeper-followup KX-2 (design §2): the drafts of follow-ups (kx_drafts,
// migrations 810 and 850). Every read is one member's own.

import { FOLLOW_UP_LIMITS } from "@saas/contracts/follow-ups";
import { executeBatch, type SqlExecutor } from "../d1/executor.js";

type Row = Record<string, unknown>;

export type FollowUpState = "draft" | "sending" | "unknown" | "sent";

/** Longer than any send takes: whatever was sending it is gone. */
export const SENDING_STALE_MS = 3 * 60_000;
const SENT_SHOWN = 5;

export interface FollowUpRow {
  id: string;
  orgId: string;
  userId: string;
  pageId: string;
  recipients: string[];
  subject: string;
  body: string;
  source: "model" | "plain";
  state: FollowUpState;
  sendingAt: Date | null;
  sentAt: Date | null;
  sentVia: "google" | "microsoft" | null;
  sentFrom: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

/** Whose drafts: the workspace's UUID and the member's public id. */
export interface FollowUpOwner {
  orgId: string;
  userId: string;
}

export interface FollowUpsRepository {
  /** The member's draft of a page, unless it is known to have been sent; null when there is none or it is past its time. */
  ofPage(owner: FollowUpOwner, pageId: string, now: Date): Promise<FollowUpRow | null>;
  get(owner: FollowUpOwner, id: string, now: Date): Promise<FollowUpRow | null>;
  /** Puts it in the place of the draft the member had of that page. False, and nothing done, while that one is being sent or may have been. */
  replace(draft: FollowUpRow): Promise<boolean>;
  /** What they sent from the page, the latest first. */
  sentFrom(owner: FollowUpOwner, pageId: string, now: Date): Promise<FollowUpRow[]>;
  /** KX-3: one caller gets it, and only as it was at `updatedAt`. */
  beginSend(owner: FollowUpOwner, id: string, updatedAt: Date, by: { via: "google" | "microsoft"; from: string }, now: Date): Promise<FollowUpRow | null>;
  /** What came of the send that began at `sendingAt`. */
  endSend(owner: FollowUpOwner, id: string, sendingAt: Date, state: "sent" | "draft" | "unknown", now: Date): Promise<FollowUpRow | null>;
  /** The member's word on one whose fate was not known. */
  settle(owner: FollowUpOwner, id: string, sent: boolean, now: Date): Promise<FollowUpRow | null>;
  update(owner: FollowUpOwner, id: string, change: { recipients?: string[]; subject?: string; body?: string }, now: Date): Promise<FollowUpRow | null>;
  delete(owner: FollowUpOwner, id: string): Promise<boolean>;
  /** The sweeper's: those past their time, and those whose page is gone for good. */
  deleteOld(now: Date): Promise<number>;
}

function recipients(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

const date = (v: unknown) => (v == null ? null : new Date(String(v)));

function map(row: Row | undefined, now: Date): FollowUpRow | null {
  if (!row) return null;
  const sendingAt = date(row.sending_at);
  const stale = row.state === "sending" && (!sendingAt || now.getTime() - sendingAt.getTime() >= SENDING_STALE_MS);
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    pageId: String(row.page_id),
    recipients: recipients(row.recipients),
    subject: String(row.subject),
    body: String(row.body),
    source: row.source === "model" ? "model" : "plain",
    state: stale ? "unknown" : (String(row.state) as FollowUpState),
    sendingAt,
    sentAt: date(row.sent_at),
    sentVia: row.sent_via == null ? null : row.sent_via === "microsoft" ? "microsoft" : "google",
    sentFrom: row.sent_from == null ? null : String(row.sent_from),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
    expiresAt: new Date(String(row.expires_at)),
  };
}

const KEEP_MS = FOLLOW_UP_LIMITS.days * 24 * 60 * 60_000;
const OWN = `org_id = $1 AND user_id = $2`;

export function createFollowUpsRepository(executor: SqlExecutor): FollowUpsRepository {
  return {
    async ofPage({ orgId, userId }, pageId, now) {
      const { rows } = await executor.execute<Row>(
        `SELECT * FROM kx_drafts WHERE ${OWN} AND page_id = $3 AND state <> 'sent' AND expires_at > $4 ORDER BY created_at DESC, id LIMIT 1`,
        [orgId, userId, pageId, now.toISOString()],
      );
      return map(rows[0], now);
    },

    async get({ orgId, userId }, id, now) {
      const { rows } = await executor.execute<Row>(`SELECT * FROM kx_drafts WHERE ${OWN} AND id = $3 AND expires_at > $4`, [orgId, userId, id, now.toISOString()]);
      return map(rows[0], now);
    },

    async replace(d) {
      const done = await executeBatch(executor, [
        { text: `DELETE FROM kx_drafts WHERE ${OWN} AND page_id = $3 AND state = 'draft'`, params: [d.orgId, d.userId, d.pageId] },
        {
          text: `INSERT INTO kx_drafts (org_id, user_id, id, page_id, recipients, subject, body, source, created_at, updated_at, expires_at)
                 SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
                  WHERE NOT EXISTS (SELECT 1 FROM kx_drafts WHERE ${OWN} AND page_id = $4 AND state IN ('sending', 'unknown') AND expires_at > $9)
                 RETURNING id`,
          params: [d.orgId, d.userId, d.id, d.pageId, JSON.stringify(d.recipients), d.subject, d.body, d.source, d.createdAt.toISOString(), d.updatedAt.toISOString(), d.expiresAt.toISOString()],
        },
      ]);
      return (done[1]?.rowCount ?? 0) > 0;
    },

    async sentFrom({ orgId, userId }, pageId, now) {
      const { rows } = await executor.execute<Row>(`SELECT * FROM kx_drafts WHERE ${OWN} AND page_id = $3 AND state = 'sent' AND expires_at > $4 ORDER BY sent_at DESC, id LIMIT ${SENT_SHOWN}`, [orgId, userId, pageId, now.toISOString()]);
      return rows.map((r) => map(r, now)!);
    },

    async beginSend({ orgId, userId }, id, updatedAt, { via, from }, now) {
      const { rows } = await executor.execute<Row>(
        `UPDATE kx_drafts SET state = 'sending', sending_at = $5, sent_via = $6, sent_from = $7
          WHERE ${OWN} AND id = $3 AND state = 'draft' AND updated_at = $4 AND expires_at > $5
         RETURNING *`,
        [orgId, userId, id, updatedAt.toISOString(), now.toISOString(), via, from],
      );
      return map(rows[0], now);
    },

    async endSend({ orgId, userId }, id, sendingAt, state, now) {
      const { rows } = await executor.execute<Row>(
        `UPDATE kx_drafts SET state = $5, sent_at = CASE WHEN $5 = 'sent' THEN $6 END, expires_at = CASE WHEN $5 = 'sent' THEN $7 ELSE expires_at END
          WHERE ${OWN} AND id = $3 AND state = 'sending' AND sending_at = $4
         RETURNING *`,
        [orgId, userId, id, sendingAt.toISOString(), state, now.toISOString(), new Date(now.getTime() + KEEP_MS).toISOString()],
      );
      return map(rows[0], now);
    },

    async settle({ orgId, userId }, id, sent, now) {
      const { rows } = await executor.execute<Row>(
        `UPDATE kx_drafts SET state = CASE WHEN $4 = 1 THEN 'sent' ELSE 'draft' END, sent_at = CASE WHEN $4 = 1 THEN sending_at END, expires_at = $6
          WHERE ${OWN} AND id = $3 AND expires_at > $7 AND (state = 'unknown' OR (state = 'sending' AND sending_at <= $5))
         RETURNING *`,
        [orgId, userId, id, sent ? 1 : 0, new Date(now.getTime() - SENDING_STALE_MS).toISOString(), new Date(now.getTime() + KEEP_MS).toISOString(), now.toISOString()],
      );
      return map(rows[0], now);
    },

    async update({ orgId, userId }, id, change, now) {
      const { rows } = await executor.execute<Row>(
        `UPDATE kx_drafts SET recipients = COALESCE($4, recipients), subject = COALESCE($5, subject), body = COALESCE($6, body), updated_at = $7
          WHERE ${OWN} AND id = $3 AND state = 'draft' AND expires_at > $7
         RETURNING *`,
        [orgId, userId, id, change.recipients ? JSON.stringify(change.recipients) : null, change.subject ?? null, change.body ?? null, now.toISOString()],
      );
      return map(rows[0], now);
    },

    async delete({ orgId, userId }, id) {
      const { rows } = await executor.execute<Row>(`DELETE FROM kx_drafts WHERE ${OWN} AND id = $3 AND state = 'draft' RETURNING id`, [orgId, userId, id]);
      return rows.length > 0;
    },

    async deleteOld(now) {
      const { rows } = await executor.execute<Row>(
        `DELETE FROM kx_drafts WHERE expires_at <= $1 OR NOT EXISTS (SELECT 1 FROM kp_pages p WHERE p.org_id = kx_drafts.org_id AND p.id = kx_drafts.page_id) RETURNING id`,
        [now.toISOString()],
      );
      return rows.length;
    },
  };
}
