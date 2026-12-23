// keeper-teams KT-2 (design §1.1): Keeper's settings for a teamspace. The
// project is projects-worker's and its people are membership-worker's; who
// may do what is pages-worker's decision. This stores the settings, scoped
// by organization.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { PagesResult } from "./types.js";

type Row = Record<string, unknown>;

/**
 * KT-2 review: who may see a section's rows changed, and a list rollup in
 * another database may hold their values. Every computed value of a database
 * with a list rollup is emptied and marked stale, so none shows the old
 * answer; the next query computes it again under the new sections
 * (pages-worker's databases/compute.ts).
 */
export function hideListRollups(orgId: string): SqlStatement {
  return {
    text: `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num, computed, stale)
           SELECT r.org_id, r.database_id, r.id, p.id, 'null', NULL, NULL, 1, 1
             FROM kp_db_properties p JOIN kp_pages r ON r.org_id = p.org_id AND r.database_id = p.database_id AND r.kind = 'row'
            WHERE p.org_id = $1 AND p.type IN ('rollup', 'formula')
              AND p.database_id IN (SELECT l.database_id FROM kp_db_properties l
                                     WHERE l.org_id = $1 AND l.type = 'rollup' AND json_extract(l.config, '$.fn') IN ('show_original', 'show_unique'))
           ON CONFLICT (page_id, property_id) DO UPDATE SET value = 'null', sort_text = NULL, sort_num = NULL, stale = 1`,
    params: [orgId],
  };
}

export type TeamspaceAccess = "open" | "closed" | "private";
export type TeamspaceDefaultRole = "project_builder" | "project_viewer";

export interface Teamspace {
  projectId: string;
  orgId: string;
  name: string;
  icon: string | null;
  access: TeamspaceAccess;
  defaultRole: TeamspaceDefaultRole;
  position: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

export interface TeamspaceChanges {
  name?: string;
  icon?: string | null;
  access?: TeamspaceAccess;
  defaultRole?: TeamspaceDefaultRole;
  position?: string;
  /** A date archives, null brings back. */
  archivedAt?: Date | null;
}

export interface TeamspacesRepository {
  /** `record`: statements (the audit entry) that land in the same batch, or not at all. */
  create(input: Omit<Teamspace, "updatedAt" | "archivedAt">, record?: readonly SqlStatement[]): Promise<PagesResult<Teamspace>>;
  get(orgId: string, projectId: string): Promise<PagesResult<Teamspace | null>>;
  /** Every teamspace of the workspace in sidebar order, archived ones included. */
  list(orgId: string): Promise<PagesResult<Teamspace[]>>;
  update(orgId: string, projectId: string, changes: TeamspaceChanges, at: Date, record?: readonly SqlStatement[]): Promise<PagesResult<Teamspace | null>>;
  /** The teamspace's pages, last edited first. */
  pageIds(orgId: string, projectId: string, limit: number): Promise<PagesResult<string[]>>;
  /** The workspace's live pages in any section, last edited first. */
  recentPageIds(orgId: string, limit: number): Promise<PagesResult<string[]>>;
}

function map(row: Row): Teamspace {
  return {
    projectId: String(row.project_id),
    orgId: String(row.org_id),
    name: String(row.name),
    icon: (row.icon as string | null) ?? null,
    access: String(row.access) as TeamspaceAccess,
    defaultRole: String(row.default_role) as TeamspaceDefaultRole,
    position: String(row.position),
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
    archivedAt: row.archived_at ? new Date(String(row.archived_at)) : null,
  };
}

const internal = (message: string) => ({ ok: false as const, error: { kind: "internal" as const, message } });

export function createTeamspacesRepository(executor: SqlExecutor): TeamspacesRepository {
  return {
    async create(input, record = []) {
      try {
        const at = input.createdAt.toISOString();
        const insert: SqlStatement = {
          text: `INSERT INTO kp_teamspaces (project_id, org_id, name, icon, access, default_role, position, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING *`,
          params: [input.projectId, input.orgId, input.name, input.icon, input.access, input.defaultRole, input.position, input.createdBy, at],
        };
        const rows = (await executeBatch(executor, [insert, ...record]))[0]!.rows as Row[];
        return rows[0] ? { ok: true, value: map(rows[0]) } : internal("Failed to create the teamspace");
      } catch {
        return internal("Failed to create the teamspace");
      }
    },

    async get(orgId, projectId) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT * FROM kp_teamspaces WHERE org_id = $1 AND project_id = $2`, [orgId, projectId]);
        return { ok: true, value: rows[0] ? map(rows[0]) : null };
      } catch {
        return internal("Failed to read the teamspace");
      }
    },

    async list(orgId) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT * FROM kp_teamspaces WHERE org_id = $1 ORDER BY position, project_id`, [orgId]);
        return { ok: true, value: rows.map(map) };
      } catch {
        return internal("Failed to list teamspaces");
      }
    },

    async update(orgId, projectId, changes, at, record = []) {
      const params: unknown[] = [orgId, projectId, at.toISOString()];
      const sets = ["updated_at = $3"];
      const set = (column: string, value: unknown) => {
        params.push(value);
        sets.push(`${column} = $${params.length}`);
      };
      if (changes.name !== undefined) set("name", changes.name);
      if (changes.icon !== undefined) set("icon", changes.icon);
      if (changes.access !== undefined) set("access", changes.access);
      if (changes.defaultRole !== undefined) set("default_role", changes.defaultRole);
      if (changes.position !== undefined) set("position", changes.position);
      if (changes.archivedAt !== undefined) set("archived_at", changes.archivedAt?.toISOString() ?? null);
      try {
        const update: SqlStatement = { text: `UPDATE kp_teamspaces SET ${sets.join(", ")} WHERE org_id = $1 AND project_id = $2 RETURNING *`, params };
        const rows = (await executeBatch(executor, [update, ...record, ...(changes.access !== undefined ? [hideListRollups(orgId)] : [])]))[0]!.rows as Row[];
        return { ok: true, value: rows[0] ? map(rows[0]) : null };
      } catch {
        return internal("Failed to change the teamspace");
      }
    },

    async pageIds(orgId, projectId, limit) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT id FROM kp_pages WHERE org_id = $1 AND teamspace_id = $2 AND trashed_at IS NULL ORDER BY updated_at DESC, id LIMIT $3`,
          [orgId, projectId, limit],
        );
        return { ok: true, value: rows.map((r) => String(r.id)) };
      } catch {
        return internal("Failed to list the teamspace's pages");
      }
    },

    async recentPageIds(orgId, limit) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT id FROM kp_pages WHERE org_id = $1 AND trashed_at IS NULL ORDER BY updated_at DESC, id LIMIT $2`, [orgId, limit]);
        return { ok: true, value: rows.map((r) => String(r.id)) };
      } catch {
        return internal("Failed to list the workspace's pages");
      }
    },
  };
}
