"use client";

// KD-5: the table view. A header of property names with type glyphs and a
// column menu, rows of 33px that mount only while in view, the next 100 rows
// asked for near the end, and "New" at the foot.

import * as React from "react";
import Link from "next/link";
import {
  AtSign,
  Calendar,
  CheckSquare,
  CircleDot,
  Clock,
  EyeOff,
  FileText,
  Hash,
  Link2,
  Loader,
  Maximize2,
  Paperclip,
  ArrowUpRight,
  Sigma,
  SquareFunction,
  Pencil,
  Phone,
  Plus,
  Tags,
  Trash2,
  Type,
  User,
  UserCircle,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  UNIT_MAX,
  CONFIGURED_PROPERTY_TYPES,
  PROPERTY_TYPES,
  type PropertyType,
  type PropertyValue,
  type PublicDatabase,
  type PublicProperty,
  type PublicRow,
  type PublicView,
  type SelectOption,
} from "@saas/contracts/databases";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { usePhone } from "@/components/phone/use-phone";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import {
  currencyChoices,
  currencyOf,
  freshPropertyName,
  hasOptions,
  nearEnd,
  PROPERTY_TYPE_LABELS,
  ROW_HEIGHT,
  visibleProperties,
  visibleRange,
} from "@/lib/database-values";
import { Cell, OptionChip } from "./cells";
import { PropertyDialog, type ConfiguredType } from "./property-dialogs";
import type { useDatabaseActions } from "./use-database";

export const TYPE_ICONS: Record<PropertyType, LucideIcon> = {
  text: Type,
  number: Hash,
  select: CircleDot,
  multi_select: Tags,
  status: Loader,
  date: Calendar,
  person: User,
  checkbox: CheckSquare,
  url: Link2,
  email: AtSign,
  phone: Phone,
  files: Paperclip,
  created_time: Clock,
  created_by: UserCircle,
  last_edited_time: Clock,
  relation: ArrowUpRight,
  rollup: Sigma,
  formula: SquareFunction,
};

const TITLE_WIDTH = 280;
const COLUMN_WIDTH = 180;
/** A finger's height for a row (KZ-21). */
const PHONE_ROW = 56;

export interface TableViewProps {
  orgId: string;
  slug: string;
  database: PublicDatabase;
  view: PublicView;
  rows: PublicRow[];
  total: number | undefined;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  editable: boolean;
  people: ReadonlyMap<string, string>;
  members: ReadonlyArray<{ id: string; name: string }>;
  actions: ReturnType<typeof useDatabaseActions>;
  onOpenRow?: ((rowId: string) => void) | undefined;
}

export function TableView(props: TableViewProps) {
  const { database, view, rows, editable, actions, hasMore, loadingMore, onLoadMore } = props;
  const columns = visibleProperties(database.properties, view.config.visible);
  const widths = view.config.widths ?? {};
  const width = (p: PublicProperty) => widths[p.id] ?? COLUMN_WIDTH;
  const totalWidth = TITLE_WIDTH + columns.reduce((sum, p) => sum + width(p), 0) + (editable ? 44 : 0);

  const tall = usePhone() ? PHONE_ROW : ROW_HEIGHT;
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

  const shown = rows.slice(range.start, range.end);

  return (
    <div className="db-table -mx-1 border-t border-border text-sm">
      <div
        ref={scroller}
        onScroll={measure}
        className="max-h-[calc(100dvh-220px)] min-h-[140px] overflow-auto"
        role="grid"
        aria-rowcount={(props.total ?? rows.length) + 1}
        aria-colcount={columns.length + 1}
      >
        <div style={{ width: totalWidth, minWidth: "100%" }}>
          <div role="row" className="sticky top-0 z-10 flex h-[33px] border-b border-border bg-background text-muted-foreground">
            <HeaderCell width={TITLE_WIDTH} icon={FileText} name="Name" />
            {columns.map((p) => (
              <ColumnHeader key={p.id} property={p} width={width(p)} {...props} />
            ))}
            {editable ? <AddProperty {...props} /> : null}
          </div>
          <div style={{ height: rows.length * tall, position: "relative" }}>
            {shown.map((row, i) => (
              <RowLine
                key={row.id}
                index={range.start + i}
                tall={tall}
                row={row}
                columns={columns}
                width={width}
                {...props}
              />
            ))}
          </div>
          {props.loading ? <p className="px-2 py-2 text-faint">Loading…</p> : null}
          {!props.loading && rows.length === 0 ? <p className="px-2 py-2 text-faint">No rows</p> : null}
        </div>
      </div>
      {editable ? (
        <button
          type="button"
          onClick={() => actions.addRow.mutate({})}
          disabled={actions.addRow.isPending}
          className="db-add flex h-[33px] w-full items-center gap-1.5 border-t border-border px-2 text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Plus className="h-4 w-4" aria-hidden />
          New
        </button>
      ) : null}
    </div>
  );
}

