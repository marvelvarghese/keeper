/**
 * The allow-list of functions (design §1.5). Each entry types its arguments
 * for `check` and runs over values for `evaluate`. A name not here is a parse
 * error; the ones in `UNSUPPORTED` say why.
 */
import { FormulaFault, LIMITS, T, typeName, type DateValue, type FType, type Value } from "./types.js";
import {
  DAY_MS,
  EMPTY,
  addMonths,
  asBool,
  asDate,
  asList,
  asNum,
  asText,
  bool,
  compare,
  date,
  equals,
  format,
  formatDatePattern,
  isEmpty,
  isoWeek,
  keyOf,
  list,
  monthsBetween,
  num,
  parseIso,
  parts,
  startOfDay,
  text,
  weight,
} from "./values.js";

export interface Ctx {
  /** Counts evaluation steps; throws `step_limit` past the budget. */
  tick(n: number): void;
  /** Epoch milliseconds for now() and today(). */
  now: number;
}

export type FnGroup = "logic" | "text" | "number" | "date" | "list" | "person";

export interface FnDef {
  name: string;
  group: FnGroup;
  /** One line for the editor's function list. */
  signature: string;
  min: number;
  max: number;
  /** now() and today(). */
  volatile?: boolean;
  /** if and ifs: the evaluator runs only the branch taken. */
  lazy?: boolean;
  type(args: FType[], at: number[]): FType;
  run(args: Value[], ctx: Ctx): Value;
}

// ── typing helpers ──────────────────────────────────────────────────────────

type Want = "number" | "text" | "boolean" | "date" | "person" | "page" | "list";

function fits(t: FType, k: Want): boolean {
  return t.k === k || t.k === "any" || t.k === "empty";
}

function need(fn: string, t: FType | undefined, k: Want | Want[], at: number | undefined): void {
  if (t === undefined) return;
  const ks = Array.isArray(k) ? k : [k];
  if (!ks.some((x) => fits(t, x))) {
    throw new FormulaFault("type_mismatch", `${fn}() expects ${ks.join(" or ")}, not ${typeName(t)}`, at ?? 0);
  }
}

/** The common type of two, or null when they cannot meet. */
export function unify(a: FType, b: FType): FType | null {
  if (a.k === "empty" || a.k === "any") return b.k === "empty" ? a : b;
  if (b.k === "empty" || b.k === "any") return a;
  if (a.k === "list" && b.k === "list") {
    const of = unify(a.of, b.of);
    return of === null ? null : T.list(of);
  }
  return a.k === b.k ? a : null;
}

function unifyAll(fn: string, ts: FType[], at: number[]): FType {
  let out: FType = T.empty;
  ts.forEach((t, i) => {
    const u = unify(out, t);
    if (u === null) throw new FormulaFault("type_mismatch", `${fn}() needs results of one type, not ${typeName(out)} and ${typeName(t)}`, at[i] ?? 0);
    out = u;
  });
  return out;
}

function elemOf(t: FType): FType {
  return t.k === "list" ? t.of : T.any;
}

/** A function whose arguments each take one kind and whose result is fixed. */
function simple(params: Array<Want | Want[] | "any">, ret: FType): FnDef["type"] {
  return (args, at) => {
    args.forEach((t, i) => {
      const p = params[Math.min(i, params.length - 1)];
      if (p !== undefined && p !== "any") need(current, t, p, at[i]);
    });
    return ret;
  };
}

// The name of the function being typed, for messages from `simple`.
let current = "";

// ── runtime helpers ─────────────────────────────────────────────────────────

function d(v: Value): DateValue | null {
  return asDate(v);
}

function divide(a: number, b: number): Value {
  if (b === 0) throw new FormulaFault("div_zero", "Division by zero");
  return num(a / b);
}

/** Numbers from arguments that are numbers or lists of numbers; empties skipped. */
function numbers(args: Value[], ctx: Ctx): number[] {
  const out: number[] = [];
  for (const a of args) {
    const items = a.t === "list" ? a.items : [a];
    ctx.tick(items.length);
    for (const v of items) {
      const n = asNum(v);
      if (n !== null) out.push(n);
    }
  }
  return out;
}

