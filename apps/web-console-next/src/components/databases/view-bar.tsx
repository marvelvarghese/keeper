"use client";

// KD-6: the view bar. A tab per view (its menu renames, moves and deletes
// it), a + for a new view, and on the right Filter, Sort, Properties and New.
// A filter or sort that is on shows as a pill under the bar; a pill opens
// its editor. Every change saves the view for everyone.

import { defaultForm } from "@/lib/database-forms";
import * as React from "react";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Eye,
  EyeOff,
  Filter,
  Pencil,
  Plus,
  SlidersHorizontal,
  Columns3,
  Calendar,
  LayoutList,
  LayoutGrid,
  GanttChart,
  BarChart3,
  ClipboardList,
  Rows3,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import {
  STATUS_GROUPS,
  type PropertyFilterCondition,
  type PropertyFilterGroup,
  type PublicDatabase,
  type PublicView,
  type ViewConfig,
  type ViewSort,
  type ViewType,
} from "@saas/contracts/databases";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import {
  MAX_SORTS,
  VIEW_TYPE_LABELS,
  addSort,
  canDeleteView,
  defaultCondition,
  describeCondition,
  describeGroup,
  describeSort,
  fieldById,
  fieldsOf,
  freshViewName,
  fromFilter,
  isComplete,
  moveItem,
  operatorsFor,
  sortableFields,
  toFilter,
  toggleVisible,
  visibleIds,
  withOperator,
  type FilterModel,
} from "@/lib/database-filters";
import { viewPositionAt } from "@/lib/view-position";
import { groupProperty, groupableProperties } from "@/lib/database-board";
import { dateProperty } from "@/lib/database-calendar";
import { TYPE_ICONS } from "./table-view";
import type { useDatabaseActions } from "./use-database";

/** The view types the + offers. */
export const OFFERED_VIEW_TYPES: ViewType[] = ["table", "board", "list", "calendar", "timeline", "gallery", "chart", "form"];

export interface ViewBarProps {
  database: PublicDatabase;
  view: PublicView;
  onSelect: (viewId: string) => void;
  editable: boolean;
  total: number | undefined;
  people: ReadonlyMap<string, string>;
  members: ReadonlyArray<{ id: string; name: string }>;
  actions: ReturnType<typeof useDatabaseActions>;
  offeredTypes?: ViewType[];
}

export const VIEW_ICONS: Record<ViewType, typeof Table2> = {
  table: Table2,
  board: Columns3,
  list: LayoutList,
  calendar: Calendar,
  timeline: GanttChart,
  gallery: LayoutGrid,
  chart: BarChart3,
  form: ClipboardList,
};

const iconButton =
  "inline-flex h-7 items-center gap-1 rounded-sm px-1.5 text-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover";

