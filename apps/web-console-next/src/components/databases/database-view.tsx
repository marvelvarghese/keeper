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
import { CellContext, type DatabaseCellContext } from "./computed-cells";
import { GalleryView } from "./gallery-view";
import { ChartView } from "./chart-view";
import { FormBuilder } from "./form-builder";
import { TimelineView } from "./timeline-view";
import type { RelatedRow } from "@saas/contracts/databases";

/** An inline database shows this many rows at a time. */
const INLINE_ROWS = 10;

export interface DatabaseViewProps {
  orgId: string;
  slug: string;
  databaseId: string;
  editable: boolean;
  /** KD-10: shown inside a page: the table capped at ten rows, rows open on their own page. */
  inline?: boolean;
  initialViewId?: string | undefined;
}

export function DatabaseView({ orgId, slug, databaseId, editable, inline = false, initialViewId }: DatabaseViewProps) {
  const db = useDatabase(orgId, databaseId);
  const database = db.data;
  const [viewId, setViewId] = React.useState<string | undefined>(initialViewId);
  const view = database?.views.find((v) => v.id === viewId) ?? database?.views[0];
  // A calendar asks for its own months.
  const rowsQ = useRows(orgId, databaseId, view?.id, view?.type !== "calendar" && view?.type !== "timeline" && view?.type !== "gallery" && view?.type !== "chart" && view?.type !== "form");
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
  // KA-4: what relation and computed cells share.
  const cellContext = React.useMemo<DatabaseCellContext>(() => {
    const related = new Map<string, RelatedRow>();
    for (const page of rowsQ.data?.pages ?? []) for (const [id, r] of Object.entries(page.related ?? {})) related.set(id, r);
    return { database: database ?? null, related, rows: new Map(rows.map((r) => [r.id, r])), actions, people };
  }, [rowsQ.data, rows, database, actions, people]);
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
  const openRowInPeek = React.useCallback((rowId: string) => setPeek(rowId), [setPeek]);
  // Inside a page, a row opens on its own page: the host page may hold several databases.
  const openRow = inline ? undefined : openRowInPeek;
  const [shown, setShown] = React.useState(INLINE_ROWS);
  const shownRows = inline ? rows.slice(0, shown) : rows;
  const closePeek = React.useCallback(() => setPeek(null), [setPeek]);

  if (db.isError) return <p className="text-sm text-faint">Couldn&apos;t load this database.</p>;
  if (!database || !view) return <p className="text-sm text-faint">Loading…</p>;

  return (
    <CellContext.Provider value={cellContext}>
    <section aria-label="Database" className={inline ? "mb-2" : "mb-8"}>
      <ViewBar
        orgId={orgId}
        database={database}
        view={view}
        onSelect={setViewId}
        editable={editable}
        total={total}
        people={people}
        members={members}
        actions={actions}
      />
      {view.type === "form" ? (
        <FormBuilder orgId={orgId} database={database} view={view} editable={editable} actions={actions} members={members} />
      ) : view.type === "chart" ? (
        <ChartView orgId={orgId} slug={slug} database={database} view={view} onOpenRow={openRow} />
      ) : view.type === "timeline" ? (
        <TimelineView orgId={orgId} slug={slug} database={database} view={view} editable={editable} actions={actions} onOpenRow={openRow} />
      ) : view.type === "gallery" ? (
        <GalleryView orgId={orgId} slug={slug} database={database} view={view} editable={editable} actions={actions} onOpenRow={openRow} people={people} />
      ) : view.type === "calendar" ? (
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
          rows={shownRows}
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
          rows={shownRows}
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
      {inline && rows.length > shown ? (
        <button
          type="button"
          onClick={() => setShown((n) => n + INLINE_ROWS)}
          className="mt-1 h-7 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          Load more
        </button>
      ) : null}
      {!inline && peek && /^pg_[0-9a-f]{32}$/.test(peek) ? (
        <RowPeek orgId={orgId} slug={slug} databaseId={databaseId} rowId={peek} editable={editable} onClose={closePeek} />
      ) : null}
    </section>
    </CellContext.Provider>
  );
}