function numbersType(fn: string): FnDef["type"] {
  return (args, at) => {
    args.forEach((t, i) => {
      if (t.k === "list") need(fn, t.of, "number", at[i]);
      else need(fn, t, ["number", "list"], at[i]);
    });
    return T.number;
  };
}

function median(xs: number[]): Value {
  if (xs.length === 0) return EMPTY;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return num(s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2);
}

type Unit = "years" | "quarters" | "months" | "weeks" | "days" | "hours" | "minutes";
const UNITS: ReadonlyMap<string, Unit> = new Map(Object.entries({
  year: "years",
  years: "years",
  quarter: "quarters",
  quarters: "quarters",
  month: "months",
  months: "months",
  week: "weeks",
  weeks: "weeks",
  day: "days",
  days: "days",
  hour: "hours",
  hours: "hours",
  minute: "minutes",
  minutes: "minutes",
}) as Array<[string, Unit]>);
const UNIT_MS: Partial<Record<Unit, number>> = { weeks: 7 * DAY_MS, days: DAY_MS, hours: 3_600_000, minutes: 60_000 };

function unit(v: Value): Unit {
  const u = UNITS.get(asText(v));
  if (u === undefined) throw new FormulaFault("invalid_argument", `Unknown unit “${asText(v).slice(0, 20)}”: use years, quarters, months, weeks, days, hours or minutes`);
  return u;
}

function shift(ms: number, n: number, u: Unit): number {
  if (u === "years") return addMonths(ms, n * 12);
  if (u === "quarters") return addMonths(ms, n * 3);
  if (u === "months") return addMonths(ms, n);
  return ms + n * (UNIT_MS[u] as number);
}

function dateAdd(args: Value[], sign: number): Value {
  const dv = d(args[0] as Value);
  const n = asNum(args[1] as Value);
  const u = unit(args[2] as Value);
  if (dv === null || n === null) return EMPTY;
  const time = dv.time || u === "hours" || u === "minutes" || ((u === "days" || u === "weeks") && !Number.isInteger(n));
  return date(shift(dv.start, sign * n, u), dv.end === null ? null : shift(dv.end, sign * n, u), time);
}

/** Rounds half away from zero, in decimal (1.005 → 1.01); past 2^53 a number is already whole. */
function roundHalfAway(x: number, places: number): number {
  const a = Math.abs(x);
  if (a * 10 ** places >= 2 ** 53) return x;
  const s = String(a);
  const r = s.includes("e") ? Math.round(a * 10 ** places) / 10 ** places : Number(`${Math.round(Number(`${s}e${places}`))}e-${places}`);
  return Math.sign(x) * r;
}

const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function clampIndex(i: number, len: number): number {
  const n = Math.trunc(i);
  return n < 0 ? Math.max(0, len + n) : Math.min(n, len);
}

