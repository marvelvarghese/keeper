// keeper-sharing KS-9 (design §2.3): publish a page to the web. A page has at
// most one public link: an unguessable slug and the owner's indexing choice.
// The published tree is the page and its live, unrestricted pages below it
// (never database rows, never through a restricted page). Who may publish is
// pages-worker's decision (full access); this module stores it.

import { settingOn } from "./workspace-settings.js";
import type { SqlExecutor } from "../d1/executor.js";
import type { PagesResult } from "./types.js";

type Row = Record<string, unknown>;

export interface PublicLink {
  pageId: string;
  orgId: string;
  slug: string;
  indexable: boolean;
  createdBy: string;
  createdAt: Date;
}

/** A page of the published tree. `parentId` is null for the published page itself. */
export interface PublishedPage {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  cover: string | null;
  kind: string;
  position: string;
}

/** Pages in one published tree at most: a bigger tree stops there. */
export const PUBLISHED_TREE_MAX = 2000;

export interface PublicLinksRepository {
  get(orgId: string, pageId: string): Promise<PagesResult<PublicLink | null>>;
  /**
   * Creates the link with `slug`, or keeps the existing slug and sets
   * `indexable`. Nothing is written (`not_found`) while the workspace has
   * publishing turned off (KT-5): checked in the write itself.
   */
  put(input: { orgId: string; pageId: string; slug: string; indexable: boolean; actor: string; at: Date }): Promise<PagesResult<PublicLink>>;
  /** Changes a link that is there, and never makes one: null when it is gone, or may not be opened to search engines (KT-5). */
  setIndexable(orgId: string, pageId: string, indexable: boolean): Promise<PagesResult<PublicLink | null>>;
  /** True when there was a link to remove. */
  remove(orgId: string, pageId: string): Promise<PagesResult<boolean>>;
  /** The link with this slug, whose page is live. */
  bySlug(slug: string): Promise<PagesResult<PublicLink | null>>;
  /**
   * Titles of the live, unrestricted databases among `ids` whose parent is
   * one of `parents` (an inline database on a published page).
   */
  databaseTitles(orgId: string, ids: readonly string[], parents: readonly string[]): Promise<PagesResult<Map<string, string>>>;
  /** KG-33: whether the page is in a published tree: it has a link, or one above it does with no restriction between. */
  isPublished(orgId: string, pageId: string): Promise<PagesResult<boolean>>;
  /** The published tree: the page, then its live unrestricted pages below, by depth and position. */
  tree(orgId: string, pageId: string): Promise<PagesResult<PublishedPage[]>>;
}

const internal = (message: string) => ({ ok: false as const, error: { kind: "internal" as const, message } });

function mapLink(row: Row): PublicLink {
  return {
    pageId: String(row.page_id),
    orgId: String(row.org_id),
    slug: String(row.slug),
    indexable: Number(row.indexable) === 1,
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
  };
}

