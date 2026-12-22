"use client";

// KD-5: a database page's body — the view bar, then the view. KD-6 adds the
// view bar's controls; this shows a tab per view and the table.

import * as React from "react";
import { Table2 } from "lucide-react";
import { useMembers } from "@/lib/use-members";
import { cn } from "@/lib/cn";
import { TableView } from "./table-view";
import { useDatabase, useDatabaseActions, useRows } from "./use-database";

export interface DatabaseViewProps {
  orgId: string;
  slug: string;
  databaseId: string;
  editable: boolean;
}

export function DatabaseView({ orgId, slug, databaseId, editable }: DatabaseViewProps) {
  const db = useDatabase(orgId, databaseId);
  const database = db.data;
  const [viewId, setViewId] = React.useState<string | undefined>(undefined);
  const view = database?.views.find((v) => v.id === viewId) ?? database?.views[0];
  const rowsQ = useRows(orgId, databaseId, view?.id);
  const actions = useDatabaseActions(orgId, databaseId);
  const membersQ = useMembers(orgId);
  const members = React.useMemo(
    () =>
      (membersQ.data ?? [])
        .filter((m) => m.subjectType === "user")
        .map((m) => ({ id: m.subjectId, name: m.displayName || m.email || "Someone" })),
    [membersQ.data],
  );
  const people = React.useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  const rows = React.useMemo(() => rowsQ.data?.pages.flatMap((p) => p.rows) ?? [], [rowsQ.data]);
  const total = rowsQ.data?.pages[0]?.total;
  const loadMore = React.useCallback(() => void rowsQ.fetchNextPage(), [rowsQ]);

  if (db.isError) return <p className="text-sm text-faint">Couldn&apos;t load this database.</p>;
  if (!database || !view) return <p className="text-sm text-faint">Loading…</p>;

  return (
    <section aria-label="Database" className="mb-8">
      <div role="tablist" aria-label="Views" className="mb-1 flex items-center gap-1 overflow-x-auto">
        {database.views.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={v.id === view.id}
            onClick={() => setViewId(v.id)}
            className={cn(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover",
              v.id === view.id && "text-foreground underline decoration-2 underline-offset-[10px]",
            )}
          >
            <Table2 className="h-3.5 w-3.5" aria-hidden />
            {v.name}
          </button>
        ))}
        {total !== undefined ? <span className="ml-auto shrink-0 text-xs text-faint">{total} rows</span> : null}
      </div>
      <TableView
        orgId={orgId}
        slug={slug}
        database={database}
        view={view}
        rows={rows}
        total={total}
        loading={rowsQ.isLoading}
        hasMore={rowsQ.hasNextPage}
        loadingMore={rowsQ.isFetchingNextPage}
        onLoadMore={loadMore}
        editable={editable}
        people={people}
        members={members}
        actions={actions}
      />
    </section>
  );
}
