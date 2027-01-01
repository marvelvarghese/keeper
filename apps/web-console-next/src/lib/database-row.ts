// KU-7: one row of a database, for the page that shows it.

import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import type { PublicRow, QueryDatabaseRequest, QueryDatabaseResponse, RelatedRow } from "@saas/contracts/databases";

export type RowPages = InfiniteData<QueryDatabaseResponse, string | undefined>;

/** Every list of rows of the workspace's databases starts with this. */
export const rowsKey = (orgId: string) => ["databases", orgId] as const;

/**
 * KL-2: a row is renamed on its own page while its database is on the other
 * card: the lists follow. Null takes it out of them (moved to the trash), but
 * not out of its own query, which its page still reads.
 */
export function patchRowLists(qc: QueryClient, orgId: string, rowId: string, patch: Partial<Pick<PublicRow, "title" | "icon" | "cover">> | null): void {
  for (const [key, data] of qc.getQueriesData<RowPages>({ queryKey: rowsKey(orgId) })) {
    if (key[3] !== "rows" || !data?.pages?.some((p) => p.rows.some((r) => r.id === rowId))) continue;
    if (patch === null && key[4] === "row") continue;
    qc.setQueryData<RowPages>(key, {
      ...data,
      pages: data.pages.map((p) => ({
        ...p,
        rows: patch ? p.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)) : p.rows.filter((r) => r.id !== rowId),
      })),
    });
  }
}

/** The names of the rows these link to, by id. */
export function relatedOf(data: RowPages | undefined): Map<string, RelatedRow> {
  return new Map(data?.pages.flatMap((p) => Object.entries(p.related ?? {})) ?? []);
}

/**
 * The row, from a list that is already here the first time, to show it at
 * once; read again, from the server, since those lists are as old as it is.
 * `lists` is the key all of them start with, this row's own query included.
 */
export async function readRow(qc: QueryClient, lists: QueryKey, rowId: string, query: (request: QueryDatabaseRequest) => Promise<QueryDatabaseResponse>, title: string): Promise<RowPages> {
  const wrap = (row: PublicRow | undefined, related: QueryDatabaseResponse["related"]): RowPages => ({ pages: [{ rows: row ? [row] : [], nextCursor: null, ...(related ? { related } : {}) }], pageParams: [undefined] });
  const here = (): RowPages | undefined => {
    for (const [, data] of qc.getQueriesData<RowPages>({ queryKey: lists })) {
      for (const page of data?.pages ?? []) {
        const row = page.rows.find((r) => r.id === rowId);
        if (row) return wrap(row, page.related);
      }
    }
    return undefined;
  };
  const first = qc.getQueryData<RowPages>([...lists, "row", rowId]) === undefined ? here() : undefined;
  if (first) return first;
  const res = await query({ filter: { and: [{ property: "title", op: "equals", value: title }] }, limit: 100 });
  const row = res.rows.find((r) => r.id === rowId);
  // Not under that name: it was renamed a moment ago.
  return row ? wrap(row, res.related) : (here() ?? wrap(undefined, undefined));
}
