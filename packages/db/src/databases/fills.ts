// keeper-knowledge KE-2 (design §2, §3): what Keeper wrote into rows
// (kp_row_fills) and the pages a row is linked to (kp_row_page_links),
// migration 680. What to write, and for whom, is pages-worker's decision.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import { mapPage } from "../pages/repository.js";
import type { Page } from "../pages/types.js";
import type { Relation, RelationSide } from "./relations.js";

type Row = Record<string, unknown>;

/** The row itself, among its fills: Keeper made it. */
export const ROW_MADE = "row";
/** The row's name, among its fills. */
export const TITLE_FILL = "title";

export function fillStatement(orgId: string, rowId: string, propertyId: string, hash: string, at: Date): SqlStatement {
  return {
    text: `INSERT INTO kp_row_fills (org_id, row_id, property_id, value_hash, filled_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (row_id, property_id) DO UPDATE SET value_hash = excluded.value_hash, filled_at = excluded.filled_at`,
    params: [orgId, rowId, propertyId, hash, at.toISOString()],
  };
}

/** Stops the batch it is in unless the cell still holds `value` (its stored JSON, or null for none). */
export function unchangedStatement(orgId: string, rowId: string, propertyId: string, value: string | null): SqlStatement {
  return {
    // `json` of words that are not JSON raises, and the batch rolls back.
    text: `SELECT json(CASE WHEN (SELECT value FROM kp_row_values WHERE org_id = $1 AND page_id = $2 AND property_id = $3) IS $4 THEN '1' ELSE 'changed meanwhile' END)`,
    params: [orgId, rowId, propertyId, value],
  };
}

export async function readFills(executor: SqlExecutor, orgId: string, rowId: string): Promise<Map<string, string>> {
  const { rows } = await executor.execute<Row>(`SELECT property_id, value_hash FROM kp_row_fills WHERE org_id = $1 AND row_id = $2`, [orgId, rowId]);
  return new Map(rows.map((r) => [String(r.property_id), String(r.value_hash)]));
}

/** Rows of a database by what is in one text column, whatever the case; those in the trash too, live ones first. */
export async function rowsByText(executor: SqlExecutor, orgId: string, databaseId: string, propertyId: string, values: readonly string[]): Promise<Array<{ id: string; trashed: boolean }>> {
  const { rows } = await executor.execute<Row>(
    `SELECT p.id, p.trashed_at FROM kp_row_values v JOIN kp_pages p ON p.org_id = v.org_id AND p.id = v.page_id
      WHERE v.org_id = $1 AND v.database_id = $2 AND v.property_id = $3 AND v.sort_text IN (SELECT value FROM json_each($4))
      ORDER BY p.trashed_at IS NOT NULL, p.created_at, p.id LIMIT 20`,
    [orgId, databaseId, propertyId, JSON.stringify(values)],
  );
  return rows.map((r) => ({ id: String(r.id), trashed: r.trashed_at != null }));
}

/** Links a row to a page once; one that a person removed stays removed. */
export function linkRowStatement(orgId: string, rowId: string, pageId: string, kind: string, source: string, at: string): SqlStatement {
  return {
    text: `INSERT INTO kp_row_page_links (org_id, row_id, page_id, kind, source, at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (row_id, page_id, kind) DO NOTHING`,
    params: [orgId, rowId, pageId, kind, source, at],
  };
}

/** The rows a page is linked to, removed links included. */
export async function rowsLinkedTo(executor: SqlExecutor, orgId: string, pageId: string, kind: string): Promise<Set<string>> {
  const { rows } = await executor.execute<Row>(`SELECT row_id FROM kp_row_page_links WHERE org_id = $1 AND page_id = $2 AND kind = $3`, [orgId, pageId, kind]);
  return new Set(rows.map((r) => String(r.row_id)));
}

