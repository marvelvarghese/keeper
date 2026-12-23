// KD-12: values and filters for tools that work on a database, by name as well
// as by id: mcp-worker's and, since KH-2, the chat's. "Status": "Done" and "Due": "2026-12-12" resolve against the schema; an
// option that does not exist is refused, never created (an agent's typo would
// otherwise add options). Dates take ISO dates only: turning "Friday" into a
// date is the client model's job. pages-worker checks every value again.

import {
  COMPUTED_PROPERTY_TYPES,
  type DateValue,
  type PropertyFilterCondition,
  type PropertyFilterGroup,
  type PropertyValue,
  type PublicDatabase,
  type PublicProperty,
} from "./databases.js";

/** A name written by a person, safe for one line of a message: it breaks no line and opens or closes none of Keeper's tags. */
const n = (name: string) => name.replace(/[\x00-\x1f\x7f]+/g, " ").trim().replace(/<(\s*\/?\s*keeper-)/gi, "&lt;$1");

export class ValueError extends Error {}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const ROW_ID_RE = /^pg_[0-9a-f]{32}$/;

/** The property a key names: its id (`prop_…`), or its name in any case. */
export function propertyByKey(database: PublicDatabase, key: string): PublicProperty {
  const k = key.trim();
  const found =
    database.properties.find((p) => p.id === k) ??
    database.properties.find((p) => p.name.toLowerCase() === k.toLowerCase());
  if (!found) {
    const names = database.properties.map((p) => n(p.name)).join(", ");
    throw new ValueError(`"${n(k)}" is not a property of this database. Properties: ${names || "none"}.`);
  }
  return found;
}

function optionId(property: PublicProperty, raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") throw new ValueError(`${n(property.name)} takes an option name.`);
  const v = raw.trim();
  const options = property.config.options ?? [];
  const found = options.find((o) => o.id === v) ?? options.find((o) => o.name.toLowerCase() === v.toLowerCase());
  if (!found) {
    const names = options.map((o) => n(o.name)).join(", ");
    throw new ValueError(`"${n(v)}" is not an option of ${n(property.name)}. Options: ${names || "none"}. add_property cannot add options to an existing property; ask a person to.`);
  }
  return found.id;
}

function isoDate(property: PublicProperty, raw: unknown): string {
  if (typeof raw !== "string" || !ISO_DATE_RE.test(raw.trim()) || Number.isNaN(Date.parse(raw.trim()))) {
    throw new ValueError(`${n(property.name)} takes an ISO date (YYYY-MM-DD or a date-time), not ${n(JSON.stringify(raw) ?? "that")}.`);
  }
  return raw.trim();
}

/** One value, as the API takes it; null clears it. */
export function resolveValue(property: PublicProperty, raw: unknown): PropertyValue {
  if (raw === null) return null;
  if (COMPUTED_PROPERTY_TYPES.has(property.type) || property.type === "rollup" || property.type === "formula") {
    throw new ValueError(`${n(property.name)} is computed and cannot be written.`);
  }
  switch (property.type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      if (typeof raw !== "string") throw new ValueError(`${n(property.name)} takes text.`);
      return raw;
    case "number": {
      const num = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
      if (!Number.isFinite(num)) throw new ValueError(`${n(property.name)} takes a number.`);
      return num;
    }
    case "checkbox":
      if (typeof raw !== "boolean") throw new ValueError(`${n(property.name)} takes true or false.`);
      return raw;
    case "select":
    case "status":
      return optionId(property, raw);
    case "multi_select": {
      const list = Array.isArray(raw) ? raw : [raw];
      return [...new Set(list.map((item) => optionId(property, item)))];
    }
    case "date": {
      if (typeof raw === "string") return { start: isoDate(property, raw) };
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const d = raw as { start?: unknown; end?: unknown };
        const value: DateValue = { start: isoDate(property, d.start) };
        if (d.end !== undefined && d.end !== null) value.end = isoDate(property, d.end);
        return value;
      }
      throw new ValueError(`${n(property.name)} takes an ISO date, or { start, end }.`);
    }
    case "person": {
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.every((v) => typeof v === "string" && USER_ID_RE.test(v))) {
        throw new ValueError(`${n(property.name)} takes member ids (usr_…); whoami shows yours.`);
      }
      return [...new Set(list as string[])];
    }
    case "files":
      throw new ValueError(`${n(property.name)} holds files, which these tools do not write.`);
    case "relation": {
      // KA-4: the linked rows by id; the list replaces the row's links.
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.every((v) => typeof v === "string" && ROW_ID_RE.test(v))) {
        throw new ValueError(`${n(property.name)} takes row ids (pg_…) of the related database; query_database shows them.`);
      }
      return [...new Set(list as string[])];
    }
    default:
      throw new ValueError(`${n(property.name)} cannot be written here.`);
  }
}

