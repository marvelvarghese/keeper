// keeper-teams KT-6 (design §5): the email domains a workspace has shown it
// owns, its identity provider, and what a sign-in through it may use once.
// identity-worker decides who may change these; this stores them.

import { isUniqueViolation } from "../d1/errors.js";
import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { IdentityResult } from "./types.js";

export type SsoRole = "viewer" | "builder";
export type SsoProtocol = "oidc" | "saml";
export type SsoStatus = "draft" | "active" | "disabled";

/** At most this many domains, and connections, a workspace. */
export const DOMAINS_MAX = 50;
export const CONNECTIONS_MAX = 10;

export interface OrgDomain {
  /** `dom_<32 hex>` */
  id: string;
  orgId: string;
  domain: string;
  token: string;
  verifiedAt: Date | null;
  autoJoin: boolean;
  autoJoinRole: SsoRole;
  requireSso: boolean;
  /** When its TXT record is next to be looked up. */
  checkAt: Date | null;
  /** Since when a look has found no record. */
  missingSince: Date | null;
  createdAt: Date;
}

export interface SsoConnection {
  /** `sso_<32 hex>` */
  id: string;
  orgId: string;
  protocol: SsoProtocol;
  name: string;
  issuer: string | null;
  clientId: string | null;
  /** The encrypted envelope. It never leaves identity-worker. */
  clientSecretEnc: string | null;
  /** Take an email the provider does not say it checked. */
  acceptUnverifiedEmail: boolean;
  idpEntityId: string | null;
  idpSsoUrl: string | null;
  idpCertificates: string[];
  defaultRole: SsoRole;
  status: SsoStatus;
  /** When somebody last signed in through it; null until it has worked once. */
  lastSignInAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SsoChange =
  | { kind: "done" }
  | { kind: "not_found" }
  /** The workspace already has this domain on its list. */
  | { kind: "exists" }
  /** Another workspace has verified it. */
  | { kind: "taken" }
  | { kind: "limit" }
  | { kind: "not_verified" }
  /** A domain can require SSO only through an active connection somebody has signed in with, which then has to stay. */
  | { kind: "needs_connection" }
  /** Another connection is active. */
  | { kind: "another_active" }
  /** Changed since the caller read it: read again. */
  | { kind: "stale" };

/** The audit entry, in the batch with the change. `where` holds only when the change is written; placeholders start at `$${firstParam}`. */
export type RecordSsoChange = (only: (firstParam: number) => { where: string; params: unknown[] }) => SqlStatement[];

export interface DomainChanges {
  autoJoin?: boolean;
  autoJoinRole?: SsoRole;
  requireSso?: boolean;
}

/** What an email's domain means for signing in. */
export interface DomainSignIn {
  domain: OrgDomain;
  connection: SsoConnection | null;
}

export interface SsoRepository {
  listDomains(orgId: Uuid): Promise<IdentityResult<OrgDomain[]>>;
  getDomain(orgId: Uuid, id: string): Promise<IdentityResult<OrgDomain | null>>;
  /** The workspace that has verified this domain, with its active connection; null when none has. */
  forDomain(domain: string): Promise<IdentityResult<DomainSignIn | null>>;
  addDomain(input: { id: string; orgId: Uuid; domain: string; token: string; by: string; at: Date; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  markVerified(input: { id: string; orgId: Uuid; at: Date; checkAt: Date; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  /** Takes the look at its record that is due, moving the next one to `next`. False when somebody else has it. */
  claimCheck(domain: OrgDomain, next: Date): Promise<IdentityResult<boolean>>;
  /** What a look found: the record there (null), or missing since then. */
  noteRecord(domain: OrgDomain, missingSince: Date | null, checkAt: Date): Promise<IdentityResult<void>>;
  /** It is no longer verified, and lets nobody in. `not_found` when it has changed since it was read. */
  lapseDomain(input: { domain: OrgDomain; at: Date; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  updateDomain(input: { id: string; orgId: Uuid; changes: DomainChanges; at: Date; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  removeDomain(input: { id: string; orgId: Uuid; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;

  listConnections(orgId: Uuid): Promise<IdentityResult<SsoConnection[]>>;
  getConnection(id: string): Promise<IdentityResult<SsoConnection | null>>;
  createConnection(input: { connection: Omit<SsoConnection, "status" | "lastSignInAt" | "createdAt" | "updatedAt">; by: string; at: Date; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  /** Writes `next` over `was`, what the caller read; `stale` when it has changed since. `unproven`: nobody has signed in with what it says now. */
  updateConnection(input: { was: SsoConnection; next: SsoConnection; unproven: boolean; at: Date; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  removeConnection(input: { id: string; orgId: Uuid; record: RecordSsoChange }): Promise<IdentityResult<SsoChange>>;
  recordSignIn(connection: SsoConnection, at: Date): Promise<IdentityResult<void>>;

  /** Keeps a key until `expiresAt`. False when it is there already. */
  keepOnce(input: { key: string; connectionId: string; value: string; expiresAt: Date; now: Date }): Promise<IdentityResult<boolean>>;
  /** Takes a key: its value the first time; null ever after, or once it has expired. */
  takeOnce(key: string, connectionId: string, now: Date): Promise<IdentityResult<string | null>>;
}

type Row = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const date = (value: unknown): Date | null => (typeof value === "string" ? new Date(value) : null);
const role = (value: unknown): SsoRole => (value === "builder" ? "builder" : "viewer");

function mapDomain(row: Row): OrgDomain {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    domain: String(row.domain),
    token: String(row.token),
    verifiedAt: date(row.verified_at),
    autoJoin: Number(row.auto_join) === 1,
    autoJoinRole: role(row.auto_join_role),
    requireSso: Number(row.require_sso) === 1,
    checkAt: date(row.check_at),
    missingSince: date(row.missing_since),
    createdAt: new Date(String(row.created_at)),
  };
}

function certificates(value: unknown): string[] {
  try {
    const list: unknown = JSON.parse(String(value ?? "[]"));
    return Array.isArray(list) ? list.filter((c): c is string => typeof c === "string") : [];
  } catch {
    return [];
  }
}

function mapConnection(row: Row): SsoConnection {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    protocol: row.protocol === "saml" ? "saml" : "oidc",
    name: String(row.name),
    issuer: text(row.issuer),
    clientId: text(row.client_id),
    clientSecretEnc: text(row.client_secret_enc),
    acceptUnverifiedEmail: Number(row.accept_unverified_email) === 1,
    idpEntityId: text(row.idp_entity_id),
    idpSsoUrl: text(row.idp_sso_url),
    idpCertificates: certificates(row.idp_certificates),
    defaultRole: role(row.default_role),
    status: row.status === "active" ? "active" : row.status === "disabled" ? "disabled" : "draft",
    lastSignInAt: date(row.last_sign_in_at),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function failure(message: string, cause: unknown): IdentityResult<never> {
  const e = cause as { name?: unknown };
  // The name only: a driver's message can quote what was bound.
  console.error(`[sso] ${message}`, { name: typeof e?.name === "string" ? e.name : undefined });
  return { ok: false, error: { kind: "internal", message } };
}

const done: IdentityResult<SsoChange> = { ok: true, value: { kind: "done" } };
const not = (kind: Exclude<SsoChange["kind"], "done">): IdentityResult<SsoChange> => ({ ok: true, value: { kind } });

/** Holds while the workspace has a connection people are known to get in through. */
const WORKING = (org: string) => `EXISTS (SELECT 1 FROM identity_sso_connections c WHERE c.org_id = ${org} AND c.status = 'active' AND c.last_sign_in_at IS NOT NULL)`;
/** Holds while no domain of the workspace depends on its connection. */
const NOT_REQUIRED = (org: string) => `NOT EXISTS (SELECT 1 FROM identity_org_domains d WHERE d.org_id = ${org} AND d.require_sso = 1)`;

export function createSsoRepository(executor: SqlExecutor): SsoRepository {
  async function one<T>(sql: string, params: unknown[], map: (row: Row) => T): Promise<IdentityResult<T | null>> {
    try {
      const { rows } = await executor.execute<Row>(sql, params);
      return { ok: true, value: rows[0] ? map(rows[0]) : null };
    } catch (err) {
      return failure("Failed to read", err);
    }
  }
  async function many<T>(sql: string, params: unknown[], map: (row: Row) => T): Promise<IdentityResult<T[]>> {
    try {
      const { rows } = await executor.execute<Row>(sql, params);
      return { ok: true, value: rows.map(map) };
    } catch (err) {
      return failure("Failed to list", err);
    }
  }
  const getDomain = (orgId: string, id: string) => one(`SELECT * FROM identity_org_domains WHERE org_id = $1 AND id = $2`, [orgId, id], mapDomain);
  const getConnection = (id: string) => one(`SELECT * FROM identity_sso_connections WHERE id = $1`, [id], mapConnection);

  return {
    listDomains: (orgId) => many(`SELECT * FROM identity_org_domains WHERE org_id = $1 ORDER BY domain`, [orgId], mapDomain),
    getDomain,

    async forDomain(domain) {
      const found = await one(`SELECT * FROM identity_org_domains WHERE domain = $1 AND verified_at IS NOT NULL`, [domain], mapDomain);
      if (!found.ok || !found.value) return found as IdentityResult<null>;
      const connection = await one(`SELECT * FROM identity_sso_connections WHERE org_id = $1 AND status = 'active'`, [found.value.orgId], mapConnection);
      return connection.ok ? { ok: true, value: { domain: found.value, connection: connection.value } } : connection;
    },

    async addDomain({ id, orgId, domain, token, by, at, record }) {
      try {
        const [made] = await executeBatch(executor, [
          {
            text: `INSERT INTO identity_org_domains (id, org_id, domain, token, created_by, created_at, updated_at)
                   SELECT $1, $2, $3, $4, $5, $6, $6
                    WHERE (SELECT COUNT(*) FROM identity_org_domains WHERE org_id = $2) < ${DOMAINS_MAX}
                   RETURNING id`,
            params: [id, orgId, domain, token, by, at.toISOString()],
          },
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_org_domains WHERE id = $${n})`, params: [id] })),
        ]);
        return made?.rows.length ? done : not("limit");
      } catch (err) {
        return isUniqueViolation(err) ? not("exists") : failure("Failed to add the domain", err);
      }
    },

    async markVerified({ id, orgId, at, checkAt, record }) {
      const stamp = at.toISOString();
      try {
        const [marked] = await executeBatch(executor, [
          {
            text: `UPDATE identity_org_domains SET verified_at = $3, updated_at = $3, check_at = $4, missing_since = NULL WHERE org_id = $1 AND id = $2 AND verified_at IS NULL RETURNING id`,
            params: [orgId, id, stamp, checkAt.toISOString()],
          },
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_org_domains WHERE id = $${n} AND verified_at = $${n + 1})`, params: [id, stamp] })),
        ]);
        if (marked?.rows.length) return done;
        const there = await getDomain(orgId, id);
        if (!there.ok) return there;
        // Verified by a request that ran at the same time: that is what was asked for.
        return there.value ? done : not("not_found");
      } catch (err) {
        return isUniqueViolation(err) ? not("taken") : failure("Failed to verify the domain", err);
      }
    },

    async claimCheck(domain, next) {
      try {
        const { rows } = await executor.execute<Row>(`UPDATE identity_org_domains SET check_at = $3 WHERE id = $1 AND verified_at IS NOT NULL AND check_at IS $2 RETURNING id`, [
          domain.id, domain.checkAt?.toISOString() ?? null, next.toISOString(),
        ]);
        return { ok: true, value: rows.length > 0 };
      } catch (err) {
        return failure("Failed to take a domain's check", err);
      }
    },

    async noteRecord(domain, missingSince, checkAt) {
      try {
        await executor.execute(`UPDATE identity_org_domains SET missing_since = $2, check_at = $3 WHERE id = $1 AND verified_at = $4`, [
          domain.id, missingSince?.toISOString() ?? null, checkAt.toISOString(), domain.verifiedAt!.toISOString(),
        ]);
        return { ok: true, value: undefined };
      } catch (err) {
        return failure("Failed to note a domain's record", err);
      }
    },

    async lapseDomain({ domain, at, record }) {
      const verified = domain.verifiedAt!.toISOString();
      try {
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_org_domains WHERE id = $${n} AND verified_at = $${n + 1})`, params: [domain.id, verified] })),
          {
            text: `UPDATE identity_org_domains SET verified_at = NULL, auto_join = 0, require_sso = 0, check_at = NULL, missing_since = NULL, updated_at = $3 WHERE id = $1 AND verified_at = $2 RETURNING id`,
            params: [domain.id, verified, at.toISOString()],
          },
        ]);
        return results[results.length - 1]?.rows.length ? done : not("not_found");
      } catch (err) {
        return failure("Failed to end a domain's verification", err);
      }
    },

    async updateDomain({ id, orgId, changes, at, record }) {
      const stamp = at.toISOString();
      const params: unknown[] = [orgId, id, stamp];
      const set = (column: string, value: unknown) => `, ${column} = $${params.push(value)}`;
      const sets = [
        changes.autoJoin === undefined ? "" : set("auto_join", Number(changes.autoJoin)),
        changes.autoJoinRole === undefined ? "" : set("auto_join_role", changes.autoJoinRole),
        changes.requireSso === undefined ? "" : set("require_sso", Number(changes.requireSso)),
      ].join("");
      try {
        const [changed] = await executeBatch(executor, [
          {
            text: `UPDATE identity_org_domains SET updated_at = $3${sets}
                    WHERE org_id = $1 AND id = $2 AND verified_at IS NOT NULL${changes.requireSso ? ` AND ${WORKING("$1")}` : ""}
                   RETURNING id`,
            params,
          },
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_org_domains WHERE id = $${n} AND updated_at = $${n + 1})`, params: [id, stamp] })),
        ]);
        if (changed?.rows.length) return done;
        const there = await getDomain(orgId, id);
        if (!there.ok) return there;
        return not(!there.value ? "not_found" : !there.value.verifiedAt ? "not_verified" : "needs_connection");
      } catch (err) {
        return failure("Failed to change the domain", err);
      }
    },

    async removeDomain({ id, orgId, record }) {
      try {
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_org_domains WHERE org_id = $${n} AND id = $${n + 1})`, params: [orgId, id] })),
          { text: `DELETE FROM identity_org_domains WHERE org_id = $1 AND id = $2 RETURNING id`, params: [orgId, id] },
        ]);
        return results[results.length - 1]?.rows.length ? done : not("not_found");
      } catch (err) {
        return failure("Failed to remove the domain", err);
      }
    },

    listConnections: (orgId) => many(`SELECT * FROM identity_sso_connections WHERE org_id = $1 ORDER BY created_at, id`, [orgId], mapConnection),
    getConnection,

    async createConnection({ connection: c, by, at, record }) {
      try {
        const [made] = await executeBatch(executor, [
          {
            text: `INSERT INTO identity_sso_connections
                     (id, org_id, protocol, name, issuer, client_id, client_secret_enc, idp_entity_id, idp_sso_url, idp_certificates, default_role, status, created_by, created_at, updated_at, accept_unverified_email)
                   SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'draft', $12, $13, $13, $14
                    WHERE (SELECT COUNT(*) FROM identity_sso_connections WHERE org_id = $2) < ${CONNECTIONS_MAX}
                   RETURNING id`,
            params: [c.id, c.orgId, c.protocol, c.name, c.issuer, c.clientId, c.clientSecretEnc, c.idpEntityId, c.idpSsoUrl, JSON.stringify(c.idpCertificates), c.defaultRole, by, at.toISOString(), Number(c.acceptUnverifiedEmail)],
          },
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_sso_connections WHERE id = $${n})`, params: [c.id] })),
        ]);
        return made?.rows.length ? done : not("limit");
      } catch (err) {
        return failure("Failed to add the connection", err);
      }
    },

