"use client";

// KD-7: the list. One line per row: icon, title, and its visible properties
// right-aligned in faint text. Rows mount only while in view, like the table.

import * as React from "react";
import Link from "next/link";
import { FileText, Plus } from "lucide-react";
import type { PublicDatabase, PublicRow, PublicView } from "@saas/contracts/databases";
import { usePhone } from "@/components/phone/use-phone";
import { LineWords } from "@/components/phone/page-line";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { ROW_HEIGHT, formatValue, nearEnd, visibleProperties, visibleRange } from "@/lib/database-values";
import { OptionChip } from "./cells";
import type { useDatabaseActions } from "./use-database";

/** A row of a phone's list: a title and a line under it. */
const PHONE_ROW = 62;

export interface ListViewProps {
  slug: string;
  database: PublicDatabase;
  view: PublicView;
  rows: PublicRow[];
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  editable: boolean;
  people: ReadonlyMap<string, string>;
  actions: ReturnType<typeof useDatabaseActions>;
  onOpenRow?: ((rowId: string) => void) | undefined;
}

export function ListView({
  slug,
  database,
  view,
  rows,
  loading,
  hasMore,
  loadingMore,
  onLoadMore,
  editable,
  people,
  actions,
  onOpenRow,
}: ListViewProps) {
  const columns = visibleProperties(database.properties, view.config.visible);
  // KZ-21: a phone has rows of two lines.
  const phone = usePhone();
  const tall = phone ? PHONE_ROW : ROW_HEIGHT;
  const scroller = React.useRef<HTMLDivElement>(null);
  const [range, setRange] = React.useState({ start: 0, end: 40 });
  const measure = React.useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const next = visibleRange(el.scrollTop, el.clientHeight, rows.length, tall);
    setRange((r) => (r.start === next.start && r.end === next.end ? r : next));
  }, [rows.length, tall]);
  React.useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  React.useEffect(() => {
    if (hasMore && !loadingMore && nearEnd(range.end, rows.length)) onLoadMore();
  }, [range.end, rows.length, hasMore, loadingMore, onLoadMore]);

  const line = phone ? "line-in" : "flex h-full w-full min-w-0 items-center gap-2 px-2 text-left text-sm hover:bg-hover";
  return (
    <div className="border-t border-border max-md:border-0">
      <div ref={scroller} onScroll={measure} className="max-h-[calc(100dvh-220px)] min-h-[100px] overflow-y-auto">
        <ul style={{ height: rows.length * tall, position: "relative" }}>
          {rows.slice(range.start, range.end).map((row, i) => {
            const index = range.start + i;
            const words = columns.map((p) => ({ p, text: formatValue(p, row.values[p.id], people) })).filter((v) => v.text);
            const status = words.find((v) => v.p.type === "status");
            const option = status?.p.config.options?.find((o) => o.id === row.values[status.p.id]);
            const body = phone ? (
              <>
                <LineWords title={row.title || "Untitled"} faint={!row.title} sub={words.filter((v) => v !== status).map((v) => v.text).join(", ") || null} />
                {option ? <OptionChip option={option} /> : null}
              </>
            ) : (
              <>
                {row.icon ? <span aria-hidden>{row.icon}</span> : <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                <span className={cn("min-w-0 flex-1 truncate", !row.title && "text-faint")}>{row.title || "Untitled"}</span>
                <span className="flex min-w-0 shrink items-center gap-3 overflow-hidden text-xs text-faint">
                  {columns.map((p) => {
                    const text = formatValue(p, row.values[p.id], people);
                    return text ? (
                      <span key={p.id} className="max-w-[160px] truncate max-sm:hidden">
                        {text}
                      </span>
                    ) : null;
                  })}
                </span>
              </>
            );
            return (
              <li
                key={row.id}
                className="absolute left-0 right-0 border-b border-border"
                style={{ top: index * tall, height: tall }}
              >
                {onOpenRow ? (
                  <button type="button" className={line} onClick={() => onOpenRow(row.id)}>
                    {body}
                  </button>
                ) : (
                  <Link href={pagePath(slug, row.id)} className={line}>
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
        {loading ? <p className="px-2 py-2 text-sm text-faint">Loading…</p> : null}
        {!loading && rows.length === 0 ? <p className="px-2 py-2 text-sm text-faint">No rows</p> : null}
      </div>
      {editable ? (
        <button
          type="button"
          onClick={() => actions.addRow.mutate({})}
          className="db-add flex h-[33px] w-full items-center gap-1.5 border-t border-border px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Plus className="h-4 w-4" aria-hidden />
          New
        </button>
      ) : null}
    </div>
  );
}
