"use client";

// KD-5/KD-6: a database page's body — the view bar, then the view.

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMembers } from "@/lib/use-members";
import { TableView } from "./table-view";
import { ViewBar } from "./view-bar";
import { BoardView } from "./board-view";
import { ListView } from "./list-view";
import { CalendarView } from "./calendar-view";
import { RowPeek } from "./row-peek";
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
  // A calendar asks for its own months.
  const rowsQ = useRows(orgId, databaseId, view?.id, view?.type !== "calendar");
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

  // KD-9: the open row, in the address so it survives a reload and can be shared.
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const peek = search.get("peek");
  const setPeek = React.useCallback(
    (rowId: string | null) => {
      const params = new URLSearchParams(search.toString());
      if (rowId) params.set("peek", rowId);
      else params.delete("peek");
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [router, pathname, search],
  );
  const openRow = React.useCallback((rowId: string) => setPeek(rowId), [setPeek]);
  const closePeek = React.useCallback(() => setPeek(null), [setPeek]);

  if (db.isError) return <p className="text-sm text-faint">Couldn&apos;t load this database.</p>;
  if (!database || !view) return <p className="text-sm text-faint">Loading…</p>;

  return (
    <section aria-label="Database" className="mb-8">
      <ViewBar
        database={database}
        view={view}
        onSelect={setViewId}
        editable={editable}
        total={total}
        people={people}
        members={members}
        actions={actions}
      />
      {view.type === "calendar" ? (
        <CalendarView orgId={orgId} slug={slug} database={database} view={view} editable={editable} actions={actions} onOpenRow={openRow} />
      ) : view.type === "board" ? (
        <BoardView
          slug={slug}
          database={database}
          view={view}
          rows={rows}
          loading={rowsQ.isLoading}
          hasMore={rowsQ.hasNextPage}
          loadingMore={rowsQ.isFetchingNextPage}
          onLoadMore={loadMore}
          editable={editable}
          people={people}
          actions={actions}
          onOpenRow={openRow}
        />
      ) : view.type === "list" ? (
        <ListView
          slug={slug}
          database={database}
          view={view}
          rows={rows}
          loading={rowsQ.isLoading}
          hasMore={rowsQ.hasNextPage}
          loadingMore={rowsQ.isFetchingNextPage}
          onLoadMore={loadMore}
          editable={editable}
          people={people}
          actions={actions}
          onOpenRow={openRow}
        />
      ) : (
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
          onOpenRow={openRow}
        />
      )}
      {peek && /^pg_[0-9a-f]{32}$/.test(peek) ? (
        <RowPeek orgId={orgId} slug={slug} databaseId={databaseId} rowId={peek} editable={editable} onClose={closePeek} />
      ) : null}
    </section>
  );
}
