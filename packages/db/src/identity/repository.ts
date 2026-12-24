import type { SqlExecutor } from "../d1/executor.js";
import { selectWhereIn } from "../d1/in-list.js";
import type {
  ApiKey,
  ApiKeyPagedResult,
  ApiKeyPageQueryParams,
  AuthIdentity,
  CreateApiKeyInput,
  CreateAuthIdentityInput,
  CreateLoginChallengeInput,
  CreateSecurityEventInput,
  CreateServicePrincipalInput,
  CreateSessionInput,
  CreateUserInput,
  IdentityRepository,
  IdentityResult,
  LoginChallenge,
  SecurityEvent,
  SecurityEventPagedResult,
  SecurityEventPageQueryParams,
  ServicePrincipal,
  Session,
  UpdateUserProfileInput,
  User,
} from "./types.js";
import { isUniqueViolation } from "../d1/errors.js";
import { parseJsonColumn } from "../json.js";

function mapUser(row: Record<string, unknown>): User {
  return {
    id: row.id as string,
    email: row.email as string,
    emailLower: row.email_lower as string,
    displayName: (row.display_name as string) ?? null,
    lastOrgSlug: (row.last_org_slug as string) ?? null,
    status: row.status as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapAuthIdentity(row: Record<string, unknown>): AuthIdentity {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    provider: row.provider as string,
    subject: row.subject as string,
    metadata: parseJsonColumn<Record<string, unknown>>(row.metadata, {}),
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapLoginChallenge(row: Record<string, unknown>): LoginChallenge {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    method: row.method as string,
    expiresAt: new Date(row.expires_at as string),
    consumedAt: row.consumed_at ? new Date(row.consumed_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

/** Wrong tries a sign-in code takes before it stops working. */
export const LOGIN_TRIES_PER_CODE = 5;
/**
 * Wrong tries an address takes over all its codes before they pause: every try
 * of as many codes as it is sent (CODES_PER_ADDRESS). Far more than a person
 * mistypes. They age out by themselves, and a pause touches
 * email codes only: open sessions and the other ways in stay.
 */
export const LOGIN_TRIES_PER_HOUR = 50;
export const LOGIN_TRIES_PER_DAY = 120;
const HOUR_MS = 60 * 60 * 1000;

/**
 * KR-14: how many codes are sent, over an hour and a day. An address gets more
 * than a person needs who loses a few emails, and one network at most half of it.
 * A network's own total counts the codes nobody used, so people who sign in
 * from one office or carrier's address don't use it up for each other.
 */
export const CODES_PER_ADDRESS = { hour: 10, day: 24 };
export const CODES_PER_ADDRESS_FROM_ONE_NETWORK = { hour: 5, day: 12 };
export const CODES_PER_NETWORK = { hour: 60, day: 300 };

const SEND_LIMITS = [
  { whose: ["user_id"], limits: CODES_PER_ADDRESS, scope: "address" },
  { whose: ["user_id", "client_network"], limits: CODES_PER_ADDRESS_FROM_ONE_NETWORK, scope: "address" },
  { whose: ["client_network"], limits: CODES_PER_NETWORK, scope: "network" },
].flatMap(({ whose, limits, scope }) =>
  (["hour", "day"] as const).map((span) => ({ whose, unusedOnly: scope === "network", span, most: limits[span], scope: scope as "address" | "network", windowMs: span === "hour" ? HOUR_MS : 24 * HOUR_MS })),
);

/** SQL for each limit: the send that has to age out before another may go, or NULL when there is room. */
const blockingSends = (param: { user_id: string; client_network: string; hour: string; day: string }) =>
  SEND_LIMITS.map(({ whose, unusedOnly, span, most }) => {
    const theirs = whose.map((column) => `c.${column} = ${param[column as "user_id" | "client_network"]}`).join(" AND ") + (unusedOnly ? " AND c.consumed_at IS NULL" : "");
    return `(SELECT c.created_at FROM identity_login_challenges c WHERE ${theirs} AND c.created_at > ${param[span]} ORDER BY c.created_at DESC LIMIT 1 OFFSET ${most - 1})`;
  });

/** SQL: whether the user's codes from the last hour, or day, had too many wrong tries. */
function addressPaused(userId: string, hourAgo: string, dayAgo: string): string {
  const tries = (since: string) =>
    `(SELECT COALESCE(SUM(c.failed_attempts), 0) FROM identity_login_challenges c WHERE c.user_id = ${userId} AND c.created_at > ${since})`;
  return `(${tries(hourAgo)} >= ${LOGIN_TRIES_PER_HOUR} OR ${tries(dayAgo)} >= ${LOGIN_TRIES_PER_DAY})`;
}

const pauseWindows = (now: Date): [string, string] => [
  new Date(now.getTime() - HOUR_MS).toISOString(),
  new Date(now.getTime() - 24 * HOUR_MS).toISOString(),
];

function mapSession(row: Record<string, unknown>): Session {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    expiresAt: new Date(row.expires_at as string),
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    createdAt: new Date(row.created_at as string),
    lastSeenAt: new Date(row.last_seen_at as string),
    label: (row.label as string | null | undefined) ?? null,
  };
}

function mapSecurityEvent(row: Record<string, unknown>): SecurityEvent {
  return {
    id: row.id as string,
    eventType: row.event_type as string,
    outcome: row.outcome as string,
    userId: (row.user_id as string) ?? null,
    sessionId: (row.session_id as string) ?? null,
    challengeId: (row.challenge_id as string) ?? null,
    requestId: (row.request_id as string) ?? null,
    correlationId: (row.correlation_id as string) ?? null,
    ip: (row.ip as string) ?? null,
    userAgent: (row.user_agent as string) ?? null,
    occurredAt: new Date(row.occurred_at as string),
    createdAt: new Date(row.created_at as string),
    metadata: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata ?? {}) as Record<string, unknown>,
    redactPaths: (typeof row.redact_paths === "string" ? JSON.parse(row.redact_paths) : row.redact_paths ?? []) as string[],
  };
}

function mapServicePrincipal(row: Record<string, unknown>): ServicePrincipal {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    projectId: (row.project_id as string) ?? null,
    displayName: row.display_name as string,
    description: (row.description as string) ?? null,
    status: row.status as string,
    createdBy: row.created_by as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapApiKey(row: Record<string, unknown>): ApiKey {
  return {
    id: row.id as string,
    servicePrincipalId: row.service_principal_id as string,
    orgId: row.org_id as string,
    keyPrefix: row.key_prefix as string,
    label: (row.label as string) ?? "",
    status: row.status as string,
    expiresAt: row.expires_at ? new Date(row.expires_at as string) : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at as string) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    revokedBy: (row.revoked_by as string) ?? null,
    createdBy: row.created_by as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function safeError(message: string): IdentityResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}


export function createIdentityRepository(executor: SqlExecutor): IdentityRepository {
  return {
    async createUser(input: CreateUserInput): Promise<IdentityResult<User>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_users (id, email, email_lower, display_name, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.email, input.emailLower, input.displayName ?? null, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "user" } };
        }
        return { ok: true, value: mapUser(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "user" } };
        }
        return safeError("Failed to create user");
      }
    },

    async getUserById(id: string): Promise<IdentityResult<User>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM identity_users WHERE id = $1`,
          [id],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapUser(result.rows[0]!) };
      } catch {
        return safeError("Failed to get user");
      }
    },

    async getUsersByIds(ids: string[]): Promise<IdentityResult<User[]>> {
      if (ids.length === 0) return { ok: true, value: [] };
      try {
        // A scalar IN list (array parameters do not bind), chunked so no
        // statement binds over D1's 100-parameter limit.
        const rows = await selectWhereIn<Record<string, unknown>>(
          executor,
          ids,
          (placeholders) => `SELECT * FROM identity_users WHERE id IN (${placeholders})`,
        );
        return { ok: true, value: rows.map(mapUser) };
      } catch {
        return safeError("Failed to get users");
      }
    },

    async getUserByEmail(emailLower: string): Promise<IdentityResult<User>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM identity_users WHERE email_lower = $1`,
          [emailLower],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapUser(result.rows[0]!) };
      } catch {
        return safeError("Failed to get user by email");
      }
    },

    async updateUserProfile(userId: string, input: UpdateUserProfileInput): Promise<IdentityResult<User>> {
      try {
        // Partial update: only set the columns the caller provided. `updated_at`
        // is always bumped. $1 = id, $2 = updated_at, then provided fields.
        const sets: string[] = ["updated_at = $2"];
        const params: unknown[] = [userId, input.updatedAt.toISOString()];
        if (input.displayName !== undefined) {
          params.push(input.displayName);
          sets.push(`display_name = $${params.length}`);
        }
        if (input.lastOrgSlug !== undefined) {
          params.push(input.lastOrgSlug);
          sets.push(`last_org_slug = $${params.length}`);
        }
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE identity_users SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
          params,
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapUser(result.rows[0]!) };
      } catch {
        return safeError("Failed to update user profile");
      }
    },

    async createAuthIdentity(input: CreateAuthIdentityInput): Promise<IdentityResult<AuthIdentity>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_auth_identities (id, user_id, provider, subject, metadata, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $6)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.userId, input.provider, input.subject, JSON.stringify(input.metadata ?? {}), input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "auth_identity" } };
        }
        return { ok: true, value: mapAuthIdentity(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "auth_identity" } };
        }
        return safeError("Failed to create auth identity");
      }
    },

    async getAuthIdentityByProviderSubject(provider: string, subject: string): Promise<IdentityResult<AuthIdentity>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM identity_auth_identities WHERE provider = $1 AND subject = $2`,
          [provider, subject],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapAuthIdentity(result.rows[0]!) };
      } catch {
        return safeError("Failed to get auth identity");
      }
    },

    async codesRefused(who: { userId: string | null; clientNetwork: string | null }, now: Date) {
      try {
        const found = await executor.execute<Record<string, unknown>>(
          `SELECT ${blockingSends({ user_id: "$1", client_network: "$2", hour: "$3", day: "$4" }).map((send, i) => `${send} AS at${i}`).join(", ")}`,
          [who.userId, who.clientNetwork, ...pauseWindows(now)],
        );
        // The last of the limits reached to have room again.
        const reached = SEND_LIMITS.flatMap(({ scope, windowMs }, i) => {
          const at = found.rows[0]?.[`at${i}`];
          return at ? [{ scope, retryAt: new Date(new Date(at as string).getTime() + windowMs) }] : [];
        }).sort((a, b) => b.retryAt.getTime() - a.retryAt.getTime());
        return { ok: true, value: reached[0] ?? null };
      } catch {
        return safeError("Failed to read the codes sent");
      }
    },

    /**
     * One code, if there is room for it, in one statement: D1 runs statements
     * one at a time, so codes asked for together each see the ones before.
     */
    async createLoginChallenge(input: CreateLoginChallengeInput): Promise<IdentityResult<LoginChallenge>> {
      const network = input.clientNetwork ?? null;
      const windows = pauseWindows(input.createdAt);
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_login_challenges (id, user_id, method, code_hash, expires_at, created_at, code_length, client_network)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8
           WHERE ${blockingSends({ user_id: "$2", client_network: "$8", hour: "$9", day: "$10" }).map((send) => `${send} IS NULL`).join("\n             AND ")}
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.userId, input.method, input.codeHash, input.expiresAt.toISOString(), input.createdAt.toISOString(), input.codeLength ?? 6, network, ...windows],
        );
        if (result.rowCount === 0) {
          const refused = await this.codesRefused({ userId: input.userId, clientNetwork: network }, input.createdAt);
          if (refused.ok && refused.value) return { ok: false, error: { kind: "too_many_codes", ...refused.value } };
          return { ok: false, error: { kind: "conflict", entity: "login_challenge" } };
        }
        return { ok: true, value: mapLoginChallenge(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "login_challenge" } };
        }
        return safeError("Failed to create login challenge");
      }
    },

    async getLoginChallengeById(id: string): Promise<IdentityResult<LoginChallenge>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, user_id, method, expires_at, consumed_at, created_at FROM identity_login_challenges WHERE id = $1`,
          [id],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const challenge = mapLoginChallenge(result.rows[0]!);
        if (challenge.consumedAt !== null) {
          return { ok: false, error: { kind: "already_consumed" } };
        }
        if (challenge.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: challenge };
      } catch {
        return safeError("Failed to get login challenge");
      }
    },

    /**
     * One try of a code, in one statement: D1 runs statements one at a time,
     * so tries sent together are each counted and each see the ones before.
     * The right code uses the challenge up; a wrong one is counted. Neither
     * happens once the challenge has expired, was used, or has had its wrong
     * tries, or while its address has had too many (loginPaused).
     */
    async consumeLoginChallenge(id: string, codeHash: string, consumedAt: Date, codeLength = 6): Promise<IdentityResult<LoginChallenge>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE identity_login_challenges
           SET consumed_at = CASE WHEN code_hash = $2 THEN $3 ELSE NULL END,
               failed_attempts = failed_attempts + CASE WHEN code_hash = $2 THEN 0 ELSE 1 END
           WHERE id = $1 AND consumed_at IS NULL AND expires_at > $3
             AND failed_attempts < ${LOGIN_TRIES_PER_CODE} AND code_length = $6
             AND NOT ${addressPaused("identity_login_challenges.user_id", "$4", "$5")}
           RETURNING *`,
          [id, codeHash, consumedAt.toISOString(), ...pauseWindows(consumedAt), codeLength],
        );
        const row = result.rows[0];
        if (row) {
          if (row.consumed_at) return { ok: true, value: mapLoginChallenge(row) };
          return { ok: false, error: { kind: "wrong_code", lastTry: Number(row.failed_attempts) >= LOGIN_TRIES_PER_CODE } };
        }

        // Nothing was tried. Why is for the security event alone.
        const found = await executor.execute<Record<string, unknown>>(
          `SELECT expires_at, consumed_at, failed_attempts, code_length FROM identity_login_challenges WHERE id = $1`,
          [id],
        );
        const challenge = found.rows[0];
        if (!challenge) return { ok: false, error: { kind: "not_found" } };
        if (challenge.consumed_at) return { ok: false, error: { kind: "already_consumed" } };
        if (new Date(challenge.expires_at as string) <= consumedAt) return { ok: false, error: { kind: "expired" } };
        if (Number(challenge.failed_attempts) >= LOGIN_TRIES_PER_CODE) return { ok: false, error: { kind: "too_many_tries" } };
        const sent = Number(challenge.code_length);
        if (sent !== codeLength) return { ok: false, error: { kind: "wrong_length", length: sent } };
        return { ok: false, error: { kind: "address_paused" } };
      } catch {
        return safeError("Failed to consume login challenge");
      }
    },

    async loginPaused(userId: string, now: Date): Promise<IdentityResult<boolean>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT ${addressPaused("$1", "$2", "$3")} AS paused`,
          [userId, ...pauseWindows(now)],
        );
        return { ok: true, value: Number(result.rows[0]?.paused ?? 0) === 1 };
      } catch {
        return safeError("Failed to read login tries");
      }
    },

    async createSession(input: CreateSessionInput): Promise<IdentityResult<Session>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at, label)
           VALUES ($1, $2, $3, $4, $5, $5, $6)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.userId, input.tokenHash, input.expiresAt.toISOString(), input.createdAt.toISOString(), input.label ?? null],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "session" } };
        }
        return { ok: true, value: mapSession(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "session" } };
        }
        return safeError("Failed to create session");
      }
    },

    async getSessionByTokenHash(tokenHash: string): Promise<IdentityResult<Session>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, user_id, expires_at, revoked_at, created_at, last_seen_at, label FROM identity_sessions WHERE token_hash = $1 AND revoked_at IS NULL`,
          [tokenHash],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const session = mapSession(result.rows[0]!);
        if (session.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: session };
      } catch {
        return safeError("Failed to get session");
      }
    },

    async getSessionWithUserByTokenHash(
      tokenHash: string,
    ): Promise<IdentityResult<{ session: Session; user: User }>> {
      try {
        // PERF12d: fold the session lookup and its user fetch into one JOIN so a
        // bearer-cache miss costs one DB round-trip, not two. Session columns are
        // aliased (sessions and users both have `id`/`created_at`); `u.*` feeds
        // mapUser, the aliased columns are split back to mapSession. Same filters
        // and not_found/expired semantics as getSessionByTokenHash.
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT
             s.id AS session_id,
             s.user_id AS session_user_id,
             s.expires_at AS session_expires_at,
             s.revoked_at AS session_revoked_at,
             s.created_at AS session_created_at,
             s.last_seen_at AS session_last_seen_at,
             s.label AS session_label,
             u.*
           FROM identity_sessions s
           JOIN identity_users u ON u.id = s.user_id
           WHERE s.token_hash = $1 AND s.revoked_at IS NULL`,
          [tokenHash],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const row = result.rows[0]!;
        const session = mapSession({
          id: row.session_id,
          user_id: row.session_user_id,
          expires_at: row.session_expires_at,
          revoked_at: row.session_revoked_at,
          created_at: row.session_created_at,
          last_seen_at: row.session_last_seen_at,
          label: row.session_label,
        });
        if (session.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: { session, user: mapUser(row) } };
      } catch {
        return safeError("Failed to get session");
      }
    },

    async revokeSession(id: string, revokedAt: Date): Promise<IdentityResult<Session>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE identity_sessions
           SET revoked_at = $2
           WHERE id = $1 AND revoked_at IS NULL
           RETURNING *`,
          [id, revokedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapSession(result.rows[0]!) };
      } catch {
        return safeError("Failed to revoke session");
      }
    },

    async listDelegatedSessions(userId: string, at: Date): Promise<IdentityResult<Session[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, user_id, expires_at, revoked_at, created_at, last_seen_at, label FROM identity_sessions
           WHERE user_id = $1 AND label IS NOT NULL AND revoked_at IS NULL AND expires_at > $2
           ORDER BY created_at DESC, id DESC LIMIT 100`,
          [userId, at.toISOString()],
        );
        return { ok: true, value: result.rows.map(mapSession) };
      } catch {
        return safeError("Failed to list sessions");
      }
    },

    async revokeDelegatedSession(userId: string, id: string, at: Date): Promise<IdentityResult<Session>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE identity_sessions SET revoked_at = $3
           WHERE id = $1 AND user_id = $2 AND label IS NOT NULL AND revoked_at IS NULL
           RETURNING *`,
          [id, userId, at.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapSession(result.rows[0]!) };
      } catch {
        return safeError("Failed to revoke session");
      }
    },

    async touchSession(id: string, at: Date): Promise<IdentityResult<void>> {
      try {
        await executor.execute(`UPDATE identity_sessions SET last_seen_at = $2 WHERE id = $1`, [id, at.toISOString()]);
        return { ok: true, value: undefined };
      } catch {
        return safeError("Failed to update session");
      }
    },

    async recordSecurityEvent(input: CreateSecurityEventInput): Promise<IdentityResult<SecurityEvent>> {
      try {
        const occurredAt = input.occurredAt ?? new Date();
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_security_events (id, event_type, outcome, user_id, session_id, challenge_id, request_id, correlation_id, ip, user_agent, occurred_at, metadata, redact_paths)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING *`,
          [
            input.id,
            input.eventType,
            input.outcome,
            input.userId ?? null,
            input.sessionId ?? null,
            input.challengeId ?? null,
            input.requestId ?? null,
            input.correlationId ?? null,
            input.ip ?? null,
            input.userAgent ?? null,
            occurredAt.toISOString(),
            JSON.stringify(input.metadata ?? {}),
            JSON.stringify(input.redactPaths ?? []),
          ],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "security_event" } };
        }
        return { ok: true, value: mapSecurityEvent(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "security_event" } };
        }
        return safeError("Failed to record security event");
      }
    },

    async querySecurityEventsByUser(params: SecurityEventPageQueryParams): Promise<IdentityResult<SecurityEventPagedResult>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];

        if (params.cursor) {
          sql = `SELECT * FROM identity_security_events
           WHERE user_id = $1
             AND (occurred_at, id) < ($3, $4)
           ORDER BY occurred_at DESC, id DESC
           LIMIT $2`;
          values = [params.userId, fetchLimit, params.cursor.occurredAt, params.cursor.id];
        } else {
          sql = `SELECT * FROM identity_security_events
           WHERE user_id = $1
           ORDER BY occurred_at DESC, id DESC
           LIMIT $2`;
          values = [params.userId, fetchLimit];
        }

        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapSecurityEvent);

        let nextCursor: import("./types.js").SecurityEventCursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { occurredAt: last.occurredAt.toISOString(), id: last.id };
        }

        return { ok: true, value: { items: rows, nextCursor } };
      } catch {
        return safeError("Failed to query security events");
      }
    },

    // --- Service Principals ---

    async createServicePrincipal(input: CreateServicePrincipalInput): Promise<IdentityResult<ServicePrincipal>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_service_principals (id, org_id, project_id, display_name, description, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.orgId, input.projectId ?? null, input.displayName, input.description ?? null, input.createdBy, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "service_principal" } };
        }
        return { ok: true, value: mapServicePrincipal(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "service_principal" } };
        }
        return safeError("Failed to create service principal");
      }
    },

    async getServicePrincipalById(id: string): Promise<IdentityResult<ServicePrincipal>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM identity_service_principals WHERE id = $1 AND status != 'deleted'`,
          [id],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapServicePrincipal(result.rows[0]!) };
      } catch {
        return safeError("Failed to get service principal");
      }
    },

    async listServicePrincipalsByOrg(orgId: string): Promise<IdentityResult<ServicePrincipal[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM identity_service_principals WHERE org_id = $1 AND status != 'deleted' ORDER BY created_at DESC`,
          [orgId],
        );
        return { ok: true, value: result.rows.map(mapServicePrincipal) };
      } catch {
        return safeError("Failed to list service principals");
      }
    },

    // --- API Keys ---

    async createApiKey(input: CreateApiKeyInput): Promise<IdentityResult<ApiKey>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO identity_api_keys (id, service_principal_id, org_id, key_prefix, key_hash, label, expires_at, created_by, created_at, updated_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $9
            WHERE $10 IS NULL OR EXISTS (SELECT 1 FROM membership_role_assignments WHERE org_id = $3 AND subject_id = $10 AND revoked_at IS NULL)
              AND (substr($10, 1, 4) <> 'usr_' OR EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $3 AND subject_id = $10 AND status = 'active'))
           ON CONFLICT (id) DO NOTHING
           RETURNING id, service_principal_id, org_id, key_prefix, label, status, expires_at, last_used_at, revoked_at, revoked_by, created_by, created_at, updated_at`,
          [input.id, input.servicePrincipalId, input.orgId, input.keyPrefix, input.keyHash, input.label ?? "", input.expiresAt?.toISOString() ?? null, input.createdBy, input.createdAt.toISOString(), input.makerSubjectId ?? null],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "api_key" } };
        }
        return { ok: true, value: mapApiKey(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "api_key" } };
        }
        return safeError("Failed to create API key");
      }
    },

    async getApiKeyByKeyHash(keyHash: string): Promise<IdentityResult<ApiKey>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, service_principal_id, org_id, key_prefix, label, status, expires_at, last_used_at, revoked_at, revoked_by, created_by, created_at, updated_at
           FROM identity_api_keys WHERE key_hash = $1 AND status = 'active'`,
          [keyHash],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapApiKey(result.rows[0]!) };
      } catch {
        return safeError("Failed to get API key by hash");
      }
    },

    async touchApiKeyLastUsed(id: string, at: Date): Promise<IdentityResult<void>> {
      try {
        await executor.execute(
          `UPDATE identity_api_keys SET last_used_at = $2
           WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < $3)`,
          [id, at.toISOString(), new Date(at.getTime() - 60_000).toISOString()],
        );
        return { ok: true, value: undefined };
      } catch {
        return safeError("Failed to record API key use");
      }
    },

    async listApiKeysByOrg(params: ApiKeyPageQueryParams): Promise<IdentityResult<ApiKeyPagedResult>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];

        if (params.cursor) {
          sql = `SELECT id, service_principal_id, org_id, key_prefix, label, status, expires_at, last_used_at, revoked_at, revoked_by, created_by, created_at, updated_at
           FROM identity_api_keys
           WHERE org_id = $1
             AND (created_at, id) < ($3, $4)
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [params.orgId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT id, service_principal_id, org_id, key_prefix, label, status, expires_at, last_used_at, revoked_at, revoked_by, created_by, created_at, updated_at
           FROM identity_api_keys
           WHERE org_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [params.orgId, fetchLimit];
        }

        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapApiKey);

        let nextCursor: import("./types.js").ApiKeyCursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }

        return { ok: true, value: { items: rows, nextCursor } };
      } catch {
        return safeError("Failed to list API keys");
      }
    },

    async revokeApiKey(id: string, revokedBy: string, revokedAt: Date): Promise<IdentityResult<ApiKey>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE identity_api_keys
           SET status = 'revoked', revoked_at = $2, revoked_by = $3, updated_at = $2
           WHERE id = $1 AND status = 'active'
           RETURNING id, service_principal_id, org_id, key_prefix, label, status, expires_at, last_used_at, revoked_at, revoked_by, created_by, created_at, updated_at`,
          [id, revokedAt.toISOString(), revokedBy],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapApiKey(result.rows[0]!) };
      } catch {
        return safeError("Failed to revoke API key");
      }
    },
  };
}
