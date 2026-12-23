// keeper-teams KT-7 (design §6): the tokens an identity provider provisions a
// workspace with, and the people it provisioned. Whether one of them is active
// is whether they are a member, which membership-worker knows; it is not here.

import { isUniqueViolation } from "../d1/errors.js";
import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { RecordSsoChange } from "./sso.js";
import type { IdentityResult } from "./types.js";

/** How stale a token's "last used" may be: a provider asks many times a minute. */
const TOUCH_MS = 60 * 1000;

export interface ScimToken {
  /** `scim_<32 hex>` */
  id: string;
  orgId: string;
  label: string;
  createdBy: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface ScimUser {
  /** A bare UUID. */
  userId: string;
  externalId: string | null;
  email: string;
  displayName: string | null;
  /** When their sessions were ended after they were last deactivated. */
  signedOutAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ScimUserFilter = { by: "email" | "externalId"; value: string } | null;

export interface ScimRepository {
  /** The live ones, newest first. */
  listTokens(orgId: Uuid): Promise<IdentityResult<ScimToken[]>>;
  /** False when the workspace has `max` already. */
  createToken(input: { id: string; orgId: Uuid; tokenHash: string; label: string; by: string; at: Date; max: number; record: RecordSsoChange }): Promise<IdentityResult<boolean>>;
  /** False when there is no such live token. */
  revokeToken(input: { id: string; orgId: Uuid; at: Date; record: RecordSsoChange }): Promise<IdentityResult<boolean>>;
  /** The live token with this hash, noting that it was used. */
  useToken(tokenHash: string, now: Date): Promise<IdentityResult<{ id: string; orgId: string } | null>>;

  getUser(orgId: Uuid, userId: string): Promise<IdentityResult<ScimUser | null>>;
  listUsers(orgId: Uuid, filter: ScimUserFilter, offset: number, limit: number): Promise<IdentityResult<{ users: ScimUser[]; total: number }>>;
  /** Puts a person in the provider's hands. False when they are already, or the external id is somebody else's. */
  addUser(input: { orgId: Uuid; userId: string; externalId: string | null; signedOutAt: Date | null; at: Date; record: RecordSsoChange | null }): Promise<IdentityResult<boolean>>;
  /** False when the external id is somebody else's. */
  setExternalId(orgId: Uuid, userId: string, externalId: string | null, at: Date): Promise<IdentityResult<boolean>>;
  removeUser(orgId: Uuid, userId: string): Promise<IdentityResult<void>>;
  /** They are active again: the next deactivation signs them out again. */
  clearSignedOut(orgId: Uuid, userId: string): Promise<IdentityResult<void>>;
  /** Ends every session they have, and notes that it was done. `record` is written when they had one. */
  signOut(orgId: Uuid, userId: string, at: Date, record: RecordSsoChange): Promise<IdentityResult<void>>;
}

type Row = Record<string, unknown>;
const date = (value: unknown): Date | null => (typeof value === "string" ? new Date(value) : null);

const mapToken = (row: Row): ScimToken => ({
  id: String(row.id),
  orgId: String(row.org_id),
  label: String(row.label),
  createdBy: String(row.created_by),
  createdAt: new Date(String(row.created_at)),
  lastUsedAt: date(row.last_used_at),
});
const mapUser = (row: Row): ScimUser => ({
  userId: String(row.user_id),
  externalId: (row.external_id as string | null) ?? null,
  email: String(row.email),
  displayName: (row.display_name as string | null) ?? null,
  signedOutAt: date(row.signed_out_at),
  createdAt: new Date(String(row.created_at)),
  updatedAt: new Date(String(row.updated_at)),
});

const USERS = `identity_scim_users su JOIN identity_users u ON u.id = su.user_id`;
const USER_COLUMNS = `su.user_id, su.external_id, su.signed_out_at, su.created_at, su.updated_at, u.email, u.display_name`;

export function createScimRepository(executor: SqlExecutor): ScimRepository {
  async function attempt<T>(message: string, run: () => Promise<T>, onTaken?: T): Promise<IdentityResult<T>> {
    try {
      return { ok: true, value: await run() };
    } catch (err) {
      if (onTaken !== undefined && isUniqueViolation(err)) return { ok: true, value: onTaken };
      // The name only: a driver's message can quote what was bound.
      console.error(`[scim] ${message}`, { name: typeof (err as { name?: unknown })?.name === "string" ? (err as Error).name : undefined });
      return { ok: false, error: { kind: "internal", message } };
    }
  }

  return {
    listTokens: (orgId) =>
      attempt("Failed to list tokens", async () => {
        const { rows } = await executor.execute<Row>(`SELECT * FROM identity_scim_tokens WHERE org_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC, id`, [orgId]);
        return rows.map(mapToken);
      }),

    createToken: ({ id, orgId, tokenHash, label, by, at, max, record }) =>
      attempt("Failed to create a token", async () => {
        const [inserted] = await executeBatch(executor, [
          {
            text: `INSERT INTO identity_scim_tokens (id, org_id, token_hash, label, created_by, created_at)
                   SELECT $1, $2, $3, $4, $5, $6
                    WHERE (SELECT COUNT(*) FROM identity_scim_tokens WHERE org_id = $2 AND revoked_at IS NULL) < $7
                   RETURNING id`,
            params: [id, orgId, tokenHash, label, by, at.toISOString(), max],
          },
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_scim_tokens WHERE id = $${n})`, params: [id] })),
        ]);
        return (inserted?.rows.length ?? 0) > 0;
      }),

    revokeToken: ({ id, orgId, at, record }) =>
      attempt("Failed to revoke a token", async () => {
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_scim_tokens WHERE id = $${n} AND org_id = $${n + 1} AND revoked_at IS NULL)`, params: [id, orgId] })),
          { text: `UPDATE identity_scim_tokens SET revoked_at = $3 WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL RETURNING id`, params: [id, orgId, at.toISOString()] },
        ]);
        return (results.at(-1)?.rows.length ?? 0) > 0;
      }),

    useToken: (tokenHash, now) =>
      attempt("Failed to read a token", async () => {
        const { rows } = await executor.execute<Row>(`SELECT id, org_id, last_used_at FROM identity_scim_tokens WHERE token_hash = $1 AND revoked_at IS NULL`, [tokenHash]);
        const row = rows[0];
        if (!row) return null;
        const last = date(row.last_used_at);
        if (!last || now.getTime() - last.getTime() >= TOUCH_MS) {
          await executor.execute(`UPDATE identity_scim_tokens SET last_used_at = $2 WHERE id = $1`, [row.id, now.toISOString()]);
        }
        return { id: String(row.id), orgId: String(row.org_id) };
      }),

    getUser: (orgId, userId) =>
      attempt("Failed to read a person", async () => {
        const { rows } = await executor.execute<Row>(`SELECT ${USER_COLUMNS} FROM ${USERS} WHERE su.org_id = $1 AND su.user_id = $2`, [orgId, userId]);
        return rows[0] ? mapUser(rows[0]) : null;
      }),

    listUsers: (orgId, filter, offset, limit) =>
      attempt("Failed to list people", async () => {
        const where = `su.org_id = $1${filter ? ` AND ${filter.by === "email" ? "u.email_lower" : "su.external_id"} = $2` : ""}`;
        const params = filter ? [orgId, filter.by === "email" ? filter.value.toLowerCase() : filter.value] : [orgId];
        const n = params.length;
        const [count, page] = await executeBatch(executor, [
          { text: `SELECT COUNT(*) AS n FROM ${USERS} WHERE ${where}`, params },
          { text: `SELECT ${USER_COLUMNS} FROM ${USERS} WHERE ${where} ORDER BY su.created_at, su.user_id LIMIT $${n + 1} OFFSET $${n + 2}`, params: [...params, limit, offset] },
        ]);
        return { total: Number((count?.rows[0] as Row | undefined)?.n ?? 0), users: ((page?.rows ?? []) as Row[]).map(mapUser) };
      }),

    addUser: ({ orgId, userId, externalId, signedOutAt, at, record }) =>
      attempt(
        "Failed to add a person",
        async () => {
          await executeBatch(executor, [
            {
              text: `INSERT INTO identity_scim_users (org_id, user_id, external_id, signed_out_at, created_at, updated_at) VALUES ($1, $2, $3, $5, $4, $4)`,
              params: [orgId, userId, externalId, at.toISOString(), signedOutAt?.toISOString() ?? null],
            },
            ...(record ? record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_scim_users WHERE org_id = $${n} AND user_id = $${n + 1})`, params: [orgId, userId] })) : []),
          ]);
          return true;
        },
        false,
      ),

    setExternalId: (orgId, userId, externalId, at) =>
      attempt(
        "Failed to change a person",
        async () => {
          await executor.execute(`UPDATE identity_scim_users SET external_id = $3, updated_at = $4 WHERE org_id = $1 AND user_id = $2`, [orgId, userId, externalId, at.toISOString()]);
          return true;
        },
        false,
      ),

    removeUser: (orgId, userId) =>
      attempt("Failed to remove a person", async () => {
        await executor.execute(`DELETE FROM identity_scim_users WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
      }),

    clearSignedOut: (orgId, userId) =>
      attempt("Failed to change a person", async () => {
        await executor.execute(`UPDATE identity_scim_users SET signed_out_at = NULL WHERE org_id = $1 AND user_id = $2 AND signed_out_at IS NOT NULL`, [orgId, userId]);
      }),

    signOut: (orgId, userId, at, record) =>
      attempt("Failed to sign a person out", async () => {
        await executeBatch(executor, [
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_sessions WHERE user_id = $${n} AND revoked_at IS NULL AND expires_at > $${n + 1})`, params: [userId, at.toISOString()] })),
          { text: `UPDATE identity_sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`, params: [userId, at.toISOString()] },
          { text: `UPDATE identity_scim_users SET signed_out_at = $3 WHERE org_id = $1 AND user_id = $2`, params: [orgId, userId, at.toISOString()] },
        ]);
      }),
  };
}
