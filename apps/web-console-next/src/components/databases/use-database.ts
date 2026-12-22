"use client";

// KD-5: a database and its rows on TanStack Query. The database (properties
// and views) is one query; each view's rows are an infinite query, 100 at a
// time. Cell edits change the cached row first and put it back if the API
// refuses.

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  CreateRelationConfig,
  PropertyConfig,
  PropertyType,
  PropertyValue,
  PublicDatabase,
  PublicRow,
  QueryDatabaseRequest,
  QueryDatabaseResponse,
  ViewConfig,
  ViewType,
} from "@saas/contracts/databases";
import { KeeperError } from "@saas/sdk";
import { useSession } from "@/lib/session";
import { useToast } from "@/components/ui/toast";
import { githubPullRequest } from "@saas/contracts/github";

export const dbKeys = {
  database: (orgId: string, id: string) => ["databases", orgId, id] as const,
  rows: (orgId: string, id: string, viewId: string) => ["databases", orgId, id, "rows", viewId] as const,
  allRows: (orgId: string, id: string) => ["databases", orgId, id, "rows"] as const,
};

export const PAGE_SIZE = 100;

export function useDatabase(orgId: string, databaseId: string) {
  const { client } = useSession();
  return useQuery<PublicDatabase>({
    queryKey: dbKeys.database(orgId, databaseId),
    queryFn: async () => (await client.databases.get(orgId, databaseId)).database,
    staleTime: 10_000,
  });
}

type RowPages = InfiniteData<QueryDatabaseResponse, string | undefined>;

