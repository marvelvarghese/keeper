// KA-5: a timeline view's window of days, its axis, where each row's bar
// sits, and what dragging a bar or an edge writes. Plain functions, no
// React; days are local `YYYY-MM-DD` strings, as the calendar's.

import type {
  DateValue,
  PropertyFilterGroup,
  PropertyValue,
  PublicProperty,
  PublicRow,
  PublicView,
} from "@saas/contracts/databases";
import { addDays, daysBetween, parseDay } from "./database-calendar";

export type Zoom = NonNullable<PublicView["config"]["zoom"]>;

/** Days shown and pixels per day, by zoom. */
export const ZOOMS: Record<
  Zoom,
  { days: number; dayWidth: number; label: string }
> = {
  week: { days: 21, dayWidth: 56, label: "Week" },
  month: { days: 56, dayWidth: 28, label: "Month" },
  quarter: { days: 120, dayWidth: 12, label: "Quarter" },
  year: { days: 400, dayWidth: 4, label: "Year" },
};

export interface TimelineWindow {
  start: string;
  /** The last day shown. */
  end: string;
  days: number;
  dayWidth: number;
}

/** The window around `anchor`: a quarter of it before, the rest after. */
export function timelineWindow(zoom: Zoom, anchor: string): TimelineWindow {
  const { days, dayWidth } = ZOOMS[zoom];
  const start = addDays(anchor, -Math.floor(days / 4));
  return { start, end: addDays(start, days - 1), days, dayWidth };
}

/** The anchor after moving the window back (-1) or on (+1) by three quarters of it. */
export function shiftAnchor(zoom: Zoom, anchor: string, by: -1 | 1): string {
  return addDays(anchor, by * Math.round((ZOOMS[zoom].days * 3) / 4));
}

export interface Tick {
  day: string;
  x: number;
  label: string;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The axis labels: days (week), Mondays (month), month starts (quarter, year). */
export function ticks(w: TimelineWindow, zoom: Zoom): Tick[] {
  const out: Tick[] = [];
  for (let i = 0; i < w.days; i++) {
    const day = addDays(w.start, i);
    const d = parseDay(day);
    let label: string | null = null;
    if (zoom === "week") label = `${WEEKDAY[d.getDay()]} ${d.getDate()}`;
    else if (zoom === "month" && d.getDay() === 1)
      label = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    else if ((zoom === "quarter" || zoom === "year") && d.getDate() === 1)
      label =
        zoom === "year" && d.getMonth() === 0
          ? `${MONTHS[0]} ${d.getFullYear()}`
          : MONTHS[d.getMonth()]!;
    if (label) out.push({ day, x: i * w.dayWidth, label });
  }
  return out;
}

/** The x of a day's left edge in the window (may be outside it). */
export function xOf(w: TimelineWindow, day: string): number {
  return daysBetween(w.start, day) * w.dayWidth;
}

/** The day under an x in the window. */
export function dayAt(w: TimelineWindow, x: number): string {
  return addDays(w.start, Math.floor(x / w.dayWidth));
}

function dateOf(value: PropertyValue | undefined): DateValue | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const d = value as DateValue;
  return typeof d.start === "string" ? d : null;
}

export interface Span {
  start: string;
  end: string;
}

/**
 * A row's span: from its start property to its end property, or to the
 * start property's own end. Null when it has no start. An end before the
 * start is read as the start.
 */
export function spanOf(
  row: Pick<PublicRow, "values">,
  startId: string,
  endId: string | null | undefined,
): Span | null {
  const s = dateOf(row.values[startId]);
  if (!s) return null;
  const start = s.start.slice(0, 10);
  const e = endId ? dateOf(row.values[endId]) : null;
  const endRaw = endId ? (e ? (e.end ?? e.start) : null) : (s.end ?? null);
  const end =
    endRaw && endRaw.slice(0, 10) >= start ? endRaw.slice(0, 10) : start;
  return { start, end };
}

export interface BarBox {
  left: number;
  width: number;
  /** The span runs past the window's edge. */
  cutLeft: boolean;
  cutRight: boolean;
}

/** Where a span's bar sits in the window; null when it is wholly outside. */
export function barBox(w: TimelineWindow, span: Span): BarBox | null {
  if (span.end < w.start || span.start > w.end) return null;
  const from = span.start < w.start ? w.start : span.start;
  const to = span.end > w.end ? w.end : span.end;
  return {
    left: xOf(w, from),
    width: (daysBetween(from, to) + 1) * w.dayWidth,
    cutLeft: span.start < w.start,
    cutRight: span.end > w.end,
  };
}

/** A span after dragging the whole bar, or its start or end edge, by whole days; never ends before it starts. */
export function dragged(
  span: Span,
  mode: "move" | "start" | "end",
  days: number,
): Span {
  if (mode === "move")
    return { start: addDays(span.start, days), end: addDays(span.end, days) };
  if (mode === "start") {
    const start = addDays(span.start, days);
    return start > span.end
      ? { start: span.end, end: span.end }
      : { start, end: span.end };
  }
  const end = addDays(span.end, days);
  return end < span.start
    ? { start: span.start, end: span.start }
    : { start: span.start, end };
}

/**
 * The values a new span writes: one date property with an end (when there is
 * no end property), or a start and an end property. A time of day stays.
 */
export function valuesFor(
  row: Pick<PublicRow, "values">,
  startId: string,
  endId: string | null | undefined,
  span: Span,
): Record<string, DateValue> {
  const old = dateOf(row.values[startId]);
  const time = old?.start.slice(10) ?? "";
  if (!endId) {
    const value: DateValue = { start: span.start + time };
    if (span.end !== span.start || old?.end)
      value.end = span.end + (old?.end?.slice(10) ?? time);
    if (old?.time) value.time = true;
    return { [startId]: value };
  }
  const oldEnd = dateOf(row.values[endId]);
  const start: DateValue = {
    start: span.start + time,
    ...(old?.time ? { time: true } : {}),
  };
  const end: DateValue = {
    start: span.end + (oldEnd?.start.slice(10) ?? ""),
    ...(oldEnd?.time ? { time: true } : {}),
  };
  return { [startId]: start, [endId]: end };
}

/** The timeline's start property: the view's, else the first date property. */
export function startProperty(
  properties: readonly PublicProperty[],
  view: PublicView,
): PublicProperty | undefined {
  const dates = properties.filter((p) => p.type === "date");
  return dates.find((p) => p.id === view.config.startPropertyId) ?? dates[0];
}

/**
 * What a window asks for: the view's filter and rows starting in the window
 * or up to 90 days before it (so a long bar running into it shows).
 */
export function windowFilter(
  view: PublicView,
  startId: string,
  w: TimelineWindow,
): PropertyFilterGroup {
  const within = {
    property: startId,
    op: "within",
    value: { start: addDays(w.start, -90), end: w.end },
  };
  return view.config.filter
    ? { and: [view.config.filter, within] }
    : { and: [within] };
}
