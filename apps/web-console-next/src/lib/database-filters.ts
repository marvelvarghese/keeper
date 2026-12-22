// KD-6: building a view's filter and sorts. Plain functions, no React: the
// filter builder, the pills and the sort menu all go through these, and the
// DOM-less jest suite tests them.
//
// The builder edits one group of conditions joined by "and" or "or". A saved
// filter nested deeper (written by an agent, say) keeps its inner groups as
// they are and shows them as one pill each.

import {
  STATUS_GROUPS,
  type PropertyFilterCondition,
  type PropertyFilterGroup,
  type PropertyType,
  type PublicProperty,
  type PublicView,
  type ViewSort,
  type ViewType,
} from "@saas/contracts/databases";
import { formatDate } from "./database-values";

/** What a condition's value is, so the builder knows which input to show. */
export type ValueKind = "none" | "text" | "number" | "boolean" | "date" | "option" | "options" | "group" | "person";

export interface Operator {
  op: string;
  label: string;
  value: ValueKind;
}

const EMPTY: Operator[] = [
  { op: "is_empty", label: "is empty", value: "none" },
  { op: "is_not_empty", label: "is not empty", value: "none" },
];

const TEXT: Operator[] = [
  { op: "contains", label: "contains", value: "text" },
  { op: "does_not_contain", label: "does not contain", value: "text" },
  { op: "equals", label: "is", value: "text" },
  { op: "starts_with", label: "starts with", value: "text" },
  ...EMPTY,
];

const DATE: Operator[] = [
  { op: "on", label: "is", value: "date" },
  { op: "before", label: "is before", value: "date" },
  { op: "after", label: "is after", value: "date" },
];

/** The row's own fields, which are not properties but filter like them. */
export const ROW_FIELDS = {
  title: { name: "Name", type: "text" as const },
  created_time: { name: "Created time", type: "created_time" as const },
  last_edited_time: { name: "Last edited time", type: "last_edited_time" as const },
  created_by: { name: "Created by", type: "created_by" as const },
};
export type RowField = keyof typeof ROW_FIELDS;

/** The operators the query accepts for a property type (apps/pages-worker/src/databases/query.ts). */
export function operatorsFor(type: PropertyType, field?: string): Operator[] {
  if (field === "title") return TEXT;
  if (field === "created_by") {
    return [
      { op: "is", label: "is", value: "person" },
      { op: "is_not", label: "is not", value: "person" },
    ];
  }
  if (field === "created_time" || field === "last_edited_time") return DATE;
  switch (type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return TEXT;
    case "number":
      return [
        { op: "=", label: "=", value: "number" },
        { op: "!=", label: "≠", value: "number" },
        { op: ">", label: ">", value: "number" },
        { op: "<", label: "<", value: "number" },
        { op: ">=", label: "≥", value: "number" },
        { op: "<=", label: "≤", value: "number" },
        ...EMPTY,
      ];
    case "checkbox":
      return [{ op: "is", label: "is", value: "boolean" }];
    case "select":
      return [
        { op: "is", label: "is", value: "option" },
        { op: "is_not", label: "is not", value: "option" },
        { op: "is_any_of", label: "is any of", value: "options" },
        ...EMPTY,
      ];
    case "status":
      return [
        { op: "is", label: "is", value: "option" },
        { op: "is_not", label: "is not", value: "option" },
        { op: "is_any_of", label: "is any of", value: "options" },
        { op: "group_is", label: "is in group", value: "group" },
        ...EMPTY,
      ];
    case "multi_select":
      return [
        { op: "contains", label: "contains", value: "option" },
        { op: "contains_any", label: "contains any of", value: "options" },
        ...EMPTY,
      ];
    case "person":
      return [
        { op: "contains", label: "is", value: "person" },
        ...EMPTY,
      ];
    case "files":
      return EMPTY;
    case "date":
      return [...DATE, ...EMPTY];
    case "created_time":
    case "last_edited_time":
      return DATE;
    case "created_by":
      return [
        { op: "is", label: "is", value: "person" },
        { op: "is_not", label: "is not", value: "person" },
      ];
    // KA: the relation picker and computed filters come with KA-4.
    case "relation":
    case "rollup":
    case "formula":
      return EMPTY;
  }
}

