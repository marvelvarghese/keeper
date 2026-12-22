// Relations between rows (keeper-databases-plus KA-2, design §1.1–1.2,
// migration 390). A link is a kp_row_relations row owned by the forward
// relation property; a two-way relation's reverse property reads the same rows
// from the target end. Each side keeps a kp_row_values row per row whose
// sort_num is its number of links (none when it has none), so "is empty" and a
// sort by count stay the indexed queries KD built.
//
// Every statement here is scoped by organization, and lists travel as one
// JSON parameter (json_each), so a statement binds a handful of parameters
// whatever the number of rows.

import type { SqlExecutor, SqlStatement } from "../d1/executor.js";

/** One relation, as both of its sides need it. Ids are stored UUIDs. */
export interface Relation {
  /** The forward property: owns the links. */
  forwardId: string;
  /** The database the forward property is on (the links' row_id side). */
  sourceDatabaseId: string;
  /** The reverse property on the target database, or null for one-way. */
  reverseId: string | null;
  /** The database the links point into (their target_row_id side). */
  targetDatabaseId: string;
}

/** Which end of the links a row is on: forward rows own them, reverse rows are their targets. */
export type RelationSide = "forward" | "reverse";

const COLUMN: Record<RelationSide, { own: string; other: string }> = {
  forward: { own: "row_id", other: "target_row_id" },
  reverse: { own: "target_row_id", other: "row_id" },
};

/**
 * The count values of rows on one side, recomputed from the links: two
 * statements for any number of rows. A side without a property (the reverse
 * of a one-way relation) keeps no counts.
 */
export function countStatements(orgId: string, relation: Relation, side: RelationSide, rowIds: readonly string[]): SqlStatement[] {
  const propertyId = side === "forward" ? relation.forwardId : relation.reverseId;
  if (propertyId === null || rowIds.length === 0) return [];
  const databaseId = side === "forward" ? relation.sourceDatabaseId : relation.targetDatabaseId;
  const own = COLUMN[side].own;
  const ids = JSON.stringify([...new Set(rowIds)]);
  return [
    {
      text: `DELETE FROM kp_row_values WHERE org_id = $1 AND property_id = $2 AND page_id IN (SELECT value FROM json_each($3))`,
      params: [orgId, propertyId, ids],
    },
    {
      text: `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num)
             SELECT $1, $4, rr.${own}, $2, COUNT(*), NULL, COUNT(*)
             FROM kp_row_relations rr
             WHERE rr.org_id = $1 AND rr.property_id = $5 AND rr.${own} IN (SELECT value FROM json_each($3))
             GROUP BY rr.${own}`,
      params: [orgId, propertyId, ids, databaseId, relation.forwardId],
    },
  ];
}

export interface LinkChange {
  /** Rows to link, with the position each takes (forward side; ignored for a reverse row). */
  add: Array<{ id: string; position: string }>;
  /** Rows to unlink. */
  remove: string[];
}

/**
 * Links and unlinks one row's relation, and refreshes the counts on both
 * sides, as statements for one atomic batch.
 */
export function linkStatements(orgId: string, relation: Relation, side: RelationSide, rowId: string, change: LinkChange, now: Date): SqlStatement[] {
  const { own, other } = COLUMN[side];
  const statements: SqlStatement[] = [];
  if (change.remove.length > 0) {
    statements.push({
      text: `DELETE FROM kp_row_relations
             WHERE org_id = $1 AND property_id = $2 AND ${own} = $3 AND ${other} IN (SELECT value FROM json_each($4))`,
      params: [orgId, relation.forwardId, rowId, JSON.stringify(change.remove)],
    });
  }
  if (change.add.length > 0) {
    const rowExpr = side === "forward" ? "$3" : "json_extract(j.value, '$.id')";
    const targetExpr = side === "forward" ? "json_extract(j.value, '$.id')" : "$3";
    // The position is the source row's: the caller computes it after that row's last link.
    statements.push({
      text: `INSERT OR IGNORE INTO kp_row_relations (org_id, property_id, row_id, target_row_id, position, created_at)
             SELECT $1, $2, ${rowExpr}, ${targetExpr}, json_extract(j.value, '$.pos'), $5 FROM json_each($4) j`,
      params: [orgId, relation.forwardId, rowId, JSON.stringify(change.add.map((a) => ({ id: a.id, pos: a.position }))), now.toISOString()],
    });
  }
  const others = [...change.add.map((a) => a.id), ...change.remove];
  const otherSide: RelationSide = side === "forward" ? "reverse" : "forward";
  statements.push(...countStatements(orgId, relation, side, [rowId]), ...countStatements(orgId, relation, otherSide, others));
  return statements;
}

