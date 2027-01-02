// Keeper's own inbox (keeper-collab KC-9, design §7): kp_inbox_items,
// migration 350. Every query is scoped by organization and the reader's own
// user id; who gets an item is pages-worker's decision.

import type { SqlExecutor } from "../d1/executor.js";
import type { PagesResult } from "./types.js";

type Row = Record<string, unknown>;

export type InboxKind = "mention" | "comment" | "reply" | "reminder" | "automation" | "notes";
export type InboxFilter = "unread" | "all" | "archived";

export interface InboxItem {
  id: string;
  kind: InboxKind;
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
  blockId: string;
  commentId: string | null;
  actor: string;
  actorType: string;
  /** The comment's words, or the block's text; empty when gone. */
  snippet: string;
  createdAt: Date;
  readAt: Date | null;
  archivedAt: Date | null;
}

export interface NewInboxItem {
  id: string;
  userId: string;
  kind: InboxKind;
  blockId: string;
  commentId: string | null;
}

export interface InboxRepository {
  /** Newest first; `before` pages by (created_at, id). Items of pages in the trash or gone are left out. */
  list(
    orgId: string,
    userId: string,
    filter: InboxFilter,
    limit: number,
    before?: { createdAt: string; id: string },
  ): Promise<PagesResult<InboxItem[]>>;
  /** The unread items by page: whether the member may open each is the caller's to ask (KR-28). */
  unreadByPage(orgId: string, userId: string): Promise<PagesResult<Array<{ pageId: string; count: number }>>>;
  /** Only the reader's own item; not_found otherwise. */
  update(
    orgId: string,
    userId: string,
    id: string,
    change: { read?: boolean; archived?: boolean },
    at: Date,
  ): Promise<PagesResult<InboxItem>>;
  readAll(orgId: string, userId: string, at: Date): Promise<PagesResult<number>>;
  /** Items for one comment: one per recipient. */
  insert(
    orgId: string,
    pageId: string,
    actor: string,
    actorType: string,
    at: Date,
    items: NewInboxItem[],
  ): Promise<PagesResult<number>>;
}

function date(value: unknown): Date | null {
  return value === null || value === undefined ? null : new Date(String(value));
}

