/**
 * The Meetings page's week (KG-24): Monday to Friday, 08:00 to 18:00, built
 * from the member's calendar events and the workspace's meetings. An event
 * that has a meeting page shows once, as the meeting. Dependency-free; times
 * are the reader's local time.
 */

export const DAY_START_HOUR = 8;
export const DAY_END_HOUR = 18;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A meeting with no end yet is drawn this long. */
const DEFAULT_LENGTH_MS = 30 * 60 * 1000;

export interface WeekEventLike {
  key: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  declined: boolean;
  attendees: ReadonlyArray<unknown>;
}

export interface WeekMeetingLike {
  id: string;
  pageId: string;
  title: string;
  state: string;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  notesAt?: string | null;
  calendarEvent: { provider: string; eventId: string } | null;
}

export type WeekItemStatus = "notes" | "needs-notes" | "transcribing" | "recording" | "upcoming" | "personal";

export interface WeekItem {
  /** The event's key, or `meeting:<id>` for a meeting made without one. */
  key: string;
  title: string;
  start: Date;
  end: Date;
  /** 0–4, Monday to Friday; to 6 in a phone's list. */
  day: number;
  /** Where the block sits in the day, as percentages of 08:00–18:00. */
  topPct: number;
  heightPct: number;
  event: WeekEventLike | null;
  meeting: WeekMeetingLike | null;
  status: WeekItemStatus;
}

/** Monday 00:00 of the week `date` is in. */
export function startOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d;
}

/** The week `weeks` away from the one `monday` starts. */
export function shiftWeek(monday: Date, weeks: number): Date {
  const d = new Date(monday);
  d.setDate(d.getDate() + weeks * 7);
  return d;
}

/** Monday to Friday of the week; a phone's list has all seven (KZ-21). */
export function weekDays(monday: Date, days = 5): Date[] {
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + i);
    return d;
  });
}

