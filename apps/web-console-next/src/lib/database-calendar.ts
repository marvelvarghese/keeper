// KD-8: a calendar view's month grid, where each row sits in it, and what
// a month asks the query for. Plain functions, no React. Days are local
// `YYYY-MM-DD` strings throughout; weeks start on Monday.

import type {
  DateValue,
  PropertyFilterGroup,
  PropertyValue,
  PublicProperty,
  PublicRow,
  PublicView,
} from "@saas/contracts/databases";
import { isoDay } from "./database-values";

const DAY_MS = 86_400_000;

/** Noon of a `YYYY-MM-DD` day, local, so daylight-saving shifts never change the date. */
export function parseDay(day: string): Date {
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  return new Date(y!, m! - 1, d!, 12);
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return isoDay(d);
}

/** Whole days from `a` to `b`. */
export function daysBetween(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / DAY_MS);
}

/** `2026-12` for a month; `month` is 0-based. */
export function monthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

export function shiftMonth(year: number, month: number, by: number): { year: number; month: number } {
  const d = new Date(year, month + by, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function monthTitle(year: number, month: number): string {
  return `${MONTH_NAMES[month]} ${year}`;
}

/**
 * The month's grid: whole weeks, Monday first, from the week holding the
 * 1st to the week holding the last day (four to six weeks).
 */
export function monthGrid(year: number, month: number): string[][] {
  const first = new Date(year, month, 1, 12);
  const offset = (first.getDay() + 6) % 7; // Monday = 0
  const start = isoDay(new Date(year, month, 1 - offset, 12));
  const last = new Date(year, month + 1, 0, 12);
  const days = daysBetween(start, isoDay(last)) + 1;
  const weeks = Math.ceil(days / 7);
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
}

/** The first and last day a grid shows. */
export function gridRange(grid: string[][]): { start: string; end: string } {
  return { start: grid[0]![0]!, end: grid[grid.length - 1]![6]! };
}

/** Calendar view's date property: the view's, else the first date property. */
export function dateProperty(properties: readonly PublicProperty[], view: PublicView): PublicProperty | undefined {
  const dates = properties.filter((p) => p.type === "date");
  return dates.find((p) => p.id === view.config.dateProperty) ?? dates[0];
}

/**
 * The filter a month asks with: the view's own filter and a `within` on the
 * date property for the days the grid shows.
 */
export function monthFilter(view: PublicView, propertyId: string, range: { start: string; end: string }): PropertyFilterGroup {
  const within = { property: propertyId, op: "within", value: { start: range.start, end: range.end } };
  return view.config.filter ? { and: [view.config.filter, within] } : { and: [within] };
}

/** The filter for the rows with no date. */
export function noDateFilter(view: PublicView, propertyId: string): PropertyFilterGroup {
  const empty = { property: propertyId, op: "is_empty" };
  return view.config.filter ? { and: [view.config.filter, empty] } : { and: [empty] };
}

function dateOf(value: PropertyValue | undefined): DateValue | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const d = value as DateValue;
  return typeof d.start === "string" ? d : null;
}

/** One row's bar in one week: from `col` for `span` days. */
export interface WeekSegment {
  row: PublicRow;
  col: number;
  span: number;
  /** The row starts before this week / ends after it. */
  continuesLeft: boolean;
  continuesRight: boolean;
  /** Its line in the week, so bars do not overlap. */
  lane: number;
}

/**
 * Each week's bars: a row from its start date to its end date (or one day),
 * cut at the week's edges, laid in the first lane free across its days.
 */
export function weekSegments(grid: string[][], rows: readonly PublicRow[], propertyId: string): WeekSegment[][] {
  const placed = rows
    .map((row) => {
      const d = dateOf(row.values[propertyId]);
      if (!d) return null;
      const start = d.start.slice(0, 10);
      const end = d.end && d.end.slice(0, 10) >= start ? d.end.slice(0, 10) : start;
      return { row, start, end };
    })
    .filter((x): x is { row: PublicRow; start: string; end: string } => x !== null)
    .sort((a, b) => (a.start === b.start ? daysBetween(b.start, b.end) - daysBetween(a.start, a.end) : a.start < b.start ? -1 : 1));

  return grid.map((week) => {
    const weekStart = week[0]!;
    const weekEnd = week[6]!;
    const lanes: boolean[][] = [];
    const out: WeekSegment[] = [];
    for (const p of placed) {
      if (p.end < weekStart || p.start > weekEnd) continue;
      const from = p.start < weekStart ? 0 : daysBetween(weekStart, p.start);
      const to = p.end > weekEnd ? 6 : daysBetween(weekStart, p.end);
      let lane = 0;
      while (lanes[lane]?.slice(from, to + 1).some(Boolean)) lane += 1;
      lanes[lane] ??= Array(7).fill(false);
      for (let c = from; c <= to; c += 1) lanes[lane]![c] = true;
      out.push({
        row: p.row,
        col: from,
        span: to - from + 1,
        continuesLeft: p.start < weekStart,
        continuesRight: p.end > weekEnd,
        lane,
      });
    }
    return out;
  });
}

/** A row's date moved so it starts on `day`, keeping its length and its time of day. */
export function movedDate(value: PropertyValue | undefined, day: string): DateValue {
  const d = dateOf(value);
  if (!d) return { start: day };
  const startDay = d.start.slice(0, 10);
  const shift = daysBetween(startDay, day);
  const moved: DateValue = { start: day + d.start.slice(10) };
  if (d.end) moved.end = addDays(d.end.slice(0, 10), shift) + d.end.slice(10);
  if (d.time) moved.time = true;
  return moved;
}
