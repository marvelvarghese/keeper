// keeper-followup KX-2 (design §2): the drafts of follow-ups (kx_drafts,
// migration 810). Every read is one member's own.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface FollowUpRow {
  id: string;
  orgId: string;
  userId: string;
  pageId: string;
  recipients: string[];
  subject: string;
  body: string;
  source: "model" | "plain";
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
  /** The member's draft of a page that has not been sent; null when there is none or it is past its time. */
  ofPage(owner: FollowUpOwner, pageId: string, now: Date): Promise<FollowUpRow | null>;
  get(owner: FollowUpOwner, id: string, now: Date): Promise<FollowUpRow | null>;
  /** Puts it in the place of the draft the member had of that page. */
  replace(draft: FollowUpRow): Promise<void>;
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

function map(row: Row | undefined): FollowUpRow | null {
  if (!row) return null;
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    pageId: String(row.page_id),
    recipients: recipients(row.recipients),
    subject: String(row.subject),
    body: String(row.body),
    source: row.source === "model" ? "model" : "plain",
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
    expiresAt: new Date(String(row.expires_at)),
  };
}

const OWN = `org_id = $1 AND user_id = $2`;

export function createFollowUpsRepository(executor: SqlExecutor): FollowUpsRepository {
  return {
    async ofPage({ orgId, userId }, pageId, now) {
      const { rows } = await executor.execute<Row>(
        `SELECT * FROM kx_drafts WHERE ${OWN} AND page_id = $3 AND state = 'draft' AND expires_at > $4 ORDER BY created_at DESC, id LIMIT 1`,
        [orgId, userId, pageId, now.toISOString()],
      );
      return map(rows[0]);
    },

    async get({ orgId, userId }, id, now) {
      const { rows } = await executor.execute<Row>(`SELECT * FROM kx_drafts WHERE ${OWN} AND id = $3 AND expires_at > $4`, [orgId, userId, id, now.toISOString()]);
      return map(rows[0]);
    },

    async replace(d) {
      await executeBatch(executor, [
        { text: `DELETE FROM kx_drafts WHERE ${OWN} AND page_id = $3 AND state = 'draft'`, params: [d.orgId, d.userId, d.pageId] },
        {
          text: `INSERT INTO kx_drafts (org_id, user_id, id, page_id, recipients, subject, body, source, created_at, updated_at, expires_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          params: [d.orgId, d.userId, d.id, d.pageId, JSON.stringify(d.recipients), d.subject, d.body, d.source, d.createdAt.toISOString(), d.updatedAt.toISOString(), d.expiresAt.toISOString()],
        },
      ]);
    },

    async update({ orgId, userId }, id, change, now) {
      const { rows } = await executor.execute<Row>(
        `UPDATE kx_drafts SET recipients = COALESCE($4, recipients), subject = COALESCE($5, subject), body = COALESCE($6, body), updated_at = $7
          WHERE ${OWN} AND id = $3 AND state = 'draft' AND expires_at > $7
         RETURNING *`,
        [orgId, userId, id, change.recipients ? JSON.stringify(change.recipients) : null, change.subject ?? null, change.body ?? null, now.toISOString()],
      );
      return map(rows[0]);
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
