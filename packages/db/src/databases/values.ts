// A database row's values (keeper-databases KD-1, design §1.1): checking a
// value against its property, and the typed copies (`sort_text`, `sort_num`)
// every filter and sort reads. Pure functions, no database: pages-worker
// checks with them before it writes, and the repository writes what they say.

import type { DateValue, PropertyConfig, PropertyType, PropertyValue, SelectOption, StatusGroup } from "@saas/contracts/databases";
import { COMPUTED_PROPERTY_TYPES, DERIVED_PROPERTY_TYPES, STATUS_GROUPS } from "@saas/contracts/databases";

export const TEXT_MAX = 10_000;
export const SORT_TEXT_MAX = 200;
export const LIST_MAX = 100;

const OPTION_ID_RE = /^opt_[0-9a-f]{32}$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const FILE_ID_RE = /^file_[0-9a-f]{32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+().\-\s]{3,40}$/;

export interface TypedColumns {
  /** The JSON stored in `value`. */
  value: string;
  sortText: string | null;
  sortNum: number | null;
  /** For a person property: the people, for kp_row_people. */
  people: string[];
}

export type ValueCheck = { ok: true; value: Exclude<PropertyValue, null> } | { ok: false; reason: string };

function optionsOf(config: PropertyConfig): SelectOption[] {
  return Array.isArray(config.options) ? config.options : [];
}

function optionRank(config: PropertyConfig, id: string): number {
  return optionsOf(config).findIndex((o) => o.id === id);
}

function statusGroupRank(group: StatusGroup | undefined): number {
  const i = group ? STATUS_GROUPS.indexOf(group) : 0;
  return i < 0 ? 0 : i;
}

function idList(value: unknown, re: RegExp): string[] | null {
  if (!Array.isArray(value) || value.length > LIST_MAX) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !re.test(item)) return null;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function isDateString(s: unknown): s is string {
  return typeof s === "string" && (DATE_RE.test(s) || DATE_TIME_RE.test(s)) && !Number.isNaN(Date.parse(s));
}

/**
 * Whether `raw` is a value of this property, normalized (trimmed, de-duplicated).
 * `null` is never passed here: it means "clear the value". Computed types
 * take no value.
 */
