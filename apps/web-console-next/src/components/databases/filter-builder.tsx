"use client";

// KD-6: a filter's conditions, a row each: property, operator, value. The
// view bar saves a view's filter with it, and an automation (KU-5) its "If".

import * as React from "react";
import { Plus, X } from "lucide-react";
import { STATUS_GROUPS, type PropertyFilterCondition, type PropertyFilterGroup, type PublicDatabase } from "@saas/contracts/databases";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { defaultCondition, describeGroup, fieldById, fieldsOf, isComplete, operatorsFor, toFilter, withOperator, type FilterModel } from "@/lib/database-filters";
import { TYPE_ICONS } from "./table-view";

export const selectClass = "h-8 min-w-0 rounded-sm bg-hover px-1.5 text-sm outline-none";

export interface FilterBuilderProps {
  database: PublicDatabase;
  editable: boolean;
  members: ReadonlyArray<{ id: string; name: string }>;
  model: FilterModel;
  onSave: (filter: PropertyFilterGroup | undefined) => void;
  /** KU-5: tells of every edit at once, incomplete ones too, instead of saving finished ones after a pause. */
  onDraft?: (model: FilterModel) => void;
}

export function FilterBuilder({
  database,
  editable,
  model,
  members,
  onSave,
  onDraft,
}: FilterBuilderProps) {
  const properties = database.properties;
  const fields = fieldsOf(properties);
  // Edits are kept here while incomplete and saved once they can run.
  const [draft, setDraft] = React.useState<FilterModel>(model);
  const saved = React.useRef(JSON.stringify(toFilter(properties, model) ?? null));
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const update = (next: FilterModel, wait = 0) => {
    setDraft(next);
    if (onDraft) return onDraft(next);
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
      {draft.items.length === 0 ? <p className="px-1 py-1 text-faint">{onDraft ? "For every row" : "No filters"}</p> : null}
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
        // Shown so it can be removed: a filter naming it is refused.
        if (!field) {
          return (
            <div key={i} className="flex items-center justify-between gap-2 px-1">
              <span className="text-muted-foreground">A deleted property</span>
              {editable ? <RemoveButton onClick={() => update({ ...draft, items: draft.items.filter((_, j) => j !== i) })} /> : null}
            </div>
          );
        }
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
              {onDraft ? "Add a condition" : "Add a filter"}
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

export function RemoveButton({ onClick, className }: { onClick: () => void; className?: string }) {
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
