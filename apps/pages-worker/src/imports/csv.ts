// CSV for Notion's database exports (KR-5, design §3): parsing, and turning
// columns into properties by what their values look like.
//
// Pure. The CSV is untrusted: it is held to a row and column count, cells to
// a length, and nothing in it is ever evaluated (a cell starting `=` is text).

import type { DateValue, PropertyType } from "@saas/contracts/databases";

export const CSV_ROWS_MAX = 5_000;
export const CSV_COLUMNS_MAX = 100;
export const CSV_CELL_MAX = 10_000;

export class CsvError extends Error {}

/** RFC 4180, with a BOM, CRLF or LF, and quoted cells that span lines. */
export function parseCsv(text: string): string[][] {
  const source = text.startsWith("\ufeff") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const endCell = () => {
    if (cell.length > CSV_CELL_MAX) cell = cell.slice(0, CSV_CELL_MAX);
    row.push(cell);
    cell = "";
    if (row.length > CSV_COLUMNS_MAX) throw new CsvError(`More than ${CSV_COLUMNS_MAX} columns`);
  };
  const endRow = () => {
    endCell();
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
    if (rows.length > CSV_ROWS_MAX + 1) throw new CsvError(`More than ${CSV_ROWS_MAX} rows`);
  };
  while (i < source.length) {
    const ch = source[i]!;
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      if (cell.length <= CSV_CELL_MAX) cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") {
      quoted = true;
      i++;
    } else if (ch === ",") {
      endCell();
      i++;
    } else if (ch === "\r" || ch === "\n") {
      endRow();
      i += ch === "\r" && source[i + 1] === "\n" ? 2 : 1;
    } else {
      if (cell.length <= CSV_CELL_MAX) cell += ch;
      i++;
    }
  }
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NOTION_DATE_RE = /^([A-Za-z]+) (\d{1,2}), (\d{4})(?: (\d{1,2}):(\d{2}) ?(AM|PM)?)?(?: \([A-Z]{2,5}\))?$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** One Notion date ("December 10, 2026", "December 10, 2026 3:00 PM", or ISO) as a date value part. */
function parseOneDate(raw: string): { day: string; time: string | null } | null {
  const s = raw.trim();
  let year: number, month: number, day: number;
  let hour: number | null = null;
  let minute = 0;
  const n = NOTION_DATE_RE.exec(s);
  if (n) {
    month = MONTHS.indexOf(n[1]!.toLowerCase()) + 1;
    if (month === 0) return null;
    day = Number(n[2]);
    year = Number(n[3]);
    if (n[4] !== undefined) {
      hour = Number(n[4]);
      minute = Number(n[5]);
      if (n[6] === "PM" && hour < 12) hour += 12;
      if (n[6] === "AM" && hour === 12) hour = 0;
    }
  } else {
    const iso = ISO_DATE_RE.exec(s);
    if (!iso || iso[0].length !== s.length) return null;
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
    if (iso[4] !== undefined) {
      hour = Number(iso[4]);
      minute = Number(iso[5]);
    }
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1000 || year > 9999) return null;
  if (hour !== null && (hour > 23 || minute > 59)) return null;
  const dayStr = `${year}-${pad(month)}-${pad(day)}`;
  // Date.parse rolls 30 February over to March: check the day exists.
  if (new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) return null;
  return { day: dayStr, time: hour === null ? null : `${pad(hour)}:${pad(minute)}` };
}

/** A Notion date cell (one date, or a range "A → B") as a date value. */
export function parseDateCell(raw: string): DateValue | null {
  const parts = raw.split(/\s+→\s+/);
  if (parts.length > 2) return null;
  const start = parseOneDate(parts[0]!);
  if (!start) return null;
  const end = parts[1] !== undefined ? parseOneDate(parts[1]) : null;
  if (parts[1] !== undefined && !end) return null;
  const time = start.time !== null || (end?.time ?? null) !== null;
  const fmt = (d: { day: string; time: string | null }) => (time ? `${d.day}T${d.time ?? "00:00"}:00Z` : d.day);
  return { start: fmt(start), ...(end ? { end: fmt(end) } : {}), ...(time ? { time: true } : {}) };
}

const NUMBER_RE = /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/;

export function parseNumberCell(raw: string): number | null {
  const s = raw.trim();
  if (!NUMBER_RE.test(s)) return null;
  const n = Number(s.replace(/,/g, "").replace(/%$/, ""));
  return Number.isFinite(n) ? n : null;
}

export const SELECT_OPTIONS_MAX = 50;
const OPTION_NAME_MAX = 100;

export interface InferredColumn {
  name: string;
  type: Extract<PropertyType, "text" | "number" | "date" | "checkbox" | "select" | "multi_select">;
  /** select and multi_select: the option names, in first-seen order. */
  options: string[];
}

function splitMulti(value: string): string[] {
  return value
    .split(", ")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * The property a column becomes, from its non-empty values (design §3):
 * checkbox (all Yes/No), number, date, select (at most 50 distinct values,
 * repeated, none containing ", "), multi_select (comma lists over a small
 * vocabulary that repeats), otherwise text.
 */
export function inferColumn(name: string, values: readonly string[]): InferredColumn {
  const present = values.map((v) => v.trim()).filter((v) => v.length > 0);
  const text: InferredColumn = { name, type: "text", options: [] };
  if (present.length === 0) return text;
  if (present.every((v) => /^(yes|no)$/i.test(v))) return { name, type: "checkbox", options: [] };
  if (present.every((v) => parseNumberCell(v) !== null)) return { name, type: "number", options: [] };
  if (present.every((v) => parseDateCell(v) !== null)) return { name, type: "date", options: [] };

  const tooLong = present.some((v) => v.length > OPTION_NAME_MAX * 4);
  if (tooLong) return text;
  if (present.some((v) => v.includes(", "))) {
    const tokens = present.flatMap(splitMulti);
    const distinct = [...new Set(tokens)];
    if (
      distinct.length <= SELECT_OPTIONS_MAX &&
      distinct.every((t) => t.length <= OPTION_NAME_MAX) &&
      tokens.length > distinct.length
    ) {
      return { name, type: "multi_select", options: distinct };
    }
    return text;
  }
  const distinct = [...new Set(present)];
  if (
    distinct.length <= SELECT_OPTIONS_MAX &&
    distinct.every((v) => v.length <= OPTION_NAME_MAX) &&
    (distinct.length < present.length || present.length === 1)
  ) {
    return { name, type: "select", options: distinct };
  }
  return text;
}

/** The cell as a value of its column's property, or null to leave it empty. Option names, not ids. */
export function cellValue(column: InferredColumn, raw: string): string | number | boolean | string[] | DateValue | null {
  const v = raw.trim();
  if (v === "") return null;
  switch (column.type) {
    case "checkbox":
      return /^yes$/i.test(v);
    case "number":
      return parseNumberCell(v);
    case "date":
      return parseDateCell(v);
    case "select":
      return v;
    case "multi_select":
      return [...new Set(splitMulti(v))];
    case "text":
      return v.slice(0, CSV_CELL_MAX);
  }
}

/** Which column is the row's title: "Name" (Notion's), else the first. */
export function titleColumn(header: readonly string[]): number {
  const i = header.findIndex((h) => h.trim().toLowerCase() === "name");
  return i >= 0 ? i : 0;
}