export function useRows(orgId: string, databaseId: string, viewId: string | undefined, enabled = true) {
  const { client } = useSession();
  return useInfiniteQuery<QueryDatabaseResponse, Error, RowPages, QueryKey, string | undefined>({
    queryKey: dbKeys.rows(orgId, databaseId, viewId ?? "none"),
    enabled: enabled && viewId !== undefined,
    initialPageParam: undefined,
    queryFn: ({ pageParam }) =>
      client.databases.query(orgId, databaseId, {
        ...(viewId ? { viewId } : {}),
        limit: PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
        ...(pageParam ? {} : { count: true }),
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 10_000,
  });
}

/** A month or "No date" query of a calendar: at most this many rows. */
const CALENDAR_ROWS_MAX = 500;

/**
 * KD-8: the rows of one query that is not a view's own (a calendar month,
 * the rows with no date), read whole up to 500. Kept in the same shape and
 * under the same key prefix as a view's rows, so cell edits and refreshes
 * reach them too.
 */
export function useQueryRows(
  orgId: string,
  databaseId: string,
  key: readonly unknown[],
  request: Omit<QueryDatabaseRequest, "cursor" | "limit">,
  enabled = true,
) {
  const { client } = useSession();
  return useQuery<RowPages & { total?: number }>({
    queryKey: [...dbKeys.allRows(orgId, databaseId), ...key],
    enabled,
    staleTime: 10_000,
    queryFn: async () => {
      const rows: PublicRow[] = [];
      let cursor: string | undefined;
      let total: number | undefined;
      do {
        const page = await client.databases.query(orgId, databaseId, {
          ...request,
          limit: PAGE_SIZE,
          ...(cursor ? { cursor } : { count: true }),
        });
        if (page.total !== undefined) total = page.total;
        rows.push(...page.rows);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && rows.length < CALENDAR_ROWS_MAX);
      return { pages: [{ rows, nextCursor: null }], pageParams: [undefined], ...(total !== undefined ? { total } : {}) };
    },
  });
}

/**
 * KD-9: one row, for its peek and its own page. Taken from a view already
 * read when it is there; else found by asking for rows with its title (the
 * query has no filter by id). Kept under the rows' key, so edits reach it.
 */
export function useRow(orgId: string, databaseId: string | null, rowId: string, title: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  return useQuery<RowPages>({
    queryKey: [...dbKeys.allRows(orgId, databaseId ?? "none"), "row", rowId],
    enabled: databaseId !== null,
    staleTime: 10_000,
    queryFn: async () => {
      const wrap = (row: PublicRow | undefined): RowPages => ({ pages: [{ rows: row ? [row] : [], nextCursor: null }], pageParams: [undefined] });
      for (const [, data] of qc.getQueriesData<RowPages>({ queryKey: dbKeys.allRows(orgId, databaseId!) })) {
        const found = data?.pages?.flatMap((p) => p.rows).find((r) => r.id === rowId);
        if (found) return wrap(found);
      }
      const res = await client.databases.query(orgId, databaseId!, {
        filter: { and: [{ property: "title", op: "equals", value: title }] },
        limit: PAGE_SIZE,
      });
      return wrap(res.rows.find((r) => r.id === rowId));
    },
  });
}

function message(error: unknown, fallback: string): string {
  return error instanceof KeeperError && error.status === 422 && error.message ? error.message : fallback;
}

/** Every write a table makes, each refreshing what it changed. */
export function useDatabaseActions(orgId: string, databaseId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const dbKey = dbKeys.database(orgId, databaseId);
  const refreshDatabase = () => qc.invalidateQueries({ queryKey: dbKey, exact: true });
  const refreshRows = () => qc.invalidateQueries({ queryKey: dbKeys.allRows(orgId, databaseId) });

  /** Changes one row in every cached view; answers what to put back. */
  const patchCachedRow = (rowId: string, change: (row: PublicRow) => PublicRow) => {
    const before = qc.getQueriesData<RowPages>({ queryKey: dbKeys.allRows(orgId, databaseId) });
    for (const [key, data] of before) {
      if (!data) continue;
      qc.setQueryData<RowPages>(key, {
        ...data,
        pages: data.pages.map((p) => ({ ...p, rows: p.rows.map((r) => (r.id === rowId ? change(r) : r)) })),
      });
    }
    return () => {
      for (const [key, data] of before) qc.setQueryData(key, data);
    };
  };

  const setValue = useMutation({
    mutationFn: ({ rowId, propertyId, value }: { rowId: string; propertyId: string; value: PropertyValue }) =>
      client.databases.updateValues(orgId, rowId, { [propertyId]: value }),
    onMutate: ({ rowId, propertyId, value }) =>
      patchCachedRow(rowId, (r) => {
        const values = { ...r.values };
        if (value === null) delete values[propertyId];
        else values[propertyId] = value;
        const github = { ...r.github };
        if (value !== r.values[propertyId]) delete github[propertyId];
        return { ...r, values, github };
      }),
    onError: (error, _v, undo) => {
      undo?.();
      toast(message(error, "Couldn't save that value"));
    },
    // KA-4: rollups and formulas follow on the server; read them back when the database has any.
    onSuccess: (_d, { value }) => {
      // KU-7: GitHub is asked after the write.
      if (githubPullRequest(value)) for (const ms of [3_000, 10_000]) setTimeout(() => void refreshRows(), ms);
      const db = qc.getQueryData<PublicDatabase>(dbKey);
      if (db?.properties.some((p) => p.type === "rollup" || p.type === "formula" || p.type === "relation")) void qc.invalidateQueries({ queryKey: ["databases", orgId] });
    },
  });

  /** KA-4: links added to or removed from a row's relation; both databases' rows are read again. */
  const changeLinks = useMutation({
    mutationFn: ({ rowId, propertyId, add, remove }: { rowId: string; propertyId: string; add?: string[]; remove?: string[] }) =>
      client.databases.changeRelations(orgId, rowId, propertyId, { ...(add?.length ? { add } : {}), ...(remove?.length ? { remove } : {}) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["databases", orgId] }),
    onError: (error) => toast(message(error, "Couldn't change the link")),
  });

  const setTitle = useMutation({
    mutationFn: ({ rowId, title }: { rowId: string; title: string }) => client.pages.update(orgId, rowId, { title }),
    onMutate: ({ rowId, title }) => patchCachedRow(rowId, (r) => ({ ...r, title })),
    onError: (_e, _v, undo) => {
      undo?.();
      toast("Couldn't rename the row");
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pages", orgId] }),
  });

  /** KD-7: a row placed after or before another row of the same database. */
  const moveRow = useMutation({
    mutationFn: ({ rowId, anchor }: { rowId: string; anchor: { afterId: string } | { beforeId: string } }) =>
      client.pages.update(orgId, rowId, anchor),
    onMutate: ({ rowId, anchor }) => {
      const before = qc.getQueriesData<RowPages>({ queryKey: dbKeys.allRows(orgId, databaseId) });
      for (const [key, data] of before) {
        if (!data) continue;
        const all = data.pages.flatMap((p) => p.rows);
        const moving = all.find((r) => r.id === rowId);
        const anchorId = "afterId" in anchor ? anchor.afterId : anchor.beforeId;
        if (!moving || !all.some((r) => r.id === anchorId)) continue;
        const rest = all.filter((r) => r.id !== rowId);
        const at = rest.findIndex((r) => r.id === anchorId);
        rest.splice("afterId" in anchor ? at + 1 : at, 0, moving);
        // Same page sizes, rows shifted across them.
        let i = 0;
        qc.setQueryData<RowPages>(key, {
          ...data,
          pages: data.pages.map((p) => {
            const rows = rest.slice(i, i + p.rows.length);
            i += p.rows.length;
            return { ...p, rows };
          }),
        });
      }
      return () => {
        for (const [key, data] of before) qc.setQueryData(key, data);
      };
    },
    onError: (_e, _v, undo) => {
      undo?.();
      toast("Couldn't move the row");
    },
    onSettled: refreshRows,
  });

  const addRow = useMutation({
    mutationFn: (body: { title?: string; values?: Record<string, PropertyValue> } = {}) =>
      client.databases.createRow(orgId, databaseId, body),
    onSuccess: refreshRows,
    onError: () => toast("Couldn't add a row"),
  });

  const addProperty = useMutation({
    mutationFn: async ({
      name,
      type,
      viewId,
      visible,
      config,
    }: {
      name: string;
      type: PropertyType;
      viewId?: string;
      visible?: string[] | undefined;
      config?: PropertyConfig | CreateRelationConfig;
    }) => {
      const { property } = await client.databases.createProperty(orgId, databaseId, { name, type, ...(config ? { config } : {}) });
      // A view that lists its columns shows the new one at the end.
      if (viewId && visible && !visible.includes(property.id)) {
        await client.databases.updateView(orgId, databaseId, viewId, { config: { visible: [...visible, property.id] } });
      }
      return property;
    },
    // KA-4: a two-way relation adds a property to the other database too; a rollup or formula fills in.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["databases", orgId] }),
    onError: (error) => toast(message(error, "Couldn't add the property")),
  });

  const updateProperty = useMutation({
    mutationFn: ({ propertyId, name, config }: { propertyId: string; name?: string; config?: PropertyConfig }) =>
      client.databases.updateProperty(orgId, databaseId, propertyId, {
        ...(name !== undefined ? { name } : {}),
        ...(config !== undefined ? { config } : {}),
      }),
    onSuccess: async () => {
      await refreshDatabase();
      await refreshRows();
    },
    onError: (error) => toast(message(error, "Couldn't change the property")),
  });

  const deleteProperty = useMutation({
    mutationFn: (propertyId: string) => client.databases.deleteProperty(orgId, databaseId, propertyId),
    onSuccess: async () => {
      await refreshDatabase();
      await refreshRows();
    },
    onError: () => toast("Couldn't delete the property"),
  });

  const updateView = useMutation({
    mutationFn: ({ viewId, name, config, position }: { viewId: string; name?: string; config?: ViewConfig; position?: string }) =>
      client.databases.updateView(orgId, databaseId, viewId, {
        ...(name !== undefined ? { name } : {}),
        ...(config !== undefined ? { config } : {}),
        ...(position !== undefined ? { position } : {}),
      }),
    // The bar shows the change at once; the rows follow from the server.
    onMutate: ({ viewId, name, config }) => {
      const before = qc.getQueryData<PublicDatabase>(dbKey);
      if (before) {
        qc.setQueryData<PublicDatabase>(dbKey, {
          ...before,
          views: before.views.map((v) =>
            v.id === viewId ? { ...v, ...(name !== undefined ? { name } : {}), ...(config !== undefined ? { config } : {}) } : v,
          ),
        });
      }
      return () => {
        if (before) qc.setQueryData(dbKey, before);
      };
    },
    onError: (error, _v, undo) => {
      undo?.();
      toast(message(error, "Couldn't save the view"));
    },
    onSuccess: async () => {
      await refreshDatabase();
      await refreshRows();
    },
  });

  const addView = useMutation({
    mutationFn: async ({ name, type, config }: { name: string; type: ViewType; config?: ViewConfig }) =>
      (await client.databases.createView(orgId, databaseId, { name, type, ...(config ? { config } : {}) })).view,
    onSuccess: refreshDatabase,
    onError: (error) => toast(message(error, "Couldn't add the view")),
  });

  const deleteView = useMutation({
    mutationFn: (viewId: string) => client.databases.deleteView(orgId, databaseId, viewId),
    onSuccess: refreshDatabase,
    onError: (error) => toast(message(error, "Couldn't delete the view")),
  });

  return { setValue, changeLinks, setTitle, moveRow, addRow, addProperty, updateProperty, deleteProperty, updateView, addView, deleteView };
}
