// keeper-blocks KB-7: reminders on date mentions (design 2.7).
//
// kp_reminders is derived from page documents. Each merge of a page rebuilds
// its part in the merge batch (`reminderStatements`): the reminders the
// merging actor set are upserted (nobody sets one for someone else), and the
// page's scheduled reminders no longer in the document are cancelled. The
// document stays the one source: delete the mention and its reminder goes.

import type { SqlExecutor, SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { PagesResult } from "./types.js";

/** A send failing this many times leaves the reminder `failed`. */
export const REMINDER_MAX_ATTEMPTS = 5;

export interface DocReminder {
  id: string;
  userId: string;
  /** ISO, UTC. */
  dueAt: string;
  blockId: string;
}

export interface StoredReminder {
  id: string;
  orgId: Uuid;
  pageId: Uuid;
  blockId: string;
  userId: string;
  dueAt: string;
  status: string;
  attempts: number;
}

type Row = Record<string, unknown>;

function mapReminder(r: Row): StoredReminder {
  return {
    id: String(r.id),
    orgId: String(r.org_id) as Uuid,
    pageId: String(r.page_id) as Uuid,
    blockId: String(r.block_id),
    userId: String(r.user_id),
    dueAt: String(r.due_at),
    status: String(r.status),
    attempts: Number(r.attempts ?? 0),
  };
}

function internal(message: string): PagesResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

/**
 * The statements that bring a page's reminders in line with its document,
 * for the page's merge batch. `inDoc` is every reminder in the document
 * (anyone's); only those of `actor` are written.
 */
export function reminderStatements(orgId: Uuid, pageId: Uuid, actor: string, inDoc: readonly DocReminder[], now: Date): SqlStatement[] {
  const at = now.toISOString();
  const all = JSON.stringify(inDoc.map((r) => r.id));
  const mine = JSON.stringify(inDoc.filter((r) => r.userId === actor).map((r) => ({ id: r.id, b: r.blockId, d: r.dueAt })));
  return [
    // Gone from the document: cancelled.
    {
      text: `UPDATE kp_reminders SET status = 'cancelled', updated_at = $3
             WHERE org_id = $1 AND page_id = $2 AND status IN ('scheduled', 'failed')
               AND id NOT IN (SELECT value FROM json_each($4))`,
      params: [orgId, pageId, at, all],
    },
    // The actor's: new, moved or re-dated. A re-dated reminder is scheduled
    // again, a sent one at the same time stays sent; another person's row
    // with the same id is never touched.
    {
      text: `INSERT INTO kp_reminders (id, org_id, page_id, block_id, user_id, due_at, status, attempts, created_at, updated_at)
             SELECT json_extract(j.value, '$.id'), $1, $2, json_extract(j.value, '$.b'), $3, json_extract(j.value, '$.d'), 'scheduled', 0, $4, $4
             FROM json_each($5) AS j WHERE true
             ON CONFLICT (id) DO UPDATE SET
               page_id = excluded.page_id,
               block_id = excluded.block_id,
               status = CASE WHEN kp_reminders.status = 'sent' AND kp_reminders.due_at = excluded.due_at THEN 'sent' ELSE 'scheduled' END,
               attempts = CASE WHEN kp_reminders.due_at = excluded.due_at AND kp_reminders.status <> 'cancelled' THEN kp_reminders.attempts ELSE 0 END,
               due_at = excluded.due_at,
               updated_at = excluded.updated_at
             WHERE kp_reminders.org_id = excluded.org_id AND kp_reminders.user_id = excluded.user_id`,
      params: [orgId, pageId, actor, at, mine],
    },
  ];
}

export interface RemindersRepository {
  /** Scheduled reminders of the workspace due at or before `now`, oldest first. */
  due(orgId: Uuid, now: Date, limit: number): Promise<PagesResult<StoredReminder[]>>;
  /** The earliest due time of the workspace's scheduled reminders, or null. */
  nextDue(orgId: Uuid): Promise<PagesResult<string | null>>;
  /** Sent: only if still scheduled (a cancel meanwhile wins). True when it was marked. */
  markSent(orgId: Uuid, id: string, now: Date): Promise<PagesResult<boolean>>;
  /** A failed send: one more attempt, `failed` after the last. */
  markAttempt(orgId: Uuid, id: string, now: Date): Promise<PagesResult<void>>;
  /** Dropped without sending (the page is gone, or its reader can no longer open it). */
  markCancelled(orgId: Uuid, id: string, now: Date): Promise<PagesResult<void>>;
  /** A person's scheduled reminders, soonest first. */
  listMine(orgId: Uuid, userId: string, limit: number): Promise<PagesResult<StoredReminder[]>>;
}

export function createRemindersRepository(executor: SqlExecutor): RemindersRepository {
  return {
    async due(orgId, now, limit) {
      try {
        const res = await executor.execute<Row>(
          `SELECT * FROM kp_reminders WHERE org_id = $1 AND status = 'scheduled' AND due_at <= $2 ORDER BY due_at, id LIMIT $3`,
          [orgId, now.toISOString(), Math.max(1, Math.floor(limit))],
        );
        return { ok: true, value: res.rows.map(mapReminder) };
      } catch {
        return internal("Failed to read due reminders");
      }
    },
    async nextDue(orgId) {
      try {
        const res = await executor.execute<Row>(`SELECT MIN(due_at) AS next FROM kp_reminders WHERE org_id = $1 AND status = 'scheduled'`, [orgId]);
        const next = res.rows[0]?.next;
        return { ok: true, value: next == null ? null : String(next) };
      } catch {
        return internal("Failed to read reminders");
      }
    },
    async markSent(orgId, id, now) {
      try {
        const res = await executor.execute<Row>(
          `UPDATE kp_reminders SET status = 'sent', sent_at = $3, updated_at = $3 WHERE org_id = $1 AND id = $2 AND status = 'scheduled' RETURNING id`,
          [orgId, id, now.toISOString()],
        );
        return { ok: true, value: res.rows.length > 0 };
      } catch {
        return internal("Failed to mark a reminder sent");
      }
    },
    async markAttempt(orgId, id, now) {
      try {
        await executor.execute(
          `UPDATE kp_reminders SET attempts = attempts + 1, updated_at = $3,
             status = CASE WHEN attempts + 1 >= $4 THEN 'failed' ELSE status END
           WHERE org_id = $1 AND id = $2 AND status = 'scheduled'`,
          [orgId, id, now.toISOString(), REMINDER_MAX_ATTEMPTS],
        );
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to record a reminder attempt");
      }
    },
    async markCancelled(orgId, id, now) {
      try {
        await executor.execute(`UPDATE kp_reminders SET status = 'cancelled', updated_at = $3 WHERE org_id = $1 AND id = $2 AND status = 'scheduled'`, [
          orgId,
          id,
          now.toISOString(),
        ]);
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to cancel a reminder");
      }
    },
    async listMine(orgId, userId, limit) {
      try {
        const res = await executor.execute<Row>(
          `SELECT * FROM kp_reminders WHERE org_id = $1 AND user_id = $2 AND status = 'scheduled' ORDER BY due_at, id LIMIT $3`,
          [orgId, userId, Math.max(1, Math.floor(limit))],
        );
        return { ok: true, value: res.rows.map(mapReminder) };
      } catch {
        return internal("Failed to list reminders");
      }
    },
  };
}
