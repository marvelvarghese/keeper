// Button actions (keeper-blocks KB-6, design 2.6): what a button does when
// someone clicks it, as the person who clicks it. keeper-automation (KU)
// reuses this union for an automation's actions.
//
// A button's actions are stored as JSON in a block prop, which any member or
// agent who can edit the page can write, so they are input: `parseActions`
// is the one validator, used by the app before it runs them and by
// pages-worker before it stores a button an agent writes.

import type { DateValue, PropertyValue } from "./databases.js";
import type { PageBlockInput } from "./pages.js";

/** A value a button writes: a property value, or a token filled in at the click. */
// The runtime's WHATWG URL (workerd, browsers, Node); this package compiles
// without DOM types, so the part used is declared.
declare const URL: { new (input: string): { protocol: string; username: string; password: string; toString(): string } };

export type ActionValue = PropertyValue | ActionToken | ActionToken[];

/** `@today` (a date), `@now` (a date-time), `@me` (the person clicking, for a person property). */
export const ACTION_TOKENS = ["@today", "@now", "@me"] as const;
export type ActionToken = (typeof ACTION_TOKENS)[number];

export type Action =
  /** Insert blocks next to the button, as an ordinary edit. */
  | { type: "insert_blocks"; blocks: PageBlockInput[]; where: "below" | "above" }
  /** Add a row to a database (`pg_…`), optionally opening it. */
  | { type: "add_row"; databaseId: string; values: Record<string, ActionValue>; open: boolean }
  /** Set values on the row the button's page is (only on a database row's page). */
  | { type: "set_values"; values: Record<string, ActionValue> }
  /** Open a link: https only. */
  | { type: "open_url"; url: string };

export type ActionType = Action["type"];
export const ACTION_TYPES: readonly ActionType[] = ["insert_blocks", "add_row", "set_values", "open_url"];

/** The most JSON a button's actions may take. */
export const ACTIONS_MAX_BYTES = 8 * 1024;
/** The most actions one button runs. */
export const ACTIONS_MAX = 10;
/** The most blocks one insert_blocks action inserts, counting children, and how deep. */
export const INSERT_BLOCKS_MAX = 50;
export const INSERT_BLOCKS_MAX_DEPTH = 5;

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
const PROPERTY_ID_RE = /^prop_[0-9a-f]{32}$/;
/** The row's own title, which add_row and set_values may also set. */
export const TITLE_KEY = "title";

export type ParsedActions = { ok: true; actions: Action[] } | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isToken(v: unknown): v is ActionToken {
  return typeof v === "string" && (ACTION_TOKENS as readonly string[]).includes(v);
}

/** An https link with no credentials, or null. */
export function safeActionUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function isDateValue(v: unknown): v is DateValue {
  return isRecord(v) && typeof v.start === "string" && v.start.length <= 40 && (v.end === undefined || v.end === null || typeof v.end === "string") && (v.time === undefined || typeof v.time === "boolean");
}

function validValue(v: unknown): boolean {
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v === "string") return v.length <= 2000;
  if (Array.isArray(v)) return v.length <= 50 && v.every((x) => typeof x === "string" && x.length <= 200);
  return isDateValue(v);
}

function validValues(v: unknown): string | null {
  if (!isRecord(v)) return "values must be an object";
  const keys = Object.keys(v);
  if (keys.length > 50) return "at most 50 values";
  for (const key of keys) {
    if (key !== TITLE_KEY && !PROPERTY_ID_RE.test(key)) return `"${key}" is not a property id`;
    if (!validValue(v[key])) return `the value of "${key}" is not a property value`;
  }
  return null;
}

function countBlocks(blocks: unknown, depth: number): number | string {
  if (!Array.isArray(blocks)) return "blocks must be an array";
  if (depth > INSERT_BLOCKS_MAX_DEPTH) return `blocks nest at most ${INSERT_BLOCKS_MAX_DEPTH} deep`;
  let n = 0;
  for (const b of blocks) {
    if (!isRecord(b) || typeof b.type !== "string" || b.type.length === 0 || b.type.length > 40) return "every block needs a type";
    // A button may not plant another button or a synced reference: a click is an edit, not a way to copy one.
    if (b.type === "button" || b.type === "syncedBlock") return `a button cannot insert a ${b.type}`;
    n += 1;
    if (b.children !== undefined) {
      const inner = countBlocks(b.children, depth + 1);
      if (typeof inner === "string") return inner;
      n += inner;
    }
  }
  return n;
}

