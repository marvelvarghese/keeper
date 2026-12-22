// KU-7: one row of a database, for the page that shows it.

import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import type { PublicRow, QueryDatabaseRequest, QueryDatabaseResponse } from "@saas/contracts/databases";

export type RowPages = InfiniteData<QueryDatabaseResponse, string | undefined>;

/**
 * The row, from a list that is already here the first time, to show it at
 * once; read again, from the server, since those lists are as old as it is.
 * `lists` is the key all of them start with, this row's own query included.
 */
export async function readRow(qc: QueryClient, lists: QueryKey, rowId: string, query: (request: QueryDatabaseRequest) => Promise<QueryDatabaseResponse>, title: string): Promise<RowPages> {
  const wrap = (row: PublicRow | undefined): RowPages => ({ pages: [{ rows: row ? [row] : [], nextCursor: null }], pageParams: [undefined] });
  const here = () =>
    qc
      .getQueriesData<RowPages>({ queryKey: lists })
      .flatMap(([, data]) => data?.pages?.flatMap((p) => p.rows) ?? [])
      .find((r) => r.id === rowId);
  const first = qc.getQueryData<RowPages>([...lists, "row", rowId]) === undefined ? here() : undefined;
  if (first) return wrap(first);
  const res = await query({ filter: { and: [{ property: "title", op: "equals", value: title }] }, limit: 100 });
  // Not under that name: it was renamed a moment ago.
  return wrap(res.rows.find((r) => r.id === rowId) ?? here());
}