    async updateConnection({ was, next: c, unproven, at, record }) {
      // Always later than what was read, so a second write over the same read finds it changed.
      const stamp = new Date(Math.max(at.getTime(), was.updatedAt.getTime() + 1)).toISOString();
      // A domain that requires it would have nothing known to work.
      const leaving = was.status === "active" && (c.status !== "active" || unproven);
      try {
        const [changed] = await executeBatch(executor, [
          {
            text: `UPDATE identity_sso_connections
                      SET name = $4, issuer = $5, client_id = $6, client_secret_enc = $7, idp_entity_id = $8, idp_sso_url = $9, idp_certificates = $10, default_role = $11, status = $12, updated_at = $13, accept_unverified_email = $14${unproven ? ", last_sign_in_at = NULL" : ""}
                    WHERE org_id = $1 AND id = $2 AND updated_at = $3${leaving ? ` AND ${NOT_REQUIRED("$1")}` : ""}
                   RETURNING id`,
            params: [was.orgId, was.id, was.updatedAt.toISOString(), c.name, c.issuer, c.clientId, c.clientSecretEnc, c.idpEntityId, c.idpSsoUrl, JSON.stringify(c.idpCertificates), c.defaultRole, c.status, stamp, Number(c.acceptUnverifiedEmail)],
          },
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_sso_connections WHERE id = $${n} AND updated_at = $${n + 1})`, params: [was.id, stamp] })),
        ]);
        if (changed?.rows.length) return done;
        const there = await getConnection(was.id);
        if (!there.ok) return there;
        if (!there.value) return not("not_found");
        return not(there.value.updatedAt.getTime() === was.updatedAt.getTime() ? "needs_connection" : "stale");
      } catch (err) {
        return isUniqueViolation(err) ? not("another_active") : failure("Failed to change the connection", err);
      }
    },

    async removeConnection({ id, orgId, record }) {
      const removable = (org: string, key: string) => `org_id = ${org} AND id = ${key} AND (status <> 'active' OR ${NOT_REQUIRED(org)})`;
      try {
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_sso_connections WHERE ${removable(`$${n}`, `$${n + 1}`)})`, params: [orgId, id] })),
          { text: `DELETE FROM identity_sso_connections WHERE ${removable("$1", "$2")} RETURNING id`, params: [orgId, id] },
        ]);
        if (results[results.length - 1]?.rows.length) return done;
        const there = await getConnection(id);
        if (!there.ok) return there;
        return not(there.value?.orgId === orgId ? "needs_connection" : "not_found");
      } catch (err) {
        return failure("Failed to remove the connection", err);
      }
    },

    async recordSignIn(connection, at) {
      try {
        await executor.execute(`UPDATE identity_sso_connections SET last_sign_in_at = $2 WHERE id = $1 AND updated_at = $3`, [connection.id, at.toISOString(), connection.updatedAt.toISOString()]);
        return { ok: true, value: undefined };
      } catch (err) {
        return failure("Failed to record the sign-in", err);
      }
    },

    async keepOnce({ key, connectionId, value, expiresAt, now }) {
      try {
        const [, kept] = await executeBatch(executor, [
          // A few of the expired ones each time, so the table stays small without a timer.
          { text: `DELETE FROM identity_sso_once WHERE key IN (SELECT key FROM identity_sso_once WHERE expires_at <= $1 ORDER BY expires_at LIMIT 50)`, params: [now.toISOString()] },
          {
            text: `INSERT INTO identity_sso_once (key, connection_id, value, expires_at) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO NOTHING RETURNING key`,
            params: [key, connectionId, value, expiresAt.toISOString()],
          },
        ]);
        return { ok: true, value: (kept?.rows.length ?? 0) > 0 };
      } catch (err) {
        return failure("Failed to keep a one-time key", err);
      }
    },

    async takeOnce(key, connectionId, now) {
      try {
        const { rows } = await executor.execute<Row>(`DELETE FROM identity_sso_once WHERE key = $1 AND connection_id = $2 RETURNING value, expires_at`, [key, connectionId]);
        const row = rows[0];
        return { ok: true, value: row && String(row.expires_at) > now.toISOString() ? String(row.value) : null };
      } catch (err) {
        return failure("Failed to take a one-time key", err);
      }
    },
  };
}
