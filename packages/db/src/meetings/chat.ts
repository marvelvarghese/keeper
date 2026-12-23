// KH-1: a member's conversations with the chat, and their messages
// (kh_conversations, kh_messages). Every read and write is fenced to the
// organization and to the member whose conversation it is.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MeetingsResult, MeetingTimeCursor } from "./types.js";

type Row = Record<string, unknown>;

export interface Conversation {
  id: Uuid;
  orgId: Uuid;
  userId: string;
  title: string;
  /** JSON, as the contract's ChatScope. */
  scope: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConversationMessage {
  id: Uuid;
  conversationId: Uuid;
  seq: number;
  role: "user" | "assistant";
  /** JSON, as the contract's ChatPart[]. */
  parts: unknown[];
  status: string;
  error: string | null;
  tokens: number;
  createdAt: Date;
}

/** Whose conversation it is. */
export interface ConversationOwner {
  orgId: Uuid;
  userId: string;
}

export interface FinishMessageInput {
  parts: unknown[];
  status: "done" | "stopped" | "failed";
  error: string | null;
  tokens: number;
}

export interface ChatRepository {
  create(owner: ConversationOwner, input: { id: Uuid; title: string; scope: unknown }, at: Date): Promise<MeetingsResult<Conversation>>;
  get(owner: ConversationOwner, id: Uuid): Promise<MeetingsResult<Conversation>>;
  /** The latest first; one more than `limit` is never returned, `more` says there are. */
  list(owner: ConversationOwner, limit: number, cursor: MeetingTimeCursor | null): Promise<MeetingsResult<{ items: Conversation[]; more: boolean }>>;
  update(owner: ConversationOwner, id: Uuid, change: { title?: string; scope?: unknown }): Promise<MeetingsResult<Conversation>>;
  /** With its messages. False when it was not the member's, or gone. */
  remove(owner: ConversationOwner, id: Uuid): Promise<MeetingsResult<boolean>>;
  /** The last `limit` messages, in order. */
  messages(owner: ConversationOwner, id: Uuid, limit: number): Promise<MeetingsResult<ConversationMessage[]>>;
  /**
   * The question and its running answer, in one batch, at the conversation's
   * end; its title when it had none, and its scope when given one. `conflict`
   * when an answer is still running, `not_found` when it is not the member's.
   */
  ask(
    owner: ConversationOwner,
    id: Uuid,
    input: { questionId: Uuid; answerId: Uuid; parts: unknown[]; title: string; scope?: unknown },
    at: Date,
  ): Promise<MeetingsResult<ConversationMessage[]>>;
  /** Only a running answer is finished: a second finish changes nothing. False then. */
  finish(orgId: Uuid, messageId: Uuid, input: FinishMessageInput, at: Date): Promise<MeetingsResult<boolean>>;
  /** KH-4: one message of the member's. */
  message(owner: ConversationOwner, id: Uuid, messageId: Uuid): Promise<MeetingsResult<ConversationMessage>>;
  /** KH-4: a finished message's parts, while they are still `from`. False when they are not. */
  swapParts(owner: ConversationOwner, message: Pick<ConversationMessage, "id" | "conversationId">, from: unknown[], to: unknown[]): Promise<MeetingsResult<boolean>>;
  /** The conversation's running answer, ended as `stopped` where no run is left to end it. */
  stopRunning(owner: ConversationOwner, id: Uuid): Promise<MeetingsResult<boolean>>;
  /** KH-2: members of the workspace (`usr_…`) by the name others see; one who is not a member is left out. */
  memberNames(orgId: Uuid, userIds: readonly string[]): Promise<MeetingsResult<Map<string, string>>>;
  /** Answers running since before `before` have no run left: failed, `interrupted`. */
  failStale(before: Date): Promise<MeetingsResult<number>>;
  /** KH-F: the conversations of people no longer in the workspace, removed, and the prompts they saved for themselves (KH-5). */
  removeFormerMembers(limit: number): Promise<MeetingsResult<number>>;
}

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}
const NOT_FOUND: MeetingsResult<never> = { ok: false, error: { kind: "not_found" } };