export function createPublicLinksRepository(executor: SqlExecutor): PublicLinksRepository {
  return {
    async get(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(`SELECT * FROM kp_public_links WHERE org_id = $1 AND page_id = $2`, [orgId, pageId]);
        return { ok: true, value: result.rows[0] ? mapLink(result.rows[0]) : null };
      } catch {
        return internal("Failed to read the public link");
      }
    },

    async put(input) {
      try {
        const result = await executor.execute<Row>(
          `INSERT INTO kp_public_links (page_id, org_id, slug, indexable, created_by, created_at)
           SELECT $1, $2, $3, $4, $5, $6
            WHERE EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $1) AND ${settingOn("publish_allowed", "$2")}
           ON CONFLICT (page_id) DO UPDATE SET indexable = excluded.indexable
           RETURNING *`,
          [input.pageId, input.orgId, input.slug, input.indexable ? 1 : 0, input.actor, input.at.toISOString()],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapLink(row) };
      } catch {
        return internal("Failed to write the public link");
      }
    },

    async setIndexable(orgId, pageId, indexable) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kp_public_links SET indexable = $3
            WHERE org_id = $1 AND page_id = $2 AND ($3 = 0 OR indexable = 1 OR ${settingOn("publish_allowed", "$1")})
           RETURNING *`,
          [orgId, pageId, indexable ? 1 : 0],
        );
        return { ok: true, value: result.rows[0] ? mapLink(result.rows[0]) : null };
      } catch {
        return internal("Failed to write the public link");
      }
    },

    async remove(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(`DELETE FROM kp_public_links WHERE org_id = $1 AND page_id = $2 RETURNING page_id`, [orgId, pageId]);
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return internal("Failed to remove the public link");
      }
    },

    async bySlug(slug) {
      try {
        const result = await executor.execute<Row>(
          `SELECT l.* FROM kp_public_links l
             JOIN kp_pages p ON p.id = l.page_id AND p.org_id = l.org_id AND p.trashed_at IS NULL
            WHERE l.slug = $1`,
          [slug],
        );
        return { ok: true, value: result.rows[0] ? mapLink(result.rows[0]) : null };
      } catch {
        return internal("Failed to read the public link");
      }
    },

    async databaseTitles(orgId, ids, parents) {
      if (ids.length === 0) return { ok: true, value: new Map() };
      try {
        const result = await executor.execute<Row>(
          `SELECT p.id, p.title FROM kp_pages p
            WHERE p.org_id = $1 AND p.kind = 'database' AND p.trashed_at IS NULL
              AND p.id IN (SELECT value FROM json_each($2))
              AND p.parent_id IN (SELECT value FROM json_each($3))
              AND NOT EXISTS (SELECT 1 FROM kp_page_restrictions r WHERE r.org_id = $1 AND r.page_id = p.id)`,
          [orgId, JSON.stringify(ids), JSON.stringify(parents)],
        );
        return { ok: true, value: new Map(result.rows.map((r) => [String(r.id), String(r.title ?? "")])) };
      } catch {
        return internal("Failed to read database titles");
      }
    },

    async isPublished(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(
          `WITH RECURSIVE up(id, parent_id, depth) AS (
             SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION ALL
             SELECT p.id, p.parent_id, up.depth + 1
               FROM kp_pages p JOIN up ON p.id = up.parent_id
              WHERE p.org_id = $1 AND up.depth < 64
                AND NOT EXISTS (SELECT 1 FROM kp_page_restrictions r WHERE r.org_id = $1 AND r.page_id = up.id)
           )
           SELECT EXISTS (SELECT 1 FROM up JOIN kp_public_links l ON l.page_id = up.id AND l.org_id = $1) AS published`,
          [orgId, pageId],
        );
        return { ok: true, value: Number(result.rows[0]?.published ?? 0) === 1 };
      } catch {
        return internal("Failed to read whether the page is published");
      }
    },

    async tree(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(
          `WITH RECURSIVE sub(id, parent_id, title, icon, cover, kind, position, depth) AS (
             SELECT id, NULL, title, icon, cover, kind, position, 0
               FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NULL AND kind = 'page'
             UNION ALL
             SELECT p.id, p.parent_id, p.title, p.icon, p.cover, p.kind, p.position, sub.depth + 1
               FROM kp_pages p JOIN sub ON p.parent_id = sub.id
              WHERE p.org_id = $1 AND p.trashed_at IS NULL AND p.kind = 'page' AND sub.depth < 64
                AND NOT EXISTS (SELECT 1 FROM kp_page_restrictions r WHERE r.org_id = $1 AND r.page_id = p.id)
           )
           SELECT id, parent_id, title, icon, cover, kind, position FROM sub
            ORDER BY depth, position, id
            LIMIT ${PUBLISHED_TREE_MAX}`,
          [orgId, pageId],
        );
        return {
          ok: true,
          value: result.rows.map((r) => ({
            id: String(r.id),
            parentId: r.parent_id === null || r.parent_id === undefined ? null : String(r.parent_id),
            title: String(r.title ?? ""),
            icon: r.icon === null || r.icon === undefined ? null : String(r.icon),
            cover: r.cover === null || r.cover === undefined ? null : String(r.cover),
            kind: String(r.kind),
            position: String(r.position ?? ""),
          })),
        };
      } catch {
        return internal("Failed to read the published tree");
      }
    },
  };
}
