// keeper-knowledge KE-2 (design §2, §3): what Keeper wrote into rows
// (kp_row_fills) and the pages a row is linked to (kp_row_page_links),
// migration 680. What to write, and for whom, is pages-worker's decision.

import type { SqlExecutor, SqlStatement } from "../d1/executor.js";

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
