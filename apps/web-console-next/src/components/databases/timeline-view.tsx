"use client";

// KA-5: the timeline. A table of titles on the left (a toggle), a time axis
// with today in the accent, and a bar per row from its start date to its
// end. Drag a bar to move it, drag an edge to resize it; rows with no date
// wait in a "No date" tray, from which a row is dragged onto the axis. The
// zoom sits in the view bar's row; the arrows move the window.

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, PanelLeft } from "lucide-react";
import type { DateValue, PublicRow } from "@saas/contracts/databases";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { isoDay } from "@/lib/database-values";
import { noDateFilter } from "@/lib/database-calendar";
import {
  ZOOMS,
  barBox,
  dayAt,
  dragged,
  shiftAnchor,
  spanOf,
  startProperty,
  ticks,
  timelineWindow,
  valuesFor,
  windowFilter,
  xOf,
  type Span,
  type Zoom,
} from "@/lib/database-timeline";
import type { CalendarViewProps } from "./calendar-view";
import { dbKeys, useQueryRows } from "./use-database";

const ROW_HEIGHT = 34;
const AXIS_HEIGHT = 30;
const EDGE = 8;

interface Drag {
  rowId: string;
  mode: "move" | "start" | "end";
  x0: number;
  span: Span;
  days: number;
}

