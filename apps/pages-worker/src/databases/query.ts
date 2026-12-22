// The database query (keeper-databases KD-3, design §1.2): a view's filter and
// sorts compiled to ONE SQL statement over the typed copies in kp_row_values
// (sort_text, sort_num), so it runs on the indexes, never over JSON in the
// Worker. Each condition is an EXISTS on the row's value for one property; a
// list ("is any of") is one JSON parameter read with json_each. Twenty
// conditions and three sorts stay well under D1's 100 bound parameters.

import { STATUS_GROUPS, type PropertyType } from "@saas/contracts/databases";
import { parsePagePublicId } from "../ids.js";

/** At most this many conditions in one filter, and this many sorts. */
export const MAX_CONDITIONS = 20;
export const MAX_SORTS = 3;
export const MAX_DEPTH = 2;
export const MAX_LIST = 200;

export interface QueryProperty {
  /** Stored (UUID) id. */
  id: string;
  /** Public id, `prop_…`, as filters name it. */
  publicId: string;
  type: PropertyType;
  /** For status: option id → its group. */
  statusGroups?: Map<string, string>;
  /** KA-2, for a relation: the property owning the links, and which end this database is. */
  relation?: { forwardId: string; side: "forward" | "reverse" };
  /** KA-3, for a rollup or formula: the type of its stored value, and whether it is never stored. */
  result?: "number" | "text" | "boolean" | "date" | "list";
  volatile?: boolean;
}

/** KA-3: a computed property filters and sorts as the plain type of its stored value. */
const RESULT_AS: Record<NonNullable<QueryProperty["result"]>, PropertyType> = {
  number: "number",
  text: "text",
  boolean: "checkbox",
  date: "date",
  list: "multi_select",
};

function asStored(p: QueryProperty, path: string): QueryProperty {
  if (!p.result) return p;
  if (p.volatile) throw new InvalidFilter(path, "This formula uses now() or today(): it is shown, not sorted or filtered on");
  return { id: p.id, publicId: p.publicId, type: RESULT_AS[p.result], result: p.result };
}

export class InvalidFilter extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

/** The row's own fields a filter or sort may name besides properties. */
const ROW_FIELDS = new Set(["title", "created_time", "last_edited_time", "created_by"]);

const TEXT_TYPES = new Set<PropertyType>(["text", "url", "email", "phone"]);
const NUM_SORT_TYPES = new Set<PropertyType>(["number", "date", "checkbox", "select", "status", "multi_select", "person", "files", "relation"]);

export interface Compiled {
  /** The WHERE clause after the fixed scope, starting with ` AND …`, or "". */
  where: string;
  /** The joins and ORDER BY terms for the sorts. */
  joins: string;
  orderBy: string;
  params: unknown[];
}

interface Builder {
  params: unknown[];
  conditions: number;
}

function bind(b: Builder, value: unknown): string {
  b.params.push(value);
  return `$${b.params.length}`;
}

function dateMs(value: unknown, path: string): number {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new InvalidFilter(path, "Must be an ISO date");
  return Date.parse(value);
}

function list(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST || !value.every((v) => typeof v === "string")) {
    throw new InvalidFilter(path, `Must be a list of 1 to ${MAX_LIST} ids`);
  }
  return value as string[];
}

function str(value: unknown, path: string, max = 500): string {
  if (typeof value !== "string" || value.length > max) throw new InvalidFilter(path, "Must be text");
  return value;
}

// Not LIKE: D1 refuses a pattern over 50 bytes, and does so when it runs, so an
// automation's condition would fail the edit it is checked in (KU-4 review).
// Like LIKE, these ignore the case of ASCII letters.
function holds(b: Builder, column: string, s: string): string {
  return `instr(lower(${column}), lower(${bind(b, s)})) > 0`;
}
function begins(b: Builder, column: string, s: string): string {
  return `lower(substr(${column}, 1, ${bind(b, [...s].length)})) = lower(${bind(b, s)})`;
}