/** Builds text piece by piece, failing as soon as it passes the limit. */
function joinText(parts: string[]): Value {
  let out = "";
  for (const p of parts) {
    if (out.length + p.length > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
    out += p;
  }
  return text(out);
}

function replaceAllLiteral(s: string, find: string, w: string): Value {
  if (find === "") return text(s);
  const pieces: string[] = [];
  let i = 0;
  for (;;) {
    const j = s.indexOf(find, i);
    if (j < 0) break;
    pieces.push(s.slice(i, j), w);
    i = j + find.length;
  }
  pieces.push(s.slice(i));
  return joinText(pieces);
}

// ── the table ───────────────────────────────────────────────────────────────

const defs: FnDef[] = [
  // logic
  {
    name: "if",
    group: "logic",
    signature: "if(condition, then, else)",
    min: 3,
    max: 3,
    lazy: true,
    type: (a, at) => {
      need("if", a[0], "boolean", at[0]);
      return unifyAll("if", [a[1] as FType, a[2] as FType], [at[1] ?? 0, at[2] ?? 0]);
    },
    run: () => EMPTY, // lazy: the evaluator runs it
  },
  {
    name: "ifs",
    group: "logic",
    signature: "ifs(condition, value, …, else)",
    min: 3,
    max: 99,
    lazy: true,
    type: (a, at) => {
      if (a.length % 2 === 0) throw new FormulaFault("arity", "ifs() takes pairs of condition and value, then an else value", at[a.length - 1] ?? 0);
      const results: FType[] = [];
      const ats: number[] = [];
      a.forEach((t, i) => {
        if (i % 2 === 0 && i < a.length - 1) need("ifs", t, "boolean", at[i]);
        else {
          results.push(t);
          ats.push(at[i] ?? 0);
        }
      });
      return unifyAll("ifs", results, ats);
    },
    run: () => EMPTY,
  },
  { name: "empty", group: "logic", signature: "empty(value)", min: 1, max: 1, type: () => T.boolean, run: ([v]) => bool(isEmpty(v as Value)) },
  { name: "not", group: "logic", signature: "not(boolean)", min: 1, max: 1, type: simple(["boolean"], T.boolean), run: ([v]) => bool(!asBool(v as Value)) },

  // text
  {
    name: "length",
    group: "text",
    signature: "length(text or list)",
    min: 1,
    max: 1,
    type: simple([["text", "list"]], T.number),
    run: ([v]) => num((v as Value).t === "list" ? asList(v as Value).length : asText(v as Value).length),
  },
  {
    name: "concat",
    group: "text",
    signature: "concat(text, text, …) or concat(list, list, …)",
    min: 1,
    max: 99,
    type: (a, at) => {
      a.forEach((t, i) => need("concat", t, ["text", "list"], at[i]));
      return unifyAll("concat", a, at);
    },
    run: (args, ctx) => {
      if (args.some((v) => v.t === "list")) {
        const items: Value[] = [];
        for (const v of args) {
          const xs = asList(v);
          ctx.tick(xs.length);
          if (items.length + xs.length > LIMITS.listItems) throw new FormulaFault("list_too_long", `A list holds at most ${LIMITS.listItems} items`);
          items.push(...xs);
        }
        return list(items);
      }
      return joinText(args.map(asText));
    },
  },
  {
    name: "join",
    group: "text",
    signature: "join(list, separator)",
    min: 2,
    max: 2,
    type: simple(["list", "text"], T.text),
    run: ([l, sep], ctx) => {
      const items = asList(l as Value);
      ctx.tick(items.length);
      const s = asText(sep as Value);
      return joinText(items.flatMap((v, i) => (i === 0 ? [format(v)] : [s, format(v)])));
    },
  },
  {
    name: "contains",
    group: "text",
    signature: "contains(text, search)",
    min: 2,
    max: 2,
    type: (a, at) => {
      need("contains", a[0], ["text", "list"], at[0]);
      if ((a[0] as FType).k !== "list") need("contains", a[1], "text", at[1]);
      return T.boolean;
    },
    run: ([h, n], ctx) => {
      if ((h as Value).t === "list") {
        const items = asList(h as Value);
        ctx.tick(weight(h as Value) + weight(n as Value));
        return bool(items.some((x) => equals(x, n as Value)));
      }
      return bool(asText(h as Value).includes(asText(n as Value)));
    },
  },
  { name: "lower", group: "text", signature: "lower(text)", min: 1, max: 1, type: simple(["text"], T.text), run: ([v]) => text(asText(v as Value).toLowerCase()) },
  { name: "upper", group: "text", signature: "upper(text)", min: 1, max: 1, type: simple(["text"], T.text), run: ([v]) => text(asText(v as Value).toUpperCase()) },
  { name: "trim", group: "text", signature: "trim(text)", min: 1, max: 1, type: simple(["text"], T.text), run: ([v]) => text(asText(v as Value).trim()) },
  {
    name: "replace",
    group: "text",
    signature: "replace(text, find, with) — the first match, literally",
    min: 3,
    max: 3,
    type: simple(["text"], T.text),
    run: ([s, f, w]) => {
      const src = asText(s as Value);
      const find = asText(f as Value);
      const j = find === "" ? -1 : src.indexOf(find);
      return j < 0 ? text(src) : joinText([src.slice(0, j), asText(w as Value), src.slice(j + find.length)]);
    },
  },
  {
    name: "replaceAll",
    group: "text",
    signature: "replaceAll(text, find, with) — every match, literally",
    min: 3,
    max: 3,
    type: simple(["text"], T.text),
    run: ([s, f, w], ctx) => {
      ctx.tick(asText(s as Value).length);
      return replaceAllLiteral(asText(s as Value), asText(f as Value), asText(w as Value));
    },
  },
  {
    name: "substring",
    group: "text",
    signature: "substring(text, start, end?)",
    min: 2,
    max: 3,
    type: simple(["text", "number", "number"], T.text),
    run: ([s, a, b]) => {
      const src = asText(s as Value);
      const start = asNum(a as Value) ?? 0;
      const end = b === undefined ? src.length : (asNum(b) ?? src.length);
      return text(src.substring(clampIndex(start, src.length), clampIndex(end, src.length)));
    },
  },
  { name: "startsWith", group: "text", signature: "startsWith(text, prefix)", min: 2, max: 2, type: simple(["text"], T.boolean), run: ([s, p]) => bool(asText(s as Value).startsWith(asText(p as Value))) },
  { name: "endsWith", group: "text", signature: "endsWith(text, suffix)", min: 2, max: 2, type: simple(["text"], T.boolean), run: ([s, p]) => bool(asText(s as Value).endsWith(asText(p as Value))) },
  {
    name: "repeat",
    group: "text",
    signature: "repeat(text, times) — at most 100",
    min: 2,
    max: 2,
    type: simple(["text", "number"], T.text),
    run: ([s, n], ctx) => {
      const times = Math.trunc(asNum(n as Value) ?? 0);
      if (times < 0 || times > LIMITS.repeat) throw new FormulaFault("invalid_argument", `repeat() repeats 0 to ${LIMITS.repeat} times`);
      const src = asText(s as Value);
      ctx.tick(times);
      if (src.length * times > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
      return text(src.repeat(times));
    },
  },
  { name: "format", group: "text", signature: "format(value) — as text", min: 1, max: 1, type: () => T.text, run: ([v]) => text(format(v as Value)) },
  {
    name: "toNumber",
    group: "text",
    signature: "toNumber(value)",
    min: 1,
    max: 1,
    type: simple([["text", "number", "boolean", "date"]], T.number),
    run: ([v]) => {
      const x = v as Value;
      if (x.t === "number") return x;
      if (x.t === "boolean") return num(x.v ? 1 : 0);
      if (x.t === "date") return num(x.start);
      const s = asText(x).trim();
      return s.length > 400 || !DECIMAL.test(s) ? EMPTY : num(Number(s));
    },
  },

  // number
  ...(
    [
      ["add", "add(a, b)", (a: number, b: number) => num(a + b)],
      ["subtract", "subtract(a, b)", (a: number, b: number) => num(a - b)],
      ["multiply", "multiply(a, b)", (a: number, b: number) => num(a * b)],
      ["divide", "divide(a, b)", divide],
      ["mod", "mod(a, b)", (a: number, b: number) => (b === 0 ? divide(a, b) : num(a % b))],
      ["pow", "pow(base, exponent)", (a: number, b: number) => num(a ** b)],
    ] as Array<[string, string, (a: number, b: number) => Value]>
  ).map(
    ([name, signature, f]): FnDef => ({
      name,
      group: "number",
      signature,
      min: 2,
      max: 2,
      type: simple(["number"], T.number),
      run: ([a, b]) => {
        const x = asNum(a as Value);
        const y = asNum(b as Value);
        return x === null || y === null ? EMPTY : f(x, y);
      },
    }),
  ),
  {
    name: "round",
    group: "number",
    signature: "round(number, places?)",
    min: 1,
    max: 2,
    type: simple(["number"], T.number),
    run: ([a, p]) => {
      const x = asNum(a as Value);
      if (x === null) return EMPTY;
      const places = Math.max(0, Math.min(10, Math.trunc(p === undefined ? 0 : (asNum(p) ?? 0))));
      return num(roundHalfAway(x, places));
    },
  },
  ...(
    [
      ["floor", Math.floor],
      ["ceil", Math.ceil],
      ["abs", Math.abs],
      ["sqrt", Math.sqrt],
      ["sign", Math.sign],
    ] as Array<[string, (x: number) => number]>
  ).map(
    ([name, f]): FnDef => ({
      name,
      group: "number",
      signature: `${name}(number)`,
      min: 1,
      max: 1,
      type: simple(["number"], T.number),
      run: ([a]) => {
        const x = asNum(a as Value);
        return x === null ? EMPTY : num(f(x));
      },
    }),
  ),
  ...(
    [
      ["min", (xs: number[]) => (xs.length === 0 ? EMPTY : num(xs.reduce((a, b) => Math.min(a, b))))],
      ["max", (xs: number[]) => (xs.length === 0 ? EMPTY : num(xs.reduce((a, b) => Math.max(a, b))))],
      ["sum", (xs: number[]) => num(xs.reduce((a, b) => a + b, 0))],
      ["mean", (xs: number[]) => (xs.length === 0 ? EMPTY : num(xs.reduce((a, b) => a + b, 0) / xs.length))],
      ["median", median],
    ] as Array<[string, (xs: number[]) => Value]>
  ).map(
    ([name, f]): FnDef => ({
      name,
      group: "number",
      signature: `${name}(number or list, …)`,
      min: 1,
      max: 99,
      type: numbersType(name),
      run: (args, ctx) => f(numbers(args, ctx)),
    }),
  ),

  // date
  { name: "now", group: "date", signature: "now()", min: 0, max: 0, volatile: true, type: () => T.date, run: (_a, ctx) => date(ctx.now, null, true) },
  { name: "today", group: "date", signature: "today()", min: 0, max: 0, volatile: true, type: () => T.date, run: (_a, ctx) => date(startOfDay(ctx.now)) },
  { name: "dateAdd", group: "date", signature: "dateAdd(date, amount, unit)", min: 3, max: 3, type: simple(["date", "number", "text"], T.date), run: (a) => dateAdd(a, 1) },
  { name: "dateSubtract", group: "date", signature: "dateSubtract(date, amount, unit)", min: 3, max: 3, type: simple(["date", "number", "text"], T.date), run: (a) => dateAdd(a, -1) },
  {
    name: "dateBetween",
    group: "date",
    signature: "dateBetween(a, b, unit) — a minus b",
    min: 3,
    max: 3,
    type: simple(["date", "date", "text"], T.number),
    run: ([a, b, u]) => {
      const x = d(a as Value);
      const y = d(b as Value);
      const un = unit(u as Value);
      if (x === null || y === null) return EMPTY;
      if (un === "years") return num(Math.trunc(monthsBetween(x.start, y.start) / 12));
      if (un === "quarters") return num(Math.trunc(monthsBetween(x.start, y.start) / 3));
      if (un === "months") return num(monthsBetween(x.start, y.start));
      return num(Math.trunc((x.start - y.start) / (UNIT_MS[un] as number)));
    },
  },
  {
    name: "dateStart",
    group: "date",
    signature: "dateStart(date)",
    min: 1,
    max: 1,
    type: simple(["date"], T.date),
    run: ([a]) => {
      const x = d(a as Value);
      return x === null ? EMPTY : date(x.start, null, x.time);
    },
  },
  {
    name: "dateEnd",
    group: "date",
    signature: "dateEnd(date)",
    min: 1,
    max: 1,
    type: simple(["date"], T.date),
    run: ([a]) => {
      const x = d(a as Value);
      return x === null ? EMPTY : date(x.end ?? x.start, null, x.time);
    },
  },
  {
    name: "dateRange",
    group: "date",
    signature: "dateRange(start, end)",
    min: 2,
    max: 2,
    type: simple(["date"], T.date),
    run: ([a, b]) => {
      const x = d(a as Value);
      const y = d(b as Value);
      if (x === null || y === null) return EMPTY;
      const end = y.end ?? y.start;
      return date(Math.min(x.start, end), Math.max(x.start, end), x.time || y.time);
    },
  },
  {
    name: "formatDate",
    group: "date",
    signature: "formatDate(date, pattern) — YYYY MM DD HH mm ddd MMM",
    min: 2,
    max: 2,
    type: simple(["date", "text"], T.text),
    run: ([a, p]) => {
      const x = d(a as Value);
      return x === null ? EMPTY : text(formatDatePattern(x.start, asText(p as Value)));
    },
  },
  {
    name: "parseDate",
    group: "date",
    signature: "parseDate(text) — ISO 8601",
    min: 1,
    max: 1,
    type: simple(["text"], T.date),
    run: ([a]) => parseIso(asText(a as Value)) ?? EMPTY,
  },
  ...(
    [
      ["year", "year(date)", (ms: number) => parts(ms).y],
      ["month", "month(date) — 1 to 12", (ms: number) => parts(ms).m + 1],
      ["day", "day(date) — day of the month", (ms: number) => parts(ms).d],
      ["week", "week(date) — ISO week", isoWeek],
      ["hour", "hour(date)", (ms: number) => parts(ms).h],
      ["minute", "minute(date)", (ms: number) => parts(ms).mi],
      ["timestamp", "timestamp(date) — milliseconds", (ms: number) => ms],
    ] as Array<[string, string, (ms: number) => number]>
  ).map(
    ([name, signature, f]): FnDef => ({
      name,
      group: "date",
      signature,
      min: 1,
      max: 1,
      type: simple(["date"], T.number),
      run: ([a]) => {
        const x = d(a as Value);
        return x === null ? EMPTY : num(f(x.start));
      },
    }),
  ),
  {
    name: "fromTimestamp",
    group: "date",
    signature: "fromTimestamp(milliseconds)",
    min: 1,
    max: 1,
    type: simple(["number"], T.date),
    run: ([a]) => {
      const n = asNum(a as Value);
      return n === null ? EMPTY : date(n, null, true);
    },
  },

  // list
  {
    name: "at",
    group: "list",
    signature: "at(list, index) — from 0; negative counts from the end",
    min: 2,
    max: 2,
    type: (a, at) => {
      need("at", a[0], "list", at[0]);
      need("at", a[1], "number", at[1]);
      return elemOf(a[0] as FType);
    },
    run: ([l, i]) => {
      const items = asList(l as Value);
      const n = asNum(i as Value);
      if (n === null) return EMPTY;
      const k = Math.trunc(n) < 0 ? items.length + Math.trunc(n) : Math.trunc(n);
      return items[k] ?? EMPTY;
    },
  },
  { name: "first", group: "list", signature: "first(list)", min: 1, max: 1, type: (a, at) => (need("first", a[0], "list", at[0]), elemOf(a[0] as FType)), run: ([l]) => asList(l as Value)[0] ?? EMPTY },
  {
    name: "last",
    group: "list",
    signature: "last(list)",
    min: 1,
    max: 1,
    type: (a, at) => (need("last", a[0], "list", at[0]), elemOf(a[0] as FType)),
    run: ([l]) => {
      const items = asList(l as Value);
      return items[items.length - 1] ?? EMPTY;
    },
  },
  {
    name: "slice",
    group: "list",
    signature: "slice(list, start, end?)",
    min: 2,
    max: 3,
    type: (a, at) => {
      need("slice", a[0], "list", at[0]);
      need("slice", a[1], "number", at[1]);
      need("slice", a[2], "number", at[2]);
      return a[0] as FType;
    },
    run: ([l, s, e], ctx) => {
      const items = asList(l as Value);
      ctx.tick(items.length);
      const start = clampIndex(asNum(s as Value) ?? 0, items.length);
      const end = e === undefined ? items.length : clampIndex(asNum(e) ?? items.length, items.length);
      return list(items.slice(start, end));
    },
  },
  {
    name: "unique",
    group: "list",
    signature: "unique(list)",
    min: 1,
    max: 1,
    type: (a, at) => (need("unique", a[0], "list", at[0]), a[0] as FType),
    run: ([l], ctx) => {
      const items = asList(l as Value);
      ctx.tick(weight(l as Value));
      const seen = new Set<string>();
      return list(
        items.filter((v) => {
          const k = keyOf(v);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        }),
      );
    },
  },
  {
    name: "includes",
    group: "list",
    signature: "includes(list, value)",
    min: 2,
    max: 2,
    type: (a, at) => (need("includes", a[0], "list", at[0]), T.boolean),
    run: ([l, v], ctx) => {
      const items = asList(l as Value);
      ctx.tick(weight(l as Value) + weight(v as Value));
      return bool(items.some((x) => equals(x, v as Value)));
    },
  },
  { name: "count", group: "list", signature: "count(list)", min: 1, max: 1, type: simple(["list"], T.number), run: ([l]) => num(asList(l as Value).length) },
  {
    name: "sort",
    group: "list",
    signature: "sort(list) — natural order",
    min: 1,
    max: 1,
    type: (a, at) => (need("sort", a[0], "list", at[0]), a[0] as FType),
    run: ([l], ctx) => {
      const items = asList(l as Value);
      // A comparison is far lighter than a node visit: a quarter of a step per comparison.
      ctx.tick(Math.ceil((weight(l as Value) * Math.log2(items.length + 1)) / 4));
      return list([...items].sort(compare));
    },
  },
  {
    name: "reverse",
    group: "list",
    signature: "reverse(list)",
    min: 1,
    max: 1,
    type: (a, at) => (need("reverse", a[0], "list", at[0]), a[0] as FType),
    run: ([l], ctx) => {
      const items = asList(l as Value);
      ctx.tick(items.length);
      return list([...items].reverse());
    },
  },
  {
    name: "flat",
    group: "list",
    signature: "flat(list) — one level",
    min: 1,
    max: 1,
    type: (a, at) => {
      need("flat", a[0], "list", at[0]);
      const of = elemOf(a[0] as FType);
      return T.list(of.k === "list" ? of.of : of);
    },
    run: ([l], ctx) => {
      const out: Value[] = [];
      for (const v of asList(l as Value)) {
        const xs = v.t === "list" ? v.items : [v];
        ctx.tick(xs.length);
        if (out.length + xs.length > LIMITS.listItems) throw new FormulaFault("list_too_long", `A list holds at most ${LIMITS.listItems} items`);
        out.push(...xs);
      }
      return list(out);
    },
  },

  // person and page
  {
    name: "name",
    group: "person",
    signature: "name(person)",
    min: 1,
    max: 1,
    type: simple(["person"], T.text),
    run: ([p]) => {
      const v = p as Value;
      if (v.t === "empty") return EMPTY;
      if (v.t !== "person") throw new FormulaFault("type_mismatch", "name() expects a person");
      return text(v.name);
    },
  },
  {
    name: "email",
    group: "person",
    signature: "email(person)",
    min: 1,
    max: 1,
    type: simple(["person"], T.text),
    run: ([p]) => {
      const v = p as Value;
      if (v.t === "empty") return EMPTY;
      if (v.t !== "person") throw new FormulaFault("type_mismatch", "email() expects a person");
      return text(v.email);
    },
  },
  {
    name: "title",
    group: "person",
    signature: "title(page)",
    min: 1,
    max: 1,
    type: simple(["page"], T.text),
    run: ([p]) => {
      const v = p as Value;
      if (v.t === "empty") return EMPTY;
      if (v.t !== "page") throw new FormulaFault("type_mismatch", "title() expects a related page");
      return text(v.title);
    },
  },
];

/** The allow-list, by name. */
export const FUNCTIONS: ReadonlyMap<string, FnDef> = new Map(
  defs.map((f) => {
    const type = f.type;
    return [
      f.name,
      {
        ...f,
        type: (args: FType[], at: number[]) => {
          current = f.name;
          return type(args, at);
        },
      },
    ];
  }),
);

/** Notion features this language leaves out, and why (design §1.5). */
export const UNSUPPORTED: ReadonlyMap<string, string> = new Map([
  ...["map", "filter", "find", "findIndex", "some", "every", "current", "index"].map((n): [string, string] => [n, `${n} is not supported: formulas have no lambdas; use a rollup`]),
  ["let", "let is not supported: formulas have no variables"],
  ["lets", "lets is not supported: formulas have no variables"],
  ...["test", "match"].map((n): [string, string] => [n, `${n} is not supported: formulas have no regular expressions`]),
  ...["style", "unstyle", "link", "id"].map((n): [string, string] => [n, `${n} is not supported`]),
]);

/** The function list the editor shows: name, group and one-line signature. */
export const CATALOG: ReadonlyArray<{ name: string; group: FnGroup; signature: string }> = defs.map(({ name, group, signature }) => ({ name, group, signature }));
