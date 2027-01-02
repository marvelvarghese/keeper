// KD-5: what a database cell shows and what typing into one writes. Plain
// functions, no React, so the DOM-less jest suite can test them.

import {
  COMPUTED_PROPERTY_TYPES,
  OPTION_COLORS,
  type DateValue,
  type OptionColor,
  type PropertyType,
  type PropertyValue,
  type PublicProperty,
  type SelectOption,
} from "@saas/contracts/databases";

/** The names the "+" menu and the column menu show, in the order offered. */
export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  text: "Text",
  number: "Number",
  select: "Select",
  multi_select: "Multi-select",
  status: "Status",
  date: "Date",
  person: "Person",
  checkbox: "Checkbox",
  url: "URL",
  email: "Email",
  phone: "Phone",
  files: "Files",
  created_time: "Created time",
  created_by: "Created by",
  last_edited_time: "Last edited time",
  relation: "Relation",
  rollup: "Rollup",
  formula: "Formula",
};

export function isComputed(type: PropertyType): boolean {
  return COMPUTED_PROPERTY_TYPES.has(type);
}

export function hasOptions(type: PropertyType): boolean {
  return type === "select" || type === "multi_select" || type === "status";
}

/** Types typed into a text field in the cell. */
export function isTyped(type: PropertyType): boolean {
  return type === "text" || type === "number" || type === "url" || type === "email" || type === "phone";
}

/** A name no other property has: "Text", then "Text 2", "Text 3"… */
export function freshPropertyName(type: PropertyType, taken: readonly string[]): string {
  const base = PROPERTY_TYPE_LABELS[type];
  const lower = new Set(taken.map((n) => n.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) {
    const name = `${base} ${i}`;
    if (!lower.has(name.toLowerCase())) return name;
  }
}

export function optionById(property: PublicProperty, id: string): SelectOption | undefined {
  return property.config.options?.find((o) => o.id === id);
}

/** The next colour for a new option: the first not yet used, else round the list. */
export function nextOptionColor(options: readonly SelectOption[]): OptionColor {
  const used = new Set(options.map((o) => o.color));
  const free = OPTION_COLORS.find((c) => c !== "default" && !used.has(c));
  return free ?? OPTION_COLORS[(options.length % (OPTION_COLORS.length - 1)) + 1]!;
}

/**
 * A new option, without an id: the server gives it one. Its name is trimmed;
 * an empty name, or one an option already has (any case), answers null.
 */
export function newOption(
  property: PublicProperty,
  name: string,
): Omit<SelectOption, "id"> & { id?: string } | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const options = property.config.options ?? [];
  if (options.some((o) => o.name.toLowerCase() === trimmed.toLowerCase())) return null;
  const option: Omit<SelectOption, "id"> = { name: trimmed, color: nextOptionColor(options) };
  if (property.type === "status") option.group = "To-do";
  return option;
}

