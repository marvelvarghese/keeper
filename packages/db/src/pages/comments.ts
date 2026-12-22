// Comments on a page's blocks (keeper-collab KC-6, design §5): kp_comments,
// migration 330. Every query is scoped by organization and page; who may do
// what is pages-worker's decision, not this module's.

import type { SqlExecutor } from "../d1/executor.js";
import type { PagesResult } from "./types.js";

type Row = Record<string, unknown>;

export interface Comment {
  id: string;
  orgId: string;
  pageId: string;
  blockId: string;
  threadId: string;
  /** `usr_…` or `agc_…`. */
  author: string;
  authorType: "user" | "agent";
  /** Empty once deleted. */
  body: string;
  /** On a thread's first comment only. */
  resolvedAt: Date | null;
  resolvedBy: string | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
}

export type CommentThreadState = "open" | "resolved" | "all";

export interface NewComment {
  id: string;
  orgId: string;
  pageId: string;
  blockId: string;
  /** The thread's first comment; the new comment's own id when it starts one. */
  threadId: string;
  author: string;
  authorType: "user" | "agent";
  body: string;
  createdAt: Date;
}

export interface CommentsRepository {
  /**
   * Up to `threadLimit` threads in that state (oldest first) and, of each, its
   * first `perThread` comments, oldest first — so no one thread can crowd the
   * others out. `threadCount` is how many threads matched in all.
   */
  listThreads(
    orgId: string,
    pageId: string,
    state: CommentThreadState,
    threadLimit: number,
    perThread: number,
  ): Promise<PagesResult<{ comments: Comment[]; counts: Map<string, number>; threadCount: number }>>;
  /** How many comments a thread holds, deleted ones included. */
  countInThread(orgId: string, pageId: string, threadId: string): Promise<PagesResult<number>>;
  getComment(orgId: string, pageId: string, id: string): Promise<PagesResult<Comment>>;
  insertComment(input: NewComment): Promise<PagesResult<Comment>>;
  /** A comment's new text; not_found when it is gone or deleted. */
  editComment(orgId: string, pageId: string, id: string, body: string, at: Date): Promise<PagesResult<Comment>>;
  /** Resolve (or reopen, with null) a thread through its first comment. */
  setResolved(orgId: string, pageId: string, threadId: string, by: string | null, at: Date | null): Promise<PagesResult<Comment>>;
  /** Keeps the row: body emptied, deleted_at set. */
  deleteComment(orgId: string, pageId: string, id: string, at: Date): Promise<PagesResult<Comment>>;
  /** Everyone who wrote in a thread and is not deleted-only: for replies' notices (KC-9). */
  threadAuthors(orgId: string, pageId: string, threadId: string): Promise<PagesResult<string[]>>;
}

function date(value: unknown): Date | null {
  return value === null || value === undefined ? null : new Date(String(value));
}

function mapComment(row: Row): Comment {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    pageId: String(row.page_id),
    blockId: String(row.block_id),
    threadId: String(row.thread_id),
    author: String(row.author),
    authorType: row.author_type === "agent" ? "agent" : "user",
    body: String(row.body),
    resolvedAt: date(row.resolved_at),
    resolvedBy: row.resolved_by == null ? null : String(row.resolved_by),
    editedAt: date(row.edited_at),
    deletedAt: date(row.deleted_at),
    createdAt: new Date(String(row.created_at)),
  };
}

const COLUMNS =
  "id, org_id, page_id, block_id, thread_id, author, author_type, body, resolved_at, resolved_by, edited_at, deleted_at, created_at";

