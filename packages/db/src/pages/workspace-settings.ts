// keeper-teams KT-5 (design §4): what a workspace lets its people do with
// pages. pages-worker decides who may read and change this and enforces it;
// this stores it, one row per workspace. No row means the defaults.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { PagesResult } from "./types.js";

type Row = Record<string, unknown>;

export type TeamspaceCreation = "members" | "admins";

export interface WorkspaceSettings {
  guestsAllowed: boolean;
  publishAllowed: boolean;
  exportAllowed: boolean;
  teamspaceCreation: TeamspaceCreation;
}

export const DEFAULT_WORKSPACE_SETTINGS: Readonly<WorkspaceSettings> = {
  guestsAllowed: true,
  publishAllowed: true,
  exportAllowed: true,
  teamspaceCreation: "members",
};

/** Public links that work now: pages on the web, and forms open to anyone. */
export interface PublishedCounts {
  pages: number;
  forms: number;
}

export interface WorkspaceSettingsRepository {
  get(orgId: string): Promise<PagesResult<WorkspaceSettings>>;
  /**
   * Writes only the settings named, so two people changing different ones both
   * keep theirs. `record` (the audit entry) lands with it, or neither does.
   */
  update(orgId: string, changes: Partial<WorkspaceSettings>, by: string, at: Date, record?: readonly SqlStatement[]): Promise<PagesResult<WorkspaceSettings>>;
  published(orgId: string): Promise<PagesResult<PublishedCounts>>;
  /** Removes every page's public link and revokes every form's, with `record` in the same batch. Answers how many there were. */
  unpublishAll(orgId: string, at: Date, record?: readonly SqlStatement[]): Promise<PagesResult<PublishedCounts>>;
}

const COLUMNS: ReadonlyArray<[keyof WorkspaceSettings, string]> = [
  ["guestsAllowed", "guests_allowed"],
  ["publishAllowed", "publish_allowed"],
  ["exportAllowed", "export_allowed"],
  ["teamspaceCreation", "teamspace_creation"],
];

const internal = (message: string) => ({ ok: false as const, error: { kind: "internal" as const, message } });

function mapSettings(row: Row): WorkspaceSettings {
  return {
    guestsAllowed: Number(row.guests_allowed) === 1,
    publishAllowed: Number(row.publish_allowed) === 1,
    exportAllowed: Number(row.export_allowed) === 1,
    teamspaceCreation: row.teamspace_creation === "members" ? "members" : "admins",
  };
}

function stored(value: boolean | TeamspaceCreation | undefined): unknown {
  return typeof value === "boolean" ? Number(value) : value;
}

export function createWorkspaceSettingsRepository(executor: SqlExecutor): WorkspaceSettingsRepository {
  return {
    async get(orgId) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT * FROM kp_workspace_settings WHERE org_id = $1`, [orgId]);
        return { ok: true, value: rows[0] ? mapSettings(rows[0]) : { ...DEFAULT_WORKSPACE_SETTINGS } };
      } catch {
        return internal("Failed to read the workspace's settings");
      }
    },

    async update(orgId, changes, by, at, record = []) {
      const named = COLUMNS.filter(([key]) => changes[key] !== undefined);
      const columns = named.map(([, column]) => `, ${column}`).join("");
      const values = named.map((_, i) => `, $${i + 4}`).join("");
      const sets = named.map(([, column]) => `, ${column} = excluded.${column}`).join("");
      try {
        const [written] = await executeBatch(executor, [
          {
            text: `INSERT INTO kp_workspace_settings (org_id, updated_by, updated_at${columns})
                   VALUES ($1, $2, $3${values})
                   ON CONFLICT (org_id) DO UPDATE SET updated_by = excluded.updated_by, updated_at = excluded.updated_at${sets}
                   RETURNING *`,
            params: [orgId, by, at.toISOString(), ...named.map(([key]) => stored(changes[key]))],
          },
          ...record,
        ]);
        const row = written?.rows[0] as Row | undefined;
        return row ? { ok: true, value: mapSettings(row) } : internal("Failed to write the workspace's settings");
      } catch {
        return internal("Failed to write the workspace's settings");
      }
    },

    async published(orgId) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT (SELECT COUNT(*) FROM kp_public_links WHERE org_id = $1) AS pages,
                  (SELECT COUNT(*) FROM kp_form_links WHERE org_id = $1 AND revoked_at IS NULL) AS forms`,
          [orgId],
        );
        return { ok: true, value: { pages: Number(rows[0]?.pages ?? 0), forms: Number(rows[0]?.forms ?? 0) } };
      } catch {
        return internal("Failed to count the public links");
      }
    },

    async unpublishAll(orgId, at, record = []) {
      try {
        const [pages, forms] = await executeBatch(executor, [
          { text: `DELETE FROM kp_public_links WHERE org_id = $1 RETURNING page_id`, params: [orgId] },
          { text: `UPDATE kp_form_links SET revoked_at = $2 WHERE org_id = $1 AND revoked_at IS NULL RETURNING slug`, params: [orgId, at.toISOString()] },
          ...record,
        ]);
        return { ok: true, value: { pages: pages?.rows.length ?? 0, forms: forms?.rows.length ?? 0 } };
      } catch {
        return internal("Failed to remove the public links");
      }
    },
  };
}