/** The addresses and domains of the rows in the trash at and under a page, in databases Keeper fills that are not going with them. */
export async function keysUnder(executor: SqlExecutor, orgId: string, rootId: string): Promise<Array<{ databaseId: string; key: string }>> {
  const { rows } = await executor.execute<Row>(
    `WITH RECURSIVE sub(id) AS (
       SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NOT NULL
       UNION
       SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1)
     SELECT DISTINCT v.database_id, json_extract(v.value, '$') AS key FROM kp_role_databases r
       JOIN kp_row_values v ON v.org_id = r.org_id AND v.database_id = r.page_id
        AND v.property_id = COALESCE(json_extract(r.columns, '$.email'), json_extract(r.columns, '$.domain'))
      WHERE r.org_id = $1 AND v.page_id IN (SELECT id FROM sub) AND r.page_id NOT IN (SELECT id FROM sub)`,
    [orgId, rootId],
  );
  return rows.filter((r) => typeof r.key === "string" && r.key !== "").map((r) => ({ databaseId: String(r.database_id), key: String(r.key) }));
}

/** Whether the database is someone's People or Companies. */
export async function holdsPeopleOrCompanies(executor: SqlExecutor, orgId: string, databaseId: string): Promise<boolean> {
  const { rows } = await executor.execute<Row>(`SELECT 1 AS hit FROM kp_role_databases WHERE org_id = $1 AND page_id = $2 AND role IN ('people', 'companies') LIMIT 1`, [orgId, databaseId]);
  return rows.length > 0;
}

/**
 * The live pages a row is linked to, once each, newest first: its meetings by
 * when they were, and the pages that mention it by when they last changed. A
 * meeting whose notes mention it is a meeting. Who may see each is the
 * caller's to ask.
 */
export async function linkedPages(executor: SqlExecutor, orgId: string, rowId: string, limit: number): Promise<Array<{ page: Page; kind: string; at: string }>> {
  const { rows } = await executor.execute<Row>(
    `WITH meetings AS (
       SELECT page_id, at FROM kp_row_page_links WHERE org_id = $1 AND row_id = $2 AND kind = 'meeting' AND removed_at IS NULL
     ), linked AS (
       SELECT page_id, 'meeting' AS kind, at FROM meetings
       UNION ALL
       SELECT DISTINCT l.source_page_id, 'mention', NULL FROM kp_links l
        WHERE l.org_id = $1 AND l.target_page_id = $2 AND l.source_page_id <> $2
          AND l.source_page_id NOT IN (SELECT page_id FROM meetings)
          AND NOT EXISTS (SELECT 1 FROM kp_row_page_links r WHERE r.row_id = $2 AND r.page_id = l.source_page_id AND r.removed_at IS NOT NULL)
     )
     SELECT p.*, k.kind AS link_kind, COALESCE(k.at, p.updated_at) AS link_at
       FROM linked k JOIN kp_pages p ON p.id = k.page_id AND p.org_id = $1 AND p.trashed_at IS NULL
      ORDER BY link_at DESC, p.id LIMIT $3`,
    [orgId, rowId, limit],
  );
  return rows.map((r) => ({ page: mapPage(r), kind: String(r.link_kind), at: String(r.link_at) }));
}

/** Takes a page off a row for good, as a meeting and as a mention, whether or not it is linked now. */
export async function removeLink(executor: SqlExecutor, orgId: string, rowId: string, pageId: string, now: Date): Promise<void> {
  const at = now.toISOString();
  await executeBatch(executor, ["meeting", "mention"].map((kind) => ({
    // Only for a page of this workspace: an id from elsewhere is not kept.
    text: `INSERT INTO kp_row_page_links (org_id, row_id, page_id, kind, source, at, removed_at)
           SELECT $1, $2, $3, $4, 'person', $5, $5 WHERE EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $1 AND id = $3)
           ON CONFLICT (row_id, page_id, kind) DO UPDATE SET removed_at = excluded.removed_at`,
    params: [orgId, rowId, pageId, kind, at],
  })));
}

