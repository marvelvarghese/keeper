// KA-4: relations, rollups and formulas in the app: what their cells show,
// the formula editor's preview (the same @saas/formula build the server
// computes with), and which rollup calculations fit a property. Plain
// TypeScript, tested in the app's jest suite.

import type {
  DateValue,
  PropertyValue,
  PublicDatabase,
  PublicProperty,
  PublicRow,
  RelatedRow,
  RollupFunction,
} from "@saas/contracts/databases";
import {
  compile,
  evaluate,
  format,
  LIMITS,
  parseIso,
  T,
  type FType,
  type Schema,
  type Value,
} from "@saas/formula";
import { formatDate, optionById } from "@/lib/database-values";

/** Rollup calculations, in the order the editor lists them. */
export const ROLLUP_LABELS: ReadonlyArray<[RollupFunction, string]> = [
  ["show_original", "Show original"],
  ["show_unique", "Show unique values"],
  ["count", "Count all"],
  ["count_values", "Count values"],
  ["count_unique", "Count unique values"],
  ["count_empty", "Count empty"],
  ["count_not_empty", "Count not empty"],
  ["percent_empty", "Percent empty"],
  ["percent_not_empty", "Percent not empty"],
  ["sum", "Sum"],
  ["average", "Average"],
  ["median", "Median"],
  ["min", "Min"],
  ["max", "Max"],
  ["range", "Range"],
  ["earliest", "Earliest date"],
  ["latest", "Latest date"],
  ["date_range", "Date range"],
  ["checked", "Checked"],
  ["unchecked", "Unchecked"],
  ["percent_checked", "Percent checked"],
];

const PERCENT = new Set<RollupFunction>([
  "percent_empty",
  "percent_not_empty",
  "percent_checked",
]);

function resultOf(
  p: Pick<PublicProperty, "type" | "config">,
): "number" | "text" | "boolean" | "date" | "list" | null {
  if (p.type === "number") return "number";
  if (p.type === "checkbox") return "boolean";
  if (
    p.type === "date" ||
    p.type === "created_time" ||
    p.type === "last_edited_time"
  )
    return "date";
  if (p.type === "rollup" || p.type === "formula")
    return p.config.resultType ?? "text";
  return null;
}

/** The calculations a rollup offers over this target property (or the title, for null). */
export function rollupFunctionsFor(
  target: Pick<PublicProperty, "type" | "config"> | null,
): RollupFunction[] {
  const r = target ? resultOf(target) : null;
  return ROLLUP_LABELS.map(([fn]) => fn).filter((fn) => {
    if (["sum", "average", "median", "min", "max", "range"].includes(fn))
      return r === "number";
    if (["earliest", "latest", "date_range"].includes(fn)) return r === "date";
    if (["checked", "unchecked", "percent_checked"].includes(fn))
      return r === "boolean";
    return true;
  });
}

function isDate(v: unknown): v is DateValue {
  return Boolean(
    v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    typeof (v as DateValue).start === "string",
  );
}