function HeaderCell({ width, icon: Icon, name }: { width: number; icon: LucideIcon; name: string }) {
  return (
    <div role="columnheader" style={{ width }} className="flex shrink-0 items-center gap-1.5 border-r border-border px-2">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate">{name}</span>
    </div>
  );
}

function RowLine({
  index,
  tall,
  row,
  columns,
  width,
  orgId,
  slug,
  editable,
  people,
  members,
  actions,
  database,
  onOpenRow,
}: TableViewProps & {
  index: number;
  tall: number;
  row: PublicRow;
  columns: PublicProperty[];
  width: (p: PublicProperty) => number;
}) {
  const onCreateOption = (property: PublicProperty) => async (draft: Omit<SelectOption, "id">) => {
    const before = new Set((property.config.options ?? []).map((o) => o.id));
    const options = [...(property.config.options ?? []), draft as SelectOption];
    const res = await actions.updateProperty.mutateAsync({ propertyId: property.id, config: { ...property.config, options } }).catch(() => null);
    return res?.property.config.options?.find((o) => !before.has(o.id)) ?? null;
  };
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      className="group/row absolute left-0 right-0 flex border-b border-border hover:bg-hover/60"
      style={{ top: index * tall, height: tall }}
    >
      <div role="gridcell" style={{ width: TITLE_WIDTH }} className="relative flex shrink-0 items-center border-r border-border">
        <TitleCell row={row} editable={editable} onRename={(title) => actions.setTitle.mutate({ rowId: row.id, title })} />
        {onOpenRow ? (
          <button
            type="button"
            onClick={() => onOpenRow(row.id)}
            aria-label={`Open ${row.title || "Untitled"}`}
            className="absolute right-1 hidden h-6 items-center gap-1 rounded-sm border border-border bg-background px-1.5 text-xs text-muted-foreground hover:text-foreground group-hover/row:flex [@media(pointer:coarse)]:flex"
          >
            <Maximize2 className="h-3 w-3" aria-hidden />
            Open
          </button>
        ) : (
          <Link
            href={pagePath(slug, row.id)}
            aria-label={`Open ${row.title || "Untitled"}`}
            className="absolute right-1 hidden h-6 items-center gap-1 rounded-sm border border-border bg-background px-1.5 text-xs text-muted-foreground hover:text-foreground group-hover/row:flex [@media(pointer:coarse)]:flex"
          >
            <Maximize2 className="h-3 w-3" aria-hidden />
            Open
          </Link>
        )}
      </div>
      {columns.map((p) => (
        <div key={p.id} role="gridcell" style={{ width: width(p) }} className="flex shrink-0 items-center border-r border-border">
          <Cell
            property={p}
            value={row.values[p.id]}
            github={row.github?.[p.id]}
            rowId={row.id}
            orgId={orgId}
            editable={editable}
            people={people}
            members={members}
            onChange={(value: PropertyValue) => actions.setValue.mutate({ rowId: row.id, propertyId: p.id, value })}
            onCreateOption={onCreateOption(database.properties.find((x) => x.id === p.id) ?? p)}
          />
        </div>
      ))}
    </div>
  );
}

