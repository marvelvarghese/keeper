"use client";

// KD-8: the calendar. A month grid by the view's date property: a row sits
// on its start date and spans to its end date. Each month asks only for its
// own rows (a `within` filter). Drag a row to another day to move its date;
// New on a day makes a row on that date. Rows with no date are behind a
// "No date" count.

import * as React from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { PublicDatabase, PublicRow, PublicView } from "@saas/contracts/databases";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePhone } from "@/components/phone/use-phone";
import { PhoneMonth } from "./phone-month";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { isoDay } from "@/lib/database-values";
import {
  WEEKDAYS,
  dateProperty,
  gridRange,
  monthFilter,
  monthGrid,
  monthKey,
  monthTitle,
  movedDate,
  noDateFilter,
  parseDay,
  shiftMonth,
  weekSegments,
} from "@/lib/database-calendar";
import { useQueryClient } from "@tanstack/react-query";
import { dbKeys, useQueryRows, type useDatabaseActions } from "./use-database";

const LANES_SHOWN = 3;
const LANE_HEIGHT = 22;

export interface CalendarViewProps {
  orgId: string;
  slug: string;
  database: PublicDatabase;
  view: PublicView;
  editable: boolean;
  actions: ReturnType<typeof useDatabaseActions>;
  onOpenRow?: ((rowId: string) => void) | undefined;
}

