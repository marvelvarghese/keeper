"use client";

// KA-4: relation, rollup and formula cells. A relation shows its linked rows
// as quiet chips (three, then "+N", and "N without access" in faint text)
// and edits in a picker over the related database. A rollup or formula is
// read-only text in its result's format, faint while it waits to be
// recomputed, with a small warning when it is empty because of an error. A
// formula that uses now() is evaluated here, never stored.

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, Check, Plus } from "lucide-react";
import type {
  PublicDatabase,
  PublicProperty,
  PublicRow,
  RelatedRow,
} from "@saas/contracts/databases";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/cn";
import {
  ERROR_TEXT,
  formatComputed,
  previewFormula,
  relationChips,
} from "@/lib/database-computed";
import { useDatabase, type useDatabaseActions } from "./use-database";

/** What the cells of a database view share: the titles of linked rows, and the rows by id. */
export interface DatabaseCellContext {
  database: PublicDatabase | null;
  related: ReadonlyMap<string, RelatedRow>;
  rows: ReadonlyMap<string, PublicRow>;
  actions: ReturnType<typeof useDatabaseActions> | null;
  people: ReadonlyMap<string, string>;
}

export const CellContext = React.createContext<DatabaseCellContext>({
  database: null,
  related: new Map(),
  rows: new Map(),
  actions: null,
  people: new Map(),
});

const cellBox =
  "flex h-[33px] w-full min-w-0 items-center px-2 text-left text-sm";

function Chip({ row }: { row: RelatedRow }) {
  return (
    <span className="inline-flex max-w-[160px] shrink-0 items-center gap-1 rounded-[4px] bg-selected px-1.5 py-px text-[13px] leading-5">
      {row.icon ? (
        <span aria-hidden>{row.icon}</span>
      ) : (
        <ArrowUpRight className="h-3 w-3 shrink-0 text-faint" aria-hidden />
      )}
      <span className="truncate">{row.title || "Untitled"}</span>
    </span>
  );
}