/** `{ name or id: value }` → `{ prop_…: value }`. */
export function resolveValues(database: PublicDatabase, input: Record<string, unknown>): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const [key, raw] of Object.entries(input)) {
    const property = propertyByKey(database, key);
    out[property.id] = resolveValue(property, raw);
  }
  return out;
}

const ROW_FIELD_NAMES: Record<string, string> = {
  title: "title",
  name: "title",
  "created time": "created_time",
  created_time: "created_time",
  "last edited time": "last_edited_time",
  last_edited_time: "last_edited_time",
  "created by": "created_by",
  created_by: "created_by",
};

function resolveField(database: PublicDatabase, key: unknown): { id: string; property?: PublicProperty } {
  if (typeof key !== "string") throw new ValueError("A condition names a property.");
  const rowField = ROW_FIELD_NAMES[key.trim().toLowerCase()];
  if (rowField && !database.properties.some((p) => p.name.toLowerCase() === key.trim().toLowerCase())) return { id: rowField };
  const property = propertyByKey(database, key);
  return { id: property.id, property };
}

/** A filter with property and option names turned into ids; other values pass as they are. */
export function resolveFilter(database: PublicDatabase, node: unknown): PropertyFilterGroup {
  const resolved = resolveNode(database, node, 0);
  // The query takes a group at the top: a bare condition is a group of one.
  return "property" in resolved ? { and: [resolved] } : resolved;
}

function resolveNode(database: PublicDatabase, node: unknown, depth: number): PropertyFilterGroup | PropertyFilterCondition {
  if (!node || typeof node !== "object" || Array.isArray(node)) throw new ValueError("A filter is { and: [...] }, { or: [...] } or a condition.");
  const c = node as Record<string, unknown>;
  for (const key of ["and", "or"] as const) {
    if (c[key] !== undefined) {
      // As the query (MAX_DEPTH): groups two levels deep.
      if (depth >= 2) throw new ValueError("Filters nest at most two groups deep.");
      if (!Array.isArray(c[key])) throw new ValueError(`"${key}" takes a list.`);
      return { [key]: (c[key] as unknown[]).map((item) => resolveNode(database, item, depth + 1)) } as PropertyFilterGroup;
    }
  }
  const field = resolveField(database, c.property);
  const op = typeof c.op === "string" ? c.op : typeof c.operator === "string" ? c.operator : null;
  if (!op) throw new ValueError(`The condition on ${n(String(c.property))} needs an "op".`);
  const condition: PropertyFilterCondition = { property: field.id, op };
  if (c.value !== undefined) {
    const p = field.property;
    if (p && (p.type === "select" || p.type === "status") && (op === "is" || op === "is_not")) condition.value = optionId(p, c.value);
    else if (p && (p.type === "select" || p.type === "status") && op === "is_any_of" && Array.isArray(c.value)) {
      condition.value = c.value.map((v) => optionId(p, v));
    } else if (p && p.type === "multi_select" && op === "contains") condition.value = optionId(p, c.value);
    else if (p && p.type === "multi_select" && op === "contains_any" && Array.isArray(c.value)) {
      condition.value = c.value.map((v) => optionId(p, v));
    } else condition.value = c.value;
  }
  return condition;
}

/** Sorts by name or id. */
export function resolveSorts(database: PublicDatabase, sorts: ReadonlyArray<{ property: string; direction?: "asc" | "desc" | undefined }>) {
  return sorts.map((s) => ({ property: resolveField(database, s.property).id, direction: s.direction ?? "asc" }));
}

/** A value as text for a Markdown table cell. */
export function showValue(property: PublicProperty, value: PropertyValue | undefined): string {
  if (value === undefined || value === null) return "";
  const optionName = (id: unknown) => property.config.options?.find((o) => o.id === id)?.name ?? "";
  switch (property.type) {
    case "select":
    case "status":
      return optionName(value);
    case "multi_select":
      return Array.isArray(value) ? value.map(optionName).filter(Boolean).join(", ") : "";
    case "checkbox":
      return value === true ? "yes" : "no";
    case "date": {
      const d = value as DateValue;
      return d.end ? `${d.start} → ${d.end}` : d.start;
    }
    case "person":
    case "files":
    case "relation":
      return Array.isArray(value) ? value.join(", ") : String(value);
    case "rollup":
    case "formula": {
      // KA-4: a computed value by its result type.
      if (Array.isArray(value)) return value.join(", ");
      if (typeof value === "boolean") return value ? "yes" : "no";
      if (value && typeof value === "object") {
        const d = value as DateValue;
        return d.end ? `${d.start} → ${d.end}` : d.start;
      }
      return String(value);
    }
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

/** Text safe inside a Markdown table cell: one line, pipes escaped. */
export function cell(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}