function snippetOf(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

function mapItem(row: Row): InboxItem {
  const kind: InboxKind = row.kind === "comment" || row.kind === "reply" || row.kind === "reminder" || row.kind === "automation" || row.kind === "notes" ? row.kind : "mention";
  return {
    id: String(row.id),
    kind,
    pageId: String(row.page_id),
    pageTitle: row.page_title == null ? "" : String(row.page_title),
    pageIcon: row.page_icon == null ? null : String(row.page_icon),
    blockId: String(row.block_id),
    commentId: row.comment_id == null ? null : String(row.comment_id),
    actor: String(row.actor),
    actorType: String(row.actor_type),
    snippet: snippetOf(kind === "automation" ? row.message : kind === "mention" ? row.block_text : row.comment_deleted ? "" : row.comment_body),
    createdAt: new Date(String(row.created_at)),
    readAt: date(row.read_at),
    archivedAt: date(row.archived_at),
  };
}

const SELECT = `SELECT i.id, i.kind, i.page_id, i.block_id, i.comment_id, i.actor, i.actor_type, i.created_at,
       i.read_at, i.archived_at, i.message,
       p.title AS page_title, p.icon AS page_icon,
       c.body AS comment_body, c.deleted_at AS comment_deleted,
       b.text AS block_text
  FROM kp_inbox_items i
  JOIN kp_pages p ON p.id = i.page_id AND p.org_id = i.org_id AND p.trashed_at IS NULL
  LEFT JOIN kp_comments c ON c.id = i.comment_id AND c.org_id = i.org_id
  LEFT JOIN kp_blocks b ON b.page_id = i.page_id AND b.id = i.block_id`;

function internal(message: string): PagesResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createInboxRepository(executor: SqlExecutor): InboxRepository {
  return {
    async list(orgId, userId, filter, limit, before) {
      const where =
        filter === "unread"
          ? "AND i.archived_at IS NULL AND i.read_at IS NULL"
          : filter === "archived"
            ? "AND i.archived_at IS NOT NULL"
            : "AND i.archived_at IS NULL";
      const params: unknown[] = [orgId, userId, Math.max(1, Math.floor(limit))];
      let older = "";
      if (before) {
        params.push(before.createdAt, before.id);
        older = "AND (i.created_at < $4 OR (i.created_at = $4 AND i.id < $5))";
      }
      try {
        const result = await executor.execute<Row>(
          `${SELECT}
           WHERE i.org_id = $1 AND i.user_id = $2 ${where} ${older}
           ORDER BY i.created_at DESC, i.id DESC
           LIMIT $3`,
          params,
        );
        return { ok: true, value: result.rows.map(mapItem) };
      } catch {
        return internal("Failed to list the inbox");
      }
    },

    async unreadByPage(orgId, userId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT i.page_id, COUNT(*) AS n FROM kp_inbox_items i
           JOIN kp_pages p ON p.id = i.page_id AND p.org_id = i.org_id AND p.trashed_at IS NULL
           WHERE i.org_id = $1 AND i.user_id = $2 AND i.read_at IS NULL AND i.archived_at IS NULL
           GROUP BY i.page_id`,
          [orgId, userId],
        );
        return { ok: true, value: result.rows.map((r) => ({ pageId: String(r.page_id), count: Number(r.n) })) };
      } catch {
        return internal("Failed to count the inbox");
      }
    },

    async update(orgId, userId, id, change, at) {
      const sets: string[] = [];
      const params: unknown[] = [orgId, userId, id];
      if (change.read !== undefined) {
        params.push(change.read ? at.toISOString() : null);
        sets.push(`read_at = $${params.length}`);
      }
      if (change.archived !== undefined) {
        params.push(change.archived ? at.toISOString() : null);
        sets.push(`archived_at = $${params.length}`);
      }
      try {
        if (sets.length > 0) {
          const updated = await executor.execute<Row>(
            `UPDATE kp_inbox_items SET ${sets.join(", ")} WHERE org_id = $1 AND user_id = $2 AND id = $3 RETURNING id`,
            params,
          );
          if (updated.rows.length === 0) return { ok: false, error: { kind: "not_found" } };
        }
        const result = await executor.execute<Row>(`${SELECT} WHERE i.org_id = $1 AND i.user_id = $2 AND i.id = $3`, [
          orgId,
          userId,
          id,
        ]);
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapItem(row) };
      } catch {
        return internal("Failed to update the inbox item");
      }
    },

    async readAll(orgId, userId, at) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kp_inbox_items SET read_at = $3
           WHERE org_id = $1 AND user_id = $2 AND read_at IS NULL AND archived_at IS NULL
           RETURNING id`,
          [orgId, userId, at.toISOString()],
        );
        return { ok: true, value: result.rows.length };
      } catch {
        return internal("Failed to mark the inbox read");
      }
    },

    async insert(orgId, pageId, actor, actorType, at, items) {
      if (items.length === 0) return { ok: true, value: 0 };
      try {
        const result = await executor.execute(
          `INSERT INTO kp_inbox_items (id, org_id, user_id, kind, page_id, block_id, comment_id, actor, actor_type, created_at)
           SELECT json_extract(j.value, '$.id'), $1, json_extract(j.value, '$.userId'), json_extract(j.value, '$.kind'), $2,
                  json_extract(j.value, '$.blockId'), json_extract(j.value, '$.commentId'), $3, $4, $5
           FROM json_each($6) AS j`,
          [orgId, pageId, actor, actorType, at.toISOString(), JSON.stringify(items)],
        );
        return { ok: true, value: result.rowCount ?? items.length };
      } catch {
        return internal("Failed to write inbox items");
      }
    },
  };
}