/** The text a rollup or formula cell shows for its stored value. */
export function formatComputed(
  property: Pick<PublicProperty, "type" | "config">,
  value: PropertyValue | undefined,
): string {
  if (value === undefined || value === null) return "";
  const pct =
    property.type === "rollup" &&
    property.config.fn &&
    PERCENT.has(property.config.fn);
  if (typeof value === "number") {
    if (pct) return `${Number((value * 100).toFixed(1))}%`;
    return Number.isInteger(value)
      ? String(value)
      : String(Number(value.toFixed(6)));
  }
  if (typeof value === "boolean") return value ? "✓" : "";
  if (isDate(value))
    return value.end
      ? `${formatDate(value.start)} → ${formatDate(value.end)}`
      : formatDate(value.start);
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

export interface RelationChips {
  /** The linked rows to show as chips, readable ones only. */
  shown: RelatedRow[];
  /** How many more links there are past the chips (readable or not). */
  more: number;
  /** Links among the first ones the caller cannot read. */
  hidden: number;
}

/** A relation cell's chips: three at most, then "+N"; rows without access counted, never named. */
export function relationChips(
  row: Pick<PublicRow, "values" | "relations"> | undefined,
  propertyId: string,
  related: ReadonlyMap<string, RelatedRow>,
  max = 3,
): RelationChips {
  const ids = Array.isArray(row?.values[propertyId])
    ? (row!.values[propertyId] as string[])
    : [];
  const summary = row?.relations?.[propertyId];
  const readable = ids.map(
    (id) => related.get(id) ?? { id, title: "", icon: null },
  );
  const shown = readable.slice(0, max);
  const hidden = summary?.hidden ?? 0;
  const total = summary?.total ?? ids.length;
  return { shown, hidden, more: Math.max(0, total - shown.length - hidden) };
}

// ── Formulas in the browser ──────────────────────────────────

/** What a property reads as in a formula (as pages-worker's `formulaTypeOf`); null for one a formula cannot read. */
export function formulaTypeOf(
  p: Pick<PublicProperty, "type" | "config">,
): FType | null {
  switch (p.type) {
    case "number":
      return T.number;
    case "checkbox":
      return T.boolean;
    case "date":
    case "created_time":
    case "last_edited_time":
      return T.date;
    case "multi_select":
    case "files":
      return T.list(T.text);
    case "person":
      return T.list(T.person);
    case "created_by":
      return T.person;
    case "relation":
      return null;
    case "rollup":
    case "formula": {
      const r = p.config.resultType;
      return r === "number"
        ? T.number
        : r === "boolean"
          ? T.boolean
          : r === "date"
            ? T.date
            : r === "list"
              ? T.list(T.any)
              : T.text;
    }
    default:
      return T.text;
  }
}

/** The schema the editor checks a formula against: the database's properties, the title as Name. */
export function formulaSchema(
  database: Pick<PublicDatabase, "properties">,
  excluding?: string,
): Schema {
  const props = database.properties.flatMap((p) => {
    const type = p.id === excluding ? null : formulaTypeOf(p);
    return type
      ? [
          {
            id: p.id,
            name: p.name,
            type,
            ...(p.type === "formula" && p.config.volatile
              ? { volatile: true }
              : {}),
          },
        ]
      : [];
  });
  if (!props.some((p) => p.name.toLowerCase() === "name"))
    props.push({ id: "title", name: "Name", type: T.text });
  return { properties: props };
}

function clip(s: string): string {
  return s.length > LIMITS.textChars ? s.slice(0, LIMITS.textChars) : s;
}

function dateValue(raw: unknown): Value {
  if (typeof raw === "string") return parseIso(raw) ?? { t: "empty" };
  if (!isDate(raw)) return { t: "empty" };
  const start = parseIso(raw.start);
  if (!start) return { t: "empty" };
  const end = raw.end ? parseIso(raw.end) : null;
  return { ...start, end: end ? end.start : null };
}

/** A row's values as a formula reads them (people by the names the app knows). */
export function formulaRow(
  database: Pick<PublicDatabase, "properties">,
  row: Pick<
    PublicRow,
    "title" | "values" | "createdAt" | "createdBy" | "updatedAt"
  >,
  people: ReadonlyMap<string, string> = new Map(),
): Record<string, Value> {
  const out: Record<string, Value> = {
    title: { t: "text", v: clip(row.title) },
  };
  const person = (id: string): Value => ({
    t: "person",
    id,
    name: people.get(id) ?? id,
    email: "",
  });
  for (const p of database.properties) {
    const raw =
      p.type === "created_time"
        ? row.createdAt
        : p.type === "last_edited_time"
          ? row.updatedAt
          : p.type === "created_by"
            ? row.createdBy
            : row.values[p.id];
    let v: Value = { t: "empty" };
    if (raw === undefined || raw === null)
      v = p.type === "checkbox" ? { t: "boolean", v: false } : { t: "empty" };
    else if (p.type === "number" && typeof raw === "number")
      v = { t: "number", v: raw };
    else if (p.type === "checkbox") v = { t: "boolean", v: raw === true };
    else if (p.type === "select" || p.type === "status")
      v = { t: "text", v: clip(optionById(p, String(raw))?.name ?? "") };
    else if (p.type === "multi_select" && Array.isArray(raw))
      v = {
        t: "list",
        items: raw.map((id) => ({
          t: "text",
          v: clip(optionById(p, id)?.name ?? ""),
        })),
      };
    else if (p.type === "person" && Array.isArray(raw))
      v = { t: "list", items: raw.map(person) };
    else if (p.type === "created_by") v = person(String(raw));
    else if (p.type === "files" && Array.isArray(raw))
      v = { t: "list", items: raw.map((id) => ({ t: "text", v: String(id) })) };
    else if (
      p.type === "date" ||
      p.type === "created_time" ||
      p.type === "last_edited_time"
    )
      v = dateValue(raw);
    else if (p.type === "rollup" || p.type === "formula") {
      const r = p.config.resultType;
      if (r === "number" && typeof raw === "number")
        v = { t: "number", v: raw };
      else if (r === "boolean" && typeof raw === "boolean")
        v = { t: "boolean", v: raw };
      else if (r === "date") v = dateValue(raw);
      else if (r === "list" && Array.isArray(raw))
        v = {
          t: "list",
          items: raw.map((x) => ({ t: "text", v: clip(String(x)) })),
        };
      else if (typeof raw === "string") v = { t: "text", v: clip(raw) };
    } else if (typeof raw === "string") v = { t: "text", v: clip(raw) };
    out[p.id] = v;
  }
  return out;
}

export interface FormulaPreview {
  /** The result as text, or "" when empty. */
  text: string;
  resultType: string | null;
  volatile: boolean;
  /** A parse or type error with its character offset, or a run-time error code. */
  error: { message: string; at: number | null } | null;
}

function display(v: Value): string {
  if (v.t === "boolean") return v.v ? "✓" : "false";
  if (v.t === "number")
    return Number.isInteger(v.v) ? String(v.v) : String(Number(v.v.toFixed(6)));
  if (v.t === "date") {
    const iso = (ms: number) =>
      new Date(ms).toISOString().slice(0, v.time ? 16 : 10);
    const one = (ms: number) => formatDate(iso(ms));
    return v.end !== null ? `${one(v.start)} → ${one(v.end)}` : one(v.start);
  }
  return format(v);
}

/** What a formula gives on a row, as the editor shows it under the source. */
export function previewFormula(
  source: string,
  database: Pick<PublicDatabase, "properties">,
  row: Pick<
    PublicRow,
    "title" | "values" | "createdAt" | "createdBy" | "updatedAt"
  > | null,
  opts: {
    excluding?: string;
    people?: ReadonlyMap<string, string>;
    now?: number;
  } = {},
): FormulaPreview {
  if (source.trim() === "")
    return { text: "", resultType: null, volatile: false, error: null };
  const c = compile(source, formulaSchema(database, opts.excluding));
  if (!c.ok)
    return {
      text: "",
      resultType: null,
      volatile: false,
      error: { message: c.error.message, at: c.error.at },
    };
  if (!row)
    return {
      text: "",
      resultType: c.value.resultType,
      volatile: c.value.volatile,
      error: null,
    };
  const e = evaluate(
    c.value,
    formulaRow(database, row, opts.people),
    opts.now === undefined ? {} : { now: opts.now },
  );
  return {
    text: display(e.value),
    resultType: c.value.resultType,
    volatile: c.value.volatile,
    error: e.error
      ? { message: ERROR_TEXT[e.error] ?? e.error, at: null }
      : null,
  };
}

/** What a stored formula error says on hover. */
export const ERROR_TEXT: Record<string, string> = {
  step_limit: "The formula ran too long for this row",
  text_too_long: "The text is longer than 2,000 characters",
  list_too_long: "The list is longer than 1,000 items",
  div_zero: "Division by zero",
  type_mismatch: "A value is not of the type the formula expects",
  invalid_argument: "An argument is not one the function takes",
  unknown_property: "A property it reads is gone",
};
