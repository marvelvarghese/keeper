/**
 * Runtime helpers over `Value`: constructors that hold the limits, coercions
 * that the functions share, equality, ordering, formatting and dates (UTC).
 */
import { FormulaFault, LIMITS, type DateValue, type Value } from "./types.js";

export const EMPTY: Value = { t: "empty" };

export function num(v: number): Value {
  return Number.isFinite(v) ? { t: "number", v: Object.is(v, -0) ? 0 : v } : EMPTY;
}

export function text(v: string): Value {
  if (v.length > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
  return { t: "text", v };
}

export function bool(v: boolean): Value {
  return { t: "boolean", v };
}

export function list(items: Value[]): Value {
  if (items.length > LIMITS.listItems) throw new FormulaFault("list_too_long", `A list holds at most ${LIMITS.listItems} items`);
  return { t: "list", items };
}

/** Largest time JavaScript dates can hold. */
const MAX_MS = 8.64e15;

export function date(start: number, end: number | null = null, time = false): Value {
  if (!Number.isFinite(start) || Math.abs(start) > MAX_MS) return EMPTY;
  if (end !== null && (!Number.isFinite(end) || Math.abs(end) > MAX_MS)) return EMPTY;
  return { t: "date", start, end, time };
}

function mismatch(want: string, v: Value): FormulaFault {
  return new FormulaFault("type_mismatch", `Expected ${want}, got ${v.t}`);
}

/** A number, or null for empty. */
export function asNum(v: Value): number | null {
  if (v.t === "number") return v.v;
  if (v.t === "empty") return null;
  throw mismatch("a number", v);
}

/** Text; empty reads as "". */
export function asText(v: Value): string {
  if (v.t === "text") return v.v;
  if (v.t === "empty") return "";
  throw mismatch("text", v);
}

/** A boolean; empty reads as false. */
export function asBool(v: Value): boolean {
  if (v.t === "boolean") return v.v;
  if (v.t === "empty") return false;
  throw mismatch("a boolean", v);
}

export function asDate(v: Value): DateValue | null {
  if (v.t === "date") return v;
  if (v.t === "empty") return null;
  throw mismatch("a date", v);
}

/** A list's items; empty reads as no items. */
export function asList(v: Value): Value[] {
  if (v.t === "list") return v.items;
  if (v.t === "empty") return [];
  throw mismatch("a list", v);
}

const bad = (): FormulaFault => new FormulaFault("type_mismatch", "A property value is not a formula value");

function str(x: unknown): string {
  if (typeof x !== "string") throw bad();
  if (x.length > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
  return x;
}

/**
 * A row value from outside, checked: its shape, and the text and list limits.
 * `budget.n` counts values visited, nested ones included, so one cell holds
 * at most LIMITS.listItems + 1 of them.
 */
export function admit(raw: unknown, budget: { n: number }): Value {
  if (--budget.n < 0) throw new FormulaFault("list_too_long", `A value holds at most ${LIMITS.listItems} items`);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw bad();
  const o = raw as Record<string, unknown>;
  switch (o.t) {
    case "empty":
      return EMPTY;
    case "number":
      if (typeof o.v !== "number") throw bad();
      return num(o.v);
    case "text":
      return text(str(o.v));
    case "boolean":
      if (typeof o.v !== "boolean") throw bad();
      return bool(o.v);
    case "date":
      if (typeof o.start !== "number" || (o.end !== null && typeof o.end !== "number") || typeof o.time !== "boolean") throw bad();
      return date(o.start, o.end, o.time);
    case "person":
      return { t: "person", id: str(o.id), name: str(o.name), email: str(o.email) };
    case "page":
      return { t: "page", id: str(o.id), title: str(o.title) };
    case "list": {
      if (!Array.isArray(o.items)) throw bad();
      if (o.items.length > LIMITS.listItems) throw new FormulaFault("list_too_long", `A list holds at most ${LIMITS.listItems} items`);
      return { t: "list", items: o.items.map((x: unknown) => admit(x, budget)) };
    }
    default:
      throw bad();
  }
}

/** How many values a value holds, itself included: what comparing or copying it costs. */
export function weight(v: Value): number {
  return v.t === "list" ? v.items.reduce((n, x) => n + weight(x), 1) : 1;
}

/** Empty, "" and [] are empty (0 and false are values). */
export function isEmpty(v: Value): boolean {
  return v.t === "empty" || (v.t === "text" && v.v === "") || (v.t === "list" && v.items.length === 0);
}

export function equals(a: Value, b: Value): boolean {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
  switch (a.t) {
    case "number":
    case "text":
    case "boolean":
      return b.t === a.t && b.v === a.v;
    case "date":
      return b.t === "date" && b.start === a.start && b.end === a.end;
    case "person":
    case "page":
      return b.t === a.t && b.id === a.id;
    case "list":
      return b.t === "list" && b.items.length === a.items.length && a.items.every((x, i) => equals(x, b.items[i] as Value));
    default:
      return false;
  }
}

const RANK: Record<Value["t"], number> = { empty: 0, boolean: 1, number: 2, text: 3, date: 4, person: 5, page: 6, list: 7 };

/** A total order: by kind, then naturally. Text compares by code unit, the same everywhere. */
export function compare(a: Value, b: Value): number {
  if (a.t !== b.t) return RANK[a.t] - RANK[b.t];
  switch (a.t) {
    case "number":
      return a.v - (b as typeof a).v;
    case "boolean":
      return Number(a.v) - Number((b as typeof a).v);
    case "text": {
      const y = (b as typeof a).v;
      return a.v < y ? -1 : a.v > y ? 1 : 0;
    }
    case "date":
      return a.start - (b as typeof a).start;
    case "person":
    case "page": {
      const x = a.t === "person" ? a.name : a.title;
      const y = b.t === "person" ? b.name : b.t === "page" ? b.title : "";
      return x < y ? -1 : x > y ? 1 : 0;
    }
    case "list": {
      const y = (b as typeof a).items;
      for (let i = 0; i < Math.min(a.items.length, y.length); i++) {
        const c = compare(a.items[i] as Value, y[i] as Value);
        if (c !== 0) return c;
      }
      return a.items.length - y.length;
    }
    default:
      return 0;
  }
}

/** A key equal values share, for `unique`. */
export function keyOf(v: Value): string {
  switch (v.t) {
    case "empty":
      return "e";
    case "number":
      return `n${v.v}`;
    case "text":
      return v.v === "" ? "e" : `t${v.v}`;
    case "boolean":
      return `b${v.v}`;
    case "date":
      return `d${v.start}:${v.end}`;
    case "person":
      return `u${v.id}`;
    case "page":
      return `p${v.id}`;
    case "list":
      return v.items.length === 0 ? "e" : `l[${v.items.map(keyOf).join(",")}]`;
  }
}

// ── dates, all UTC ──────────────────────────────────────────────────────────

export const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** Midnight UTC of a calendar day; years below 100 stay themselves. */
export function utcDay(y: number, m: number, d: number): number {
  const x = new Date(0);
  x.setUTCFullYear(y, m, d);
  return x.getTime();
}

export interface DateParts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  dow: number;
}

export function parts(ms: number): DateParts {
  const x = new Date(ms);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes(), dow: x.getUTCDay() };
}