function internal(message: string): PagesResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createCommentsRepository(executor: SqlExecutor): CommentsRepository {
  async function one(sql: string, params: unknown[], failure: string): Promise<PagesResult<Comment>> {
    try {
      const result = await executor.execute<Row>(sql, params);
      const row = result.rows[0];
      if (!row) return { ok: false, error: { kind: "not_found" } };
      return { ok: true, value: mapComment(row) };
    } catch {
      return internal(failure);
    }
  }

  return {
    async listThreads(orgId, pageId, state, threadLimit, perThread) {
      // Fixed SQL only: `state` picks one of three constant filters.
      const filter = state === "open" ? "AND resolved_at IS NULL" : state === "resolved" ? "AND resolved_at IS NOT NULL" : "";
      const cols = COLUMNS.split(", ").map((c) => `c.${c}`).join(", ");
      try {
        const result = await executor.execute<Row>(
          `WITH threads AS (
             SELECT id, created_at FROM kp_comments
             WHERE org_id = $1 AND page_id = $2 AND id = thread_id ${filter}
             ORDER BY created_at ASC, id ASC
             LIMIT $3
           ),
           ranked AS (
             SELECT ${cols},
                    ROW_NUMBER() OVER (PARTITION BY c.thread_id ORDER BY c.created_at ASC, c.id ASC) AS n,
                    COUNT(*) OVER (PARTITION BY c.thread_id) AS total,
                    t.created_at AS thread_created_at
             FROM kp_comments c JOIN threads t ON t.id = c.thread_id
             WHERE c.org_id = $1 AND c.page_id = $2
           )
           SELECT * FROM ranked WHERE n <= $4
           ORDER BY thread_created_at ASC, thread_id ASC, n ASC`,
          [orgId, pageId, Math.max(1, Math.floor(threadLimit)), Math.max(1, Math.floor(perThread))],
        );
        const counted = await executor.execute<Row>(
          `SELECT COUNT(*) AS n FROM kp_comments WHERE org_id = $1 AND page_id = $2 AND id = thread_id ${filter}`,
          [orgId, pageId],
        );
        const counts = new Map<string, number>();
        for (const row of result.rows) counts.set(String(row.thread_id), Number(row.total));
        return {
          ok: true,
          value: { comments: result.rows.map(mapComment), counts, threadCount: Number(counted.rows[0]?.n ?? 0) },
        };
      } catch {
        return internal("Failed to list comments");
      }
    },

    async countInThread(orgId, pageId, threadId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT COUNT(*) AS n FROM kp_comments WHERE org_id = $1 AND page_id = $2 AND thread_id = $3`,
          [orgId, pageId, threadId],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return internal("Failed to count comments");
      }
    },

    getComment(orgId, pageId, id) {
      return one(
        `SELECT ${COLUMNS} FROM kp_comments WHERE org_id = $1 AND page_id = $2 AND id = $3`,
        [orgId, pageId, id],
        "Failed to read comment",
      );
    },

    insertComment(input) {
      return one(
        `INSERT INTO kp_comments (id, org_id, page_id, block_id, thread_id, author, author_type, body, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${COLUMNS}`,
        [
          input.id,
          input.orgId,
          input.pageId,
          input.blockId,
          input.threadId,
          input.author,
          input.authorType,
          input.body,
          input.createdAt.toISOString(),
        ],
        "Failed to add comment",
      );
    },

    editComment(orgId, pageId, id, body, at) {
      return one(
        `UPDATE kp_comments SET body = $4, edited_at = $5
         WHERE org_id = $1 AND page_id = $2 AND id = $3 AND deleted_at IS NULL
         RETURNING ${COLUMNS}`,
        [orgId, pageId, id, body, at.toISOString()],
        "Failed to edit comment",
      );
    },

    setResolved(orgId, pageId, threadId, by, at) {
      return one(
        `UPDATE kp_comments SET resolved_at = $4, resolved_by = $5
         WHERE org_id = $1 AND page_id = $2 AND id = $3 AND thread_id = id
         RETURNING ${COLUMNS}`,
        [orgId, pageId, threadId, at ? at.toISOString() : null, by],
        "Failed to resolve thread",
      );
    },

    deleteComment(orgId, pageId, id, at) {
      return one(
        `UPDATE kp_comments SET body = '', deleted_at = COALESCE(deleted_at, $4)
         WHERE org_id = $1 AND page_id = $2 AND id = $3
         RETURNING ${COLUMNS}`,
        [orgId, pageId, id, at.toISOString()],
        "Failed to delete comment",
      );
    },

    async threadAuthors(orgId, pageId, threadId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT DISTINCT author FROM kp_comments
           WHERE org_id = $1 AND page_id = $2 AND thread_id = $3 AND deleted_at IS NULL`,
          [orgId, pageId, threadId],
        );
        return { ok: true, value: result.rows.map((r) => String(r.author)) };
      } catch {
        return internal("Failed to read thread authors");
      }
    },
  };
}