/** A filterable field: a property, or one of the row's own fields. */
export interface Field {
  id: string;
  name: string;
  type: PropertyType;
  property?: PublicProperty;
}

/** The fields a filter or sort can name: the title first, then the properties. */
export function fieldsOf(properties: readonly PublicProperty[]): Field[] {
  return [
    { id: "title", name: ROW_FIELDS.title.name, type: "text" },
    ...properties.map((p) => ({ id: p.id, name: p.name, type: p.type, property: p })),
  ];
}

export function fieldById(properties: readonly PublicProperty[], id: string): Field | undefined {
  if (id in ROW_FIELDS) {
    const f = ROW_FIELDS[id as RowField];
    return { id, name: f.name, type: f.type };
  }
  const p = properties.find((x) => x.id === id);
  return p ? { id: p.id, name: p.name, type: p.type, property: p } : undefined;
}

function operatorOf(field: Field, op: string): Operator | undefined {
  return operatorsFor(field.type, field.id).find((o) => o.op === op);
}

/** A new condition on a field: its first operator, no value yet (true for a checkbox). */
export function defaultCondition(field: Field): PropertyFilterCondition {
  const first = operatorsFor(field.type, field.id)[0]!;
  const cond: PropertyFilterCondition = { property: field.id, op: first.op };
  if (first.value === "boolean") cond.value = true;
  return cond;
}

/** A condition with its operator changed, keeping a value that still fits. */
export function withOperator(field: Field, cond: PropertyFilterCondition, op: string): PropertyFilterCondition {
  const before = operatorOf(field, cond.op);
  const after = operatorOf(field, op);
  const next: PropertyFilterCondition = { property: cond.property, op };
  if (after && before && after.value === before.value && cond.value !== undefined) next.value = cond.value;
  else if (after?.value === "boolean") next.value = true;
  else if (after?.value === "options" && before?.value === "option" && typeof cond.value === "string") next.value = [cond.value];
  return next;
}

/** True when the condition can be sent: its operator needs no value, or has one. */
export function isComplete(properties: readonly PublicProperty[], cond: PropertyFilterCondition): boolean {
  const field = fieldById(properties, cond.property);
  if (!field) return false;
  const operator = operatorOf(field, cond.op);
  if (!operator) return false;
  const v = cond.value;
  switch (operator.value) {
    case "none":
      return true;
    case "text":
      return typeof v === "string" && v.length > 0;
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "date":
      return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v);
    case "option":
    case "person":
      return typeof v === "string" && v.length > 0;
    case "group":
      return STATUS_GROUPS.includes(v as never);
    case "options":
      return Array.isArray(v) && v.length > 0;
  }
}

function isCondition(node: PropertyFilterCondition | PropertyFilterGroup): node is PropertyFilterCondition {
  return typeof (node as PropertyFilterCondition).property === "string";
}

/** The builder's model of a filter: one list joined by `mode`, inner groups kept as they are. */
export interface FilterModel {
  mode: "and" | "or";
  items: Array<PropertyFilterCondition | PropertyFilterGroup>;
}

export function fromFilter(filter: PropertyFilterGroup | undefined): FilterModel {
  if (!filter) return { mode: "and", items: [] };
  if (filter.or) return { mode: "or", items: [...filter.or] };
  return { mode: "and", items: [...(filter.and ?? [])] };
}

/** The filter to save: incomplete conditions dropped; none left is no filter. */
export function toFilter(properties: readonly PublicProperty[], model: FilterModel): PropertyFilterGroup | undefined {
  const items = model.items.filter((item) => !isCondition(item) || isComplete(properties, item));
  if (items.length === 0) return undefined;
  return model.mode === "or" ? { or: items } : { and: items };
}

