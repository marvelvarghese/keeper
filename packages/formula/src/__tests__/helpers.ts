import { compile, evaluate, T, type Schema, type Value } from "../index.js";

export const NOW = Date.UTC(2026, 11, 22, 15, 30);

export const SCHEMA: Schema = {
  properties: [
    { id: "p_num", name: "Budget", type: T.number },
    { id: "p_name", name: "Name", type: T.text },
    { id: "p_due", name: "Due", type: T.date },
    { id: "p_done", name: "Done", type: T.boolean },
    { id: "p_tags", name: "Tags", type: T.list(T.text) },
    { id: "p_people", name: "Assignee", type: T.list(T.person) },
    { id: "p_rel", name: "Project", type: T.list(T.page) },
    { id: "p_scores", name: "Scores", type: T.list(T.number) },
    { id: "p_empty", name: "Blank", type: T.number },
    { id: "p_vol", name: "Age", type: T.number, volatile: true },
  ],
};

export const ROW: Record<string, Value> = {
  p_num: { t: "number", v: 1200 },
  p_name: { t: "text", v: "Launch plan" },
  p_due: { t: "date", start: Date.UTC(2026, 11, 24), end: null, time: false },
  p_done: { t: "boolean", v: false },
  p_tags: {
    t: "list",
    items: [
      { t: "text", v: "b" },
      { t: "text", v: "a" },
      { t: "text", v: "b" },
    ],
  },
  p_people: { t: "list", items: [{ t: "person", id: "usr_1", name: "Ada", email: "ada@example.com" }] },
  p_rel: { t: "list", items: [{ t: "page", id: "pg_1", title: "Keeper" }] },
  p_scores: {
    t: "list",
    items: [
      { t: "number", v: 3 },
      { t: "number", v: 1 },
      { t: "number", v: 2 },
      { t: "number", v: 10 },
    ],
  },
};

/** A value as plain JS: dates as ISO strings, people and pages by name. */
export function plain(v: Value): unknown {
  switch (v.t) {
    case "empty":
      return null;
    case "number":
    case "text":
    case "boolean":
      return v.v;
    case "date": {
      const iso = (ms: number) => (v.time ? new Date(ms).toISOString() : new Date(ms).toISOString().slice(0, 10));
      return v.end === null ? iso(v.start) : [iso(v.start), iso(v.end)];
    }
    case "person":
      return v.name;
    case "page":
      return v.title;
    case "list":
      return v.items.map(plain);
  }
}

export function run(src: string, row: Record<string, Value> = ROW) {
  const c = compile(src, SCHEMA);
  if (!c.ok) throw new Error(`${c.error.code}: ${c.error.message}`);
  return evaluate(c.value, row, { now: NOW });
}

/** The plain result of a formula; throws if it does not compile. */
export function val(src: string, row?: Record<string, Value>): unknown {
  return plain(run(src, row).value);
}

/** The error code of a formula that compiles but fails when it runs. */
export function runError(src: string): string | null {
  return run(src).error;
}

/** The compile error code, or null. */
export function compileError(src: string): string | null {
  const c = compile(src, SCHEMA);
  return c.ok ? null : c.error.code;
}