export function TimelineView({
  orgId,
  slug,
  database,
  view,
  editable,
  actions,
  onOpenRow,
}: CalendarViewProps) {
  const qc = useQueryClient();
  const today = isoDay(new Date());
  const zoom: Zoom = view.config.zoom ?? "month";
  const [anchor, setAnchor] = React.useState(today);
  const [showTable, setShowTable] = React.useState(
    view.config.showTable !== false,
  );
  const w = React.useMemo(() => timelineWindow(zoom, anchor), [zoom, anchor]);
  const start = startProperty(database.properties, view);
  const endId = view.config.endPropertyId ?? null;
  const filterKey = JSON.stringify(view.config.filter ?? null);
  const shown = useQueryRows(
    orgId,
    database.id,
    [view.id, "timeline", w.start, start?.id ?? "", endId ?? "", filterKey],
    start
      ? {
          filter: windowFilter(view, start.id, w),
          ...(view.config.sorts ? { sorts: view.config.sorts } : {}),
        }
      : {},
    start !== undefined,
  );
  const noDate = useQueryRows(
    orgId,
    database.id,
    [view.id, "no-date", start?.id ?? "", filterKey],
    start ? { filter: noDateFilter(view, start.id) } : {},
    start !== undefined,
  );
  const rows = React.useMemo(
    () =>
      (shown.data?.pages.flatMap((p) => p.rows) ?? []).filter(
        (r) => start && spanOf(r, start.id, endId),
      ),
    [shown.data, start, endId],
  );
  const [drag, setDrag] = React.useState<Drag | null>(null);
  const moved = React.useRef(false);

  if (!start)
    return (
      <p className="border-t border-border py-6 text-sm text-faint">
        A timeline shows rows by a date property. Add one from a table view.
      </p>
    );

  const setZoom = (z: Zoom) =>
    actions.updateView.mutate({
      viewId: view.id,
      config: { ...view.config, zoom: z },
    });
  const write = (row: PublicRow, span: Span) => {
    const values = valuesFor(row, start.id, endId, span);
    const entries = Object.entries(values) as Array<[string, DateValue]>;
    entries.forEach(([propertyId, value], i) =>
      actions.setValue.mutate(
        { rowId: row.id, propertyId, value },
        i === entries.length - 1
          ? {
              onSuccess: () =>
                void qc.invalidateQueries({
                  queryKey: [...dbKeys.allRows(orgId, database.id), view.id],
                }),
            }
          : {},
      ),
    );
  };
  const onPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    row: PublicRow,
    span: Span,
  ) => {
    if (!editable || e.button !== 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const offset = e.clientX - box.left;
    const mode =
      offset < EDGE ? "start" : offset > box.width - EDGE ? "end" : "move";
    e.currentTarget.setPointerCapture(e.pointerId);
    moved.current = false;
    setDrag({ rowId: row.id, mode, x0: e.clientX, span, days: 0 });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const days = Math.round((e.clientX - drag.x0) / w.dayWidth);
    if (days !== drag.days) {
      moved.current = true;
      setDrag({ ...drag, days });
    }
  };
  const onPointerUp = (row: PublicRow) => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    if (d.days !== 0) write(row, dragged(d.span, d.mode, d.days));
    else if (!moved.current) onOpenRow?.(row.id);
  };
  const width = w.days * w.dayWidth;
  const noDateRows = noDate.data?.pages[0]?.rows ?? [];
  const title = (row: PublicRow) => (
    <span className={cn("truncate", !row.title && "text-faint")}>
      {row.icon ? `${row.icon} ` : ""}
      {row.title || "Untitled"}
    </span>
  );

  return (
    <div className="border-t border-border pt-2">
      <div className="mb-2 flex flex-wrap items-center gap-1">
        <button
          type="button"
          aria-label={showTable ? "Hide the table" : "Show the table"}
          aria-pressed={showTable}
          onClick={() => setShowTable((s) => !s)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground max-sm:hidden"
        >
          <PanelLeft className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Earlier"
          onClick={() => setAnchor((a) => shiftAnchor(zoom, a, -1))}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setAnchor(today)}
          className="h-7 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          Today
        </button>
        <button
          type="button"
          aria-label="Later"
          onClick={() => setAnchor((a) => shiftAnchor(zoom, a, 1))}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
        <div role="group" aria-label="Zoom" className="ml-auto flex gap-0.5">
          {(Object.keys(ZOOMS) as Zoom[]).map((z) => (
            <button
              key={z}
              type="button"
              aria-pressed={zoom === z}
              disabled={!editable}
              onClick={() => setZoom(z)}
              className={cn(
                "h-7 rounded-sm px-2 text-sm",
                zoom === z
                  ? "bg-selected text-foreground"
                  : "text-muted-foreground hover:bg-hover",
              )}
            >
              {ZOOMS[z].label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex rounded-sm border border-border">
        {showTable ? (
          <div className="w-[220px] shrink-0 border-r border-border max-sm:hidden">
            <div
              style={{ height: AXIS_HEIGHT }}
              className="border-b border-border px-2 text-xs leading-[30px] text-faint"
            >
              {start.name}
            </div>
            {rows.map((row) => (
              <div
                key={row.id}
                style={{ height: ROW_HEIGHT }}
                className="flex items-center border-b border-border px-2 text-sm"
              >
                {onOpenRow ? (
                  <button
                    type="button"
                    onClick={() => onOpenRow(row.id)}
                    className="min-w-0 truncate text-left"
                  >
                    {title(row)}
                  </button>
                ) : (
                  <Link
                    href={pagePath(slug, row.id)}
                    className="min-w-0 truncate"
                  >
                    {title(row)}
                  </Link>
                )}
              </div>
            ))}
          </div>
        ) : null}
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div
            style={{
              width,
              minHeight: AXIS_HEIGHT + Math.max(rows.length, 3) * ROW_HEIGHT,
            }}
            className="relative"
            onDragOver={(e) => editable && e.preventDefault()}
            onDrop={(e) => {
              const rowId = e.dataTransfer.getData("text/keeper-row");
              const row = noDateRows.find((r) => r.id === rowId);
              if (!row) return;
              const day = dayAt(
                w,
                e.clientX - e.currentTarget.getBoundingClientRect().left,
              );
              write(row, { start: day, end: day });
              void qc.invalidateQueries({
                queryKey: [
                  ...dbKeys.allRows(orgId, database.id),
                  view.id,
                  "no-date",
                ],
              });
            }}
          >
            <div
              style={{ height: AXIS_HEIGHT }}
              className="sticky top-0 border-b border-border"
            >
              {ticks(w, zoom).map((t) => (
                <span
                  key={t.day}
                  style={{ left: t.x }}
                  className="absolute top-0 h-full border-l border-border pl-1 text-xs leading-[30px] text-faint"
                >
                  {t.label}
                </span>
              ))}
            </div>
            {today >= w.start && today <= w.end ? (
              <div
                aria-hidden
                style={{ left: xOf(w, today) + w.dayWidth / 2 }}
                className="absolute bottom-0 top-0 w-px bg-primary"
              />
            ) : null}
            {rows.map((row, i) => {
              const base = spanOf(row, start.id, endId)!;
              const span =
                drag?.rowId === row.id
                  ? dragged(drag.span, drag.mode, drag.days)
                  : base;
              const box = barBox(w, span);
              return (
                <div
                  key={row.id}
                  style={{
                    top: AXIS_HEIGHT + i * ROW_HEIGHT,
                    height: ROW_HEIGHT,
                  }}
                  className="absolute left-0 right-0 border-b border-border"
                >
                  {box ? (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label={`${row.title || "Untitled"}: ${span.start} to ${span.end}`}
                      onPointerDown={(e) => onPointerDown(e, row, base)}
                      onPointerMove={onPointerMove}
                      onPointerUp={() => onPointerUp(row)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") onOpenRow?.(row.id);
                      }}
                      style={{
                        left: box.left,
                        width: Math.max(box.width - 2, 6),
                      }}
                      className={cn(
                        "absolute top-[5px] flex h-6 touch-none select-none items-center overflow-hidden rounded-[5px] bg-selected px-2 text-[13px] shadow-sm",
                        editable && "cursor-grab active:cursor-grabbing",
                        box.cutLeft && "rounded-l-none",
                        box.cutRight && "rounded-r-none",
                        drag?.rowId === row.id && "ring-1 ring-primary",
                      )}
                    >
                      {editable ? (
                        <span
                          aria-hidden
                          className="absolute bottom-0 left-0 top-0 w-2 cursor-ew-resize"
                        />
                      ) : null}
                      <span className="truncate">
                        {row.title || "Untitled"}
                      </span>
                      {editable ? (
                        <span
                          aria-hidden
                          className="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize"
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {noDateRows.length > 0 ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            No date · {noDate.data?.total ?? noDateRows.length}
          </summary>
          <ul className="mt-1 flex flex-wrap gap-1">
            {noDateRows.map((row) => (
              <li key={row.id}>
                <span
                  draggable={editable}
                  onDragStart={(e) =>
                    e.dataTransfer.setData("text/keeper-row", row.id)
                  }
                  className={cn(
                    "inline-flex h-7 max-w-[220px] items-center rounded-sm bg-hover px-2",
                    editable && "cursor-grab",
                  )}
                >
                  {title(row)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