function daysInMonth(y: number, m: number): number {
  return new Date(utcDay(y, m + 1, 1) - DAY_MS).getUTCDate();
}

export function addMonths(ms: number, n: number): number {
  const p = parts(ms);
  const total = p.y * 12 + p.m + Math.trunc(n);
  const y = Math.floor(total / 12);
  const m = total - y * 12;
  return utcDay(y, m, Math.min(p.d, daysInMonth(y, m))) + (ms - startOfDay(ms));
}

/** Whole calendar months from b to a, truncated toward zero. */
export function monthsBetween(a: number, b: number): number {
  const pa = parts(a);
  const pb = parts(b);
  let months = pa.y * 12 + pa.m - (pb.y * 12 + pb.m);
  const inA = a - utcDay(pa.y, pa.m, 1);
  const inB = b - utcDay(pb.y, pb.m, 1);
  if (months > 0 && inA < inB) months--;
  else if (months < 0 && inA > inB) months++;
  return months;
}

/** ISO 8601 week number. */
export function isoWeek(ms: number): number {
  const day = startOfDay(ms);
  const dow = (parts(day).dow + 6) % 7; // Monday 0
  const thursday = day + (3 - dow) * DAY_MS;
  const yearStart = utcDay(parts(thursday).y, 0, 1);
  return 1 + Math.floor((thursday - yearStart) / (7 * DAY_MS));
}