export function RelationCell({
  property,
  rowId,
  orgId,
  editable,
  row,
}: {
  property: PublicProperty;
  rowId: string;
  orgId: string;
  editable: boolean;
  row?: PublicRow | undefined;
}) {
  const ctx = React.useContext(CellContext);
  const theRow = row ?? ctx.rows.get(rowId);
  const chips = relationChips(theRow, property.id, ctx.related);
  const [open, setOpen] = React.useState(false);
  const shown = (
    <>
      {chips.shown.map((c) => (
        <Chip key={c.id} row={c} />
      ))}
      {chips.more > 0 ? (
        <span className="shrink-0 text-xs text-faint">+{chips.more}</span>
      ) : null}
      {chips.hidden > 0 ? (
        <span className="shrink-0 truncate text-xs text-faint">
          {chips.hidden} without access
        </span>
      ) : null}
    </>
  );
  if (!editable)
    return <div className={cn(cellBox, "gap-1 overflow-hidden")}>{shown}</div>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <button
          type="button"
          aria-label={`${property.name}: ${chips.shown.map((c) => c.title).join(", ") || "empty"}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className={cn(
            cellBox,
            "gap-1 overflow-hidden hover:bg-hover",
            open && "bg-hover",
          )}
        >
          {shown}
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        style={{ width: 300 }}
        className="p-1"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {open ? (
          <RelationPicker
            hiddenLinks={chips.hidden}
            property={property}
            rowId={rowId}
            orgId={orgId}
            linked={(theRow?.values[property.id] as string[] | undefined) ?? []}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Search the related database; click a row to link or unlink it; or make a new one there. */
function RelationPicker({
  hiddenLinks,
  property,
  rowId,
  orgId,
  linked,
}: {
  hiddenLinks: number;
  property: PublicProperty;
  rowId: string;
  orgId: string;
  linked: readonly string[];
}) {
  const { client } = useSession();
  const ctx = React.useContext(CellContext);
  const target = property.config.targetDatabaseId ?? "";
  const targetDb = useDatabase(orgId, target);
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const q = query.trim();
  const results = useQuery({
    queryKey: ["databases", orgId, target, "picker", q],
    enabled: target !== "",
    staleTime: 5_000,
    queryFn: () =>
      client.databases.query(orgId, target, {
        ...(q
          ? {
              filter: {
                and: [{ property: "title", op: "contains", value: q }],
              },
            }
          : { sorts: [{ property: "last_edited_time", direction: "desc" }] }),
        limit: 20,
      }),
  });
  const toggle = (id: string) => {
    const on = linked.includes(id);
    if (!on && property.config.limit === "one" && linked.length > 0) {
      ctx.actions?.changeLinks.mutate({
        rowId,
        propertyId: property.id,
        add: [id],
        remove: [...linked],
      });
    } else {
      ctx.actions?.changeLinks.mutate({
        rowId,
        propertyId: property.id,
        ...(on ? { remove: [id] } : { add: [id] }),
      });
    }
  };
  // KA-4 review: a relation to one page already linked to a page the caller cannot read
  // cannot be changed by them (the link they cannot see stays); say so instead of failing.
  const blocked = property.config.limit === "one" && hiddenLinks > 0;
  const create = async () => {
    setBusy(true);
    try {
      const made = await client.databases.createRow(orgId, target, {
        title: q,
      });
      // A relation to one page replaces its link; else the new page joins the others.
      ctx.actions?.changeLinks.mutate({
        rowId,
        propertyId: property.id,
        add: [made.page.id],
        ...(property.config.limit === "one" ? { remove: [...linked] } : {}),
      });
      setQuery("");
    } finally {
      setBusy(false);
    }
  };
  if (blocked) {
    return <p className="px-2 py-1.5 text-sm text-faint">Linked to a page you cannot open. Ask someone who can to change it.</p>;
  }
  return (
    <div>
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search for a page"
        aria-label="Search for a page"
        className="mb-1 h-8 w-full rounded-sm bg-hover px-2 text-sm outline-none placeholder:text-faint"
      />
      <ul
        role="listbox"
        aria-multiselectable={property.config.limit !== "one"}
        className="max-h-64 overflow-y-auto"
      >
        {(results.data?.rows ?? []).map((r) => (
          <li key={r.id} role="option" aria-selected={linked.includes(r.id)}>
            <button
              type="button"
              onClick={() => toggle(r.id)}
              className="flex h-8 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover"
            >
              <span className="truncate">
                {r.icon ? `${r.icon} ` : ""}
                {r.title || "Untitled"}
              </span>
              {linked.includes(r.id) ? (
                <Check
                  className="h-4 w-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              ) : null}
            </button>
          </li>
        ))}
        {results.data && results.data.rows.length === 0 ? (
          <li className="px-2 py-1.5 text-sm text-faint">No pages</li>
        ) : null}
      </ul>
      <button
        type="button"
        disabled={busy}
        onClick={() => void create()}
        className="mt-1 flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        <Plus className="h-4 w-4" aria-hidden />
        <span className="truncate">
          New page in {targetDb.data?.title || "the database"}
          {q ? `: ${q}` : ""}
        </span>
      </button>
    </div>
  );
}

export function ComputedCell({
  property,
  rowId,
  row,
}: {
  property: PublicProperty;
  rowId: string;
  row?: PublicRow | undefined;
}) {
  const ctx = React.useContext(CellContext);
  const theRow = row ?? ctx.rows.get(rowId);
  const volatile =
    property.type === "formula" && property.config.volatile === true;
  // A formula that uses now() is evaluated here, for display only.
  const live = React.useMemo(() => {
    if (!volatile || !theRow || !ctx.database) return null;
    return previewFormula(property.config.source ?? "", ctx.database, theRow, {
      excluding: property.id,
      people: ctx.people,
    });
  }, [volatile, theRow, ctx.database, ctx.people, property]);
  const text = live
    ? live.text
    : formatComputed(property, theRow?.values[property.id]);
  const error = live
    ? live.error?.message
    : theRow?.errors?.[property.id]
      ? (ERROR_TEXT[theRow.errors[property.id]!] ?? theRow.errors[property.id])
      : undefined;
  const stale = theRow?.stale?.includes(property.id) ?? false;
  return (
    <div
      className={cn(cellBox, "gap-1", stale && "text-faint")}
      title={stale ? "Updating…" : undefined}
    >
      <span
        className={cn(
          "truncate",
          property.config.resultType === "number" && "ml-auto tabular-nums",
        )}
      >
        {text}
      </span>
      {error ? (
        <span title={error} aria-label={error} className="shrink-0 text-faint">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
        </span>
      ) : null}
    </div>
  );
}