/** One condition on a property: an EXISTS (or NOT EXISTS) on its value. */
function propertyCondition(b: Builder, computed: QueryProperty, op: string, value: unknown, path: string): string {
  const p = asStored(computed, path);
  const has = (test: string) =>
    `EXISTS (SELECT 1 FROM kp_row_values v WHERE v.page_id = r.id AND v.property_id = ${bind(b, p.id)}${test ? ` AND ${test}` : ""})`;
  const hasNot = (test: string) => `NOT ${has(test)}`;
  // A computed value waiting to be recomputed is stored as null: empty.
  const empty = () => (TEXT_TYPES.has(p.type) ? hasNot(`v.sort_text <> ''`) : p.result ? hasNot(`v.value <> 'null'`) : hasNot(""));
  if (op === "is_empty") return empty();
  if (op === "is_not_empty") return `NOT ${empty()}`;

  if (TEXT_TYPES.has(p.type)) {
    const s = str(value, path);
    if (op === "equals") return has(`json_extract(v.value, '$') = ${bind(b, s)} COLLATE NOCASE`);
    if (op === "contains") return has(holds(b, `json_extract(v.value, '$')`, s));
    if (op === "starts_with") return has(begins(b, `json_extract(v.value, '$')`, s));
    if (op === "does_not_contain") return hasNot(holds(b, `json_extract(v.value, '$')`, s));
  }
  if (p.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new InvalidFilter(path, "Must be a number");
    const cmp: Record<string, string> = { "=": "=", "≠": "<>", "!=": "<>", "<": "<", "≤": "<=", "<=": "<=", ">": ">", "≥": ">=", ">=": ">=" };
    if (cmp[op]) return has(`v.sort_num ${cmp[op]} ${bind(b, value)}`);
  }
  if (p.type === "checkbox") {
    if (op === "is") {
      if (typeof value !== "boolean") throw new InvalidFilter(path, "Must be true or false");
      // An unset checkbox is unchecked.
      return value ? has(`v.sort_num = 1`) : hasNot(`v.sort_num = 1`);
    }
  }
  if (p.type === "select" || p.type === "status") {
    if (op === "is") return has(`json_extract(v.value, '$') = ${bind(b, str(value, path, 64))}`);
    if (op === "is_not") return hasNot(`json_extract(v.value, '$') = ${bind(b, str(value, path, 64))}`);
    if (op === "is_any_of") return has(`json_extract(v.value, '$') IN (SELECT value FROM json_each(${bind(b, JSON.stringify(list(value, path)))}))`);
    if (op === "group_is" && p.type === "status") {
      const rank = STATUS_GROUPS.indexOf(value as never);
      if (rank < 0) throw new InvalidFilter(path, `Must be one of ${STATUS_GROUPS.join(", ")}`);
      return has(`v.sort_num >= ${bind(b, rank * 1000)} AND v.sort_num < ${bind(b, rank * 1000 + 1000)}`);
    }
  }
  if (p.type === "multi_select" || p.type === "person" || p.type === "files") {
    if (op === "contains") return has(`EXISTS (SELECT 1 FROM json_each(v.value) j WHERE j.value = ${bind(b, str(value, path, 64))})`);
    if (op === "contains_any") {
      return has(`EXISTS (SELECT 1 FROM json_each(v.value) j WHERE j.value IN (SELECT value FROM json_each(${bind(b, JSON.stringify(list(value, path)))})))`);
    }
  }
  if (p.type === "date") return dateCondition(b, op, value, path, "v.sort_num", has);
  if (p.type === "relation" && p.relation) {
    // KA-2: on the links themselves, by the primary key (forward) or the target index (reverse).
    const own = p.relation.side === "forward" ? "row_id" : "target_row_id";
    const other = p.relation.side === "forward" ? "target_row_id" : "row_id";
    const link = (test: string) =>
      `EXISTS (SELECT 1 FROM kp_row_relations rr WHERE rr.org_id = r.org_id AND rr.property_id = ${bind(b, p.relation!.forwardId)} AND rr.${own} = r.id AND ${test})`;
    const rowId = (v: unknown, at: string) => {
      const id = typeof v === "string" ? parsePagePublicId(v) : null;
      if (!id) throw new InvalidFilter(at, "Must be a row id");
      return id;
    };
    if (op === "contains") return link(`rr.${other} = ${bind(b, rowId(value, path))}`);
    if (op === "does_not_contain") return `NOT ${link(`rr.${other} = ${bind(b, rowId(value, path))}`)}`;
    if (op === "contains_any") {
      const ids = list(value, path).map((v, i) => rowId(v, `${path}[${i}]`));
      return link(`rr.${other} IN (SELECT value FROM json_each(${bind(b, JSON.stringify(ids))}))`);
    }
  }
  throw new InvalidFilter(path, `The operator ${op} does not apply to a ${p.type} property`);
}

