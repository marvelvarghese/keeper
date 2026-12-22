// Computed values (keeper-databases-plus KA-3, design §1.6): rollups and
// formulas are evaluated here when their inputs change, and stored in
// kp_row_values with their typed copies, so a view sorts and filters on them
// in SQL and the query never evaluates anything.
//
//   1. A value write computes the row's rollups and formulas in dependency
//      order, in the same batch as the write (an overlay carries the values
//      being written).
//   2. It then follows kp_formula_deps to the rows whose rollups read the
//      changed rows, through their relations, up to 200 rows a request.
//   3. Past that, the rest are marked stale; every query of a database first
//      recomputes up to 500 of its stale rows.
//   4. A new or changed rollup or formula marks its whole database stale.

import type { DbProperty } from "@saas/db/databases";
import { relations } from "@saas/db/databases";
import { type FormulaResultType, type PropertyValue, type RollupFunction } from "@saas/contracts/databases";
import { executeBatch, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository } from "@saas/db/databases";
import {
  compile,
  evaluate,
  format,
  isEmpty,
  LIMITS,
  parseIso,
  T,
  type FType,
  type FormulaErrorCode,
  type Schema,
  type TypedFormula,
  type Value,
} from "@saas/formula";
import { pagePublicId, parsePropertyPublicId } from "../ids.js";
import { otherDatabase, relationOf } from "../handlers/relations.js";

/** Rows recomputed in one request before the rest are marked stale. */
export const FANOUT_MAX = 200;
/** Stale rows a query recomputes before it runs. */
export const STALE_PER_QUERY = 500;
/** Links read per row for a rollup or a formula over a relation. */
const LINKS_READ = 1000;
/** Links read in one request, across every rollup: past it, rows are marked stale. */
const LINKS_BUDGET = 50_000;
/** A list result keeps at most this many items. */
const LIST_STORED = 200;
/** A statement's JSON parameter stays under this many characters (D1 takes 2 MB a value). */
const CHUNK_CHARS = 400_000;

let evaluationCounter = 0;
/** How many times a formula was evaluated in this isolate: tests read it to prove a query evaluates nothing. */
export function evaluationCount(): number {
  return evaluationCounter;
}

export const DERIVED = new Set(["rollup", "formula"]);

/** The dependency key of a database's row title. */
export function titleKey(databaseId: string): string {
  return `title:${databaseId}`;
}

// ── Types ───────────────────────────────────────────────────

function fromResult(t: FormulaResultType | undefined): FType {
  switch (t) {
    case "number":
      return T.number;
    case "boolean":
      return T.boolean;
    case "date":
      return T.date;
    case "list":
      return T.list(T.any);
    default:
      return T.text;
  }
}

/** What a property reads as in a formula. */
export function formulaTypeOf(p: Pick<DbProperty, "type" | "config">): FType {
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
      return T.list(T.page);
    case "rollup":
    case "formula":
      return fromResult(p.config.resultType);
    default:
      return T.text;
  }
}

/** The schema a formula on this database is checked against: its properties, and the title as "Name" unless a property has that name. */
export function schemaOf(databaseId: string, properties: readonly DbProperty[], excluding?: string): Schema {
  // KA-3 review: a relation is not readable in a formula (design §1.5: a rollup
  // walks a relation, with the target database's access checked when it is made).
  const props = properties
    .filter((p) => p.id !== excluding && p.type !== "relation")
    .map((p) => ({ id: p.id, name: p.name, type: formulaTypeOf(p), ...(p.type === "formula" && p.config.volatile ? { volatile: true } : {}) }));
  if (!props.some((p) => p.name.toLowerCase() === "name")) props.push({ id: titleKey(databaseId), name: "Name", type: T.text });
  return { properties: props };
}

/** The result type a rollup function gives over a target of this type. Null when it does not apply. */
export function rollupResultType(fn: RollupFunction, target: FType): FormulaResultType | null {
  const elem = target.k === "list" ? target.of : target;
  const isNum = elem.k === "number" || elem.k === "any";
  const isDate = elem.k === "date" || elem.k === "any";
  const isBool = elem.k === "boolean" || elem.k === "any";
  switch (fn) {
    case "count":
    case "count_values":
    case "count_unique":
    case "count_empty":
    case "count_not_empty":
    case "percent_empty":
    case "percent_not_empty":
      return "number";
    case "sum":
    case "average":
    case "median":
    case "min":
    case "max":
    case "range":
      return isNum ? "number" : null;
    case "earliest":
    case "latest":
    case "date_range":
      return isDate ? "date" : null;
    case "checked":
    case "unchecked":
    case "percent_checked":
      return isBool ? "number" : null;
    case "show_original":
    case "show_unique":
      return "list";
  }
}

