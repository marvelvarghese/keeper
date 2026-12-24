// A database's columns as the fields of a Zap, and its rows' values as what a
// Zap reads. A field's key is the property's id, so renaming a column breaks
// no Zap; its label is the column's name.

import { KeeperProblem, call, inWorkspace, type Keeper, type Workspace } from "./client.js";

export interface Property {
  id: string;
  name: string;
  type: string;
  config?: { options?: Array<{ id: string; name: string }> };
}

export interface Database {
  id: string;
  title: string;
  properties: Property[];
}

export interface Field {
  key: string;
  label: string;
  type: "string" | "text" | "number" | "boolean" | "datetime";
  /** The option's id to its name. */
  choices?: Record<string, string>;
  /** Takes several values. */
  list?: boolean;
  help?: string;
}

const WRITABLE: Record<string, Field["type"]> = {
  text: "text",
  number: "number",
  select: "string",
  multi_select: "string",
  status: "string",
  date: "datetime",
  checkbox: "boolean",
  url: "string",
  email: "string",
  phone: "string",
};

/** Beside the writable ones, what a row shows. People, files and relations are ids of things a Zap cannot open, so they are left out. */
const READABLE: Record<string, Field["type"]> = { ...WRITABLE, created_time: "datetime", last_edited_time: "datetime", rollup: "string", formula: "string" };

const TITLE = "title";

export async function getDatabase(keeper: Keeper, workspace: Workspace, databaseId: string): Promise<Database> {
  return (await call<{ database: Database }>(keeper, "GET", inWorkspace(workspace, `/databases/${encodeURIComponent(databaseId)}`))).database;
}

const choicesOf = (property: Property): Record<string, string> | undefined =>
  property.config?.options && property.type !== "text" ? Object.fromEntries(property.config.options.map((o) => [o.id, o.name])) : undefined;

/** What "Add row" asks for: the row's name, then the columns a value can be written to. */
export function inputFields(database: Database): Field[] {
  return [
    { key: TITLE, label: "Name", type: "string", help: "The row's title." },
    ...database.properties
      .filter((p) => p.type in WRITABLE)
      .map((p): Field => {
        const choices = choicesOf(p);
        return {
          key: p.id,
          label: p.name,
          type: WRITABLE[p.type]!,
          ...(choices ? { choices } : {}),
          ...(p.type === "multi_select" ? { list: true } : {}),
        };
      }),
  ];
}

/** What a row has to give, for the labels of a trigger's fields. */
export function outputFields(database: Database): Field[] {
  return database.properties
    .filter((p) => p.type in READABLE)
    .flatMap((p): Field[] => {
      const field: Field = { key: p.id, label: p.name, type: READABLE[p.type]!, ...(p.type === "multi_select" ? { list: true } : {}) };
      return p.type === "date" ? [field, { key: `${p.id}_end`, label: `${p.name} (end)`, type: "datetime" }] : [field];
    });
}

const YES = new Set(["true", "yes", "y", "on", "1"]);
const NO = new Set(["false", "no", "n", "off", "0"]);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** With its offset: without one, whose clock is meant would be a guess. */
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** An option by its id or, since a Zap often brings a word from elsewhere, its name. */
function findOption(property: Property, value: string): string | undefined {
  const options = property.config?.options ?? [];
  const wanted = value.trim().toLowerCase();
  return (options.find((o) => o.id === value.trim()) ?? options.find((o) => o.name.trim().toLowerCase() === wanted))?.id;
}

function optionOf(property: Property, value: string): string {
  const options = property.config?.options ?? [];
  const found = findOption(property, value);
  if (!found) throw new KeeperProblem("refused", `"${property.name}" has no option "${value}". It has: ${options.map((o) => o.name).join(", ") || "none"}.`);
  return found;
}

/** One value that is an option as it stands, commas and all, or several with commas between them. */
function optionsOf(property: Property, value: string): string[] {
  const whole = findOption(property, value);
  return whole ? [whole] : value.split(",").filter((v) => v.trim() !== "").map((v) => optionOf(property, v));
}

function toValue(property: Property, raw: unknown): unknown {
  const text = typeof raw === "string" ? raw : String(raw);
  switch (property.type) {
    case "number": {
      const n = typeof raw === "number" ? raw : Number(text.trim());
      if (!Number.isFinite(n)) throw new KeeperProblem("refused", `"${property.name}" must be a number, not "${text}".`);
      return n;
    }
    case "checkbox": {
      if (typeof raw === "boolean") return raw;
      const word = text.trim().toLowerCase();
      if (YES.has(word)) return true;
      if (NO.has(word)) return false;
      throw new KeeperProblem("refused", `"${property.name}" must be true or false, not "${text}".`);
    }
    case "date": {
      const said = text.trim();
      const at = new Date(said.replace(/([+-]\d{2})(\d{2})$/, (whole, h: string, m: string) => (INSTANT_RE.test(said) ? `${h}:${m}` : whole)));
      const real = !Number.isNaN(at.getTime());
      // 31 February rolls over to March in some engines.
      if (DAY_RE.test(said) && real && at.toISOString().startsWith(said)) return { start: said };
      if (INSTANT_RE.test(said) && real) return { start: at.toISOString(), time: true };
      throw new KeeperProblem("refused", `"${property.name}" must be a date such as 2026-12-24, or a time such as 2026-12-24T09:00:00Z, not "${text}".`);
    }
    case "select":
    case "status":
      return optionOf(property, text);
    case "multi_select":
      return [...new Set((Array.isArray(raw) ? raw.map(String) : [text]).flatMap((v) => optionsOf(property, v)))];
    default:
      return text;
  }
}

/** The fields of a Zap as a new row's title and values. An empty field is left out; one of a column that is gone is refused. */
export function rowOf(database: Database, input: Readonly<Record<string, unknown>>): { title: string; values: Record<string, unknown> } {
  const values: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (key === TITLE || raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0)) continue;
    const property = database.properties.find((p) => p.id === key);
    if (!property || !(property.type in WRITABLE)) {
      throw new KeeperProblem("refused", `The database "${database.title}" has no column for one of this step's fields. Open the step and refresh its fields.`);
    }
    // Blank is nothing to a column that is not text.
    if (typeof raw === "string" && raw.trim() === "" && property.type !== "text") continue;
    values[key] = toValue(property, raw);
  }
  return { title: input[TITLE] === undefined || input[TITLE] === null ? "" : String(input[TITLE]), values };
}

/** A row's values by the keys of `outputFields`: an option by its name, a date by its start and end. */
export function readable(database: Database, values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const property of database.properties) {
    if (!(property.type in READABLE)) continue;
    const value = values[property.id] ?? null;
    const names = new Map((property.config?.options ?? []).map((o) => [o.id, o.name]));
    if (property.type === "date") {
      const date = value as { start?: string; end?: string | null } | null;
      out[property.id] = date?.start ?? null;
      out[`${property.id}_end`] = date?.end ?? null;
    } else if (property.type === "select" || property.type === "status") {
      out[property.id] = typeof value === "string" ? (names.get(value) ?? null) : null;
    } else if (property.type === "multi_select") {
      out[property.id] = Array.isArray(value) ? value.flatMap((id) => names.get(String(id)) ?? []) : [];
    } else if (property.type === "checkbox") {
      out[property.id] = value === true;
    } else {
      // A formula or a rollup may give a date.
      const date = value as { start?: unknown } | null;
      out[property.id] = typeof date === "object" && typeof date?.start === "string" ? date.start : value;
    }
  }
  return out;
}