/** The last position of each of these source rows' links, for appending after it. */
export async function lastPositions(executor: SqlExecutor, orgId: string, forwardId: string, sourceRowIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (sourceRowIds.length === 0) return out;
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT row_id, MAX(position) AS position FROM kp_row_relations
     WHERE org_id = $1 AND property_id = $2 AND row_id IN (SELECT value FROM json_each($3)) GROUP BY row_id`,
    [orgId, forwardId, JSON.stringify([...new Set(sourceRowIds)])],
  );
  for (const r of rows.rows) out.set(String(r.row_id), String(r.position));
  return out;
}

/**
 * For a purge: before the links of the purged pages (`sub`, a CTE the caller
 * prefixes) go, the counts of the rows that survive them drop by the links
 * they lose, on both sides, and counts that reach zero go. `$1` is the
 * organization.
 */
export function purgeCountStatements(withSub: string, params: unknown[]): SqlStatement[] {
  const relationProps = `SELECT id FROM kp_db_properties WHERE org_id = $1 AND type = 'relation'`;
  const lostForward = `(SELECT COUNT(*) FROM kp_row_relations rr
      WHERE rr.org_id = $1 AND rr.property_id = kp_row_values.property_id AND rr.row_id = kp_row_values.page_id
        AND rr.target_row_id IN (SELECT id FROM sub))`;
  const lostReverse = `(SELECT COUNT(*) FROM kp_row_relations rr JOIN kp_db_properties fp ON fp.id = rr.property_id AND fp.org_id = $1
      WHERE rr.org_id = $1 AND rr.target_row_id = kp_row_values.page_id AND rr.row_id IN (SELECT id FROM sub)
        AND json_extract(fp.config, '$.reversePropertyId') = 'prop_' || replace(kp_row_values.property_id, '-', ''))`;
  return [
    {
      text: `${withSub} UPDATE kp_row_values SET sort_num = sort_num - ${lostForward}, value = sort_num - ${lostForward}
             WHERE org_id = $1 AND page_id NOT IN (SELECT id FROM sub)
               AND page_id IN (SELECT row_id FROM kp_row_relations WHERE org_id = $1 AND target_row_id IN (SELECT id FROM sub))
               AND property_id IN (${relationProps})`,
      params,
    },
    {
      text: `${withSub} UPDATE kp_row_values SET sort_num = sort_num - ${lostReverse}, value = sort_num - ${lostReverse}
             WHERE org_id = $1 AND page_id NOT IN (SELECT id FROM sub)
               AND page_id IN (SELECT target_row_id FROM kp_row_relations WHERE org_id = $1 AND row_id IN (SELECT id FROM sub))
               AND property_id IN (${relationProps} AND json_extract(config, '$.side') = 'reverse')`,
      params,
    },
    {
      text: `DELETE FROM kp_row_values WHERE org_id = $1 AND sort_num <= 0 AND property_id IN (${relationProps})`,
      params: [params[0]],
    },
  ];
}

/** A relation property's links, as a property delete removes them. */
export function deleteLinksStatement(orgId: string, forwardId: string): SqlStatement {
  return { text: `DELETE FROM kp_row_relations WHERE org_id = $1 AND property_id = $2`, params: [orgId, forwardId] };
}

export interface LinkedRow {
  /** The row on the other end. */
  id: string;
  position: string;
}

/** One row's links in cell order (forward: by position; reverse: oldest first), a page at a time. */
export async function listLinks(
  executor: SqlExecutor,
  orgId: string,
  relation: Relation,
  side: RelationSide,
  rowId: string,
  limit: number,
  offset: number,
): Promise<LinkedRow[]> {
  const { own, other } = COLUMN[side];
  const order = side === "forward" ? "position, target_row_id" : "created_at, row_id";
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT ${other} AS id, position FROM kp_row_relations
     WHERE org_id = $1 AND property_id = $2 AND ${own} = $3
     ORDER BY ${order} LIMIT $4 OFFSET $5`,
    [orgId, relation.forwardId, rowId, limit, offset],
  );
  return rows.rows.map((r) => ({ id: String(r.id), position: String(r.position) }));
}

/**
 * The first `perRow` links of each of these rows, in cell order: one
 * statement per relation, for the query's cells.
 */
export async function firstLinks(
  executor: SqlExecutor,
  orgId: string,
  relation: Relation,
  side: RelationSide,
  rowIds: readonly string[],
  perRow: number,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (rowIds.length === 0) return out;
  const { own, other } = COLUMN[side];
  const order = side === "forward" ? "position, target_row_id" : "created_at, row_id";
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT owner, other FROM (
       SELECT ${own} AS owner, ${other} AS other, ROW_NUMBER() OVER (PARTITION BY ${own} ORDER BY ${order}) AS n
       FROM kp_row_relations
       WHERE org_id = $1 AND property_id = $2 AND ${own} IN (SELECT value FROM json_each($3))
     ) WHERE n <= $4 ORDER BY owner, n`,
    [orgId, relation.forwardId, JSON.stringify([...new Set(rowIds)]), perRow],
  );
  for (const r of rows.rows) {
    const owner = String(r.owner);
    const list = out.get(owner) ?? [];
    list.push(String(r.other));
    out.set(owner, list);
  }
  return out;
}

/** How many links each of these rows has on this side (from the links, not the stored counts). */
export async function linkCounts(executor: SqlExecutor, orgId: string, relation: Relation, side: RelationSide, rowIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (rowIds.length === 0) return out;
  const own = COLUMN[side].own;
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT ${own} AS owner, COUNT(*) AS n FROM kp_row_relations
     WHERE org_id = $1 AND property_id = $2 AND ${own} IN (SELECT value FROM json_each($3)) GROUP BY ${own}`,
    [orgId, relation.forwardId, JSON.stringify([...new Set(rowIds)])],
  );
  for (const r of rows.rows) out.set(String(r.owner), Number(r.n));
  return out;
}
