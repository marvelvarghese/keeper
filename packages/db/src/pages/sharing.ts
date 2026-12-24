// keeper-sharing KS-7 (design §1, §2, §2.2): grants, restrictions and the
// lists built from them — who has access to a page, the pages shared with a
// person, a workspace's guests, restricted pages left with no holder. Who may
// change any of it is pages-worker's decision (full access); this module
// stores it, scoped by organization.

import { settingOn } from "./workspace-settings.js";
import type { SqlExecutor, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import type { PagesResult } from "./types.js";

type Row = Record<string, unknown>;

/**
 * True for the grant row `g` when it is the last member's full grant on a
 * restricted page: removing or lowering it would leave the page with no one
 * who can share it (design §2). Checked inside the statement that writes, so
 * two concurrent changes cannot both pass it.
 */
function lastFullHolder(g: string): string {
  return `(${g}.role = 'full' AND substr(${g}.principal, 1, 4) = 'usr_'
    AND EXISTS (SELECT 1 FROM kp_page_restrictions r WHERE r.org_id = ${g}.org_id AND r.page_id = ${g}.page_id)
    AND NOT EXISTS (SELECT 1 FROM kp_page_grants o
                     WHERE o.org_id = ${g}.org_id AND o.page_id = ${g}.page_id AND o.id <> ${g}.id
                       AND o.role = 'full' AND substr(o.principal, 1, 4) = 'usr_'))`;
}

/** KT-5: how much a role gives, to compare two in SQL. */
const rank = (role: string) => `(CASE ${role} WHEN 'view' THEN 1 WHEN 'comment' THEN 2 WHEN 'edit' THEN 3 WHEN 'full' THEN 4 END)`;

export type GrantRole = "view" | "comment" | "edit" | "full";

export interface PageGrant {
  id: string;
  orgId: string;
  pageId: string;
  /** `usr_…`, `email:<address>` or `workspace`. */
  principal: string;
  role: GrantRole;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/** A grant on the page or one of its ancestors, with the depth it sits at (0 = the page). */
export interface ChainGrant extends PageGrant {
  depth: number;
  pageTitle: string;
}

export interface ChainEntry {
  /** Every grant on the page and its ancestors up to (and including) the nearest restriction. */
  grants: ChainGrant[];
  /** The nearest restricted page at or above, with its depth; null when the workspace rule applies. */
  restrictedAt: { pageId: string; depth: number; title: string } | null;
}

export interface SharedPage {
  pageId: string;
  title: string;
  icon: string | null;
  orgId: string;
  parentId: string | null;
  /** KT-2: the teamspace it is in; null for the workspace section. */
  teamspaceId: string | null;
  role: GrantRole;
}

export interface GuestSummary {
  email: string;
  pages: number;
}

export interface SharingRepository {
  /** The page's grants and restriction chain, for the access list (design §4). */
  chain(orgId: string, pageId: string): Promise<PagesResult<ChainEntry>>;
  /** KH-4: whether someone outside the workspace can open the page: by a public link or a guest's grant, on it or on what it inherits from. Throws when it cannot be told. */
  outsiders(orgId: string, pageId: string): Promise<{ public: boolean; guests: boolean }>;
  /**
   * Writes or changes the principal's grant on the page; answers the grant.
   * `conflict` when it would lower the last member's full grant on a
   * restricted page.
   */
  putGrant(input: { id: string; orgId: string; pageId: string; principal: string; role: GrantRole; actor: string; at: Date; onlyRaise?: boolean }): Promise<PagesResult<PageGrant>>;
  getGrant(orgId: string, grantId: string): Promise<PagesResult<PageGrant | null>>;
  /** False when there was no such grant; `conflict` when it is the last member's full grant on a restricted page. */
  deleteGrant(orgId: string, grantId: string): Promise<PagesResult<boolean>>;
  /** The restriction and a full grant to the restricter, in one batch (design §2). */
  restrict(input: { orgId: string; pageId: string; actor: string; grantId: string; at: Date }): Promise<PagesResult<void>>;
  unrestrict(orgId: string, pageId: string): Promise<PagesResult<boolean>>;
  isRestricted(orgId: string, pageId: string): Promise<PagesResult<boolean>>;
  /** Live pages holding a grant whose principal is one of `principals`, in this org or (orgId null) any. */
  grantedPages(orgId: string | null, principals: string[], limit: number): Promise<PagesResult<SharedPage[]>>;
  /** KT-4: the live pages shared with any of these principals and the ones under them, last edited first. */
  pagesUnderGrants(orgId: string, principals: readonly string[], limit: number, pageIds?: readonly string[]): Promise<PagesResult<string[]>>;
  /** The workspace's guests: each `email:` principal with how many pages it holds. */
  guests(orgId: string): Promise<PagesResult<GuestSummary[]>>;
  /** Deletes every grant of one guest email in the workspace; answers how many. */
  /** Removes every grant of the email in the workspace; answers the pages they were on. */
  removeGuest(orgId: string, email: string): Promise<PagesResult<string[]>>;
  /** Restricted live pages of the workspace with their `usr_` full holders (empty when none). */
  restrictedPagesWithFullHolders(orgId: string, limit: number, pageId?: string): Promise<PagesResult<Array<{ pageId: string; title: string; holders: string[] }>>>;
}

function mapGrant(row: Row): PageGrant {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    pageId: String(row.page_id),
    principal: String(row.principal),
    role: String(row.role) as GrantRole,
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

const internal = (message: string) => ({ ok: false as const, error: { kind: "internal" as const, message } });

/** Chains of ancestors are walked at most this deep (as the access function). */
const MAX_DEPTH = 64;

/**
 * Restricts a page to `actor`: the restriction and their full grant, for the
 * batch that needs it (KE-1 makes a page restricted from its first moment).
 */
export function restrictStatements(input: { orgId: string; pageId: string; actor: string; grantId: string; at: Date }): SqlStatement[] {
  const at = input.at.toISOString();
  return [
    {
      text: `INSERT OR IGNORE INTO kp_page_restrictions (page_id, org_id, created_by, created_at)
             SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $1 AND kind <> 'row')`,
      params: [input.pageId, input.orgId, input.actor, at],
    },
    {
      // The restricter keeps full access, so a restricted page always has a holder.
      text: `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
             SELECT $1, $2, $3, $4, 'full', $4, $5, $5
              WHERE EXISTS (SELECT 1 FROM kp_page_restrictions WHERE page_id = $3 AND org_id = $2)
             ON CONFLICT (page_id, principal) DO UPDATE SET role = 'full', updated_at = excluded.updated_at`,
      params: [input.grantId, input.orgId, input.pageId, input.actor, at],
    },
  ];
}

export function createSharingRepository(executor: SqlExecutor): SharingRepository {
  return {
    async chain(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(
          `WITH RECURSIVE chain(page_id, parent_id, title, depth) AS (
             SELECT id, parent_id, title, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION ALL
             SELECT p.id, p.parent_id, p.title, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
              WHERE c.depth < ${MAX_DEPTH})
           SELECT c.page_id AS chain_page, c.title AS chain_title, c.depth, r.page_id AS restricted, g.*
             FROM chain c
             LEFT JOIN kp_page_restrictions r ON r.page_id = c.page_id AND r.org_id = $1
             LEFT JOIN kp_page_grants g ON g.page_id = c.page_id AND g.org_id = $1
            ORDER BY c.depth, g.created_at`,
          [orgId, pageId],
        );
        let restrictedAt: ChainEntry["restrictedAt"] = null;
        const grants: ChainGrant[] = [];
        for (const row of result.rows) {
          const depth = Number(row.depth);
          if (restrictedAt && depth > restrictedAt.depth) break;
          if (row.id !== null && row.id !== undefined) grants.push({ ...mapGrant(row), depth, pageTitle: String(row.chain_title ?? "") });
          if (row.restricted && !restrictedAt) restrictedAt = { pageId: String(row.chain_page), depth, title: String(row.chain_title ?? "") };
        }
        return { ok: true, value: { grants, restrictedAt } };
      } catch {
        return internal("Failed to read the page's access");
      }
    },

    async outsiders(orgId, pageId) {
      // Up to and with the first restricted page: nothing is inherited past it.
      const { rows } = await executor.execute<Row>(
        `WITH RECURSIVE chain(page_id, parent_id, depth) AS (
           SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
           UNION ALL
           SELECT p.id, p.parent_id, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
            WHERE c.depth < ${MAX_DEPTH} AND NOT EXISTS (SELECT 1 FROM kp_page_restrictions r WHERE r.org_id = $1 AND r.page_id = c.page_id))
         SELECT EXISTS (SELECT 1 FROM chain c JOIN kp_public_links l ON l.org_id = $1 AND l.page_id = c.page_id) AS link,
                EXISTS (SELECT 1 FROM chain c JOIN kp_page_grants g ON g.org_id = $1 AND g.page_id = c.page_id AND g.principal LIKE 'email:%') AS guest`,
        [orgId, pageId],
      );
      return { public: Number(rows[0]?.link) === 1, guests: Number(rows[0]?.guest) === 1 };
    },

    async putGrant(input) {
      try {
        const at = input.at.toISOString();
        const result = await executor.execute<Row>(
          `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $7
            WHERE EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $3)
              AND (substr($4, 1, 6) <> 'email:' OR ${settingOn("guests_allowed", "$2")}
                   OR EXISTS (SELECT 1 FROM kp_page_grants e WHERE e.org_id = $2 AND e.page_id = $3 AND e.principal = $4 AND ${rank("e.role")} >= ${rank("$5")}))
           ON CONFLICT (page_id, principal) DO UPDATE SET ${
             // KX-4: the one they have stays, with its time, when it is as high.
             input.onlyRaise
               ? `role = CASE WHEN ${rank("kp_page_grants.role")} >= ${rank("excluded.role")} THEN kp_page_grants.role ELSE excluded.role END,
                  updated_at = CASE WHEN ${rank("kp_page_grants.role")} >= ${rank("excluded.role")} THEN kp_page_grants.updated_at ELSE excluded.updated_at END`
               : "role = excluded.role, updated_at = excluded.updated_at"
           }
            WHERE excluded.role = 'full' OR ${input.onlyRaise ? "1 = 1" : `NOT ${lastFullHolder("kp_page_grants")}`}
           RETURNING *`,
          [input.id, input.orgId, input.pageId, input.principal, input.role, input.actor, at],
        );
        const row = result.rows[0];
        if (!row) {
          const page = await executor.execute<Row>(`SELECT 1 FROM kp_pages WHERE org_id = $1 AND id = $2`, [input.orgId, input.pageId]);
          return { ok: false, error: page.rows.length > 0 ? { kind: "conflict", entity: "grant" } : { kind: "not_found" } };
        }
        return { ok: true, value: mapGrant(row) };
      } catch {
        return internal("Failed to write the grant");
      }
    },

    async getGrant(orgId, grantId) {
      try {
        const result = await executor.execute<Row>(`SELECT * FROM kp_page_grants WHERE org_id = $1 AND id = $2`, [orgId, grantId]);
        return { ok: true, value: result.rows[0] ? mapGrant(result.rows[0]) : null };
      } catch {
        return internal("Failed to read the grant");
      }
    },

    async deleteGrant(orgId, grantId) {
      try {
        const result = await executor.execute<Row>(
          `DELETE FROM kp_page_grants WHERE org_id = $1 AND id = $2 AND NOT ${lastFullHolder("kp_page_grants")} RETURNING id`,
          [orgId, grantId],
        );
        if (result.rows.length > 0) return { ok: true, value: true };
        const left = await executor.execute<Row>(`SELECT 1 FROM kp_page_grants WHERE org_id = $1 AND id = $2`, [orgId, grantId]);
        return left.rows.length > 0 ? { ok: false, error: { kind: "conflict", entity: "grant" } } : { ok: true, value: false };
      } catch {
        return internal("Failed to delete the grant");
      }
    },

    async restrict(input) {
      try {
        await executeBatch(executor, restrictStatements(input));
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to restrict the page");
      }
    },

    async unrestrict(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(
          `DELETE FROM kp_page_restrictions WHERE org_id = $1 AND page_id = $2 RETURNING page_id`,
          [orgId, pageId],
        );
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return internal("Failed to lift the restriction");
      }
    },

    async isRestricted(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(`SELECT 1 AS hit FROM kp_page_restrictions WHERE org_id = $1 AND page_id = $2`, [orgId, pageId]);
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return internal("Failed to read the restriction");
      }
    },

    async grantedPages(orgId, principals, limit) {
      if (principals.length === 0) return { ok: true, value: [] };
      try {
        const params: unknown[] = [JSON.stringify(principals), limit];
        let scope = "";
        if (orgId) {
          params.push(orgId);
          scope = ` AND g.org_id = $3`;
        }
        const result = await executor.execute<Row>(
          `SELECT p.id, p.title, p.icon, p.org_id, p.parent_id, p.teamspace_id, g.role
             FROM kp_page_grants g
             JOIN kp_pages p ON p.id = g.page_id AND p.org_id = g.org_id AND p.trashed_at IS NULL
            WHERE g.principal IN (SELECT value FROM json_each($1))${scope}
            ORDER BY p.org_id, p.title COLLATE NOCASE, p.id
            LIMIT $2`,
          params,
        );
        return {
          ok: true,
          value: result.rows.map((r) => ({
            pageId: String(r.id),
            title: String(r.title ?? ""),
            icon: typeof r.icon === "string" ? r.icon : null,
            orgId: String(r.org_id),
            parentId: r.parent_id === null || r.parent_id === undefined ? null : String(r.parent_id),
            teamspaceId: r.teamspace_id === null || r.teamspace_id === undefined ? null : String(r.teamspace_id),
            role: String(r.role) as GrantRole,
          })),
        };
      } catch {
        return internal("Failed to list shared pages");
      }
    },

    async guests(orgId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT substr(g.principal, 7) AS email, COUNT(*) AS pages
             FROM kp_page_grants g JOIN kp_pages p ON p.id = g.page_id AND p.org_id = g.org_id AND p.trashed_at IS NULL
            WHERE g.org_id = $1 AND g.principal LIKE 'email:%'
            GROUP BY g.principal ORDER BY email`,
          [orgId],
        );
        return { ok: true, value: result.rows.map((r) => ({ email: String(r.email), pages: Number(r.pages) })) };
      } catch {
        return internal("Failed to list guests");
      }
    },

    async pagesUnderGrants(orgId, principals, limit, pageIds = []) {
      if (principals.length === 0 && pageIds.length === 0) return { ok: true, value: [] };
      try {
        const result = await executor.execute<Row>(
          `WITH RECURSIVE sub(id) AS (
             SELECT page_id FROM kp_page_grants WHERE org_id = $1 AND principal IN (SELECT value FROM json_each($2))
             UNION
             SELECT value FROM json_each($4)
             UNION
             SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1
           )
           SELECT p.id FROM kp_pages p JOIN sub ON sub.id = p.id WHERE p.org_id = $1 AND p.trashed_at IS NULL
            ORDER BY p.updated_at DESC, p.id LIMIT $3`,
          [orgId, JSON.stringify(principals), limit, JSON.stringify(pageIds)],
        );
        return { ok: true, value: result.rows.map((r) => String(r.id)) };
      } catch {
        return internal("Failed to list the pages shared with a group");
      }
    },

    async removeGuest(orgId, email) {
      try {
        const result = await executor.execute<Row>(
          `DELETE FROM kp_page_grants WHERE org_id = $1 AND principal = $2 RETURNING page_id`,
          [orgId, `email:${email}`],
        );
        return { ok: true, value: result.rows.map((r) => String(r.page_id)) };
      } catch {
        return internal("Failed to remove the guest");
      }
    },

    async restrictedPagesWithFullHolders(orgId, limit, pageId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT p.id, p.title,
                  (SELECT json_group_array(g.principal) FROM kp_page_grants g
                    WHERE g.page_id = p.id AND g.org_id = $1 AND g.role = 'full' AND substr(g.principal, 1, 4) IN ('usr_', 'grp_')) AS holders
             FROM kp_page_restrictions r JOIN kp_pages p ON p.id = r.page_id AND p.org_id = $1 AND p.trashed_at IS NULL
            WHERE r.org_id = $1 AND ($3 IS NULL OR p.id = $3)
            ORDER BY p.title COLLATE NOCASE, p.id
            LIMIT $2`,
          [orgId, limit, pageId ?? null],
        );
        return {
          ok: true,
          value: result.rows.map((r) => ({
            pageId: String(r.id),
            title: String(r.title ?? ""),
            holders: (JSON.parse(String(r.holders ?? "[]")) as unknown[]).map(String),
          })),
        };
      } catch {
        return internal("Failed to list restricted pages");
      }
    },
  };
}
