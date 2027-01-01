"use client";

// KD-5/KD-6: a database page's body — the view bar, then the view.

import * as React from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import { ListFilter } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { usePhone } from "@/components/phone/use-phone";
import { onPageCall } from "@/lib/phone/page-call";
import { useBeside, useCardPlace } from "@/components/app/beside";
import { sayRowOrder } from "@/lib/row-order";
import { useMembers } from "@/lib/use-members";
import { TableView } from "./table-view";
import { ViewBar } from "./view-bar";
import { BoardView } from "./board-view";
import { ListView } from "./list-view";
import { CalendarView } from "./calendar-view";
import { useDatabase, useDatabaseActions, useRows } from "./use-database";
import { CellContext, type DatabaseCellContext } from "./computed-cells";
import { GalleryView } from "./gallery-view";
import { ChartView } from "./chart-view";
import { FormBuilder } from "./form-builder";
import { TimelineView } from "./timeline-view";
import { relatedOf } from "@/lib/database-row";

/** An inline database shows this many rows at a time. */
const INLINE_ROWS = 10;

export interface DatabaseViewProps {
  orgId: string;
  slug: string;
  databaseId: string;
  editable: boolean;
  /** KD-10: shown inside a page: the table capped at ten rows. */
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
    return { database: database ?? null, related: relatedOf(rowsQ.data), rows: new Map(rows.map((r) => [r.id, r])), actions, people };
  }, [rowsQ.data, rows, database, actions, people]);
  const total = rowsQ.data?.pages[0]?.total;
  const loadMore = React.useCallback(() => void rowsQ.fetchNextPage(), [rowsQ]);

  // KD-9, KL-2: a row opens in the second card, where the arrows step through
  // the rows of this view. In the second card it opens in the card itself.
  const { openPage } = useBeside();
  const inSecondCard = useCardPlace() !== null;
  const openRow = inSecondCard ? undefined : openPage;
  const [shown, setShown] = React.useState(INLINE_ROWS);
  const shownRows = React.useMemo(() => (inline ? rows.slice(0, shown) : rows), [inline, rows, shown]);
  const me = React.useId();
  const order = React.useMemo(() => shownRows.map((r) => r.id), [shownRows]);
  React.useEffect(() => {
    if (!inSecondCard) sayRowOrder(me, order);
  }, [me, order, inSecondCard]);
  React.useEffect(() => () => sayRowOrder(me, null), [me]);
  // `?peek=`: a link to a row, beside its database. Once open it is the second card's.
  const peek = useSearchParams().get("peek");
  React.useEffect(() => {
    if (inline || inSecondCard || !peek) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("peek");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    if (/^pg_[0-9a-f]{32}$/.test(peek)) openPage(peek);
  }, [peek, inline, inSecondCard, openPage]);

  // KZ-21: a phone's header has one button for the order and the filters, and
  // its foot the one for a new row.
  const phone = usePhone();
  const { topbar } = useFrame();
  const [toolsShown, setToolsShown] = React.useState(false);
  const alone = phone && !inline && !inSecondCard;
  const canAdd = alone && editable && view !== undefined && view.type !== "form" && view.type !== "chart";
  const addRow = React.useRef(() => {});
  addRow.current = () => actions.addRow.mutate({});
  React.useEffect(() => {
    if (!alone) return;
    const root = document.documentElement;
    root.dataset.database = canAdd ? "add" : "";
    const off = onPageCall("row", () => addRow.current());
    return () => {
      delete root.dataset.database;
      off();
    };
  }, [alone, canAdd]);

  if (db.isError) return <p className="text-sm text-faint">Couldn&apos;t load this database.</p>;
  if (!database || !view) return <p className="text-sm text-faint">Loading…</p>;

  return (
    <CellContext.Provider value={cellContext}>
    {alone && topbar.actions
      ? <>{createPortal(
          <button type="button" aria-label="Filter and sort" aria-expanded={toolsShown} onClick={() => setToolsShown((on) => !on)} className="db-tools-button">
            <ListFilter className="h-[22px] w-[22px]" aria-hidden />
          </button>,
          topbar.actions,
        )}</>
      : null}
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
        toolsShown={inline || toolsShown}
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
    </section>
    </CellContext.Provider>
  );
}
