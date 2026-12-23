// A member's read-only calendar connection (keeper-meetings KG-15).
//
// One `integrations_calendar_accounts` row per member, workspace and
// provider. Every query is scoped by org and subject: a member only ever
// reads or changes their own connection. Tokens arrive here already
// encrypted (integrations-worker's AES-256-GCM envelope, as JSON text).

import type { SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { IntegrationsResult } from "./types.js";

export type CalendarProvider = "google" | "microsoft";
export type CalendarAccountStatus = "pending" | "active";

export interface CalendarAccount {
  id: string;
  orgId: string;
  /** Public subject id of the member (`usr_…`). */
  subjectId: string;
  provider: CalendarProvider;
  status: CalendarAccountStatus;
  accountEmail: string | null;
  /** JSON envelope; null while pending. */
  refreshTokenCiphertext: string | null;
  accessTokenCiphertext: string | null;
  accessExpiresAt: Date | null;
  stateExpiresAt: Date | null;
  /** The app origin that started the connect flow (where the provider returns). */
  returnOrigin: string | null;
  connectedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BeginCalendarConnectInput {
  id: Uuid;
  orgId: Uuid;
  subjectId: string;
  provider: CalendarProvider;
  stateNonceHash: string;
  stateExpiresAt: Date;
  returnOrigin: string;
}

export interface ActivateCalendarAccountInput {
  accountEmail: string | null;
  refreshTokenCiphertext: string;
  accessTokenCiphertext: string | null;
  accessExpiresAt: Date | null;
}

export interface CacheCalendarTokensInput {
  /** The stored envelope the refresh was made from. */
  usedRefreshTokenCiphertext: string;
  accessTokenCiphertext: string;
  accessExpiresAt: Date;
  /** The new refresh token's envelope, or null to keep the stored one. */
  refreshTokenCiphertext: string | null;
}

export interface CalendarAccountsRepository {
  /**
   * Start (or restart) the connect flow: a pending row with the state hash.
   * A member who is already connected keeps their stored token until the
   * callback replaces it; only the state is set.
   */
  beginConnect(input: BeginCalendarConnectInput): Promise<IntegrationsResult<CalendarAccount>>;
  /** The row an unexpired state names, without using the state up (the redirect step). */
  peekState(stateNonceHash: string, now: Date): Promise<IntegrationsResult<CalendarAccount>>;
  /**
   * Single use, and only by the member who started the flow: returns the row
   * whose unexpired state matches AND whose org and subject are the caller's,
   * clearing the state in the same statement. Anyone else (and a replay)
   * finds nothing, and the state is left for its owner.
   */
  consumeState(
    stateNonceHash: string,
    now: Date,
    orgId: Uuid,
    subjectId: string,
  ): Promise<IntegrationsResult<CalendarAccount>>;
  /** How many other active connections use the same provider account (for revocation). */
  countOtherActiveForAccount(id: string, provider: CalendarProvider, accountEmail: string): Promise<IntegrationsResult<number>>;
  /** KX-3: active connections of this member, or of this address, whoever's. */
  countActiveOf(provider: CalendarProvider, subjectId: string, accountEmail: string | null): Promise<IntegrationsResult<number>>;
  activate(id: string, input: ActivateCalendarAccountInput): Promise<IntegrationsResult<CalendarAccount>>;
  /**
   * Keep what a refresh answered, only while the row still holds the refresh
   * token it was made with: a member who reconnected (perhaps another
   * account) meanwhile keeps the new connection's tokens. `refreshTokenCiphertext`
   * is the replacement when the provider rotates refresh tokens (Microsoft).
   */
  cacheTokens(id: string, input: CacheCalendarTokensInput): Promise<IntegrationsResult<{ updated: boolean }>>;
  listForMember(orgId: Uuid, subjectId: string): Promise<IntegrationsResult<CalendarAccount[]>>;
  getForMember(orgId: Uuid, subjectId: string, provider: CalendarProvider): Promise<IntegrationsResult<CalendarAccount>>;
  /** Deletes the row and with it every stored token. */
  remove(orgId: Uuid, subjectId: string, provider: CalendarProvider): Promise<IntegrationsResult<{ deleted: boolean }>>;
}

type Row = Record<string, unknown>;

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function date(value: unknown): Date | null {
  return value ? new Date(String(value)) : null;
}

function text(value: unknown): string | null {
  return value != null ? String(value) : null;
}

export function mapCalendarAccount(row: Row): CalendarAccount {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    subjectId: String(row.subject_id),
    provider: String(row.provider) as CalendarProvider,
    status: String(row.status) as CalendarAccountStatus,
    accountEmail: text(row.account_email),
    refreshTokenCiphertext: text(row.refresh_token_ciphertext),
    accessTokenCiphertext: text(row.access_token_ciphertext),
    accessExpiresAt: date(row.access_expires_at),
    stateExpiresAt: date(row.state_expires_at),
    returnOrigin: text(row.return_origin),
    connectedAt: date(row.connected_at),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function failure<T>(message: string): IntegrationsResult<T> {
  return { ok: false, error: { kind: "internal", message } };
}

/** KX-3: the member's mail, to send with: the same columns and the same flow, another consent and other tokens. */
export function createMailAccountsRepository(executor: SqlExecutor): CalendarAccountsRepository {
  return accountsRepository(executor, "integrations_mail_accounts");
}

export function createCalendarAccountsRepository(executor: SqlExecutor): CalendarAccountsRepository {
  return accountsRepository(executor, "integrations_calendar_accounts");
}

function accountsRepository(executor: SqlExecutor, table: "integrations_calendar_accounts" | "integrations_mail_accounts"): CalendarAccountsRepository {
  return {
    async beginConnect(input) {
      try {
        // Pending rows of abandoned connect windows go once their state is a day stale.
        await executor.execute(
          `DELETE FROM ${table}
            WHERE status = 'pending' AND state_expires_at < $1
            RETURNING id`,
          [new Date(input.stateExpiresAt.getTime() - 24 * 60 * 60 * 1000).toISOString()],
        );
        const result = await executor.execute<Row>(
          `INSERT INTO ${table}
             (id, org_id, subject_id, provider, status, state_nonce_hash, state_expires_at, return_origin, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, ${NOW_SQL}, ${NOW_SQL})
           ON CONFLICT (org_id, subject_id, provider) DO UPDATE SET
             state_nonce_hash = EXCLUDED.state_nonce_hash,
             state_expires_at = EXCLUDED.state_expires_at,
             return_origin = EXCLUDED.return_origin,
             updated_at = ${NOW_SQL}
           RETURNING *`,
          [
            input.id,
            input.orgId,
            input.subjectId,
            input.provider,
            input.stateNonceHash,
            input.stateExpiresAt.toISOString(),
            input.returnOrigin,
          ],
        );
        const row = result.rows[0];
        if (!row) return failure("Failed to start the calendar connection");
        return { ok: true, value: mapCalendarAccount(row) };
      } catch {
        return failure("Failed to start the calendar connection");
      }
    },

    async peekState(stateNonceHash, now) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM ${table}
            WHERE state_nonce_hash = $1 AND state_expires_at > $2`,
          [stateNonceHash, now.toISOString()],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapCalendarAccount(row) };
      } catch {
        return failure("Failed to read the calendar connection");
      }
    },

    async consumeState(stateNonceHash, now, orgId, subjectId) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE ${table}
              SET state_nonce_hash = NULL, state_expires_at = NULL, updated_at = ${NOW_SQL}
            WHERE state_nonce_hash = $1 AND state_expires_at > $2 AND org_id = $3 AND subject_id = $4
            RETURNING *`,
          [stateNonceHash, now.toISOString(), orgId, subjectId],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapCalendarAccount(row) };
      } catch {
        return failure("Failed to read the calendar connection");
      }
    },

    async activate(id, input) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE ${table}
              SET status = 'active',
                  account_email = $2,
                  refresh_token_ciphertext = $3,
                  access_token_ciphertext = $4,
                  access_expires_at = $5,
                  connected_at = ${NOW_SQL},
                  updated_at = ${NOW_SQL}
            WHERE id = $1
            RETURNING *`,
          [
            id,
            input.accountEmail,
            input.refreshTokenCiphertext,
            input.accessTokenCiphertext,
            input.accessExpiresAt ? input.accessExpiresAt.toISOString() : null,
          ],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapCalendarAccount(row) };
      } catch {
        return failure("Failed to store the calendar connection");
      }
    },

    async countOtherActiveForAccount(id, provider, accountEmail) {
      try {
        const result = await executor.execute<Row>(
          `SELECT COUNT(*) AS n FROM ${table}
            WHERE id <> $1 AND provider = $2 AND account_email = $3 AND status = 'active'`,
          [id, provider, accountEmail],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return failure("Failed to count calendar connections");
      }
    },

    async countActiveOf(provider, subjectId, accountEmail) {
      try {
        const result = await executor.execute<Row>(`SELECT COUNT(*) AS n FROM ${table} WHERE provider = $1 AND status = 'active' AND (subject_id = $2 OR account_email = $3)`, [provider, subjectId, accountEmail]);
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return failure("Failed to count connections");
      }
    },

    async cacheTokens(id, input) {
      try {
        const result = await executor.execute(
          `UPDATE ${table}
              SET access_token_ciphertext = $2,
                  access_expires_at = $3,
                  refresh_token_ciphertext = COALESCE($4, refresh_token_ciphertext),
                  updated_at = ${NOW_SQL}
            WHERE id = $1 AND refresh_token_ciphertext = $5
            RETURNING id`,
          [
            id,
            input.accessTokenCiphertext,
            input.accessExpiresAt.toISOString(),
            input.refreshTokenCiphertext,
            input.usedRefreshTokenCiphertext,
          ],
        );
        return { ok: true, value: { updated: result.rowCount > 0 } };
      } catch {
        return failure("Failed to cache the calendar tokens");
      }
    },

    async listForMember(orgId, subjectId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM ${table}
            WHERE org_id = $1 AND subject_id = $2
            ORDER BY provider`,
          [orgId, subjectId],
        );
        return { ok: true, value: result.rows.map(mapCalendarAccount) };
      } catch {
        return failure("Failed to list calendar connections");
      }
    },

    async getForMember(orgId, subjectId, provider) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM ${table}
            WHERE org_id = $1 AND subject_id = $2 AND provider = $3`,
          [orgId, subjectId, provider],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapCalendarAccount(row) };
      } catch {
        return failure("Failed to read the calendar connection");
      }
    },

    async remove(orgId, subjectId, provider) {
      try {
        const result = await executor.execute(
          `DELETE FROM ${table}
            WHERE org_id = $1 AND subject_id = $2 AND provider = $3
            RETURNING id`,
          [orgId, subjectId, provider],
        );
        // rowCount is rows.length (d1/executor.ts), hence RETURNING.
        return { ok: true, value: { deleted: result.rowCount > 0 } };
      } catch {
        return failure("Failed to remove the calendar connection");
      }
    },
  };
}