const DAY_MS = 86_400_000;

function dateCondition(b: Builder, op: string, value: unknown, path: string, column: string, wrap: (test: string) => string): string {
  if (op === "before") return wrap(`${column} < ${bind(b, dateMs(value, path))}`);
  if (op === "after") return wrap(`${column} >= ${bind(b, dateMs(value, path) + (String(value).length === 10 ? DAY_MS : 1))}`);
  if (op === "on") {
    const start = dateMs(value, path);
    return wrap(`${column} >= ${bind(b, start)} AND ${column} < ${bind(b, start + DAY_MS)}`);
  }
  if (op === "within") {
    const v = value as { start?: unknown; end?: unknown } | null;
    if (!v || typeof v !== "object") throw new InvalidFilter(path, "Must be { start, end }");
    const start = dateMs(v.start, `${path}.start`);
    const end = dateMs(v.end, `${path}.end`) + (String(v.end).length === 10 ? DAY_MS : 1);
    if (end <= start) throw new InvalidFilter(path, "end must be on or after start");
    return wrap(`${column} >= ${bind(b, start)} AND ${column} < ${bind(b, end)}`);
  }
  throw new InvalidFilter(path, `The operator ${op} does not apply to a date`);
}

/** A condition on the row's own fields (title, created and edited times, creator). */
function rowCondition(b: Builder, field: string, op: string, value: unknown, path: string): string {
  if (field === "title") {
    if (op === "is_empty") return `r.title = ''`;
    if (op === "is_not_empty") return `r.title <> ''`;
    const s = str(value, path);
    if (op === "equals") return `r.title = ${bind(b, s)} COLLATE NOCASE`;
    if (op === "contains") return holds(b, "r.title", s);
    if (op === "starts_with") return begins(b, "r.title", s);
    if (op === "does_not_contain") return `NOT ${holds(b, "r.title", s)}`;
  }
  if (field === "created_by") {
    if (op === "is") return `r.created_by = ${bind(b, str(value, path, 64))}`;
    if (op === "is_not") return `r.created_by <> ${bind(b, str(value, path, 64))}`;
  }
  if (field === "created_time" || field === "last_edited_time") {
    const column = field === "created_time" ? "r.created_at" : "r.updated_at";
    // ISO text compares in time order; dates are turned back into ISO text.
    return dateCondition(b, op, value, path, `CAST(strftime('%s', ${column}) AS INTEGER) * 1000`, (test) => `(${test})`);
  }
  throw new InvalidFilter(path, `The operator ${op} does not apply to ${field}`);
}

function compileNode(b: Builder, node: unknown, properties: Map<string, QueryProperty>, path: string, depth: number): string {
  if (!node || typeof node !== "object" || Array.isArray(node)) throw new InvalidFilter(path, "Must be a condition or a group");
  const n = node as Record<string, unknown>;
  for (const key of ["and", "or"] as const) {
    if (n[key] !== undefined) {
      if (depth >= MAX_DEPTH) throw new InvalidFilter(path, `Groups nest at most ${MAX_DEPTH} levels`);
      const items = n[key];
      if (!Array.isArray(items) || items.length === 0) throw new InvalidFilter(`${path}.${key}`, "Must be a non-empty list");
      const parts = items.map((item, i) => compileNode(b, item, properties, `${path}.${key}[${i}]`, depth + 1));
      return `(${parts.join(key === "and" ? " AND " : " OR ")})`;
    }
  }
  b.conditions += 1;
  if (b.conditions > MAX_CONDITIONS) throw new InvalidFilter(path, `A filter holds at most ${MAX_CONDITIONS} conditions`);
  const field = n.property;
  const op = n.op;
  if (typeof field !== "string") throw new InvalidFilter(`${path}.property`, "Must name a property");
  if (typeof op !== "string") throw new InvalidFilter(`${path}.op`, "Must name an operator");
  if (ROW_FIELDS.has(field)) return rowCondition(b, field, op, n.value, `${path}.value`);
  const property = properties.get(field);
  if (!property) throw new InvalidFilter(`${path}.property`, "Is not a property of this database");
  return propertyCondition(b, property, op, n.value, `${path}.value`);
}

