import type { SqlExecutor, SqlRow } from "./executor.js";

/**
 * D1 refuses a statement that binds more than 100 parameters. A read keyed by
 * an `IN (…)` list of ids grows one parameter per id, so a page of 100 ids plus
 * one fixed parameter (an org id, a subject id) is already over the limit.
 */
export const D1_MAX_BOUND_PARAMETERS = 100;

/**
 * Run a `SELECT … WHERE x IN (…)` over `ids` in as many statements as it takes
 * for each to bind at most {@link D1_MAX_BOUND_PARAMETERS} parameters, the
 * fixed ones included, and return every statement's rows concatenated.
 *
 * `fixed` are bound first as `$1…$k`; `build` receives the comma-separated
 * `$k+1, $k+2, …` placeholders for one chunk and returns the statement text.
 * Each fixed parameter must appear once in that text (a repeated `$n` binds
 * again). Duplicate ids are dropped, so a row is never returned twice for
 * landing in two chunks. Array parameters do not bind on this driver, which is
 * why the list is scalar placeholders rather than one array value.
 */
export async function selectWhereIn<T extends SqlRow = SqlRow>(
  executor: SqlExecutor,
  ids: readonly unknown[],
  build: (placeholders: string) => string,
  fixed: readonly unknown[] = [],
): Promise<T[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const chunkSize = D1_MAX_BOUND_PARAMETERS - fixed.length;
  if (chunkSize < 1) {
    throw new Error(`selectWhereIn: ${String(fixed.length)} fixed parameters leave no room for ids`);
  }
  const rows: T[] = [];
  for (let start = 0; start < unique.length; start += chunkSize) {
    const chunk = unique.slice(start, start + chunkSize);
    const placeholders = chunk.map((_, i) => "$" + String(fixed.length + i + 1)).join(", ");
    const result = await executor.execute<T>(build(placeholders), [...fixed, ...chunk]);
    rows.push(...result.rows);
  }
  return rows;
}