// ── Reading rows as formula values ──────────────────────────

interface LoadedRow {
  id: string;
  databaseId: string;
  title: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  trashed: boolean;
  /** property id → stored JSON value. */
  stored: Map<string, PropertyValue>;
  /** Computed properties whose stored value is waiting to be recomputed. */
  stale: Set<string>;
}

/** Values being written in this request, by row: what the stored ones become (null clears). */
export type Overlay = Map<string, Map<string, PropertyValue>>;

async function loadRows(executor: SqlExecutor, orgId: string, ids: readonly string[], overlay?: Overlay): Promise<Map<string, LoadedRow>> {
  const out = new Map<string, LoadedRow>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 500) {
    const slice = JSON.stringify(unique.slice(i, i + 500));
    const pages = await executor.execute<Record<string, unknown>>(
      `SELECT id, database_id, title, created_at, created_by, updated_at, trashed_at FROM kp_pages
       WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))`,
      [orgId, slice],
    );
    for (const r of pages.rows) {
      out.set(String(r.id), {
        id: String(r.id),
        databaseId: String(r.database_id ?? ""),
        title: String(r.title ?? ""),
        createdAt: String(r.created_at),
        createdBy: String(r.created_by),
        updatedAt: String(r.updated_at),
        trashed: r.trashed_at != null,
        stored: new Map(),
        stale: new Set(),
      });
    }
    const values = await executor.execute<Record<string, unknown>>(
      `SELECT page_id, property_id, value, stale FROM kp_row_values WHERE org_id = $1 AND page_id IN (SELECT value FROM json_each($2))`,
      [orgId, slice],
    );
    for (const v of values.rows) {
      const row = out.get(String(v.page_id));
      if (!row) continue;
      if (Number(v.stale) === 1) row.stale.add(String(v.property_id));
      try {
        row.stored.set(String(v.property_id), JSON.parse(String(v.value)) as PropertyValue);
      } catch {
        // An unreadable value reads as empty.
      }
    }
  }
  for (const [rowId, writes] of overlay ?? []) {
    const row = out.get(rowId);
    if (!row) continue;
    for (const [prop, value] of writes) {
      row.stale.delete(prop);
      if (value === null) row.stored.delete(prop);
      else row.stored.set(prop, value);
    }
  }
  return out;
}

function clip(s: string): string {
  return s.length > LIMITS.textChars ? s.slice(0, LIMITS.textChars) : s;
}

function isoDate(raw: unknown): Value {
  if (typeof raw !== "string") return { t: "empty" };
  return parseIso(raw) ?? (Number.isNaN(Date.parse(raw)) ? { t: "empty" } : { t: "date", start: Date.parse(raw), end: null, time: true });
}

function person(id: string): Value {
  // pages-worker does not read members: a person reads as their id.
  return { t: "person", id, name: id, email: "" };
}

function listOf(items: Value[]): Value {
  return { t: "list", items: items.slice(0, LIMITS.listItems) };
}