/** The rows a page is linked to by one kind, with their titles, those in the trash too. */
export async function rowsOf(executor: SqlExecutor, orgId: string, databaseId: string, pageId: string, kind: string): Promise<Array<{ id: string; title: string; url: string | null; trashed: boolean }>> {
  const { rows } = await executor.execute<Row>(
    `SELECT p.id, p.title, p.trashed_at, (SELECT json_extract(v.value, '$') FROM kp_row_values v JOIN kp_db_properties d ON d.id = v.property_id AND d.type = 'url'
                             WHERE v.page_id = p.id AND v.org_id = $1 ORDER BY d.position LIMIT 1) AS url
       FROM kp_row_page_links l JOIN kp_pages p ON p.org_id = l.org_id AND p.id = l.row_id
      WHERE l.org_id = $1 AND l.page_id = $2 AND l.kind = $3 AND p.database_id = $4`,
    [orgId, pageId, kind, databaseId],
  );
  return rows.map((r) => ({ id: String(r.id), title: String(r.title ?? ""), url: r.url == null ? null : String(r.url), trashed: r.trashed_at != null }));
}

/** The same, for those not in the trash whose link was not taken away. */
export async function liveRowsOf(executor: SqlExecutor, orgId: string, databaseId: string, pageId: string, kind: string): Promise<Array<{ id: string; title: string }>> {
  const { rows } = await executor.execute<Row>(
    `SELECT p.id, p.title FROM kp_row_page_links l JOIN kp_pages p ON p.org_id = l.org_id AND p.id = l.row_id
      WHERE l.org_id = $1 AND l.page_id = $2 AND l.kind = $3 AND l.removed_at IS NULL AND p.database_id = $4 AND p.trashed_at IS NULL`,
    [orgId, pageId, kind, databaseId],
  );
  return rows.map((r) => ({ id: String(r.id), title: String(r.title ?? "") }));
}

/**
 * The live rows of a tasks database that a relation leads from to any of
 * `rowIds` and that are not in a Complete status (from `completeFrom` on),
 * soonest due first. Who may see each is the caller's to ask.
 */
export async function openTasksLinkedTo(
  executor: SqlExecutor,
  orgId: string,
  databaseId: string,
  via: { relation: Relation; side: RelationSide },
  rowIds: readonly string[],
  columns: { status: string | null; due: string | null; completeFrom: number },
  limit: number,
): Promise<Array<{ id: string; title: string; due: string | null }>> {
  const [own, other] = via.side === "forward" ? ["row_id", "target_row_id"] : ["target_row_id", "row_id"];
  const { rows } = await executor.execute<Row>(
    `SELECT DISTINCT p.id, p.title, json_extract(dv.value, '$.start') AS due, dv.sort_num AS due_num
       FROM kp_row_relations x
       JOIN kp_pages p ON p.org_id = x.org_id AND p.id = x.${own} AND p.database_id = $3 AND p.trashed_at IS NULL
       LEFT JOIN kp_row_values sv ON sv.org_id = $1 AND sv.page_id = p.id AND sv.property_id = $5
       LEFT JOIN kp_row_values dv ON dv.org_id = $1 AND dv.page_id = p.id AND dv.property_id = $6
      WHERE x.org_id = $1 AND x.property_id = $2 AND x.${other} IN (SELECT value FROM json_each($4))
        AND (sv.sort_num IS NULL OR sv.sort_num < $7)
      ORDER BY dv.sort_num IS NULL, dv.sort_num, p.id LIMIT $8`,
    [orgId, via.relation.forwardId, databaseId, JSON.stringify(rowIds), columns.status, columns.due, columns.completeFrom, limit],
  );
  return rows.map((r) => ({ id: String(r.id), title: String(r.title ?? ""), due: r.due == null ? null : String(r.due).slice(0, 10) }));
}