export function CalendarView({ orgId, slug, database, view, editable, actions, onOpenRow }: CalendarViewProps) {
  const qc = useQueryClient();
  const today = isoDay(new Date());
  const [at, setAt] = React.useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const property = dateProperty(database.properties, view);
  const grid = React.useMemo(() => monthGrid(at.year, at.month), [at.year, at.month]);
  const range = gridRange(grid);
  const filterKey = JSON.stringify(view.config.filter ?? null);
  const month = useQueryRows(
    orgId,
    database.id,
    [view.id, "month", monthKey(at.year, at.month), property?.id ?? "", filterKey],
    property ? { filter: monthFilter(view, property.id, range), ...(view.config.sorts ? { sorts: view.config.sorts } : {}) } : {},
    property !== undefined,
  );
  const noDate = useQueryRows(
    orgId,
    database.id,
    [view.id, "no-date", property?.id ?? "", filterKey],
    property ? { filter: noDateFilter(view, property.id) } : {},
    property !== undefined,
  );
  const rows = React.useMemo(() => month.data?.pages.flatMap((p) => p.rows) ?? [], [month.data]);
  const weeks = React.useMemo(() => (property ? weekSegments(grid, rows, property.id) : []), [grid, rows, property]);
  const [drag, setDrag] = React.useState<string | null>(null);
  const [overDay, setOverDay] = React.useState<string | null>(null);
  const phone = usePhone();

  if (!property) {
    return <p className="border-t border-border py-6 text-sm text-faint">A calendar shows rows by a date property. Add one from a table view.</p>;
  }

  const noDateRows = noDate.data?.pages[0]?.rows ?? [];
  const moveTo = (rowId: string, day: string) => {
    const row = rows.find((r) => r.id === rowId) ?? noDateRows.find((r) => r.id === rowId);
    if (!row) return;
    const next = movedDate(row.values[property.id], day);
    if (JSON.stringify(next) === JSON.stringify(row.values[property.id])) return;
    // The row may change months or leave "No date": ask both again once it is saved.
    actions.setValue.mutate(
      { rowId, propertyId: property.id, value: next },
      { onSuccess: () => void qc.invalidateQueries({ queryKey: [...dbKeys.allRows(orgId, database.id), view.id] }) },
    );
  };
  const noDateCount = noDate.data?.total ?? noDateRows.length;
  const open = (row: PublicRow, className: string, children: React.ReactNode) =>
    onOpenRow ? (
      <button type="button" className={className} onClick={() => onOpenRow(row.id)}>
        {children}
      </button>
    ) : (
      <Link href={pagePath(slug, row.id)} className={className} draggable={false}>
        {children}
      </Link>
    );

  return (
    <div className="border-t border-border pt-2 max-md:border-0">
      <div className="db-month-head mb-2 flex items-center gap-1">
        <h3 className="mr-2 text-sm font-medium">{monthTitle(at.year, at.month)}</h3>
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => setAt((a) => shiftMonth(a.year, a.month, -1))}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => {
            const d = new Date();
            setAt({ year: d.getFullYear(), month: d.getMonth() });
          }}
          className="h-7 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          Today
        </button>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => setAt((a) => shiftMonth(a.year, a.month, 1))}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
        <span className="ml-auto text-xs text-faint">{property.name}</span>
        {noDateCount > 0 ? (
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="ml-2 h-7 rounded-sm px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground">
                No date · {noDateCount}
              </button>
            </PopoverTrigger>
            <PopoverContent sheet align="end" className="max-h-80 w-64 overflow-y-auto p-1">
              <ul>
                {noDateRows.map((row) => (
                  <li
                    key={row.id}
                    draggable={editable}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/plain", row.id);
                      setDrag(row.id);
                    }}
                  >
                    {open(
                      row,
                      "flex h-8 w-full items-center truncate rounded-sm px-2 text-left text-sm hover:bg-hover",
                      <span className={cn("truncate", !row.title && "text-faint")}>{row.title || "Untitled"}</span>,
                    )}
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {phone ? (
        <PhoneMonth
          weeks={grid}
          month={at.month}
          today={today}
          dayOf={(day) => ({ date: parseDay(day).getDate(), month: parseDay(day).getMonth() })}
          rowsOf={(day) => grid.flatMap((week, w) => (week.includes(day) ? (weeks[w] ?? []).filter((s) => week.indexOf(day) >= s.col && week.indexOf(day) < s.col + s.span).map((s) => s.row) : []))}
          drawRow={open}
        />
      ) : (
      <div className="overflow-x-auto">
        <div className="min-w-[560px]">
          <div className="grid grid-cols-7 text-xs text-faint">
            {WEEKDAYS.map((d) => (
              <div key={d} className="px-1.5 pb-1">
                {d}
              </div>
            ))}
          </div>
          <div className="border-l border-t border-border">
            {grid.map((week, w) => {
              const segments = weeks[w] ?? [];
              const hiddenByDay = week.map((_, c) => segments.filter((s) => s.lane >= LANES_SHOWN && c >= s.col && c < s.col + s.span).length);
              return (
                <div key={week[0]} className="relative grid grid-cols-7" style={{ minHeight: 28 + LANES_SHOWN * LANE_HEIGHT + 22 }}>
                  {week.map((day, c) => {
                    const inMonth = parseDay(day).getMonth() === at.month;
                    return (
                      <div
                        key={day}
                        className={cn(
                          "group/day relative border-b border-r border-border px-1.5 pt-1",
                          !inMonth && "bg-hover/50",
                          overDay === day && "bg-selected",
                        )}
                        onDragOver={(e) => {
                          if (!drag) return;
                          e.preventDefault();
                          if (overDay !== day) setOverDay(day);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (drag) moveTo(drag, day);
                          setDrag(null);
                          setOverDay(null);
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className={cn(
                              "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs",
                              inMonth ? "text-muted-foreground" : "text-faint",
                              day === today && "bg-foreground text-background",
                            )}
                          >
                            {parseDay(day).getDate()}
                          </span>
                          {editable ? (
                            <button
                              type="button"
                              aria-label={`New on ${day}`}
                              onClick={() => actions.addRow.mutate({ values: { [property.id]: { start: day } } })}
                              className="hidden h-5 w-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground group-hover/day:inline-flex [@media(pointer:coarse)]:inline-flex"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden />
                            </button>
                          ) : null}
                        </div>
                        {hiddenByDay[c]! > 0 ? (
                          <span className="absolute bottom-1 left-1.5 text-[11px] text-faint">+{hiddenByDay[c]} more</span>
                        ) : null}
                      </div>
                    );
                  })}
                  {segments
                    .filter((s) => s.lane < LANES_SHOWN)
                    .map((s) => (
                      <div
                        key={`${s.row.id}-${w}`}
                        draggable={editable}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", s.row.id);
                          setDrag(s.row.id);
                        }}
                        onDragEnd={() => {
                          setDrag(null);
                          setOverDay(null);
                        }}
                        className={cn("absolute px-0.5", drag === s.row.id && "opacity-40")}
                        style={{
                          top: 26 + s.lane * LANE_HEIGHT,
                          left: `calc(${(s.col / 7) * 100}% + 1px)`,
                          width: `calc(${(s.span / 7) * 100}% - 2px)`,
                          height: LANE_HEIGHT - 2,
                        }}
                      >
                        {open(
                          s.row,
                          cn(
                            "flex h-full w-full items-center truncate border border-border bg-background px-1.5 text-left text-xs hover:bg-hover",
                            s.continuesLeft ? "rounded-l-none border-l-0" : "rounded-l-[4px]",
                            s.continuesRight ? "rounded-r-none border-r-0" : "rounded-r-[4px]",
                          ),
                          <span className={cn("truncate", !s.row.title && "text-faint")}>{s.row.title || "Untitled"}</span>,
                        )}
                      </div>
                    ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      )}
      {month.isLoading ? <p className="py-2 text-sm text-faint">Loading…</p> : null}
    </div>
  );
}