/** A stored value of a property as the formula language sees it. */
export function toValue(p: DbProperty, row: LoadedRow, links?: Map<string, Array<{ id: string; title: string }>>): Value {
  switch (p.type) {
    case "created_time":
      return isoDate(row.createdAt);
    case "last_edited_time":
      return isoDate(row.updatedAt);
    case "created_by":
      return person(row.createdBy);
    case "relation":
      return listOf((links?.get(row.id) ?? []).map((l) => ({ t: "page", id: pagePublicId(l.id), title: clip(l.title) })));
    default:
      break;
  }
  const raw = row.stored.get(p.id);
  if (raw === undefined || raw === null) return p.type === "checkbox" ? { t: "boolean", v: false } : { t: "empty" };
  const options = p.config.options ?? [];
  const optionName = (id: unknown) => options.find((o) => o.id === id)?.name ?? "";
  switch (p.type) {
    case "number":
      return typeof raw === "number" ? { t: "number", v: raw } : { t: "empty" };
    case "checkbox":
      return { t: "boolean", v: raw === true };
    case "select":
    case "status":
      return { t: "text", v: clip(optionName(raw)) };
    case "multi_select":
      return Array.isArray(raw) ? listOf(raw.map((id) => ({ t: "text", v: clip(optionName(id)) }))) : { t: "empty" };
    case "person":
      return Array.isArray(raw) ? listOf(raw.map((id) => person(String(id)))) : { t: "empty" };
    case "files":
      return Array.isArray(raw) ? listOf(raw.map((id) => ({ t: "text", v: clip(String(id)) }))) : { t: "empty" };
    case "date": {
      const d = raw as { start?: unknown; end?: unknown };
      const start = isoDate(d.start);
      if (start.t !== "date") return start;
      const end = d.end ? isoDate(d.end) : null;
      return { ...start, end: end && end.t === "date" ? end.start : null, time: start.time };
    }
    case "rollup":
    case "formula":
      return storedToValue(raw, p.config.resultType);
    default:
      return typeof raw === "string" ? { t: "text", v: clip(raw) } : { t: "empty" };
  }
}

function storedToValue(raw: PropertyValue, t: FormulaResultType | undefined): Value {
  switch (t) {
    case "number":
      return typeof raw === "number" ? { t: "number", v: raw } : { t: "empty" };
    case "boolean":
      return typeof raw === "boolean" ? { t: "boolean", v: raw } : { t: "empty" };
    case "date": {
      const d = raw as { start?: unknown; end?: unknown };
      const start = isoDate(d?.start);
      if (start.t !== "date") return start;
      const end = d.end ? isoDate(d.end) : null;
      return { ...start, end: end && end.t === "date" ? end.start : null };
    }
    case "list":
      return Array.isArray(raw) ? listOf(raw.map((x) => ({ t: "text", v: clip(String(x)) }))) : { t: "empty" };
    default:
      return typeof raw === "string" ? { t: "text", v: clip(raw) } : { t: "empty" };
  }
}

// ── Writing a result ─────────────────────────────────────────

interface Encoded {
  value: string;
  sortText: string | null;
  sortNum: number | null;
}

function isoOf(ms: number, time: boolean): string {
  const iso = new Date(ms).toISOString();
  return time ? iso : iso.slice(0, 10);
}

/** A result as stored: the API's JSON and the typed copies. Null for empty. */
export function encode(v: Value, t: FormulaResultType): Encoded | null {
  if (isEmpty(v)) return null;
  switch (t) {
    case "number":
      return v.t === "number" ? { value: JSON.stringify(v.v), sortText: null, sortNum: v.v } : null;
    case "boolean":
      return v.t === "boolean" ? { value: JSON.stringify(v.v), sortText: null, sortNum: v.v ? 1 : 0 } : null;
    case "date":
      if (v.t !== "date") return null;
      return {
        value: JSON.stringify({ start: isoOf(v.start, v.time), ...(v.end !== null ? { end: isoOf(v.end, v.time) } : {}), ...(v.time ? { time: true } : {}) }),
        sortText: isoOf(v.start, v.time),
        sortNum: v.start,
      };
    case "list": {
      if (v.t !== "list") return null;
      const items = v.items.slice(0, LIST_STORED).map((x) => format(x).slice(0, 200));
      return { value: JSON.stringify(items), sortText: items[0] ?? null, sortNum: items.length };
    }
    default: {
      const text = v.t === "text" ? v.v : format(v);
      return { value: JSON.stringify(text), sortText: text.slice(0, 200), sortNum: null };
    }
  }
}

// ── Rollups ─────────────────────────────────────────────────

function flat(values: Value[]): Value[] {
  return values.flatMap((v) => (v.t === "list" ? v.items : [v])).filter((v) => !isEmpty(v));
}

function keyOf(v: Value): string {
  return `${v.t}:${format(v)}`;
}