export function checkValue(type: PropertyType, config: PropertyConfig, raw: unknown): ValueCheck {
  if (COMPUTED_PROPERTY_TYPES.has(type) || DERIVED_PROPERTY_TYPES.has(type)) return { ok: false, reason: "This property is computed and takes no value" };
  if (type === "relation") return { ok: false, reason: "A relation takes a list of row ids" };
  switch (type) {
    case "text": {
      if (typeof raw !== "string" || raw.length > TEXT_MAX) return { ok: false, reason: `Must be text of at most ${TEXT_MAX} characters` };
      return { ok: true, value: raw };
    }
    case "number":
      return typeof raw === "number" && Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false, reason: "Must be a number" };
    case "checkbox":
      return typeof raw === "boolean" ? { ok: true, value: raw } : { ok: false, reason: "Must be true or false" };
    case "url": {
      if (typeof raw !== "string" || raw.length > 2048) return { ok: false, reason: "Must be an http(s) URL" };
      try {
        const u = new URL(raw);
        if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "Must be an http(s) URL" };
      } catch {
        return { ok: false, reason: "Must be an http(s) URL" };
      }
      return { ok: true, value: raw };
    }
    case "email": {
      const v = typeof raw === "string" ? raw.trim() : "";
      return v.length <= 320 && EMAIL_RE.test(v) ? { ok: true, value: v } : { ok: false, reason: "Must be an email address" };
    }
    case "phone": {
      const v = typeof raw === "string" ? raw.trim() : "";
      return PHONE_RE.test(v) ? { ok: true, value: v } : { ok: false, reason: "Must be a phone number" };
    }
    case "select":
    case "status": {
      if (typeof raw !== "string" || !OPTION_ID_RE.test(raw) || optionRank(config, raw) < 0) {
        return { ok: false, reason: "Must be one of the property's options" };
      }
      return { ok: true, value: raw };
    }
    case "multi_select": {
      const ids = idList(raw, OPTION_ID_RE);
      if (!ids || ids.some((id) => optionRank(config, id) < 0)) return { ok: false, reason: "Must be a list of the property's options" };
      return { ok: true, value: ids };
    }
    case "person": {
      const ids = idList(raw, USER_ID_RE);
      return ids ? { ok: true, value: ids } : { ok: false, reason: "Must be a list of member ids (usr_…)" };
    }
    case "files": {
      const ids = idList(raw, FILE_ID_RE);
      return ids ? { ok: true, value: ids } : { ok: false, reason: "Must be a list of file ids (file_…)" };
    }
    case "date": {
      const d = raw as Partial<DateValue> | null;
      if (!d || typeof d !== "object" || Array.isArray(d) || !isDateString(d.start)) {
        return { ok: false, reason: "Must be { start, end?, time? } with ISO dates" };
      }
      if (d.end !== undefined && d.end !== null && (!isDateString(d.end) || Date.parse(d.end) < Date.parse(d.start))) {
        return { ok: false, reason: "end must be an ISO date on or after start" };
      }
      if (d.time !== undefined && typeof d.time !== "boolean") return { ok: false, reason: "time must be true or false" };
      const value: DateValue = { start: d.start };
      if (d.end) value.end = d.end;
      if (d.time) value.time = true;
      return { ok: true, value };
    }
    default:
      return { ok: false, reason: "Unknown property type" };
  }
}

/** The stored JSON and the typed copies for a checked value (design §1.1). */
export function typedColumns(
  type: PropertyType,
  config: PropertyConfig,
  value: Exclude<PropertyValue, null>,
  fileNames: ReadonlyMap<string, string> = new Map(),
): TypedColumns {
  const json = JSON.stringify(value);
  const text = (s: string) => s.slice(0, SORT_TEXT_MAX);
  switch (type) {
    case "text":
      return { value: json, sortText: text(value as string), sortNum: null, people: [] };
    case "number":
      return { value: json, sortText: null, sortNum: value as number, people: [] };
    case "checkbox":
      return { value: json, sortText: null, sortNum: value ? 1 : 0, people: [] };
    case "url":
    case "email":
    case "phone":
      return { value: json, sortText: text(value as string), sortNum: null, people: [] };
    case "select": {
      const id = value as string;
      const option = optionsOf(config).find((o) => o.id === id);
      return { value: json, sortText: option ? text(option.name) : null, sortNum: optionRank(config, id), people: [] };
    }
    case "status": {
      const id = value as string;
      const option = optionsOf(config).find((o) => o.id === id);
      const rank = statusGroupRank(option?.group) * 1000 + Math.max(0, optionRank(config, id));
      return { value: json, sortText: option ? text(option.name) : null, sortNum: rank, people: [] };
    }
    case "multi_select": {
      const ids = value as string[];
      const first = optionsOf(config).find((o) => o.id === ids[0]);
      return { value: json, sortText: first ? text(first.name) : null, sortNum: ids.length, people: [] };
    }
    case "person": {
      const ids = value as string[];
      return { value: json, sortText: ids[0] ?? null, sortNum: ids.length, people: ids };
    }
    case "files": {
      const ids = value as string[];
      const first = ids[0] ? (fileNames.get(ids[0]) ?? ids[0]) : null;
      return { value: json, sortText: first ? text(first) : null, sortNum: ids.length, people: [] };
    }
    case "date": {
      const d = value as DateValue;
      return { value: json, sortText: d.start, sortNum: Date.parse(d.start), people: [] };
    }
    default:
      return { value: json, sortText: null, sortNum: null, people: [] };
  }
}
