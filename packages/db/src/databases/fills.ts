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

/** Stops the batch it is in unless the row still links to these live rows, and no others but `aside`, in a relation of its own. */
export function unchangedLinksStatement(orgId: string, rowId: string, propertyId: string, targets: readonly string[], aside: readonly string[]): SqlStatement {
  return {
    text: `SELECT json(CASE WHEN (SELECT json_group_array(id) FROM (
                SELECT r.target_row_id AS id FROM kp_row_relations r JOIN kp_pages p ON p.org_id = r.org_id AND p.id = r.target_row_id AND p.trashed_at IS NULL
                 WHERE r.org_id = $1 AND r.row_id = $2 AND r.property_id = $3 AND r.target_row_id NOT IN (SELECT value FROM json_each($5)) ORDER BY r.target_row_id)) = $4
              THEN '1' ELSE 'changed meanwhile' END)`,
    params: [orgId, rowId, propertyId, JSON.stringify([...targets].sort()), JSON.stringify(aside)],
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
    `WITH RECURSIVE merged(id) AS (
       SELECT g.from_row FROM kp_row_merges g LEFT JOIN kp_pages t ON t.id = g.from_row WHERE g.org_id = $1 AND g.into_row = $2 AND (t.id IS NULL OR t.trashed_at IS NOT NULL)
       UNION
       SELECT g.from_row FROM merged n JOIN kp_row_merges g ON g.into_row = n.id AND g.org_id = $1 LEFT JOIN kp_pages t ON t.id = g.from_row WHERE t.id IS NULL OR t.trashed_at IS NOT NULL
     ), meetings AS (
       SELECT page_id, at FROM kp_row_page_links WHERE org_id = $1 AND row_id = $2 AND kind = 'meeting' AND removed_at IS NULL
     ), linked AS (
       SELECT page_id, 'meeting' AS kind, at FROM meetings
       UNION ALL
       SELECT DISTINCT l.source_page_id, 'mention', NULL FROM kp_links l
        WHERE l.org_id = $1 AND l.source_page_id <> $2
          AND (l.target_page_id = $2 OR l.target_page_id IN (SELECT id FROM merged))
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

// ── Shared and merged rows (KE-7, migration 730) ─────────────

/** The role a database plays for someone, or null when it is no one's People or Companies. */
export async function peopleOrCompanies(executor: SqlExecutor, orgId: string, databaseId: string): Promise<{ role: "people" | "companies"; owners: string[]; key: string | null } | null> {
  const { rows } = await executor.execute<Row>(
    `SELECT role, owner, COALESCE(json_extract(columns, '$.email'), json_extract(columns, '$.domain')) AS key_column FROM kp_role_databases
      WHERE org_id = $1 AND page_id = $2 AND role IN ('people', 'companies') ORDER BY created_at`,
    [orgId, databaseId],
  );
  if (!rows[0]) return null;
  const role = String(rows[0].role) as "people" | "companies";
  return { role, owners: rows.filter((r) => r.role === role).map((r) => String(r.owner)), key: rows[0].key_column == null ? null : String(rows[0].key_column) };
}

export function shareStatement(orgId: string, rowId: string, teamspaceId: string, sharedRowId: string, by: string, at: Date): SqlStatement {
  return {
    text: `INSERT INTO kp_row_shares (org_id, row_id, teamspace_id, shared_row_id, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (row_id, teamspace_id) DO UPDATE SET shared_row_id = excluded.shared_row_id, created_by = excluded.created_by, created_at = excluded.created_at`,
    params: [orgId, rowId, teamspaceId, sharedRowId, by, at.toISOString()],
  };
}

/** The live teamspace rows that a row, or one that was merged into it, was copied to, or what those were merged into. */
export async function sharesOf(executor: SqlExecutor, orgId: string, rowId: string): Promise<Array<{ teamspaceId: string; id: string; title: string; databaseId: string }>> {
  const { rows } = await executor.execute<Row>(
    `WITH RECURSIVE merged(id, depth) AS (
       SELECT $2, 0
       UNION
       SELECT g.from_row, n.depth + 1 FROM merged n JOIN kp_row_merges g ON g.into_row = n.id AND g.org_id = $1 LEFT JOIN kp_pages t ON t.id = g.from_row
        WHERE n.depth < 20 AND (t.id IS NULL OR t.trashed_at IS NOT NULL)
     ), at(teamspace_id, near, id, depth) AS (
       SELECT s.teamspace_id, n.depth, s.shared_row_id, 0 FROM merged n JOIN kp_row_shares s ON s.row_id = n.id AND s.org_id = $1
       UNION
       SELECT at.teamspace_id, at.near, m.into_row, at.depth + 1 FROM at JOIN kp_row_merges m ON m.org_id = $1 AND m.from_row = at.id WHERE at.depth < 20)
     SELECT at.teamspace_id, p.id, p.title, p.database_id FROM at JOIN kp_pages p ON p.org_id = $1 AND p.id = at.id AND p.trashed_at IS NULL
      ORDER BY at.near, at.depth, at.teamspace_id`,
    [orgId, rowId],
  );
  // The nearest one that is live, for each teamspace.
  const nearest = new Map<string, Row>();
  for (const r of rows) if (!nearest.has(String(r.teamspace_id))) nearest.set(String(r.teamspace_id), r);
  return [...nearest.values()].map((r) => ({ teamspaceId: String(r.teamspace_id), id: String(r.id), title: String(r.title ?? ""), databaseId: String(r.database_id) }));
}

/** The row that has a key's address or domain besides its own, since a merge; it may be in the trash. */
export async function mergedInto(executor: SqlExecutor, orgId: string, databaseId: string, keyId: string): Promise<{ id: string; trashed: boolean } | null> {
  const { rows } = await executor.execute<Row>(
    `WITH RECURSIVE at(id, depth) AS (
       SELECT a.row_id, 0 FROM kp_row_aliases a WHERE a.org_id = $1 AND a.key_id = $3 AND NOT EXISTS (SELECT 1 FROM kp_pages f WHERE f.id = a.from_row AND f.trashed_at IS NULL)
       UNION
       SELECT m.into_row, at.depth + 1 FROM at JOIN kp_row_merges m ON m.org_id = $1 AND m.from_row = at.id WHERE at.depth < 20)
     SELECT p.id, p.trashed_at FROM at JOIN kp_pages p ON p.org_id = $1 AND p.id = at.id AND p.database_id = $2 ORDER BY p.trashed_at IS NOT NULL, at.depth LIMIT 1`,
    [orgId, databaseId, keyId],
  );
  return rows[0] ? { id: String(rows[0].id), trashed: rows[0].trashed_at != null } : null;
}

/** A merge that is over or was refused: the row stands for itself again, and has its addresses back. */
export function undoMergeStatements(orgId: string, fromRow: string): SqlStatement[] {
  return ["kp_row_aliases", "kp_row_merges"].map((table) => ({ text: `DELETE FROM ${table} WHERE org_id = $1 AND from_row = $2`, params: [orgId, fromRow] }));
}

/** Lets go of a row's links to rows in the trash through one column: nobody sees them, and a column for one row counts them. */
export async function dropTrashedLinks(executor: SqlExecutor, orgId: string, via: { relation: Relation; side: RelationSide }, rowId: string): Promise<void> {
  const [own, other] = via.side === "forward" ? ["row_id", "target_row_id"] : ["target_row_id", "row_id"];
  await executor.execute(
    `DELETE FROM kp_row_relations WHERE org_id = $1 AND property_id = $2 AND ${own} = $3 AND EXISTS (SELECT 1 FROM kp_pages p WHERE p.org_id = $1 AND p.id = kp_row_relations.${other} AND p.trashed_at IS NOT NULL)`,
    [orgId, via.relation.forwardId, rowId],
  );
}

export async function filesOf(executor: SqlExecutor, orgId: string, pageId: string): Promise<string[]> {
  const { rows } = await executor.execute<Row>(`SELECT id FROM kp_files WHERE org_id = $1 AND page_id = $2 AND deleted_at IS NULL`, [orgId, pageId]);
  return rows.map((r) => String(r.id));
}

/** The same files as files of another page. What they hold is not copied: the purge keeps it while any of them is there. Answers those that were not there before. */
export async function copyFiles(executor: SqlExecutor, orgId: string, pageId: string, files: ReadonlyArray<{ id: string; as: string }>): Promise<string[]> {
  if (files.length === 0) return [];
  const before = await executor.execute<Row>(`SELECT id FROM kp_files WHERE org_id = $1 AND deleted_at IS NULL AND id IN (SELECT value FROM json_each($2))`, [orgId, JSON.stringify(files.map((f) => f.as))]);
  const there = new Set(before.rows.map((r) => String(r.id)));
  const made = files.filter((f) => !there.has(f.as));
  await executor.execute(
    `INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by, created_at)
     SELECT json_extract(m.value, '$.as'), f.org_id, $2, f.r2_key, f.name, f.mime, f.size, f.kind, f.created_by, f.created_at
       FROM json_each($3) m JOIN kp_files f ON f.id = json_extract(m.value, '$.id') AND f.org_id = $1 AND f.deleted_at IS NULL WHERE true
     ON CONFLICT (id) DO UPDATE SET deleted_at = NULL`,
    [orgId, pageId, JSON.stringify(made)],
  );
  return made.map((f) => f.as);
}

/** Which copy each block of a row's notes has on the row it goes to: its id there, and a hash of what was copied. */
export type CopiedNotes = Record<string, [as: string, hash: string]>;

/** Says that a merge is under way, or null when one of the two is in another. `copied` is what an earlier try left, if any. */
export async function beginMerge(executor: SqlExecutor, orgId: string, fromRow: string, intoRow: string, at: Date, since: Date): Promise<{ copied: CopiedNotes | null } | null> {
  const { rows } = await executor.execute<Row>(
    `INSERT INTO kp_row_merges (org_id, from_row, into_row, merged_at)
     SELECT $1, $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM kp_row_merges WHERE org_id = $1 AND (from_row IN ($2, $3) OR into_row IN ($2, $3)) AND merged_at > $5)
     ON CONFLICT (from_row) DO UPDATE SET copied = CASE WHEN kp_row_merges.into_row = excluded.into_row THEN kp_row_merges.copied END, into_row = excluded.into_row, merged_at = excluded.merged_at
     RETURNING copied`,
    [orgId, fromRow, intoRow, at.toISOString(), since.toISOString()],
  );
  if (rows.length === 0) return null;
  return { copied: rows[0]!.copied == null ? null : (JSON.parse(String(rows[0]!.copied)) as CopiedNotes) };
}

export async function setCopied(executor: SqlExecutor, orgId: string, fromRow: string, copied: CopiedNotes): Promise<void> {
  await executor.execute(`UPDATE kp_row_merges SET copied = $3 WHERE org_id = $1 AND from_row = $2`, [orgId, fromRow, JSON.stringify(copied)]);
}

/** Said before the row goes to the trash, and unsaid when it is back or all of it is known to be copied. */
export async function setGoing(executor: SqlExecutor, orgId: string, fromRow: string, going: boolean): Promise<void> {
  await executor.execute(`UPDATE kp_row_merges SET going = $3 WHERE org_id = $1 AND from_row = $2`, [orgId, fromRow, going ? 1 : 0]);
}

/** Whether the row is in the trash by a merge into `intoRow` that does not know yet that all of it was copied, and whether that one is still at it. */
export async function leftGoing(executor: SqlExecutor, orgId: string, fromRow: string, intoRow: string, since: Date): Promise<"under way" | "stopped" | null> {
  const { rows } = await executor.execute<Row>(
    `SELECT m.merged_at > $4 AS busy FROM kp_row_merges m JOIN kp_pages p ON p.id = m.from_row AND p.org_id = m.org_id AND p.trashed_root = p.id
      WHERE m.org_id = $1 AND m.from_row = $2 AND m.into_row = $3 AND m.going = 1`,
    [orgId, fromRow, intoRow, since.toISOString()],
  );
  return rows.length === 0 ? null : Number(rows[0]!.busy) === 1 ? "under way" : "stopped";
}

/** The merge is not under way any more, whether it was done or stopped. */
export async function endMerge(executor: SqlExecutor, orgId: string, fromRow: string): Promise<void> {
  await executor.execute(`UPDATE kp_row_merges SET merged_at = '' WHERE org_id = $1 AND from_row = $2`, [orgId, fromRow]);
}

export async function deleteFileCopies(executor: SqlExecutor, orgId: string, pageId: string, ids: readonly string[]): Promise<void> {
  if (ids.length > 0) await executor.execute(`DELETE FROM kp_files WHERE org_id = $1 AND page_id = $2 AND id IN (SELECT value FROM json_each($3))`, [orgId, pageId, JSON.stringify(ids)]);
}

export interface CopiedComment {
  id: string;
  threadId: string;
  blockId: string;
  /** What each becomes on the page that stays. */
  as: { id: string; threadId: string; blockId: string };
}

export async function commentsOf(executor: SqlExecutor, orgId: string, pageId: string): Promise<Array<{ id: string; threadId: string; blockId: string }>> {
  const { rows } = await executor.execute<Row>(`SELECT id, thread_id, block_id FROM kp_comments WHERE org_id = $1 AND page_id = $2`, [orgId, pageId]);
  return rows.map((r) => ({ id: String(r.id), threadId: String(r.thread_id), blockId: String(r.block_id) }));
}

/**
 * All that a merge copies from a row, as one text: read before and after, it
 * says whether anything was written meanwhile. Links to the row are not in it,
 * since the merge itself moves those.
 */
export async function stateOfRow(executor: SqlExecutor, orgId: string, rowId: string): Promise<string> {
  const { rows } = await executor.execute<Row>(
    `SELECT json_array(
       (SELECT json_array(p.title, p.icon, p.cover) FROM kp_pages p WHERE p.org_id = $1 AND p.id = $2),
       (SELECT d.seq FROM kp_page_docs d WHERE d.org_id = $1 AND d.page_id = $2),
       (SELECT json_group_array(json_array(property_id, value)) FROM (SELECT v.property_id, v.value FROM kp_row_values v JOIN kp_db_properties t ON t.id = v.property_id AND t.type NOT IN ('relation', 'rollup', 'formula') WHERE v.org_id = $1 AND v.page_id = $2 ORDER BY v.property_id)),
       (SELECT json_group_array(json_array(id, body, edited_at, resolved_at, deleted_at)) FROM (SELECT * FROM kp_comments WHERE org_id = $1 AND page_id = $2 ORDER BY id)),
       (SELECT json_group_array(json_array(property_id, target_row_id)) FROM (SELECT * FROM kp_row_relations WHERE org_id = $1 AND row_id = $2 ORDER BY property_id, target_row_id)),
       (SELECT json_group_array(id) FROM (SELECT id FROM kp_files WHERE org_id = $1 AND page_id = $2 AND deleted_at IS NULL ORDER BY id)),
       (SELECT json_group_array(json_array(page_id, kind, removed_at)) FROM (SELECT * FROM kp_row_page_links WHERE org_id = $1 AND row_id = $2 ORDER BY page_id, kind)),
       (SELECT json_group_array(id) FROM (SELECT id FROM kp_pages WHERE org_id = $1 AND parent_id = $2 ORDER BY id))
     ) AS state`,
    [orgId, rowId],
  );
  return String(rows[0]?.state ?? "");
}

/** The reminders set on a page that are still to come, whoever set them. */
export async function remindersOf(executor: SqlExecutor, orgId: string, pageId: string): Promise<Array<{ id: string; blockId: string }>> {
  const { rows } = await executor.execute<Row>(`SELECT id, block_id FROM kp_reminders WHERE org_id = $1 AND page_id = $2 AND status IN ('scheduled', 'failed')`, [orgId, pageId]);
  return rows.map((r) => ({ id: String(r.id), blockId: String(r.block_id) }));
}

/** The same reminders on another page, each for the person who set it. */
export async function copyReminders(executor: SqlExecutor, orgId: string, pageId: string, reminders: ReadonlyArray<{ id: string; as: string; blockId: string }>, now: Date): Promise<void> {
  if (reminders.length === 0) return;
  await executor.execute(
    `INSERT INTO kp_reminders (id, org_id, page_id, block_id, user_id, due_at, status, attempts, created_at, updated_at)
     SELECT json_extract(m.value, '$.as'), r.org_id, $2, json_extract(m.value, '$.blockId'), r.user_id, r.due_at, r.status, r.attempts, $4, $4
       FROM json_each($3) m JOIN kp_reminders r ON r.id = json_extract(m.value, '$.id') AND r.org_id = $1 WHERE true
     ON CONFLICT (id) DO UPDATE SET block_id = excluded.block_id, due_at = excluded.due_at, status = excluded.status, attempts = excluded.attempts, updated_at = excluded.updated_at
       WHERE kp_reminders.status <> 'sent' AND kp_reminders.user_id = excluded.user_id`,
    [orgId, pageId, JSON.stringify(reminders), now.toISOString()],
  );
}

/** Gives the row that stays what the other had: links, comments and addresses. Each can be done again. Shares are not moved: they are found through the merge. */
export function moveToRowStatements(orgId: string, fromRow: string, intoRow: string, comments: readonly CopiedComment[], keyIds: readonly string[], justAdded: readonly string[]): SqlStatement[] {
  const params = [orgId, fromRow, intoRow];
  // A copy from an earlier merge may have been changed since, and then stands.
  // One made a moment ago, by this same merge, follows the comment it is of, unless someone changed it.
  const state = "(kp_comments.deleted_at IS NOT NULL OR (kp_comments.id IN (SELECT value FROM json_each($5)) AND COALESCE(kp_comments.edited_at, '') <= COALESCE(excluded.edited_at, '')))";
  const theirs = `(kp_comments.deleted_at IS NOT NULL OR COALESCE(excluded.edited_at, '') > COALESCE(kp_comments.edited_at, ''))`;
  return [
    {
      text: `INSERT INTO kp_row_page_links (org_id, row_id, page_id, kind, source, at, removed_at)
             SELECT org_id, $3, page_id, kind, source, at, removed_at FROM kp_row_page_links WHERE org_id = $1 AND row_id = $2 AND page_id <> $3
             ON CONFLICT (row_id, page_id, kind) DO NOTHING`,
      params,
    },
    {
      // In one statement, so a long discussion is one more of the batch, not hundreds.
      text: `INSERT INTO kp_comments (id, org_id, page_id, block_id, thread_id, author, author_type, body, resolved_at, resolved_by, edited_at, deleted_at, created_at)
             SELECT json_extract(m.value, '$.as.id'), c.org_id, $3, json_extract(m.value, '$.as.blockId'), json_extract(m.value, '$.as.threadId'), c.author, c.author_type, c.body, c.resolved_at, c.resolved_by, c.edited_at, c.deleted_at, c.created_at
               FROM json_each($4) m JOIN kp_comments c ON c.id = json_extract(m.value, '$.id') AND c.org_id = $1 AND c.page_id = $2 WHERE true
             ON CONFLICT (id) DO UPDATE SET block_id = excluded.block_id,
                    body = CASE WHEN ${theirs} THEN excluded.body ELSE kp_comments.body END,
                    edited_at = CASE WHEN ${theirs} THEN excluded.edited_at ELSE kp_comments.edited_at END,
                    deleted_at = CASE WHEN ${state} THEN excluded.deleted_at ELSE kp_comments.deleted_at END,
                    resolved_at = CASE WHEN ${state} THEN excluded.resolved_at ELSE kp_comments.resolved_at END,
                    resolved_by = CASE WHEN ${state} THEN excluded.resolved_by ELSE kp_comments.resolved_by END`,
      params: [...params, JSON.stringify(comments), JSON.stringify(justAdded)],
    },
    { text: `INSERT INTO kp_row_aliases (org_id, key_id, row_id, from_row) SELECT $1, value, $3, $2 FROM json_each($4) WHERE true ON CONFLICT (key_id) DO UPDATE SET row_id = excluded.row_id, from_row = excluded.from_row`, params: [...params, JSON.stringify(keyIds)] },
    // Merged there and back: the row that stays is not part of another.
    { text: `DELETE FROM kp_row_merges WHERE org_id = $1 AND from_row = $2`, params: [orgId, intoRow] },
  ];
}

/** Every link to and from a row, as the relation columns that own them have it. */
export async function relationsOfRow(executor: SqlExecutor, orgId: string, rowId: string, limit: number): Promise<{ into: Array<{ propertyId: string; rowId: string }>; from: Array<{ propertyId: string; targetId: string }> }> {
  const into = await executor.execute<Row>(
    `SELECT r.property_id, r.row_id FROM kp_row_relations r JOIN kp_pages p ON p.org_id = r.org_id AND p.id = r.row_id AND p.trashed_at IS NULL WHERE r.org_id = $1 AND r.target_row_id = $2 ORDER BY r.property_id, r.row_id LIMIT $3`,
    [orgId, rowId, limit],
  );
  const from = await executor.execute<Row>(
    `SELECT r.property_id, r.target_row_id FROM kp_row_relations r JOIN kp_pages p ON p.org_id = r.org_id AND p.id = r.target_row_id AND p.trashed_at IS NULL WHERE r.org_id = $1 AND r.row_id = $2 ORDER BY r.property_id, r.position LIMIT $3`,
    [orgId, rowId, limit],
  );
  return {
    into: into.rows.map((r) => ({ propertyId: String(r.property_id), rowId: String(r.row_id) })),
    from: from.rows.map((r) => ({ propertyId: String(r.property_id), targetId: String(r.target_row_id) })),
  };
}

export async function hasPagesInside(executor: SqlExecutor, orgId: string, pageId: string): Promise<boolean> {
  const { rows } = await executor.execute<Row>(`SELECT 1 AS hit FROM kp_pages WHERE org_id = $1 AND parent_id = $2 AND trashed_at IS NULL LIMIT 1`, [orgId, pageId]);
  return rows.length > 0;
}

/** The property a column key stands for in a database that plays a role, or null. */
export async function columnOfDatabase(executor: SqlExecutor, orgId: string, databaseId: string, key: string): Promise<string | null> {
  const { rows } = await executor.execute<Row>(`SELECT json_extract(columns, '$.' || $3) AS id FROM kp_role_databases WHERE org_id = $1 AND page_id = $2 ORDER BY created_at LIMIT 1`, [orgId, databaseId, key]);
  return rows[0]?.id == null ? null : String(rows[0].id);
}

/** The live databases that play a role for a member or for any teamspace. Who may see each is the caller's to ask. */
export async function roleDatabases(executor: SqlExecutor, orgId: string, role: "people" | "companies", member: string): Promise<Array<{ id: string; title: string; key: string | null }>> {
  const { rows } = await executor.execute<Row>(
    `SELECT p.id, p.title, COALESCE(json_extract(r.columns, '$.email'), json_extract(r.columns, '$.domain')) AS key_column
       FROM kp_role_databases r JOIN kp_pages p ON p.org_id = r.org_id AND p.id = r.page_id AND p.trashed_at IS NULL
      WHERE r.org_id = $1 AND r.role = $2 AND (r.owner = $3 OR r.owner LIKE 'prj_%') GROUP BY p.id ORDER BY MAX(r.owner = $3) DESC, p.title LIMIT 100`,
    [orgId, role, member],
  );
  return rows.map((r) => ({ id: String(r.id), title: String(r.title ?? ""), key: r.key_column == null ? null : String(r.key_column) }));
}

/**
 * Stops the batch it is in when anyone but the member can open the database:
 * restricted by itself or a page above it, granted to nobody else up to there,
 * and not published. Shared after that, what is in it is shared by the member.
 */
export function onlyTheirsStatement(orgId: string, databaseId: string, member: string): SqlStatement {
  return {
    text: `WITH RECURSIVE chain(page_id, parent_id, depth) AS (
             SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION ALL
             SELECT p.id, p.parent_id, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
              WHERE c.depth < 100 AND NOT EXISTS (SELECT 1 FROM kp_page_restrictions r WHERE r.org_id = $1 AND r.page_id = c.page_id))
           SELECT json(CASE WHEN EXISTS (SELECT 1 FROM chain c JOIN kp_page_restrictions r ON r.org_id = $1 AND r.page_id = c.page_id)
                             AND NOT EXISTS (SELECT 1 FROM chain c JOIN kp_page_grants g ON g.org_id = $1 AND g.page_id = c.page_id AND g.principal <> $3)
                             AND NOT EXISTS (SELECT 1 FROM kp_public_links l WHERE l.org_id = $1 AND l.page_id = $2)
                        THEN '1' ELSE 'others can open it' END)`,
    params: [orgId, databaseId, member],
  };
}

/**
 * Live rows whose name, address or domain has these words, the closest first.
 * Not LIKE: D1 refuses a pattern over 50 bytes. SQLite folds only ASCII, so the
 * words are also looked for as typed, in capitals and with capitals first.
 */
export async function findRows(executor: SqlExecutor, orgId: string, within: ReadonlyArray<{ databaseId: string; keyColumn: string | null }>, words: string, limit: number): Promise<Array<{ id: string; title: string; databaseId: string }>> {
  const typed = words.normalize("NFC");
  const small = typed.toLowerCase();
  const ascii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const forms = [...new Set([small, typed, typed.toUpperCase(), small.replace(/(^|[\s'-])(\p{L})/gu, (_, before: string, c: string) => before + c.toUpperCase())].map(ascii))];
  const { rows } = await executor.execute<Row>(
    `SELECT p.id, p.title, p.database_id FROM kp_pages p
       JOIN json_each($2) w ON json_extract(w.value, '$.databaseId') = p.database_id
       LEFT JOIN kp_row_values v ON v.org_id = p.org_id AND v.page_id = p.id AND v.property_id = json_extract(w.value, '$.keyColumn')
      WHERE p.org_id = $1 AND p.kind = 'row' AND p.trashed_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each($3) f WHERE instr(lower(p.title), f.value) > 0 OR instr(lower(v.sort_text), f.value) > 0)
      ORDER BY EXISTS (SELECT 1 FROM json_each($3) f WHERE lower(p.title) = f.value OR lower(v.sort_text) = f.value) DESC, w.key, p.updated_at DESC, p.id LIMIT $4`,
    [orgId, JSON.stringify(within), JSON.stringify(forms), limit],
  );
  return rows.map((r) => ({ id: String(r.id), title: String(r.title ?? ""), databaseId: String(r.database_id) }));
}