export function ViewBar(props: ViewBarProps) {
  const { database, view, editable, actions } = props;
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [sortOpen, setSortOpen] = React.useState(false);
  const save = (config: ViewConfig) => actions.updateView.mutate({ viewId: view.id, config: { ...view.config, ...config } });
  const model = fromFilter(view.config.filter);
  const sorts = view.config.sorts ?? [];
  const filterCount = model.items.length;

  return (
    <div className="mb-1">
      <div className="flex items-center gap-1">
        <div role="tablist" aria-label="Views" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {database.views.map((v, i) => (
            <ViewTab key={v.id} index={i} v={v} active={v.id === view.id} {...props} />
          ))}
          {editable ? <AddView {...props} /> : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {props.total !== undefined ? <span className="mr-1 text-xs text-faint max-sm:hidden">{props.total}</span> : null}
          {view.type === "board" ? <GroupMenu {...props} onSave={(config) => save(config)} /> : null}
          {view.type === "calendar" ? <DateMenu {...props} onSave={(config) => save(config)} /> : null}
          {view.type === "timeline" ? <TimelineMenu {...props} onSave={(config) => save(config)} /> : null}
          {view.type === "gallery" ? <GalleryMenu {...props} onSave={(config) => save(config)} /> : null}
          {view.type === "chart" ? <ChartMenu {...props} onSave={(config) => save(config)} /> : null}
          <Popover open={filterOpen} onOpenChange={setFilterOpen}>
            <Tooltip label="Filter">
              <PopoverTrigger asChild>
                <button type="button" aria-label="Filter" className={cn(iconButton, filterCount > 0 && "text-foreground")}>
                  <Filter className="h-4 w-4" aria-hidden />
                </button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" className="w-[min(560px,calc(100vw-16px))] p-2">
              <FilterBuilder {...props} model={model} onSave={(filter) => save({ filter: filter as PropertyFilterGroup })} />
            </PopoverContent>
          </Popover>
          <Popover open={sortOpen} onOpenChange={setSortOpen}>
            <Tooltip label="Sort">
              <PopoverTrigger asChild>
                <button type="button" aria-label="Sort" className={cn(iconButton, sorts.length > 0 && "text-foreground")}>
                  <ArrowDownUp className="h-4 w-4" aria-hidden />
                </button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" className="w-[min(380px,calc(100vw-16px))] p-2">
              <SortEditor {...props} sorts={sorts} onSave={(next) => save({ sorts: next })} />
            </PopoverContent>
          </Popover>
          <Popover>
            <Tooltip label="Properties">
              <PopoverTrigger asChild>
                <button type="button" aria-label="Properties" className={iconButton}>
                  <SlidersHorizontal className="h-4 w-4" aria-hidden />
                </button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" className="w-64 p-1">
              <PropertiesEditor {...props} onSave={(visible) => save({ visible })} />
            </PopoverContent>
          </Popover>
          {editable ? (
            <button
              type="button"
              onClick={() => actions.addRow.mutate({})}
              className="ml-1 inline-flex h-7 items-center rounded-sm bg-primary px-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              New
            </button>
          ) : null}
        </div>
      </div>
      {filterCount > 0 || sorts.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {sorts.map((s) => (
            <Pill key={`sort-${s.property}`} icon={s.direction === "asc" ? ArrowUp : ArrowDown} onClick={() => setSortOpen(true)}>
              {describeSort(database.properties, s)}
            </Pill>
          ))}
          {model.items.map((item, i) => (
            <Pill key={`filter-${i}`} icon={Filter} onClick={() => setFilterOpen(true)}>
              {"property" in item
                ? describeCondition(database.properties, item as PropertyFilterCondition, props.people)
                : describeGroup(item as PropertyFilterGroup)}
            </Pill>
          ))}
          {filterCount > 1 ? <span className="text-xs text-faint">{model.mode === "or" ? "any" : "all"}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function GroupMenu({ database, view, editable, onSave }: ViewBarProps & { onSave: (config: ViewConfig) => void }) {
  const groupable = groupableProperties(database.properties);
  const current = groupProperty(database.properties, view);
  return (
    <DropdownMenu>
      <Tooltip label="Group">
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Group" disabled={!editable} className={iconButton}>
            <Rows3 className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        {groupable.length === 0 ? <p className="px-2 py-1.5 text-sm text-faint">No select or status property</p> : null}
        {groupable.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onSave({ groupBy: p.id })}>
            <span className={cn("w-4", p.id !== current?.id && "invisible")} aria-hidden>
              ✓
            </span>
            {p.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onSave({ hideEmptyGroups: !view.config.hideEmptyGroups })}>
          <span className={cn("w-4", !view.config.hideEmptyGroups && "invisible")} aria-hidden>
            ✓
          </span>
          Hide empty groups
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DateMenu({ database, view, editable, onSave }: ViewBarProps & { onSave: (config: ViewConfig) => void }) {
  const dates = database.properties.filter((p) => p.type === "date");
  const current = dateProperty(database.properties, view);
  return (
    <DropdownMenu>
      <Tooltip label="Show by">
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Show by date property" disabled={!editable} className={iconButton}>
            <Calendar className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        {dates.length === 0 ? <p className="px-2 py-1.5 text-sm text-faint">No date property</p> : null}
        {dates.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onSave({ dateProperty: p.id })}>
            <span className={cn("w-4", p.id !== current?.id && "invisible")} aria-hidden>
              ✓
            </span>
            {p.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** KA-5: the timeline's start and end properties. */
function TimelineMenu({ database, view, editable, onSave }: ViewBarProps & { onSave: (config: ViewConfig) => void }) {
  const dates = database.properties.filter((p) => p.type === "date");
  const start = dates.find((p) => p.id === view.config.startPropertyId) ?? dates[0];
  const end = view.config.endPropertyId ?? null;
  return (
    <DropdownMenu>
      <Tooltip label="Show by">
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Timeline dates" disabled={!editable} className={iconButton}>
            <Calendar className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        {dates.length === 0 ? <p className="px-2 py-1.5 text-sm text-faint">No date property</p> : null}
        <DropdownMenuLabel className="text-xs font-normal text-faint">Starts</DropdownMenuLabel>
        {dates.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onSave({ startPropertyId: p.id })}>
            <span className={cn("w-4", p.id !== start?.id && "invisible")} aria-hidden>
              ✓
            </span>
            {p.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuLabel className="text-xs font-normal text-faint">Ends</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onSave({ endPropertyId: null })}>
          <span className={cn("w-4", end !== null && "invisible")} aria-hidden>
            ✓
          </span>
          Its own end date
        </DropdownMenuItem>
        {dates
          .filter((p) => p.id !== start?.id)
          .map((p) => (
            <DropdownMenuItem key={p.id} onSelect={() => onSave({ endPropertyId: p.id })}>
              <span className={cn("w-4", p.id !== end && "invisible")} aria-hidden>
                ✓
              </span>
              {p.name}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** KA-5: the gallery's card: its preview, size and image fit. */
function GalleryMenu({ view, editable, onSave }: ViewBarProps & { onSave: (config: ViewConfig) => void }) {
  const preview = view.config.cardPreview ?? "cover";
  const size = view.config.cardSize ?? "medium";
  const tick = (on: boolean) => (
    <span className={cn("w-4", !on && "invisible")} aria-hidden>
      ✓
    </span>
  );
  return (
    <DropdownMenu>
      <Tooltip label="Cards">
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Card settings" disabled={!editable} className={iconButton}>
            <LayoutGrid className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-faint">Preview</DropdownMenuLabel>
        {(
          [
            ["cover", "Page cover"],
            ["content", "Page content"],
            ["none", "None"],
          ] as const
        ).map(([v, label]) => (
          <DropdownMenuItem key={v} onSelect={() => onSave({ cardPreview: v })}>
            {tick(preview === v)}
            {label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuLabel className="text-xs font-normal text-faint">Size</DropdownMenuLabel>
        {(
          [
            ["small", "Small"],
            ["medium", "Medium"],
            ["large", "Large"],
          ] as const
        ).map(([v, label]) => (
          <DropdownMenuItem key={v} onSelect={() => onSave({ cardSize: v })}>
            {tick(size === v)}
            {label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => onSave({ fitImage: !(view.config.fitImage === true) })}>
          {tick(view.config.fitImage === true)}
          Fit image
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** KA-6: a chart's type, group, value and order, in one popover. */
function ChartMenu({ database, view, editable, onSave }: ViewBarProps & { onSave: (config: ViewConfig) => void }) {
  const type = view.config.chartType ?? "bar";
  const agg = view.config.aggregate ?? { fn: "count" as const };
  const numbers = database.properties.filter((p) => p.type === "number" || ((p.type === "rollup" || p.type === "formula") && p.config.resultType === "number" && !p.config.volatile));
  const groupable = database.properties.filter((p) => !(p.type === "formula" && p.config.volatile) && p.type !== "files");
  const sel = "h-8 w-full rounded-sm bg-hover px-1.5 text-sm outline-none";
  const value = agg.fn === "count" ? "count" : `${agg.fn}:${agg.propertyId ?? ""}`;
  return (
    <Popover>
      <Tooltip label="Chart">
        <PopoverTrigger asChild>
          <button type="button" aria-label="Chart settings" disabled={!editable} className={iconButton}>
            <BarChart3 className="h-4 w-4" aria-hidden />
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="grid w-64 gap-2 p-3">
        <label className="grid gap-1 text-xs text-faint">
          Type
          <select value={type} onChange={(e) => onSave({ chartType: e.target.value as "bar" })} className={sel}>
            <option value="bar">Bar</option>
            <option value="line">Line</option>
            <option value="donut">Donut</option>
            <option value="number">Number</option>
          </select>
        </label>
        {type !== "number" ? (
          <label className="grid gap-1 text-xs text-faint">
            Group by
            <select value={view.config.groupByPropertyId ?? ""} onChange={(e) => onSave({ groupByPropertyId: e.target.value || null })} className={sel}>
              <option value="">Default</option>
              <option value="created_time">Created time</option>
              <option value="created_by">Created by</option>
              {groupable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="grid gap-1 text-xs text-faint">
          Value
          <select
            value={value}
            onChange={(e) => {
              const [fn, propertyId] = e.target.value.split(":");
              onSave({ aggregate: fn === "count" ? { fn: "count" } : { fn: fn as "sum", propertyId: propertyId ?? null } });
            }}
            className={sel}
          >
            <option value="count">Count</option>
            {numbers.flatMap((p) =>
              (["sum", "average", "min", "max"] as const).map((fn) => (
                <option key={`${fn}:${p.id}`} value={`${fn}:${p.id}`}>
                  {`${fn[0]!.toUpperCase()}${fn.slice(1)} of ${p.name}`}
                </option>
              )),
            )}
          </select>
        </label>
        {type === "bar" || type === "donut" ? (
          <label className="grid gap-1 text-xs text-faint">
            Sort
            <select value={view.config.sortGroups ?? "value"} onChange={(e) => onSave({ sortGroups: e.target.value as "value" })} className={sel}>
              <option value="value">By value</option>
              <option value="label">By name</option>
            </select>
          </label>
        ) : null}
        {type === "bar" ? (
          <label className="flex items-center justify-between text-sm">
            Horizontal
            <input type="checkbox" checked={view.config.orientation === "horizontal"} onChange={(e) => onSave({ orientation: e.target.checked ? "horizontal" : "vertical" })} />
          </label>
        ) : null}
        <label className="grid gap-1 text-xs text-faint">
          Dates by
          <select value={view.config.dateUnit ?? "month"} onChange={(e) => onSave({ dateUnit: e.target.value as "month" })} className={sel}>
            <option value="day">Day</option>
            <option value="week">Week</option>
            <option value="month">Month</option>
            <option value="year">Year</option>
          </select>
        </label>
      </PopoverContent>
    </Popover>
  );
}

function Pill({ children, icon: Icon, onClick }: { children: React.ReactNode; icon: typeof Filter; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-6 max-w-[260px] items-center gap-1 rounded-full border border-border px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{children}</span>
    </button>
  );
}

function ViewTab({ v, index, active, database, onSelect, editable, actions }: ViewBarProps & { v: PublicView; index: number; active: boolean }) {
  const [renaming, setRenaming] = React.useState(false);
  const [name, setName] = React.useState(v.name);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const views = database.views;
  const move = (to: number) => {
    const position = viewPositionAt(views, index, to);
    if (position) actions.updateView.mutate({ viewId: v.id, position });
  };
  if (renaming) {
    return (
      <input
        autoFocus
        aria-label="View name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => {
          setRenaming(false);
          const next = name.trim();
          if (next && next !== v.name) actions.updateView.mutate({ viewId: v.id, name: next });
          else setName(v.name);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            setName(v.name);
            setRenaming(false);
          }
        }}
        className="h-7 w-32 rounded-sm bg-hover px-2 text-sm outline-none"
      />
    );
  }
  const tab = (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={() => onSelect(v.id)}
      className={cn(
        "flex h-8 shrink-0 items-center gap-1.5 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover",
        active && "font-medium text-foreground",
      )}
    >
      {React.createElement(VIEW_ICONS[v.type], { className: "h-3.5 w-3.5", "aria-hidden": true })}
      {v.name}
    </button>
  );
  if (!active || !editable) return tab;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{tab}</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          <DropdownMenuItem
            onSelect={() => {
              setName(v.name);
              setRenaming(true);
            }}
          >
            <Pencil aria-hidden />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index === 0} onSelect={() => move(index - 1)}>
            <ArrowLeft aria-hidden />
            Move left
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index === views.length - 1} onSelect={() => move(index + 1)}>
            <ArrowRight aria-hidden />
            Move right
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive disabled={!canDeleteView(views)} onSelect={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden />
            Delete view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete the view ${v.name}?`}
        description="The rows stay; only this way of showing them goes."
        confirmLabel="Delete"
        onConfirm={async () => {
          const other = views.find((x) => x.id !== v.id);
          await actions.deleteView.mutateAsync(v.id);
          if (other) onSelect(other.id);
        }}
      />
    </>
  );
}

function AddView({ database, onSelect, actions, offeredTypes = OFFERED_VIEW_TYPES }: ViewBarProps) {
  const add = async (type: ViewType) => {
    const group = type === "board" ? groupProperty(database.properties, { config: {} } as PublicView) : undefined;
    const date = type === "calendar" ? dateProperty(database.properties, { config: {} } as PublicView) : undefined;
    const config: ViewConfig = {
      ...(group ? { groupBy: group.id } : {}),
      ...(date ? { dateProperty: date.id } : {}),
      // KA-7: a form starts asking the name and the first properties.
      ...(type === "form" ? { form: defaultForm(database) } : {}),
    };
    const made = await actions
      .addView.mutateAsync({ name: freshViewName(database.views, type), type, config })
      .catch(() => null);
    if (made) onSelect(made.id);
  };
  return (
    <DropdownMenu>
      <Tooltip label="Add a view">
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Add a view" className={iconButton}>
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-44">
        {offeredTypes.map((type) => (
          <DropdownMenuItem key={type} onSelect={() => void add(type)}>
            {React.createElement(VIEW_ICONS[type], { "aria-hidden": true })}
            {VIEW_TYPE_LABELS[type]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const selectClass = "h-8 min-w-0 rounded-sm bg-hover px-1.5 text-sm outline-none";

function FilterBuilder({
  database,
  editable,
  model,
  members,
  onSave,
}: ViewBarProps & { model: FilterModel; onSave: (filter: PropertyFilterGroup | undefined) => void }) {
  const properties = database.properties;
  const fields = fieldsOf(properties);
  // Edits are kept here while incomplete and saved once they can run.
  const [draft, setDraft] = React.useState<FilterModel>(model);
  const saved = React.useRef(JSON.stringify(toFilter(properties, model) ?? null));
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const update = (next: FilterModel, wait = 0) => {
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const filter = toFilter(properties, next);
      const key = JSON.stringify(filter ?? null);
      if (key === saved.current) return;
      saved.current = key;
      onSave(filter);
    }, wait);
  };
  React.useEffect(() => () => clearTimeout(timer.current), []);

  const setItem = (i: number, cond: PropertyFilterCondition, wait = 0) =>
    update({ ...draft, items: draft.items.map((x, j) => (j === i ? cond : x)) }, wait);

  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {draft.items.length === 0 ? <p className="px-1 py-1 text-faint">No filters</p> : null}
      {draft.items.map((item, i) => {
        if (!("property" in item)) {
          return (
            <div key={i} className="flex items-center justify-between gap-2 px-1">
              <span className="text-muted-foreground">{describeGroup(item as PropertyFilterGroup)}</span>
              {editable ? <RemoveButton onClick={() => update({ ...draft, items: draft.items.filter((_, j) => j !== i) })} /> : null}
            </div>
          );
        }
        const cond = item as PropertyFilterCondition;
        const field = fieldById(properties, cond.property);
        if (!field) return null;
        const ops = operatorsFor(field.type, field.id);
        const operator = ops.find((o) => o.op === cond.op) ?? ops[0]!;
        return (
          <div key={i} className="flex flex-wrap items-center gap-1">
            <span className="w-12 shrink-0 px-1 text-xs text-faint">
              {i === 0 ? "Where" : i === 1 && editable ? (
                <select
                  aria-label="Join conditions with"
                  value={draft.mode}
                  onChange={(e) => update({ ...draft, mode: e.target.value as "and" | "or" })}
                  className="bg-transparent text-xs outline-none"
                >
                  <option value="and">and</option>
                  <option value="or">or</option>
                </select>
              ) : (
                draft.mode
              )}
            </span>
            <select
              aria-label="Property"
              disabled={!editable}
              value={field.id}
              onChange={(e) => {
                const f = fieldById(properties, e.target.value);
                if (f) setItem(i, defaultCondition(f));
              }}
              className={cn(selectClass, "w-32")}
            >
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Condition"
              disabled={!editable}
              value={operator.op}
              onChange={(e) => setItem(i, withOperator(field, cond, e.target.value))}
              className={cn(selectClass, "w-32")}
            >
              {ops.map((o) => (
                <option key={o.op} value={o.op}>
                  {o.label}
                </option>
              ))}
            </select>
            <ValueInput
              kind={operator.value}
              cond={cond}
              field={field}
              members={members}
              disabled={!editable}
              onChange={(value, wait) => setItem(i, { ...cond, value }, wait)}
            />
            {!isComplete(properties, cond) ? <span className="text-xs text-faint">needs a value</span> : null}
            {editable ? (
              <RemoveButton onClick={() => update({ ...draft, items: draft.items.filter((_, j) => j !== i) })} className="ml-auto" />
            ) : null}
          </div>
        );
      })}
      {editable ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-sm px-1 text-muted-foreground hover:bg-hover hover:text-foreground">
              <Plus className="h-4 w-4" aria-hidden />
              Add a filter
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 w-52 overflow-y-auto">
            {fields.map((f) => {
              const Icon = TYPE_ICONS[f.type];
              return (
                <DropdownMenuItem key={f.id} onSelect={() => update({ ...draft, items: [...draft.items, defaultCondition(f)] })}>
                  <Icon aria-hidden />
                  {f.name}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function RemoveButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label="Remove"
      onClick={onClick}
      className={cn("inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground", className)}
    >
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

function ValueInput({
  kind,
  cond,
  field,
  members,
  disabled,
  onChange,
}: {
  kind: ReturnType<typeof operatorsFor>[number]["value"];
  cond: PropertyFilterCondition;
  field: NonNullable<ReturnType<typeof fieldById>>;
  members: ReadonlyArray<{ id: string; name: string }>;
  disabled: boolean;
  onChange: (value: unknown, wait?: number) => void;
}) {
  const v = cond.value;
  const options = field.property?.config.options ?? [];
  switch (kind) {
    case "none":
      return null;
    case "text":
      return (
        <input
          aria-label="Value"
          disabled={disabled}
          defaultValue={typeof v === "string" ? v : ""}
          onChange={(e) => onChange(e.target.value, 400)}
          className={cn(selectClass, "w-36")}
        />
      );
    case "number":
      return (
        <input
          aria-label="Value"
          type="number"
          disabled={disabled}
          defaultValue={typeof v === "number" ? String(v) : ""}
          onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value), 400)}
          className={cn(selectClass, "w-28")}
        />
      );
    case "boolean":
      return (
        <select aria-label="Value" disabled={disabled} value={v === false ? "false" : "true"} onChange={(e) => onChange(e.target.value === "true")} className={selectClass}>
          <option value="true">checked</option>
          <option value="false">unchecked</option>
        </select>
      );
    case "date":
      return (
        <input
          aria-label="Value"
          type="date"
          disabled={disabled}
          value={typeof v === "string" ? v.slice(0, 10) : ""}
          onChange={(e) => onChange(e.target.value || undefined)}
          className={selectClass}
        />
      );
    case "group":
      return (
        <select aria-label="Value" disabled={disabled} value={typeof v === "string" ? v : ""} onChange={(e) => onChange(e.target.value || undefined)} className={selectClass}>
          <option value="">Choose…</option>
          {STATUS_GROUPS.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      );
    case "option":
      return (
        <select aria-label="Value" disabled={disabled} value={typeof v === "string" ? v : ""} onChange={(e) => onChange(e.target.value || undefined)} className={cn(selectClass, "w-36")}>
          <option value="">Choose…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
    case "person":
      return (
        <select aria-label="Value" disabled={disabled} value={typeof v === "string" ? v : ""} onChange={(e) => onChange(e.target.value || undefined)} className={cn(selectClass, "w-36")}>
          <option value="">Choose…</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      );
    case "options": {
      const ids = Array.isArray(v) ? (v as string[]) : [];
      return (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={disabled} className={cn(selectClass, "w-36 truncate text-left")}>
              {ids.length ? options.filter((o) => ids.includes(o.id)).map((o) => o.name).join(", ") : "Choose…"}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-64 w-48 overflow-y-auto">
            {options.map((o) => (
              <DropdownMenuItem
                key={o.id}
                onSelect={(e) => {
                  e.preventDefault();
                  const next = ids.includes(o.id) ? ids.filter((x) => x !== o.id) : [...ids, o.id];
                  onChange(next.length ? next : undefined);
                }}
              >
                <span className={cn("w-4", !ids.includes(o.id) && "invisible")} aria-hidden>
                  ✓
                </span>
                {o.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      );
    }
  }
}

function SortEditor({ database, editable, sorts, onSave }: ViewBarProps & { sorts: ViewSort[]; onSave: (sorts: ViewSort[]) => void }) {
  const properties = database.properties;
  const choices = sortableFields(properties, sorts);
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {sorts.length === 0 ? <p className="px-1 py-1 text-faint">No sorts</p> : null}
      {sorts.map((s, i) => (
        <div key={s.property} className="flex items-center gap-1">
          <span className="min-w-0 flex-1 truncate px-1">{fieldById(properties, s.property)?.name ?? "A removed property"}</span>
          <select
            aria-label="Direction"
            disabled={!editable}
            value={s.direction}
            onChange={(e) => onSave(sorts.map((x, j) => (j === i ? { ...x, direction: e.target.value as "asc" | "desc" } : x)))}
            className={selectClass}
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          {editable ? (
            <>
              <button
                type="button"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => onSave(moveItem(sorts, i, i - 1))}
                className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover disabled:opacity-40"
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden />
              </button>
              <RemoveButton onClick={() => onSave(sorts.filter((_, j) => j !== i))} />
            </>
          ) : null}
        </div>
      ))}
      {editable && sorts.length < MAX_SORTS && choices.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-sm px-1 text-muted-foreground hover:bg-hover hover:text-foreground">
              <Plus className="h-4 w-4" aria-hidden />
              Add a sort
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 w-52 overflow-y-auto">
            {choices.map((f) => {
              const Icon = TYPE_ICONS[f.type];
              return (
                <DropdownMenuItem key={f.id} onSelect={() => onSave(addSort(sorts, f.id))}>
                  <Icon aria-hidden />
                  {f.name}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function PropertiesEditor({ database, view, editable, onSave }: ViewBarProps & { onSave: (visible: string[]) => void }) {
  const properties = database.properties;
  const ids = visibleIds(properties, view.config.visible);
  const shown = ids.slice(1).map((id) => properties.find((p) => p.id === id)!);
  const hidden = properties.filter((p) => !ids.includes(p.id));
  const row = "flex h-8 items-center gap-2 rounded-sm px-2 text-sm hover:bg-hover";
  return (
    <div className="max-h-80 overflow-y-auto">
      <p className="px-2 py-1 text-xs text-faint">Shown</p>
      {shown.map((p, i) => {
        const Icon = TYPE_ICONS[p.type];
        return (
          <div key={p.id} className={row}>
            <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            {editable ? (
              <>
                <button
                  type="button"
                  aria-label={`Move ${p.name} up`}
                  disabled={i === 0}
                  onClick={() => onSave(["title", ...moveItem(ids.slice(1), i, i - 1)])}
                  className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                >
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={`Hide ${p.name}`}
                  onClick={() => onSave(toggleVisible(properties, view.config.visible, p.id))}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden />
                </button>
              </>
            ) : null}
          </div>
        );
      })}
      {hidden.length ? <p className="px-2 py-1 text-xs text-faint">Hidden</p> : null}
      {hidden.map((p) => {
        const Icon = TYPE_ICONS[p.type];
        return (
          <div key={p.id} className={cn(row, "text-muted-foreground")}>
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            {editable ? (
              <button
                type="button"
                aria-label={`Show ${p.name}`}
                onClick={() => onSave(toggleVisible(properties, view.config.visible, p.id))}
                className="hover:text-foreground"
              >
                <EyeOff className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