/** What to ask the server for: Monday 00:00 to Saturday 00:00, or to the next Monday. */
export function weekWindow(monday: Date, days = 5): { from: Date; to: Date } {
  const to = new Date(monday);
  to.setDate(to.getDate() + days);
  return { from: new Date(monday), to };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "14 to 18 December", or "29 December to 2 January" across months. */
export function weekLabel(monday: Date, days = 5): string {
  const friday = weekDays(monday, days)[days - 1]!;
  if (monday.getMonth() === friday.getMonth()) return `${monday.getDate()} to ${friday.getDate()} ${MONTHS[friday.getMonth()]}`;
  return `${monday.getDate()} ${MONTHS[monday.getMonth()]} to ${friday.getDate()} ${MONTHS[friday.getMonth()]}`;
}

/** "09:15", the reader's clock. */
export function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function meetingKey(meeting: WeekMeetingLike): string | null {
  return meeting.calendarEvent ? `${meeting.calendarEvent.provider}:${meeting.calendarEvent.eventId}` : null;
}

/** A meeting that is recorded and has no notes yet. */
export function needsNotes(meeting: WeekMeetingLike): boolean {
  return meeting.state === "ready" && !meeting.notesAt;
}

function statusOf(event: WeekEventLike | null, meeting: WeekMeetingLike | null): WeekItemStatus {
  if (meeting) {
    if (meeting.notesAt) return "notes";
    if (meeting.state === "recording") return "recording";
    if (meeting.state === "transcribing") return "transcribing";
    if (needsNotes(meeting)) return "needs-notes";
  }
  if (event && event.attendees.length === 0) return "personal";
  return "upcoming";
}

/**
 * The week's blocks: timed, not declined events (with their meeting when one
 * was made from them), then meetings made without an event, each placed in
 * its day between 08:00 and 18:00. Anything outside Monday to Friday or
 * wholly outside the day's hours is left out, but with seven `days`: that is a
 * phone's list, which has no hours to fit in.
 */
export function weekItems(
  monday: Date,
  events: ReadonlyArray<WeekEventLike>,
  meetings: ReadonlyArray<WeekMeetingLike>,
  days = 5,
): WeekItem[] {
  const byKey = new Map<string, WeekMeetingLike>();
  meetings.forEach((m) => {
    const key = meetingKey(m);
    if (key) byKey.set(key, m);
  });
  const used = new Set<string>();
  const items: WeekItem[] = [];

  const place = (key: string, title: string, start: Date, end: Date, event: WeekEventLike | null, meeting: WeekMeetingLike | null) => {
    const day = Math.floor((startOfDay(start).getTime() - monday.getTime()) / DAY_MS + 0.5);
    if (day < 0 || day >= days) return;
    const dayStart = new Date(start.getFullYear(), start.getMonth(), start.getDate(), DAY_START_HOUR);
    const span = (DAY_END_HOUR - DAY_START_HOUR) * 60 * 60 * 1000;
    const from = Math.max(0, start.getTime() - dayStart.getTime());
    const to = Math.min(span, end.getTime() - dayStart.getTime());
    if (days <= 5 && (to <= 0 || from >= span)) return;
    items.push({
      key,
      title,
      start,
      end,
      day,
      topPct: (from / span) * 100,
      heightPct: (Math.max(to - from, 0) / span) * 100,
      event,
      meeting,
      status: statusOf(event, meeting),
    });
  };

  for (const event of events) {
    if (event.allDay || event.declined) continue;
    const meeting = byKey.get(event.key) ?? null;
    if (meeting) used.add(meeting.id);
    place(event.key, meeting?.title || event.title, new Date(event.startsAt), new Date(event.endsAt), event, meeting);
  }
  for (const meeting of meetings) {
    if (used.has(meeting.id)) continue;
    const start = new Date(meeting.startedAt ?? meeting.createdAt);
    const end = meeting.endedAt ? new Date(meeting.endedAt) : new Date(start.getTime() + DEFAULT_LENGTH_MS);
    place(`meeting:${meeting.id}`, meeting.title || "Untitled meeting", start, new Date(Math.max(end.getTime(), start.getTime() + 15 * 60 * 1000)), null, meeting);
  }
  return items.sort((a, b) => a.start.getTime() - b.start.getTime());
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** This week's recorded meetings still without notes, newest first. */
export function waitingForNotes<T extends WeekMeetingLike>(meetings: ReadonlyArray<T>): T[] {
  return meetings
    .filter(needsNotes)
    .sort((a, b) => new Date(b.startedAt ?? b.createdAt).getTime() - new Date(a.startedAt ?? a.createdAt).getTime());
}

/** Where the "now" line sits in today's column, or null outside the day's hours. */
export function nowPct(now: Date): number | null {
  const minutes = now.getHours() * 60 + now.getMinutes();
  const start = DAY_START_HOUR * 60;
  const end = DAY_END_HOUR * 60;
  if (minutes < start || minutes > end) return null;
  return ((minutes - start) / (end - start)) * 100;
}

/** What one selected block says about itself. */
export function statusLine(item: Pick<WeekItem, "status">): string {
  switch (item.status) {
    case "recording":
      return "Recording now";
    case "needs-notes":
      return "Recorded, notes not written yet";
    case "transcribing":
      return "Transcribing";
    case "notes":
      return "Notes written";
    case "personal":
      return "Just you";
    default:
      return "Not recorded yet";
  }
}

// --- KP-18: blocks that overlap sit side by side --------------------------------

/** Where a block sits across its day: column `col` of `cols`. */
export interface BlockLane {
  col: number;
  cols: number;
}

/**
 * Lanes for one day's blocks. Two blocks overlap when their drawn boxes do —
 * a block is at least `minPct` tall however short the meeting — so two
 * one-minute recordings a minute apart sit side by side, not on top of each
 * other. Blocks that overlap, directly or through others, share a lane count.
 */
export function dayLanes(items: ReadonlyArray<Pick<WeekItem, "key" | "topPct" | "heightPct">>, minPct: number): Map<string, BlockLane> {
  const sorted = [...items].sort((a, b) => a.topPct - b.topPct || b.heightPct - a.heightPct);
  const lanes = new Map<string, BlockLane>();
  let cluster: { key: string; col: number }[] = [];
  let columnsEnd: number[] = [];
  let clusterEnd = -Infinity;
  const close = () => {
    const cols = columnsEnd.length;
    for (const c of cluster) lanes.set(c.key, { col: c.col, cols });
    cluster = [];
    columnsEnd = [];
  };
  for (const item of sorted) {
    const top = item.topPct;
    const bottom = top + Math.max(item.heightPct, minPct);
    if (top >= clusterEnd) close();
    let col = columnsEnd.findIndex((end) => end <= top);
    if (col === -1) {
      col = columnsEnd.length;
      columnsEnd.push(bottom);
    } else columnsEnd[col] = bottom;
    cluster.push({ key: item.key, col });
    clusterEnd = Math.max(clusterEnd, bottom);
  }
  close();
  return lanes;
}

/** With nothing chosen: today's meeting on now, else the next one today. */
export function defaultSelection(items: ReadonlyArray<Pick<WeekItem, "key" | "day" | "start" | "end">>, todayIndex: number, now: Date): string | null {
  if (todayIndex < 0) return null;
  const today = items.filter((i) => i.day === todayIndex && i.end.getTime() > now.getTime());
  today.sort((a, b) => a.start.getTime() - b.start.getTime());
  return today[0]?.key ?? null;
}

/**
 * KP-23: the meeting the side column shows. The one the member chose while
 * it is in the week shown; once they move to another week it is not, and the
 * week's own default (the meeting on now or next today) shows instead of
 * "Choose a meeting".
 */
export function shownSelection(
  selectedKey: string | null,
  items: ReadonlyArray<Pick<WeekItem, "key" | "day" | "start" | "end">>,
  todayIndex: number,
  now: Date,
): string | null {
  if (selectedKey !== null && items.some((i) => i.key === selectedKey)) return selectedKey;
  return defaultSelection(items, todayIndex, now);
}

// --- KP-20: a crowded hour folds into "+N more" ------------------------------

/** One chip standing for the meetings past the last lane in a crowded run. */
export interface MoreChip {
  /** The first meeting folded away: the chip selects it. */
  firstKey: string;
  topPct: number;
  count: number;
}

/**
 * The day's lanes with at most `max` showing. In a run of overlapping
 * meetings that needs more, the first `max - 1` lanes show as they are and
 * the rest fold into one chip in the last lane, so no block is narrower than
 * a `max`th of the day.
 */
export function foldLanes(
  items: ReadonlyArray<Pick<WeekItem, "key" | "topPct" | "heightPct">>,
  minPct: number,
  max: number,
): { lanes: Map<string, BlockLane>; hidden: Set<string>; more: MoreChip[] } {
  const all = dayLanes(items, minPct);
  const lanes = new Map<string, BlockLane>();
  const hidden = new Set<string>();
  // Group a crowded run by its lane count and first block: dayLanes gives a
  // run one count, and runs do not interleave once sorted by top.
  const byTop = [...items].sort((a, b) => a.topPct - b.topPct);
  const runs: { cols: number; keys: string[] }[] = [];
  let end = -Infinity;
  for (const item of byTop) {
    const bottom = item.topPct + Math.max(item.heightPct, minPct);
    if (item.topPct >= end) {
      runs.push({ cols: all.get(item.key)!.cols, keys: [] });
      end = bottom;
    } else end = Math.max(end, bottom);
    runs[runs.length - 1]!.keys.push(item.key);
  }
  const more: MoreChip[] = [];
  const topOf = new Map(items.map((i) => [i.key, i.topPct]));
  for (const run of runs) {
    if (run.cols <= max) {
      for (const key of run.keys) lanes.set(key, all.get(key)!);
      continue;
    }
    const folded: string[] = [];
    for (const key of run.keys) {
      const lane = all.get(key)!;
      if (lane.col < max - 1) lanes.set(key, { col: lane.col, cols: max });
      else {
        hidden.add(key);
        folded.push(key);
      }
    }
    more.push({ firstKey: folded[0]!, topPct: topOf.get(folded[0]!)!, count: folded.length });
  }
  return { lanes, hidden, more };
}