/** One pill's words: "Status is Done", "Due is before Dec 22, 2026", "Tags is empty". */
export function describeCondition(
  properties: readonly PublicProperty[],
  cond: PropertyFilterCondition,
  people: ReadonlyMap<string, string> = new Map(),
): string {
  const field = fieldById(properties, cond.property);
  if (!field) return "A removed property";
  const operator = operatorOf(field, cond.op);
  const label = operator?.label ?? cond.op;
  if (!operator || operator.value === "none") return `${field.name} ${label}`;
  const v = cond.value;
  const optionName = (id: unknown) => field.property?.config.options?.find((o) => o.id === id)?.name ?? "…";
  let shown: string;
  switch (operator.value) {
    case "boolean":
      shown = v === false ? "unchecked" : "checked";
      break;
    case "date":
      shown = typeof v === "string" ? formatDate(v) : "…";
      break;
    case "option":
      shown = optionName(v);
      break;
    case "options":
      shown = Array.isArray(v) && v.length ? v.map(optionName).join(", ") : "…";
      break;
    case "person":
      shown = typeof v === "string" ? (people.get(v) ?? "Someone") : "…";
      break;
    case "number":
      shown = typeof v === "number" ? String(v) : "…";
      break;
    default:
      shown = typeof v === "string" && v ? `“${v}”` : "…";
  }
  return `${field.name} ${label} ${shown}`;
}

/** A pill for a nested group, which the builder does not open. */
export function describeGroup(group: PropertyFilterGroup): string {
  const n = (group.and ?? group.or ?? []).length;
  return `${n} condition${n === 1 ? "" : "s"} (${group.or ? "any" : "all"})`;
}

// ── Sorts ─────────────────────────────────────────────────────────────────

export const MAX_SORTS = 3;

export function describeSort(properties: readonly PublicProperty[], sort: ViewSort): string {
  const field = fieldById(properties, sort.property);
  return `${field?.name ?? "A removed property"} ${sort.direction === "asc" ? "ascending" : "descending"}`;
}

/** Fields a new sort may use: not already sorted on, and not files or person lists. */
export function sortableFields(properties: readonly PublicProperty[], sorts: readonly ViewSort[]): Field[] {
  const used = new Set(sorts.map((s) => s.property));
  const extra: Field[] = (["created_time", "last_edited_time"] as const).map((id) => ({
    id,
    name: ROW_FIELDS[id].name,
    type: ROW_FIELDS[id].type,
  }));
  return [...fieldsOf(properties), ...extra].filter(
    (f) => !used.has(f.id) && f.type !== "files" && f.type !== "person" && f.type !== "multi_select",
  );
}

export function addSort(sorts: readonly ViewSort[], property: string): ViewSort[] {
  if (sorts.length >= MAX_SORTS || sorts.some((s) => s.property === property)) return [...sorts];
  return [...sorts, { property, direction: "asc" }];
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

// ── Columns ───────────────────────────────────────────────────────────────

/** The view's `visible` list in full: what it lists, else every property. */
export function visibleIds(properties: readonly PublicProperty[], visible: readonly string[] | undefined): string[] {
  const ids = visible ? visible.filter((id) => id !== "title" && properties.some((p) => p.id === id)) : properties.map((p) => p.id);
  return ["title", ...ids];
}

/** Shows or hides one property, keeping the others in their order. */
export function toggleVisible(properties: readonly PublicProperty[], visible: readonly string[] | undefined, id: string): string[] {
  const ids = visibleIds(properties, visible);
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

// ── Views ─────────────────────────────────────────────────────────────────

export const VIEW_TYPE_LABELS: Record<ViewType, string> = {
  table: "Table",
  board: "Board",
  list: "List",
  calendar: "Calendar",
  timeline: "Timeline",
  gallery: "Gallery",
  chart: "Chart",
  form: "Form",
};

/** "Table", then "Table 2"… for a new view of a type. */
export function freshViewName(views: readonly PublicView[], type: ViewType): string {
  const base = VIEW_TYPE_LABELS[type];
  const taken = new Set(views.map((v) => v.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

export function canDeleteView(views: readonly PublicView[]): boolean {
  return views.length > 1;
}

/** The neighbours a view moved from `from` to `to` lands between, in the order shown; null when it would not move. */
export function viewNeighbours(views: readonly PublicView[], from: number, to: number): { before: string | null; after: string | null } | null {
  if (from === to || to < 0 || to >= views.length) return null;
  const others = views.filter((_, i) => i !== from);
  return { before: others[to - 1]?.position ?? null, after: others[to]?.position ?? null };
}