/**
 * The filter and sorts as SQL pieces, their parameters numbered after
 * `fixed` (the scope's own: organization, database). Throws InvalidFilter.
 */
export function compileQuery(
  filter: unknown,
  sorts: unknown,
  properties: QueryProperty[],
  fixed: number,
): Compiled {
  const byPublic = new Map(properties.map((p) => [p.publicId, p]));
  const b: Builder = { params: new Array(fixed).fill(null), conditions: 0 };
  let where = "";
  if (filter !== undefined && filter !== null) {
    if (typeof filter !== "object" || Array.isArray(filter) || (!("and" in (filter as object)) && !("or" in (filter as object)))) {
      throw new InvalidFilter("filter", "Must be { and: [...] } or { or: [...] }");
    }
    where = ` AND ${compileNode(b, filter, byPublic, "filter", 0)}`;
  }
  const joins: string[] = [];
  const order: string[] = [];
  if (sorts !== undefined && sorts !== null) {
    if (!Array.isArray(sorts) || sorts.length > MAX_SORTS) throw new InvalidFilter("sorts", `At most ${MAX_SORTS} sorts`);
    sorts.forEach((sort, i) => {
      const s = sort as { property?: unknown; direction?: unknown } | null;
      const path = `sorts[${i}]`;
      if (!s || (s.direction !== "asc" && s.direction !== "desc")) throw new InvalidFilter(`${path}.direction`, "Must be asc or desc");
      const dir = s.direction === "asc" ? "ASC" : "DESC";
      const field = s.property;
      if (field === "title") { order.push(`r.title COLLATE NOCASE ${dir}`); return; }
      if (field === "created_time") { order.push(`r.created_at ${dir}`); return; }
      if (field === "last_edited_time") { order.push(`r.updated_at ${dir}`); return; }
      if (field === "created_by") { order.push(`r.created_by ${dir}`); return; }
      const found = typeof field === "string" ? byPublic.get(field) : undefined;
      if (!found) throw new InvalidFilter(`${path}.property`, "Is not a property of this database");
      const p = asStored(found, `${path}.property`);
      const alias = `s${i}`;
      joins.push(` LEFT JOIN kp_row_values ${alias} ON ${alias}.page_id = r.id AND ${alias}.property_id = ${bind(b, p.id)}`);
      const column = NUM_SORT_TYPES.has(p.type) ? `${alias}.sort_num` : `${alias}.sort_text`;
      // Empty values last, whichever way.
      order.push(`${column} IS NULL, ${column} ${dir}`);
    });
  }
  order.push("r.position ASC", "r.id ASC");
  return { where, joins: joins.join(""), orderBy: order.join(", "), params: b.params.slice(fixed) };
}

/** A cursor: an offset, tied to the query it pages (another query's cursor is refused). */
export function encodeCursor(offset: number, fingerprint: string): string {
  return btoa(JSON.stringify({ o: offset, f: fingerprint })).replace(/=+$/, "");
}

export function decodeCursor(raw: string, fingerprint: string): number | null {
  try {
    const parsed = JSON.parse(atob(raw)) as { o?: unknown; f?: unknown };
    if (parsed.f !== fingerprint || typeof parsed.o !== "number" || !Number.isInteger(parsed.o) || parsed.o < 0) return null;
    return parsed.o;
  } catch {
    return null;
  }
}

/** A short, stable fingerprint of a query's filter and sorts. */
export function fingerprint(filter: unknown, sorts: unknown): string {
  const text = JSON.stringify([filter ?? null, sorts ?? null]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}
