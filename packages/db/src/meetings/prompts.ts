// KH-5: the prompts members save for the chat (kh_prompts). A member reads
// their own and the workspace's; which of those a request may change is the
// caller's to decide, and is said by `owner`.

import type { SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MeetingsResult } from "./types.js";

type Row = Record<string, unknown>;

export interface ChatPrompt {
  id: Uuid;
  /** Null: the workspace's. */
  userId: string | null;
  name: string;
  body: string;
  scope: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Whose prompts: one member's, or with null the workspace's. */
export interface PromptOwner {
  orgId: Uuid;
  userId: string | null;
}

export interface ChatPromptsRepository {
  /** The member's own, then the workspace's, each in the order they were made. */
  list(orgId: Uuid, userId: string): Promise<MeetingsResult<ChatPrompt[]>>;
  /** One the member may use: theirs or the workspace's. */
  get(orgId: Uuid, userId: string, id: Uuid): Promise<MeetingsResult<ChatPrompt>>;
  /** Null when the owner has `max` already. */
  create(owner: PromptOwner, input: { id: Uuid; name: string; body: string; scope: string; by: string; max: number }, at: Date): Promise<MeetingsResult<ChatPrompt | null>>;
  update(owner: PromptOwner, id: Uuid, change: { name?: string; body?: string; scope?: string }, at: Date): Promise<MeetingsResult<ChatPrompt>>;
  /** False when the owner has no such prompt. */
  remove(owner: PromptOwner, id: Uuid): Promise<MeetingsResult<boolean>>;
}

const internal = (message: string): MeetingsResult<never> => ({ ok: false, error: { kind: "internal", message } });

function mapPrompt(row: Row): ChatPrompt {
  return {
    id: String(row.id) as Uuid,
    userId: row.user_id === null || row.user_id === undefined ? null : String(row.user_id),
    name: String(row.name),
    body: String(row.body),
    scope: String(row.scope),
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

/** `IS` also matches the workspace's NULL, and only for a null owner. */
const OWNED = `org_id = $1 AND user_id IS $2`;

export function createChatPromptsRepository(executor: SqlExecutor): ChatPromptsRepository {
  async function one(sql: string, params: unknown[], failure: string): Promise<MeetingsResult<ChatPrompt>> {
    try {
      const row = (await executor.execute<Row>(sql, params)).rows[0];
      return row ? { ok: true, value: mapPrompt(row) } : { ok: false, error: { kind: "not_found" } };
    } catch {
      return internal(failure);
    }
  }
  return {
    async list(orgId, userId) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT * FROM kh_prompts WHERE org_id = $1 AND (user_id = $2 OR user_id IS NULL) ORDER BY user_id IS NULL, created_at, id`,
          [orgId, userId],
        );
        return { ok: true, value: rows.map(mapPrompt) };
      } catch {
        return internal("Failed to list prompts");
      }
    },

    get(orgId, userId, id) {
      return one(`SELECT * FROM kh_prompts WHERE org_id = $1 AND (user_id = $2 OR user_id IS NULL) AND id = $3`, [orgId, userId, id], "Failed to read the prompt");
    },

    async create(owner, input, at) {
      const made = await one(
        // The limit rides in the insert, so two at once cannot both pass it.
        `INSERT INTO kh_prompts (id, org_id, user_id, name, body, scope, created_by, created_at, updated_at)
         SELECT $3, $1, $2, $4, $5, $6, $7, $8, $8
          WHERE (SELECT COUNT(*) FROM kh_prompts WHERE ${OWNED}) < $9
         RETURNING *`,
        [owner.orgId, owner.userId, input.id, input.name, input.body, input.scope, input.by, at.toISOString(), input.max],
        "Failed to save the prompt",
      );
      return !made.ok && made.error.kind === "not_found" ? { ok: true, value: null } : made;
    },

    update(owner, id, change, at) {
      return one(
        `UPDATE kh_prompts SET name = COALESCE($4, name), body = COALESCE($5, body), scope = COALESCE($6, scope), updated_at = $7
          WHERE ${OWNED} AND id = $3 RETURNING *`,
        [owner.orgId, owner.userId, id, change.name ?? null, change.body ?? null, change.scope ?? null, at.toISOString()],
        "Failed to change the prompt",
      );
    },

    async remove(owner, id) {
      try {
        const { rows } = await executor.execute<Row>(`DELETE FROM kh_prompts WHERE ${OWNED} AND id = $3 RETURNING id`, [owner.orgId, owner.userId, id]);
        return { ok: true, value: rows.length > 0 };
      } catch {
        return internal("Failed to delete the prompt");
      }
    },
  };
}