function isDateValue(v: PropertyValue | undefined): v is DateValue {
  return typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as DateValue).start === "string";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-22` → "Dec 22, 2026"; a date-time keeps its HH:MM. */
export function formatDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(value);
  if (!m) return value;
  const day = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
  return m[4] ? `${day} ${m[4]}:${m[5]}` : day;
}

/** The currencies the column menu offers (KQ-1); a property may hold any other code. */
export const CURRENCIES: ReadonlyArray<readonly [code: string, name: string]> = [
  ["USD", "US dollar"],
  ["EUR", "Euro"],
  ["GBP", "Pound"],
  ["INR", "Indian rupee"],
  ["AED", "UAE dirham"],
  ["AUD", "Australian dollar"],
  ["CAD", "Canadian dollar"],
  ["JPY", "Yen"],
  ["SGD", "Singapore dollar"],
];

/** The menu's choices, with the property's own code when it is none of them. */
export function currencyChoices(current: string | undefined): Array<[string, string]> {
  const all = CURRENCIES.map(([code, name]): [string, string] => [code, `${code} · ${name}`]);
  return current && !CURRENCIES.some(([code]) => code === current) ? [[current, current], ...all] : all;
}

const CURRENCY_OF_REGION: Record<string, string> = { IN: "INR", GB: "GBP", AE: "AED", AU: "AUD", CA: "CAD", JP: "JPY", SG: "SGD", AT: "EUR", BE: "EUR", DE: "EUR", ES: "EUR", FI: "EUR", FR: "EUR", GR: "EUR", IE: "EUR", IT: "EUR", NL: "EUR", PT: "EUR" };

/** The money of the place the browser's language names, for a number first shown as money. */
export function currencyOf(language: string | undefined): string {
  const region = /[-_]([A-Za-z]{2})(?:$|[-_])/.exec(language ?? "")?.[1]?.toUpperCase();
  return (region && CURRENCY_OF_REGION[region]) || "USD";
}

/** Money as it is written where it is used: ₹12,34,567.00, $1,234,567.00. */
export function formatMoney(n: number, currency = "USD"): string {
  return n.toLocaleString(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency });
}

export function formatNumber(n: number, config: PublicProperty["config"]): string {
  if (config.numberFormat === "percent") return `${Number((n * 100).toFixed(2))}%`;
  if (config.numberFormat === "currency") return formatMoney(n, config.currency);
  return config.unit ? `${n} ${config.unit}` : String(n);
}

/**
 * The text a cell shows for a value. Selects show their option names (an
 * option since removed shows nothing), people their names from `people`.
 */
export function formatValue(
  property: PublicProperty,
  value: PropertyValue | undefined,
  people: ReadonlyMap<string, string> = new Map(),
): string {
  if (value === undefined || value === null) return "";
  switch (property.type) {
    case "number":
      return typeof value === "number" ? formatNumber(value, property.config) : "";
    case "checkbox":
      return value === true ? "Yes" : "";
    case "select":
    case "status":
      return typeof value === "string" ? (optionById(property, value)?.name ?? "") : "";
    case "multi_select":
      return Array.isArray(value)
        ? value.map((id) => optionById(property, id)?.name).filter(Boolean).join(", ")
        : "";
    case "person":
    case "created_by": {
      const ids = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
      return ids.map((id) => people.get(id) ?? "Someone").join(", ");
    }
    case "files":
      return Array.isArray(value) ? `${value.length} file${value.length === 1 ? "" : "s"}` : "";
    case "date":
      if (!isDateValue(value)) return "";
      return value.end ? `${formatDate(value.start)} → ${formatDate(value.end)}` : formatDate(value.start);
    case "created_time":
    case "last_edited_time":
      return typeof value === "string" ? formatDate(value.slice(0, 16)) : "";
    default:
      return typeof value === "string" ? value : "";
  }
}

/** The text a typed cell's field starts with. */
export function editText(property: PublicProperty, value: PropertyValue | undefined): string {
  if (value === undefined || value === null) return "";
  if (property.type === "number") return typeof value === "number" ? String(value) : "";
  return typeof value === "string" ? value : "";
}

export type ParsedInput = { ok: true; value: PropertyValue } | { ok: false; message: string };

/**
 * What typing `text` into a typed cell writes: null clears it. The server
 * checks again; this only spares a round trip for what is plainly wrong.
 */
export function parseInput(property: PublicProperty, text: string): ParsedInput {
  const t = text.trim();
  if (t === "") return { ok: true, value: null };
  switch (property.type) {
    case "number": {
      // Typed with its money or its unit, as the cell shows it.
      const { currency, unit } = property.config;
      const worded = [currency, unit].reduce((s: string, w) => (w && s.toLowerCase().endsWith(w.toLowerCase()) ? s.slice(0, -w.length) : w && s.toLowerCase().startsWith(w.toLowerCase()) ? s.slice(w.length) : s), t);
      const cleaned = worded.replace(/[,\s\p{Sc}]/gu, "").replace(/%$/, "");
      if (cleaned === "") return { ok: false, message: "Must be a number" };
      const n = Number(cleaned);
      if (!Number.isFinite(n)) return { ok: false, message: "Must be a number" };
      return { ok: true, value: property.config.numberFormat === "percent" && t.endsWith("%") ? n / 100 : n };
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? { ok: true, value: t } : { ok: false, message: "Must be an email address" };
    case "url": {
      const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
      try {
        const u = new URL(withScheme);
        if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "Must be a web address" };
        return { ok: true, value: withScheme };
      } catch {
        return { ok: false, message: "Must be a web address" };
      }
    }
    case "phone":
      return /^[+()\d\s.-]{3,}$/.test(t) ? { ok: true, value: t } : { ok: false, message: "Must be a phone number" };
    default:
      return { ok: true, value: t };
  }
}

/** Toggles an option in a multi-select value. */
export function toggleOption(value: PropertyValue | undefined, optionId: string): string[] {
  const ids = Array.isArray(value) ? [...value] : [];
  const at = ids.indexOf(optionId);
  if (at >= 0) ids.splice(at, 1);
  else ids.push(optionId);
  return ids;
}

/** `YYYY-MM-DD` for a local date. */
export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ── The table's window ────────────────────────────────────────────────────

export const ROW_HEIGHT = 33;

/**
 * Which rows to mount: those in view plus `overscan` either side. `start`
 * inclusive, `end` exclusive.
 */
export function visibleRange(
  scrollTop: number,
  viewport: number,
  count: number,
  rowHeight = ROW_HEIGHT,
  overscan = 8,
): { start: number; end: number } {
  if (count === 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewport)) / rowHeight);
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + overscan) };
}

/** The view's `visible` list with a new property shown at its end; unchanged when the view shows every property. */
export function withVisible(visible: readonly string[] | undefined, propertyId: string): string[] | undefined {
  if (!visible || visible.includes(propertyId)) return visible ? [...visible] : undefined;
  return [...visible, propertyId];
}

/** Load the next page once the window comes within `threshold` rows of the end. */
export function nearEnd(end: number, count: number, threshold = 30): boolean {
  return count - end <= threshold;
}

/**
 * The columns shown after the title, in order: the view's `visible` list
 * (where `"title"` stands for the title, always first), else every property.
 */
export function visibleProperties(properties: readonly PublicProperty[], visible?: readonly string[]): PublicProperty[] {
  if (!visible) return [...properties];
  const byId = new Map(properties.map((p) => [p.id, p]));
  return visible.map((id) => byId.get(id)).filter((p): p is PublicProperty => p !== undefined);
}