function mapConversation(row: Row): Conversation {
  return {
    id: String(row.id) as Uuid,
    orgId: String(row.org_id) as Uuid,
    userId: String(row.user_id),
    title: String(row.title ?? ""),
    scope: JSON.parse(String(row.scope)) as unknown,
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapMessage(row: Row): ConversationMessage {
  return {
    id: String(row.id) as Uuid,
    conversationId: String(row.conversation_id) as Uuid,
    seq: Number(row.seq),
    role: row.role === "user" ? "user" : "assistant",
    parts: JSON.parse(String(row.parts)) as unknown[],
    status: String(row.status),
    error: row.error === null || row.error === undefined ? null : String(row.error),
    tokens: Number(row.tokens ?? 0),
    createdAt: new Date(String(row.created_at)),
  };
}

const MINE = `org_id = $1 AND user_id = $2 AND id = $3`;

export function createChatRepository(executor: SqlExecutor): ChatRepository {
  async function one(sql: string, params: unknown[], failure: string): Promise<MeetingsResult<Conversation>> {
    try {
      const row = (await executor.execute<Row>(sql, params)).rows[0];
      return row ? { ok: true, value: mapConversation(row) } : NOT_FOUND;
    } catch {
      return internal(failure);
    }
  }

  const repo: ChatRepository = {
    create(owner, input, at) {
      return one(
        `INSERT INTO kh_conversations (id, org_id, user_id, title, scope, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *`,
        [input.id, owner.orgId, owner.userId, input.title, JSON.stringify(input.scope), at.toISOString()],
        "Failed to create the conversation",
      );
    },

    get(owner, id) {
      return one(`SELECT * FROM kh_conversations WHERE ${MINE}`, [owner.orgId, owner.userId, id], "Failed to read the conversation");
    },

    async list(owner, limit, cursor) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kh_conversations
            WHERE org_id = $1 AND user_id = $2
              AND ($3 IS NULL OR updated_at < $3 OR (updated_at = $3 AND id < $4))
            ORDER BY updated_at DESC, id DESC LIMIT $5`,
          [owner.orgId, owner.userId, cursor?.at ?? null, cursor?.id ?? null, limit + 1],
        );
        const items = result.rows.map(mapConversation);
        return { ok: true, value: { items: items.slice(0, limit), more: items.length > limit } };
      } catch {
        return internal("Failed to list conversations");
      }
    },

    update(owner, id, change) {
      return one(
        `UPDATE kh_conversations SET title = COALESCE($4, title), scope = COALESCE($5, scope)
          WHERE ${MINE} RETURNING *`,
        [owner.orgId, owner.userId, id, change.title ?? null, change.scope === undefined ? null : JSON.stringify(change.scope)],
        "Failed to update the conversation",
      );
    },

    async remove(owner, id) {
      try {
        const results = await executeBatch(executor, [
          {
            text: `DELETE FROM kh_messages WHERE conversation_id IN (SELECT id FROM kh_conversations WHERE ${MINE})`,
            params: [owner.orgId, owner.userId, id],
          },
          { text: `DELETE FROM kh_conversations WHERE ${MINE} RETURNING id`, params: [owner.orgId, owner.userId, id] },
        ]);
        return { ok: true, value: (results[1]?.rows.length ?? 0) > 0 };
      } catch {
        return internal("Failed to delete the conversation");
      }
    },

    async messages(owner, id, limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT m.* FROM kh_messages m
             JOIN kh_conversations c ON c.id = m.conversation_id AND c.org_id = $1 AND c.user_id = $2
            WHERE m.conversation_id = $3 AND m.org_id = $1
            ORDER BY m.seq DESC LIMIT $4`,
          [owner.orgId, owner.userId, id, limit],
        );
        return { ok: true, value: result.rows.map(mapMessage).reverse() };
      } catch {
        return internal("Failed to read the messages");
      }
    },

    async ask(owner, id, input, at) {
      const now = at.toISOString();
      const idle = `NOT EXISTS (SELECT 1 FROM kh_messages r WHERE r.conversation_id = c.id AND r.status = 'running')`;
      const next = `COALESCE((SELECT MAX(m.seq) FROM kh_messages m WHERE m.conversation_id = c.id), 0) + 1`;
      const insert = (messageId: Uuid, role: string, parts: unknown[], status: string, when: string) => ({
        text: `INSERT INTO kh_messages (id, conversation_id, org_id, seq, role, parts, status, created_at)
               SELECT $4, c.id, c.org_id, ${next}, $5, $6, $7, $8
                 FROM kh_conversations c
                WHERE c.org_id = $1 AND c.user_id = $2 AND c.id = $3 AND ${when}
               RETURNING *`,
        params: [owner.orgId, owner.userId, id, messageId, role, JSON.stringify(parts), status, now] as unknown[],
      });
      const answer = insert(input.answerId, "assistant", [], "running", `EXISTS (SELECT 1 FROM kh_messages q WHERE q.id = $9)`);
      answer.params.push(input.questionId);
      try {
        const results = await executeBatch(executor, [
          insert(input.questionId, "user", input.parts, "done", idle),
          answer,
          {
            text: `UPDATE kh_conversations
                      SET updated_at = $4, title = CASE WHEN title = '' THEN $5 ELSE title END, scope = COALESCE($6, scope)
                    WHERE ${MINE} AND EXISTS (SELECT 1 FROM kh_messages q WHERE q.id = $7)`,
            params: [owner.orgId, owner.userId, id, now, input.title, input.scope === undefined ? null : JSON.stringify(input.scope), input.questionId],
          },
        ]);
        const rows = [results[0]?.rows[0], results[1]?.rows[0]];
        if (rows[0] && rows[1]) return { ok: true, value: [mapMessage(rows[0]), mapMessage(rows[1])] };
        const mine = await repo.get(owner, id);
        return mine.ok ? { ok: false, error: { kind: "conflict", entity: "answer" } } : mine;
      } catch {
        return internal("Failed to ask");
      }
    },

    async finish(orgId, messageId, input, at) {
      try {
        const results = await executeBatch(executor, [
          {
            text: `UPDATE kh_messages SET parts = $3, status = $4, error = $5, tokens = $6
                    WHERE org_id = $1 AND id = $2 AND status = 'running' RETURNING id`,
            params: [orgId, messageId, JSON.stringify(input.parts), input.status, input.error, input.tokens],
          },
          {
            text: `UPDATE kh_conversations SET updated_at = $3
                    WHERE org_id = $1 AND id = (SELECT conversation_id FROM kh_messages WHERE org_id = $1 AND id = $2)`,
            params: [orgId, messageId, at.toISOString()],
          },
        ]);
        return { ok: true, value: (results[0]?.rows.length ?? 0) > 0 };
      } catch {
        return internal("Failed to finish the answer");
      }
    },

    async message(owner, id, messageId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kh_messages WHERE id = $4 AND conversation_id IN (SELECT id FROM kh_conversations WHERE ${MINE})`,
          [owner.orgId, owner.userId, id, messageId],
        );
        return result.rows[0] ? { ok: true, value: mapMessage(result.rows[0]) } : NOT_FOUND;
      } catch {
        return internal("Failed to read the message");
      }
    },

    async swapParts(owner, message, from, to) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kh_messages SET parts = $6
            WHERE id = $4 AND parts = $5 AND status <> 'running' AND conversation_id IN (SELECT id FROM kh_conversations WHERE ${MINE}) RETURNING id`,
          [owner.orgId, owner.userId, message.conversationId, message.id, JSON.stringify(from), JSON.stringify(to)],
        );
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return internal("Failed to change the message");
      }
    },

    async stopRunning(owner, id) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kh_messages SET status = 'stopped'
            WHERE status = 'running' AND conversation_id IN (SELECT id FROM kh_conversations WHERE ${MINE}) RETURNING id`,
          [owner.orgId, owner.userId, id],
        );
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return internal("Failed to stop the answer");
      }
    },

    async memberNames(orgId, userIds) {
      const names = new Map<string, string>();
      if (userIds.length === 0) return { ok: true, value: names };
      try {
        const result = await executor.execute<Row>(
          `SELECT m.subject_id, COALESCE(NULLIF(TRIM(u.display_name), ''), u.email) AS name
             FROM membership_organization_members m
             JOIN identity_users u ON 'usr_' || replace(u.id, '-', '') = m.subject_id
            WHERE m.org_id = $1 AND m.status = 'active' AND m.subject_id IN (SELECT value FROM json_each($2))`,
          [orgId, JSON.stringify([...new Set(userIds)])],
        );
        for (const row of result.rows) names.set(String(row.subject_id), String(row.name));
        return { ok: true, value: names };
      } catch {
        return internal("Failed to name members");
      }
    },

    async failStale(before) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kh_messages SET status = 'failed', error = 'interrupted' WHERE status = 'running' AND created_at < $1 RETURNING id`,
          [before.toISOString()],
        );
        return { ok: true, value: result.rows.length };
      } catch {
        return internal("Failed to end stale answers");
      }
    },

    async removeFormerMembers(limit) {
      // Someone the workspace removed: their row says so. A person with no
      // row at all is left alone, since that is not what removing one makes.
      const former = `SELECT c.id FROM kh_conversations c
                       JOIN membership_organization_members m ON m.org_id = c.org_id AND m.subject_id = c.user_id AND m.status = 'removed'
                      ORDER BY c.id LIMIT $1`;
      try {
        const results = await executeBatch(executor, [
          { text: `DELETE FROM kh_messages WHERE conversation_id IN (${former})`, params: [limit] },
          { text: `DELETE FROM kh_conversations WHERE id IN (${former}) RETURNING id`, params: [limit] },
          {
            text: `DELETE FROM kh_prompts WHERE id IN (
                     SELECT p.id FROM kh_prompts p
                       JOIN membership_organization_members m ON m.org_id = p.org_id AND m.subject_id = p.user_id AND m.status = 'removed'
                      LIMIT $1)`,
            params: [limit],
          },
        ]);
        return { ok: true, value: results[1]?.rows.length ?? 0 };
      } catch {
        return internal("Failed to remove former members' conversations");
      }
    },
  };
  return repo;
}
