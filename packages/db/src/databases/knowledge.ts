// keeper-knowledge KE-1 (design §1): which databases hold an owner's people,
// companies and tasks (kp_role_databases, migration 580). pages-worker decides
// who may change it, and asks whether a page is still there.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface RoleDatabase {
  /** `home` is the page that holds the databases. */
  role: string;
  pageId: string;
  /** Column key → property UUID. */
  columns: Record<string, string>;
  on: boolean;
  /** The owner said yes to filling it though others can open it. */
  sharedOk: boolean;
  /** When the owner first had one. */
  since: string;
}

export interface KnowledgeRepository {
  list(orgId: string, owner: string): Promise<RoleDatabase[]>;
  /**
   * Gives roles their page and columns. One that has none gets it; one whose
   * page is still `replaces` gets the new page. Of two at once the first
   * holds, so read again for who won.
   */
  claim(orgId: string, owner: string, wanted: ReadonlyArray<{ role: string; pageId: string; columns: Record<string, string>; replaces?: string }>, at: Date): Promise<void>;
  /** Whether the page of this database was deleted for good. Asked in one go, so one being made at this moment is not taken for it. */
  isUsedUp(orgId: string, pageId: string): Promise<boolean>;
  setOn(orgId: string, owner: string, role: string, on: boolean, at: Date): Promise<boolean>;
}

function columnsOf(raw: unknown): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

/** Points a role at a page, whatever it had: for the batch that adds what links it to the others. */
export function useDatabaseStatement(orgId: string, owner: string, role: string, pageId: string, columns: Record<string, string>, sharedOk: boolean, at: Date): SqlStatement {
  return {
    text: `INSERT INTO kp_role_databases (org_id, owner, role, page_id, columns, state, shared_ok, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 'on', $7, $6, $6)
           ON CONFLICT (org_id, owner, role) DO UPDATE SET page_id = excluded.page_id, columns = excluded.columns, state = 'on', shared_ok = excluded.shared_ok, updated_at = excluded.updated_at`,
    params: [orgId, owner, role, pageId, JSON.stringify(columns), at.toISOString(), sharedOk ? 1 : 0],
  };
}

/** Adds columns to a role's map, while it still has that page. */
export function addColumnsStatement(orgId: string, owner: string, role: string, pageId: string, columns: Record<string, string>, at: Date): SqlStatement {
  return {
    text: `UPDATE kp_role_databases SET columns = json_patch(columns, $5), updated_at = $6 WHERE org_id = $1 AND owner = $2 AND role = $3 AND page_id = $4`,
    params: [orgId, owner, role, pageId, JSON.stringify(columns), at.toISOString()],
  };
}

export function createKnowledgeRepository(executor: SqlExecutor): KnowledgeRepository {
  return {
    async list(orgId, owner) {
      const { rows } = await executor.execute<Row>(`SELECT role, page_id, columns, state, shared_ok, created_at FROM kp_role_databases WHERE org_id = $1 AND owner = $2`, [orgId, owner]);
      return rows.map((r) => ({ role: String(r.role), pageId: String(r.page_id), columns: columnsOf(r.columns), on: r.state === "on", sharedOk: Number(r.shared_ok) === 1, since: String(r.created_at) }));
    },

    async claim(orgId, owner, wanted, at) {
      if (wanted.length === 0) return;
      await executeBatch(
        executor,
        wanted.map(({ role, pageId, columns, replaces }) => ({
          text: `INSERT INTO kp_role_databases (org_id, owner, role, page_id, columns, state, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, 'on', $6, $6)
                 ON CONFLICT (org_id, owner, role) DO UPDATE SET page_id = excluded.page_id, columns = excluded.columns, state = 'on', shared_ok = 0, updated_at = excluded.updated_at
                  WHERE kp_role_databases.page_id = $7`,
          params: [orgId, owner, role, pageId, JSON.stringify(columns), at.toISOString(), replaces ?? null],
        })),
      );
    },

    async isUsedUp(orgId, pageId) {
      const { rows } = await executor.execute<Row>(
        `SELECT 1 AS hit FROM kp_databases x WHERE x.org_id = $1 AND x.page_id = $2 AND NOT EXISTS (SELECT 1 FROM kp_pages p WHERE p.id = x.page_id)`,
        [orgId, pageId],
      );
      return rows.length > 0;
    },

    async setOn(orgId, owner, role, on, at) {
      const { rows } = await executor.execute<Row>(
        `UPDATE kp_role_databases SET state = $4, updated_at = $5 WHERE org_id = $1 AND owner = $2 AND role = $3 RETURNING role`,
        [orgId, owner, role, on ? "on" : "off", at.toISOString()],
      );
      return rows.length > 0;
    },
  };
}