function pad(n: number, w = 2): string {
  const s = String(Math.abs(n)).padStart(w, "0");
  return n < 0 ? `-${s}` : s;
}

const DATE_TOKENS = ["YYYY", "MMM", "ddd", "MM", "DD", "HH", "mm"] as const;

/** Formats with the tokens YYYY MM DD HH mm ddd MMM; anything else is literal. */
export function formatDatePattern(ms: number, pattern: string): string {
  const p = parts(ms);
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const tok = DATE_TOKENS.find((t) => pattern.startsWith(t, i));
    if (tok === undefined) {
      out += pattern[i];
      i++;
      continue;
    }
    switch (tok) {
      case "YYYY":
        out += pad(p.y, 4);
        break;
      case "MMM":
        out += MONTHS[p.m];
        break;
      case "ddd":
        out += WEEKDAYS[p.dow];
        break;
      case "MM":
        out += pad(p.m + 1);
        break;
      case "DD":
        out += pad(p.d);
        break;
      case "HH":
        out += pad(p.h);
        break;
      case "mm":
        out += pad(p.mi);
        break;
    }
    i += tok.length;
    if (out.length > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
  }
  return out;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** Parses YYYY-MM-DD with an optional time and offset; null when it is not one. */
export function parseIso(s: string): DateValue | null {
  if (s.length > 40) return null;
  const m = ISO.exec(s.trim());
  if (m === null) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  if (mo < 0 || mo > 11 || d < 1 || d > daysInMonth(y, mo)) return null;
  if (m[4] === undefined) return { t: "date", start: utcDay(y, mo, d), end: null, time: false };
  const [h, mi, sec] = [Number(m[4]), Number(m[5]), Number(m[6] ?? "0")];
  if (h > 23 || mi > 59 || sec > 59) return null;
  const zone = m[8];
  if (zone !== undefined && zone !== "Z" && (Number(zone.slice(1, 3)) > 14 || Number(zone.slice(4, 6)) > 59)) return null;
  const frac = m[7] === undefined ? 0 : Number(m[7].padEnd(3, "0"));
  let offset = 0;
  const z = m[8];
  if (z !== undefined && z !== "Z") {
    const sign = z[0] === "-" ? -1 : 1;
    offset = sign * (Number(z.slice(1, 3)) * 60 + Number(z.slice(4, 6))) * 60_000;
  }
  return { t: "date", start: utcDay(y, mo, d) + ((h * 60 + mi) * 60 + sec) * 1000 + frac - offset, end: null, time: true };
}

function formatOneDate(ms: number, time: boolean): string {
  return formatDatePattern(ms, time ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD");
}

/** The plain text of a value, as `format()` and text concatenation write it. */
export function format(v: Value): string {
  switch (v.t) {
    case "empty":
      return "";
    case "number":
      return String(v.v);
    case "text":
      return v.v;
    case "boolean":
      return v.v ? "true" : "false";
    case "date":
      return v.end === null ? formatOneDate(v.start, v.time) : `${formatOneDate(v.start, v.time)} → ${formatOneDate(v.end, v.time)}`;
    case "person":
      return v.name;
    case "page":
      return v.title;
    case "list": {
      let out = "";
      for (const [i, item] of v.items.entries()) {
        out += (i === 0 ? "" : ", ") + format(item);
        if (out.length > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
      }
      return out;
    }
  }
}
