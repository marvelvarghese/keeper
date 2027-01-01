"use client";

// KD-7: the board. A column per option of the group property (a select or a
// status), in option order, with its count, then "No value". Dragging a card
// to another column changes its value; within a column it reorders the rows
// when the view has no sort. "New" at the foot of a column makes a row there.

import * as React from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import type { PublicDatabase, PublicRow, PublicView } from "@saas/contracts/databases";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { formatValue, hasOptions } from "@/lib/database-values";
import {
  NO_VALUE,
  boardColumns,
  cardProperties,
  columnValue,
  dropAnchor,
  groupProperty,
} from "@/lib/database-board";
import { OptionChip } from "./cells";
import type { useDatabaseActions } from "./use-database";
import { GithubChip } from "./github-chip";

/** A board reads every row (up to this many) so its columns and counts are whole. */
const BOARD_ROWS_MAX = 1000;

export interface BoardViewProps {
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

export function BoardView(props: BoardViewProps) {
  const { database, view, rows, editable, actions, hasMore, loadingMore, onLoadMore } = props;
  const group = groupProperty(database.properties, view);
  React.useEffect(() => {
    if (hasMore && !loadingMore && rows.length < BOARD_ROWS_MAX) onLoadMore();
  }, [hasMore, loadingMore, rows.length, onLoadMore]);

  const [drag, setDrag] = React.useState<{ rowId: string; from: string } | null>(null);
  const [over, setOver] = React.useState<{ column: string; index: number } | null>(null);

  if (!group) {
    return (
      <p className="border-t border-border py-6 text-sm text-faint">
        A board groups rows by a select or status property. Add one from a table view.
      </p>
    );
  }
  const columns = boardColumns(group, rows, view.config.hideEmptyGroups === true);
  const sorted = (view.config.sorts ?? []).length > 0;

  const drop = (columnId: string, index: number) => {
    if (!drag) return;
    const column = columns.find((c) => c.id === columnId);
    if (!column) return;
    if (drag.from !== columnId) {
      actions.setValue.mutate({ rowId: drag.rowId, propertyId: group.id, value: columnValue(columnId) });
    }
    if (!sorted) {
      const anchor = dropAnchor(column.rows, drag.rowId, index);
      if (anchor) actions.moveRow.mutate({ rowId: drag.rowId, anchor });
    }
    setDrag(null);
    setOver(null);
  };

  /** A column's cards other than the one dragged: the order a drop index counts in. */
  const rest = (list: PublicRow[]) => list.filter((r) => r.id !== drag?.rowId);

  /** The index a card dropped at this pointer lands at: before the first card whose middle is below it. */
  const indexAt = (list: HTMLElement, clientY: number) => {
    const cards = Array.from(list.querySelectorAll<HTMLElement>("[data-card]")).filter((el) => el.dataset.card !== drag?.rowId);
    const at = cards.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return clientY < r.top + r.height / 2;
    });
    return at < 0 ? cards.length : at;
  };

  return (
    <div className="db-board -mx-1 overflow-x-auto border-t border-border pb-2 pt-2">
      <div className="flex min-h-[200px] items-start gap-3 px-1">
        {columns.map((column) => (
          <section
            key={column.id}
            aria-label={column.option?.name ?? "No value"}
            className={cn(
              "flex w-64 shrink-0 flex-col rounded-md bg-hover/60 p-1.5",
              over?.column === column.id && "outline outline-2 outline-ring/30",
            )}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              const index = indexAt(e.currentTarget, e.clientY);
              if (over?.column !== column.id || over.index !== index) setOver({ column: column.id, index });
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              drop(column.id, indexAt(e.currentTarget, e.clientY));
            }}
          >
            <header className="db-column-head flex h-8 items-center gap-2 px-1 text-sm">
              {column.option ? <OptionChip option={column.option} /> : <span className="text-muted-foreground">No value</span>}
              <span className="text-xs text-faint">{column.rows.length}</span>
            </header>
            <ul className="flex flex-col gap-1.5">
              {column.rows.map((row) => (
                <React.Fragment key={row.id}>
                  {over?.column === column.id && rest(column.rows).indexOf(row) === over.index ? <DropLine /> : null}
                  <li
                    data-card={row.id}
                    draggable={editable}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", row.id);
                      setDrag({ rowId: row.id, from: column.id });
                    }}
                    onDragEnd={() => {
                      setDrag(null);
                      setOver(null);
                    }}
                    className={cn(drag?.rowId === row.id && "opacity-40")}
                  >
                    <Card row={row} {...props} groupId={group.id} />
                  </li>
                </React.Fragment>
              ))}
              {over?.column === column.id && over.index >= rest(column.rows).length ? <DropLine /> : null}
            </ul>
            {editable ? (
              <button
                type="button"
                onClick={() =>
                  actions.addRow.mutate(column.id === NO_VALUE ? {} : { values: { [group.id]: column.id } })
                }
                className="db-add mt-1 flex h-8 items-center gap-1.5 rounded-sm px-1.5 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
              >
                <Plus className="h-4 w-4" aria-hidden />
                New
              </button>
            ) : null}
          </section>
        ))}
      </div>
      {props.loading ? <p className="px-2 py-2 text-sm text-faint">Loading…</p> : null}
    </div>
  );
}

function DropLine() {
  return <li aria-hidden className="h-0.5 rounded-full bg-ring/60" />;
}

function Card({
  row,
  slug,
  database,
  view,
  people,
  groupId,
  onOpenRow,
}: BoardViewProps & { row: PublicRow; groupId: string }) {
  const shown = cardProperties(database.properties, view.config.visible, groupId, row);
  const body = (
    <>
      <span className={cn("block truncate font-medium", !row.title && "text-faint")}>
        {row.icon ? <span aria-hidden className="mr-1">{row.icon}</span> : null}
        {row.title || "Untitled"}
      </span>
      {shown.length > 0 ? <span className="db-card-values">{shown.map((p) => (
        <span key={p.id} data-tag={hasOptions(p.type) ? "" : undefined} className="mt-0.5 block truncate text-xs text-muted-foreground">
          {row.github?.[p.id] ? <GithubChip link={row.github[p.id]!} /> : formatValue(p, row.values[p.id], people)}
        </span>
      ))}</span> : null}
    </>
  );
  const className =
    "db-card block w-full rounded-md border border-border bg-background px-2.5 py-2 text-left text-sm shadow-[0_1px_0_rgba(28,27,46,0.04)] hover:bg-hover";
  if (onOpenRow) {
    return (
      <button type="button" className={className} onClick={() => onOpenRow(row.id)}>
        {body}
      </button>
    );
  }
  return (
    <Link href={pagePath(slug, row.id)} className={className} draggable={false}>
      {body}
    </Link>
  );
}