function TitleCell({ row, editable, onRename }: { row: PublicRow; editable: boolean; onRename: (title: string) => void }) {
  const [editing, setEditing] = React.useState(false);
  const [text, setText] = React.useState(row.title);
  if (editing) {
    return (
      <input
        autoFocus
        aria-label="Name"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (text.trim() !== row.title) onRename(text.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            setText(row.title);
            setEditing(false);
          }
        }}
        className="h-full w-full bg-background px-2 font-medium outline outline-2 outline-ring/40"
      />
    );
  }
  return (
    <button
      type="button"
      disabled={!editable}
      onClick={() => {
        setText(row.title);
        setEditing(true);
      }}
      className="flex h-full w-full min-w-0 items-center gap-1.5 px-2 text-left font-medium disabled:cursor-default"
    >
      {row.icon ? <span aria-hidden>{row.icon}</span> : null}
      <span className={cn("truncate", !row.title && "text-faint")}>{row.title || "Untitled"}</span>
    </button>
  );
}

function ColumnHeader({ property, width, editable, view, actions, database, orgId }: TableViewProps & { property: PublicProperty; width: number }) {
  const Icon = TYPE_ICONS[property.type];
  const [editingConfig, setEditingConfig] = React.useState(false);
  const [renaming, setRenaming] = React.useState(false);
  const [name, setName] = React.useState(property.name);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  if (!editable) return <HeaderCell width={width} icon={Icon} name={property.name} />;
  if (renaming) {
    return (
      <div role="columnheader" style={{ width }} className="flex shrink-0 items-center border-r border-border px-1">
        <input
          autoFocus
          aria-label="Property name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            setRenaming(false);
            const next = name.trim();
            if (next && next !== property.name) actions.updateProperty.mutate({ propertyId: property.id, name: next });
            else setName(property.name);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              setName(property.name);
              setRenaming(false);
            }
          }}
          className="h-7 w-full rounded-sm bg-hover px-1.5 text-foreground outline-none"
        />
      </div>
    );
  }
  const hide = () => {
    const visible = (view.config.visible ?? ["title", ...database.properties.map((p) => p.id)]).filter((id) => id !== property.id);
    actions.updateView.mutate({ viewId: view.id, config: { ...view.config, visible } });
  };
  return (
    <div role="columnheader" style={{ width }} className="flex shrink-0 border-r border-border">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-full w-full min-w-0 items-center gap-1.5 px-2 text-left hover:bg-hover">
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="truncate">{property.name}</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel className="text-xs font-normal text-faint">{PROPERTY_TYPE_LABELS[property.type]}</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() => {
              setName(property.name);
              setRenaming(true);
            }}
          >
            <Pencil aria-hidden />
            Rename
          </DropdownMenuItem>
          {hasOptions(property.type) ? <OptionsEditor property={property} actions={actions} /> : null}
          {property.type === "rollup" || property.type === "formula" ? (
            <DropdownMenuItem onSelect={() => setEditingConfig(true)}>
              <Pencil aria-hidden />
              {property.type === "formula" ? "Edit formula" : "Edit rollup"}
            </DropdownMenuItem>
          ) : null}
          {property.type === "number" ? (
            <FormatItems
              label="Number format"
              current={property.config.numberFormat ?? "number"}
              choices={[
                ["number", "Number"],
                ["percent", "Percent"],
                ["currency", "Currency"],
              ]}
              onPick={(numberFormat) =>
                actions.updateProperty.mutate({
                  propertyId: property.id,
                  config: {
                    ...property.config,
                    numberFormat: numberFormat as "number",
                    ...(numberFormat === "currency" && !property.config.currency && property.config.numberFormat !== "currency" ? { currency: currencyOf(navigator.language) } : {}),
                  },
                })
              }
            />
          ) : null}
          {property.type === "number" && property.config.numberFormat === "currency" ? (
            <FormatItems
              label="Currency"
              current={property.config.currency ?? "USD"}
              choices={currencyChoices(property.config.currency)}
              onPick={(currency) => actions.updateProperty.mutate({ propertyId: property.id, config: { ...property.config, currency } })}
            />
          ) : null}
          {property.type === "number" && (property.config.numberFormat ?? "number") === "number" ? <UnitField property={property} actions={actions} /> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={hide}>
            <EyeOff aria-hidden />
            Hide in view
          </DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden />
            Delete property
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PropertyDialog
        orgId={orgId}
        database={database}
        view={view}
        actions={actions}
        type={editingConfig && (property.type === "rollup" || property.type === "formula") ? property.type : null}
        editing={property}
        onClose={() => setEditingConfig(false)}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${property.name}?`}
        description="Its value in every row is deleted too."
        confirmLabel="Delete"
        onConfirm={async () => {
          await actions.deleteProperty.mutateAsync(property.id);
        }}
      />
    </div>
  );
}

function FormatItems({
  label,
  current,
  choices,
  onPick,
}: {
  label: string;
  current: string;
  choices: Array<[string, string]>;
  onPick: (value: string) => void;
}) {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs font-normal text-faint">{label}</DropdownMenuLabel>
      {choices.map(([value, text]) => (
        <DropdownMenuItem key={value} onSelect={() => onPick(value)}>
          <span className={cn("w-4", value !== current && "invisible")} aria-hidden>
            ✓
          </span>
          {text}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** KQ-1: what a plain number counts, shown after it: "km", "min". Kept on Enter or when left. */
function UnitField({ property, actions }: { property: PublicProperty; actions: TableViewProps["actions"] }) {
  const [unit, setUnit] = React.useState(property.config.unit ?? "");
  const save = () => {
    const next = unit.trim();
    if (next !== (property.config.unit ?? "")) actions.updateProperty.mutate({ propertyId: property.id, config: { ...property.config, unit: next } });
  };
  return (
    <div className="px-1" onKeyDown={(e) => e.stopPropagation()}>
      <input
        value={unit}
        maxLength={UNIT_MAX}
        onChange={(e) => setUnit(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        placeholder="Unit, such as km"
        aria-label="Unit"
        className="my-1 h-8 w-full rounded-sm bg-hover px-2 text-sm outline-none placeholder:text-faint"
      />
    </div>
  );
}

/** The property's options, each renamed in place or removed; new ones come from a cell's "Create". */
function OptionsEditor({ property, actions }: { property: PublicProperty; actions: TableViewProps["actions"] }) {
  const options = property.config.options ?? [];
  const save = (next: SelectOption[]) =>
    actions.updateProperty.mutate({ propertyId: property.id, config: { ...property.config, options: next } });
  const [adding, setAdding] = React.useState("");
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs font-normal text-faint">Options</DropdownMenuLabel>
      <div className="max-h-56 overflow-y-auto px-1" onKeyDown={(e) => e.stopPropagation()}>
        {options.map((o) => (
          <div key={o.id} className="flex h-8 items-center justify-between gap-1 rounded-sm px-1 hover:bg-hover">
            <OptionChip option={o} />
            {property.type === "status" ? <span className="ml-auto text-xs text-faint">{o.group}</span> : null}
            <button
              type="button"
              aria-label={`Remove ${o.name}`}
              onClick={() => save(options.filter((x) => x.id !== o.id))}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        ))}
        <input
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const name = adding.trim();
            if (!name || options.some((o) => o.name.toLowerCase() === name.toLowerCase())) return;
            save([...options, { name, color: "default", ...(property.type === "status" ? { group: "To-do" } : {}) } as SelectOption]);
            setAdding("");
          }}
          placeholder="Add an option"
          aria-label="Add an option"
          className="my-1 h-8 w-full rounded-sm bg-hover px-2 text-sm outline-none placeholder:text-faint"
        />
      </div>
    </>
  );
}

function AddProperty({ database, view, actions, orgId }: TableViewProps) {
  // KA-4: a relation, rollup or formula opens its dialog first.
  const [dialog, setDialog] = React.useState<ConfiguredType | null>(null);
  const add = (type: PropertyType) =>
    CONFIGURED_PROPERTY_TYPES.has(type)
      ? setDialog(type as ConfiguredType)
      : actions.addProperty.mutate({
      name: freshPropertyName(type, database.properties.map((p) => p.name)),
      type,
      viewId: view.id,
      visible: view.config.visible,
    });
  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Add a property"
          className="flex w-11 shrink-0 items-center justify-center hover:bg-hover hover:text-foreground"
        >
          <Plus className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[60vh] w-56 overflow-y-auto">
        <DropdownMenuLabel className="text-xs font-normal text-faint">Type</DropdownMenuLabel>
        {PROPERTY_TYPES.map((type) => {
          const Icon = TYPE_ICONS[type];
          return (
            <DropdownMenuItem key={type} onSelect={() => add(type)}>
              <Icon aria-hidden />
              {PROPERTY_TYPE_LABELS[type]}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
    <PropertyDialog orgId={orgId} database={database} view={view} actions={actions} type={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