/** One action, checked, or why not. */
export function parseAction(raw: unknown): { ok: true; action: Action } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "an action must be an object" };
  switch (raw.type) {
    case "insert_blocks": {
      const n = countBlocks(raw.blocks, 1);
      if (typeof n === "string") return { ok: false, error: n };
      if (n === 0 || n > INSERT_BLOCKS_MAX) return { ok: false, error: `insert 1 to ${INSERT_BLOCKS_MAX} blocks` };
      const where = raw.where === "above" ? "above" : "below";
      return { ok: true, action: { type: "insert_blocks", blocks: raw.blocks as PageBlockInput[], where } };
    }
    case "add_row": {
      if (typeof raw.databaseId !== "string" || !PAGE_ID_RE.test(raw.databaseId)) return { ok: false, error: "databaseId must be a database's page id" };
      const values = raw.values ?? {};
      const err = validValues(values);
      if (err) return { ok: false, error: err };
      return { ok: true, action: { type: "add_row", databaseId: raw.databaseId, values: values as Record<string, ActionValue>, open: raw.open === true } };
    }
    case "set_values": {
      const err = validValues(raw.values);
      if (err) return { ok: false, error: err };
      return { ok: true, action: { type: "set_values", values: raw.values as Record<string, ActionValue> } };
    }
    case "open_url": {
      const url = safeActionUrl(raw.url);
      if (!url) return { ok: false, error: "open_url takes an https link" };
      return { ok: true, action: { type: "open_url", url } };
    }
    default:
      return { ok: false, error: `unknown action "${String(raw.type)}"` };
  }
}

/** The UTF-8 length of `s`, without TextEncoder (not in this package's types). */
function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** A button's `actions` prop (JSON text), checked whole: every action valid, or none run. */
export function parseActions(json: unknown): ParsedActions {
  if (typeof json !== "string") return { ok: false, error: "actions must be JSON text" };
  if (utf8Length(json) > ACTIONS_MAX_BYTES) return { ok: false, error: `actions take at most ${ACTIONS_MAX_BYTES} bytes` };
  if (json.trim() === "") return { ok: true, actions: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, error: "actions are not valid JSON" };
  }
  if (!Array.isArray(raw)) return { ok: false, error: "actions must be a list" };
  if (raw.length > ACTIONS_MAX) return { ok: false, error: `at most ${ACTIONS_MAX} actions` };
  const actions: Action[] = [];
  for (const [i, item] of raw.entries()) {
    const parsed = parseAction(item);
    if (!parsed.ok) return { ok: false, error: `action ${i + 1}: ${parsed.error}` };
    actions.push(parsed.action);
  }
  return { ok: true, actions };
}

/** Actions as the prop stores them. */
export function serializeActions(actions: readonly Action[]): string {
  return JSON.stringify(actions);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The local calendar date of `now` as `YYYY-MM-DD`. */
export function localDate(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Values with their tokens filled in for a click by `userId` at `now`:
 * `@today` → a date, `@now` → a date-time, `@me` → the clicker's id (in a
 * list too). Anything else is passed as it is; the route checks it against
 * the property's type.
 */
export function resolveActionValues(values: Record<string, ActionValue>, ctx: { now: Date; userId: string }): Record<string, PropertyValue> {
  const one = (v: unknown): PropertyValue => {
    if (v === "@today") return { start: localDate(ctx.now) };
    if (v === "@now") return { start: ctx.now.toISOString(), time: true };
    if (v === "@me") return [ctx.userId];
    if (Array.isArray(v)) return [...new Set(v.map((x) => (x === "@me" ? ctx.userId : x)))] as string[];
    return v as PropertyValue;
  };
  const out: Record<string, PropertyValue> = {};
  for (const [k, v] of Object.entries(values)) {
    // The title is text: a date token becomes the date written out.
    if (k === TITLE_KEY) out[k] = v === "@today" ? localDate(ctx.now) : v === "@now" ? ctx.now.toISOString() : (v as PropertyValue);
    else out[k] = isToken(v) || Array.isArray(v) ? one(v) : (v as PropertyValue);
  }
  return out;
}