/** A rollup's value from the target property's value on each related row (live rows only). */
export function rollupValue(fn: RollupFunction, values: Value[]): Value {
  const n = values.length;
  const items = flat(values);
  const nums = items.filter((v): v is Extract<Value, { t: "number" }> => v.t === "number").map((v) => v.v);
  const dates = items.filter((v): v is Extract<Value, { t: "date" }> => v.t === "date");
  const bools = values.map((v) => (v.t === "boolean" ? v.v : false));
  const num = (x: number): Value => (Number.isFinite(x) ? { t: "number", v: x } : { t: "empty" });
  const empty = values.filter((v) => isEmpty(v)).length;
  switch (fn) {
    case "count":
      return num(n);
    case "count_values":
      return num(items.length);
    case "count_unique":
      return num(new Set(items.map(keyOf)).size);
    case "count_empty":
      return num(empty);
    case "count_not_empty":
      return num(n - empty);
    case "percent_empty":
      return n === 0 ? { t: "empty" } : num(empty / n);
    case "percent_not_empty":
      return n === 0 ? { t: "empty" } : num((n - empty) / n);
    case "sum":
      return num(nums.reduce((a, b) => a + b, 0));
    case "average":
      return nums.length === 0 ? { t: "empty" } : num(nums.reduce((a, b) => a + b, 0) / nums.length);
    case "median": {
      if (nums.length === 0) return { t: "empty" };
      const s = [...nums].sort((a, b) => a - b);
      const m = Math.floor(s.length / 2);
      return num(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
    }
    case "min":
      return nums.length === 0 ? { t: "empty" } : num(Math.min(...nums));
    case "max":
      return nums.length === 0 ? { t: "empty" } : num(Math.max(...nums));
    case "range":
      return nums.length === 0 ? { t: "empty" } : num(Math.max(...nums) - Math.min(...nums));
    case "earliest":
    case "latest":
    case "date_range": {
      if (dates.length === 0) return { t: "empty" };
      const starts = dates.map((d) => d.start);
      const ends = dates.map((d) => d.end ?? d.start);
      const time = dates.some((d) => d.time);
      if (fn === "earliest") return { t: "date", start: Math.min(...starts), end: null, time };
      if (fn === "latest") return { t: "date", start: Math.max(...ends), end: null, time };
      return { t: "date", start: Math.min(...starts), end: Math.max(...ends), time };
    }
    case "checked":
      return num(bools.filter(Boolean).length);
    case "unchecked":
      return num(bools.filter((b) => !b).length);
    case "percent_checked":
      return n === 0 ? { t: "empty" } : num(bools.filter(Boolean).length / n);
    case "show_original":
      return listOf(items);
    case "show_unique": {
      const seen = new Set<string>();
      return listOf(items.filter((v) => (seen.has(keyOf(v)) ? false : (seen.add(keyOf(v)), true))));
    }
  }
}

// ── Order within a database ─────────────────────────────────

/** The computed properties in an order where each comes after those it reads. */
export function computeOrder(properties: readonly DbProperty[]): DbProperty[] {
  const computed = properties.filter((p) => DERIVED.has(p.type) && !(p.type === "formula" && p.config.volatile));
  const ids = new Set(computed.map((p) => p.id));
  const deps = new Map(
    computed.map((p) => {
      const reads = p.type === "formula" ? (p.config.dependsOn ?? []).map((d) => parsePropertyPublicId(d) ?? d) : [];
      return [p.id, reads.filter((d) => ids.has(d))];
    }),
  );
  const out: DbProperty[] = [];
  const state = new Map<string, number>();
  const visit = (p: DbProperty) => {
    if (state.get(p.id) === 2) return;
    if (state.get(p.id) === 1) return; // a cycle was refused on save; never loop
    state.set(p.id, 1);
    for (const d of deps.get(p.id) ?? []) {
      const q = computed.find((x) => x.id === d);
      if (q) visit(q);
    }
    state.set(p.id, 2);
    out.push(p);
  };
  for (const p of computed) visit(p);
  return out;
}

// ── The engine ───────────────────────────────────────────────

export interface Group {
  databaseId: string;
  rowIds: readonly string[];
}

class Engine {
  private readonly props = new Map<string, DbProperty[]>();
  private readonly compiled = new Map<string, TypedFormula | { error: FormulaErrorCode }>();
  /** How many times each row was computed in this request: a diamond recomputes a row once more, never more. */
  private readonly done = new Map<string, number>();
  private linksLoaded = 0;
  readonly statements: SqlStatement[] = [];
  private budget: number;
  /** The values written in this request, the computed ones included, so later hops read them. */
  private readonly overlay: Overlay;

  constructor(
    private readonly executor: SqlExecutor,
    private readonly orgId: string,
    overlay: Overlay | undefined,
    budget: number,
    private readonly now: number,
  ) {
    this.budget = budget;
    this.overlay = new Map([...(overlay ?? [])].map(([k, v]) => [k, new Map(v)]));
  }

  private remember(rowId: string, propertyId: string, value: PropertyValue): void {
    const m = this.overlay.get(rowId) ?? new Map<string, PropertyValue>();
    m.set(propertyId, value);
    this.overlay.set(rowId, m);
  }

  async properties(databaseId: string): Promise<DbProperty[]> {
    const cached = this.props.get(databaseId);
    if (cached) return cached;
    const listed = await createDatabasesRepository(this.executor).listProperties(this.orgId, databaseId);
    const list = listed.ok ? listed.value : [];
    this.props.set(databaseId, list);
    return list;
  }

  private formula(databaseId: string, p: DbProperty, all: DbProperty[]): TypedFormula | { error: FormulaErrorCode } {
    const cached = this.compiled.get(p.id);
    if (cached) return cached;
    const c = compile(p.config.source ?? "", schemaOf(databaseId, all, p.id));
    const out = c.ok ? c.value : { error: c.error.code };
    this.compiled.set(p.id, out);
    return out;
  }

  /** Linked rows (live, with titles) for a relation property, per row. */
  private async links(p: DbProperty, rowIds: string[]): Promise<Map<string, Array<{ id: string; title: string }>>> {
    const r = relationOf(p);
    const out = new Map<string, Array<{ id: string; title: string }>>();
    if (!r) return out;
    const firsts = await relations.firstLinks(this.executor, this.orgId, r.relation, r.side, rowIds, LINKS_READ);
    const others = [...new Set([...firsts.values()].flat())];
    this.linksLoaded += others.length;
    const rows = await loadRows(this.executor, this.orgId, others, this.overlay);
    for (const [rowId, ids] of firsts) {
      out.set(
        rowId,
        ids.flatMap((id) => {
          const row = rows.get(id);
          return row && !row.trashed ? [{ id, title: row.title }] : [];
        }),
      );
    }
    return out;
  }

  /** Computes these rows of one database, adds their statements, and answers who reads them next. */
  async computeGroup(group: Group): Promise<Group[]> {
    const fresh = [...new Set(group.rowIds)].filter((id) => (this.done.get(id) ?? 0) < 2);
    if (fresh.length === 0) return [];
    const room = this.linksLoaded > LINKS_BUDGET ? 0 : Math.max(0, this.budget);
    const now = fresh.slice(0, room);
    const later = fresh.slice(now.length);
    this.budget -= now.length;
    const all = await this.properties(group.databaseId);
    const order = computeOrder(all);
    if (later.length > 0) this.statements.push(...staleStatements(this.orgId, group.databaseId, later, order));
    if (now.length === 0) return [];
    for (const id of now) this.done.set(id, (this.done.get(id) ?? 0) + 1);

    if (order.length > 0) {
      const rows = await loadRows(this.executor, this.orgId, now, this.overlay);
      // Relations read by formulas or rollups, loaded once for all these rows.
      const relationIds = new Set<string>();
      for (const p of order) {
        if (p.type === "rollup" && p.config.relationPropertyId) relationIds.add(parsePropertyPublicId(p.config.relationPropertyId) ?? "");
        if (p.type === "formula") for (const d of p.config.dependsOn ?? []) relationIds.add(parsePropertyPublicId(d) ?? "");
      }
      const linkMaps = new Map<string, Map<string, Array<{ id: string; title: string }>>>();
      for (const p of all) if (p.type === "relation" && relationIds.has(p.id)) linkMaps.set(p.id, await this.links(p, now));

      // Rollup targets: each related row's value of the target property.
      const targetValues = new Map<string, Map<string, Value>>(); // rollup id → related row id → value
      const targetStale = new Map<string, Set<string>>(); // rollup id → related rows whose value waits
      const targetMissing = new Set<string>(); // rollups whose relation or target is gone
      for (const p of order) {
        if (p.type !== "rollup") continue;
        const relId = parsePropertyPublicId(p.config.relationPropertyId ?? "");
        const rel = all.find((x) => x.id === relId);
        const r = rel ? relationOf(rel) : null;
        if (!rel || !r) {
          if (p.type === "rollup") targetMissing.add(p.id);
          continue;
        }
        const linked = [...new Set([...(linkMaps.get(rel.id)?.values() ?? [])].flat().map((l) => l.id))];
        const targetDb = otherDatabase(r);
        const targetProps = await this.properties(targetDb);
        const targetRows = await loadRows(this.executor, this.orgId, linked, this.overlay);
        const tp = p.config.targetPropertyId === "title" ? null : targetProps.find((x) => x.id === parsePropertyPublicId(p.config.targetPropertyId ?? ""));
        if (!tp && p.config.targetPropertyId !== "title") {
          targetMissing.add(p.id);
          continue;
        }
        // KA-3 review: rows restricted on their own page never show their values in a list rollup.
        const hiddenRows = p.config.fn === "show_original" || p.config.fn === "show_unique" ? await hiddenFrom(this.executor, this.orgId, group.databaseId, linked) : new Set<string>();
        const values = new Map<string, Value>();
        const stale = new Set<string>();
        for (const [id, row] of targetRows) {
          if (hiddenRows.has(id)) continue;
          values.set(id, tp ? toValue(tp, row) : { t: "text", v: clip(row.title) });
          if (tp && row.stale.has(tp.id)) stale.add(id);
        }
        targetValues.set(p.id, values);
        targetStale.set(p.id, stale);
      }

      const upserts: Upsert[] = [];
      const clears: string[] = [];
      for (const id of now) {
        const row = rows.get(id);
        if (!row || row.databaseId !== group.databaseId) continue;
        const values: Record<string, Value> = { [titleKey(group.databaseId)]: { t: "text", v: clip(row.title) } };
        for (const p of all) {
          if (DERIVED.has(p.type)) continue;
          values[p.id] = toValue(p, row, linkMaps.get(p.id));
        }
        const staleHere = new Set<string>();
        for (const p of order) {
          let value: Value = { t: "empty" };
          let error: string | null = null;
          if (p.type === "rollup" && targetMissing.has(p.id)) {
            error = "unknown_property";
          } else if (p.type === "rollup") {
            const relId = parsePropertyPublicId(p.config.relationPropertyId ?? "") ?? "";
            const tv = targetValues.get(p.id);
            const linked = (linkMaps.get(relId)?.get(id) ?? []).filter((l) => tv?.has(l.id) ?? false);
            value = rollupValue(p.config.fn ?? "count", linked.map((l) => tv!.get(l.id)!));
            if (linked.some((l) => targetStale.get(p.id)?.has(l.id))) staleHere.add(p.id);
          } else {
            const f = this.formula(group.databaseId, p, all);
            if ("error" in f) {
              error = f.error;
            } else if (f.resultType !== p.config.resultType || f.volatile !== (p.config.volatile === true)) {
              // An input changed type (or became volatile) since this formula was saved.
              error = "type_mismatch";
            } else {
              evaluationCounter += 1;
              const e = evaluate(f, values, { now: this.now });
              value = e.value;
              error = e.error;
              if ((f.dependsOn ?? []).some((d) => row.stale.has(d) || staleHere.has(d))) staleHere.add(p.id);
            }
          }
          values[p.id] = value;
          const enc = encode(value, p.config.resultType ?? "text");
          const waiting = staleHere.has(p.id) ? 1 : 0;
          if (!waiting) row.stale.delete(p.id);
          if (enc === null && error === null && !waiting) clears.push(`${id}:${p.id}`);
          else upserts.push([id, p.id, enc?.value ?? "null", enc?.sortText ?? null, enc?.sortNum ?? null, error, waiting]);
          this.remember(id, p.id, enc ? (JSON.parse(enc.value) as PropertyValue) : null);
        }
      }
      this.statements.push(...writeStatements(this.orgId, group.databaseId, now, upserts, clears));
    }
    return this.readers(group.databaseId, now);
  }

  /** The rows of other databases (or this one) whose rollups read these rows. */
  private async readers(databaseId: string, rowIds: string[]): Promise<Group[]> {
    const all = await this.properties(databaseId);
    const keys = [...all.map((p) => p.id), titleKey(databaseId)];
    const deps = await this.executor.execute<Record<string, unknown>>(
      `SELECT DISTINCT d.property_id, d.via_relation, p.database_id
       FROM kp_formula_deps d JOIN kp_db_properties p ON p.id = d.property_id AND p.org_id = d.org_id
       WHERE d.org_id = $1 AND d.via_relation IS NOT NULL AND d.depends_on IN (SELECT value FROM json_each($2))`,
      [this.orgId, JSON.stringify(keys)],
    );
    const groups = new Map<string, Set<string>>();
    for (const d of deps.rows) {
      const readerDb = String(d.database_id);
      const via = (await this.properties(readerDb)).find((p) => p.id === String(d.via_relation));
      const r = via ? relationOf(via) : null;
      if (!r) continue;
      // These rows sit at the other end of the reader's relation.
      const otherSide = r.side === "forward" ? "reverse" : "forward";
      const linked = await relations.firstLinks(this.executor, this.orgId, r.relation, otherSide, rowIds, LINKS_READ);
      const set = groups.get(readerDb) ?? new Set<string>();
      for (const ids of linked.values()) for (const id of ids) set.add(id);
      groups.set(readerDb, set);
    }
    return [...groups].map(([db, ids]) => ({ databaseId: db, rowIds: [...ids] }));
  }
}

/** row, property, value JSON, sort_text, sort_num, error, stale. */
type Upsert = [string, string, string, string | null, number | null, string | null, number];

/**
 * The rows among these whose values a list in `databaseId` does not show: a
 * restriction on the row's own page, or (KT-2 review) a row of a closed or
 * private teamspace the reading database is not in. The value is stored once
 * for everyone who opens the reading database.
 */
async function hiddenFrom(executor: SqlExecutor, orgId: string, databaseId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT page_id FROM kp_page_restrictions WHERE org_id = $1 AND page_id IN (SELECT value FROM json_each($2))
     UNION
     SELECT p.id FROM kp_pages p LEFT JOIN kp_teamspaces t ON t.org_id = p.org_id AND t.project_id = p.teamspace_id
      WHERE p.org_id = $1 AND p.id IN (SELECT value FROM json_each($2)) AND p.teamspace_id IS NOT NULL
        AND t.access IS NOT 'open'
        AND p.teamspace_id IS NOT (SELECT d.teamspace_id FROM kp_pages d WHERE d.org_id = $1 AND d.id = $3)`,
    [orgId, JSON.stringify([...new Set(ids)]), databaseId],
  );
  return new Set(rows.rows.map((r) => String(r.page_id)));
}

function writeStatements(orgId: string, databaseId: string, rowIds: string[], upserts: Upsert[], clears: string[]): SqlStatement[] {
  const out: SqlStatement[] = [];
  if (clears.length > 0) {
    out.push({
      text: `DELETE FROM kp_row_values WHERE org_id = $1 AND page_id IN (SELECT value FROM json_each($2))
             AND page_id || ':' || property_id IN (SELECT value FROM json_each($3))`,
      params: [orgId, JSON.stringify(rowIds), JSON.stringify(clears)],
    });
  }
  // KA-3 review: chunked, so no one parameter nears D1's limit on a value.
  const chunks: Upsert[][] = [];
  let chunk: Upsert[] = [];
  let size = 0;
  for (const u of upserts) {
    const n = JSON.stringify(u).length;
    if (chunk.length > 0 && size + n > CHUNK_CHARS) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(u);
    size += n;
  }
  if (chunk.length > 0) chunks.push(chunk);
  for (const c of chunks) {
    out.push({
      text: `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num, computed, stale, error)
             SELECT $1, $2, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'),
                    json_extract(j.value, '$[3]'), json_extract(j.value, '$[4]'), 1, json_extract(j.value, '$[6]'), json_extract(j.value, '$[5]')
             FROM json_each($3) j WHERE true
             ON CONFLICT (page_id, property_id) DO UPDATE SET
               value = excluded.value, sort_text = excluded.sort_text, sort_num = excluded.sort_num,
               computed = 1, stale = excluded.stale, error = excluded.error`,
      params: [orgId, databaseId, JSON.stringify(c)],
    });
  }
  return out;
}

/** Marks these rows' computed values stale, adding an empty one where none is stored. */
export function staleStatements(orgId: string, databaseId: string, rowIds: readonly string[], computed: readonly DbProperty[]): SqlStatement[] {
  if (rowIds.length === 0 || computed.length === 0) return [];
  return [
    {
      text: `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num, computed, stale)
             SELECT $1, $2, r.value, p.value, 'null', NULL, NULL, 1, 1 FROM json_each($3) r, json_each($4) p WHERE true
             ON CONFLICT (page_id, property_id) DO UPDATE SET stale = 1`,
      params: [orgId, databaseId, JSON.stringify(rowIds), JSON.stringify(computed.map((p) => p.id))],
    },
  ];
}

/** Marks every row of a database stale for these computed properties: after a rollup or formula is made or changed. */
export function staleDatabaseStatements(orgId: string, databaseId: string, propertyIds: readonly string[]): SqlStatement[] {
  if (propertyIds.length === 0) return [];
  return [
    {
      text: `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num, computed, stale)
             SELECT $1, $2, r.id, p.value, 'null', NULL, NULL, 1, 1
             FROM kp_pages r INDEXED BY kp_pages_database_rows_idx, json_each($3) p
             WHERE r.org_id = $1 AND r.database_id = $2 AND r.kind = 'row'
             ON CONFLICT (page_id, property_id) DO UPDATE SET stale = 1`,
      params: [orgId, databaseId, JSON.stringify(propertyIds)],
    },
  ];
}

/**
 * The statements that recompute these rows' rollups and formulas and those of
 * the rows that read them, up to `budget` rows; the rest are marked stale.
 */
export async function recomputeStatements(
  executor: SqlExecutor,
  orgId: string,
  groups: Group[],
  opts: { overlay?: Overlay; budget?: number; now?: number; fanout?: boolean } = {},
): Promise<SqlStatement[]> {
  const engine = new Engine(executor, orgId, opts.overlay, opts.budget ?? FANOUT_MAX, opts.now ?? Date.now());
  let queue = groups.filter((g) => g.rowIds.length > 0);
  // Three hops: a change, the rollups that read it, and the rollups that read those.
  const hops = opts.fanout === false ? 1 : 4;
  for (let hop = 0; hop < hops && queue.length > 0; hop++) {
    const next: Group[] = [];
    for (const g of queue) next.push(...(await engine.computeGroup(g)));
    queue = next;
  }
  return engine.statements;
}

/** Up to STALE_PER_QUERY stale rows of a database, recomputed before a query reads it. Best effort. */
export async function clearStale(executor: SqlExecutor, orgId: string, databaseId: string): Promise<number> {
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT DISTINCT page_id FROM kp_row_values WHERE database_id = $2 AND stale = 1 AND org_id = $1
     AND EXISTS (SELECT 1 FROM kp_pages p WHERE p.id = kp_row_values.page_id) LIMIT ${STALE_PER_QUERY}`,
    [orgId, databaseId],
  );
  const ids = rows.rows.map((r) => String(r.page_id));
  if (ids.length === 0) return 0;
  const statements = await recomputeStatements(executor, orgId, [{ databaseId, rowIds: ids }], { budget: STALE_PER_QUERY + FANOUT_MAX });
  await executeBatch(executor, statements);
  return ids.length;
}

/**
 * Recomputes after a change already written (a link, a new row, a title):
 * its own batch. If it fails, the rows are marked stale so the next query
 * computes them.
 */
export async function recomputeAfter(executor: SqlExecutor, orgId: string, groups: Group[]): Promise<void> {
  try {
    const statements = await recomputeStatements(executor, orgId, groups);
    if (statements.length > 0) await executeBatch(executor, statements);
  } catch {
    try {
      const marks: SqlStatement[] = [];
      for (const g of groups) {
        const listed = await createDatabasesRepository(executor).listProperties(orgId, g.databaseId);
        if (listed.ok) marks.push(...staleStatements(orgId, g.databaseId, g.rowIds, computeOrder(listed.value)));
      }
      if (marks.length > 0) await executeBatch(executor, marks);
    } catch {
      // Nothing more to do: the values stay as they were.
    }
  }
}
