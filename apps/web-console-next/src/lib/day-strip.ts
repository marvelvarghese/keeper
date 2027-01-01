/**
 * KG-29: the day strip on Home — today's events, and a suggested time for
 * each open to-do in the free time between them. Pure and dependency-free;
 * nothing here writes to the calendar.
 */

export interface StripEvent {
  key: string;
  title: string;
  startsAt: string;
  endsAt: string;
}

export interface StripTodo {
  id: string;
  text: string;
  late: boolean;
}

export interface Slot {
  todoId: string;
  text: string;
  start: Date;
  end: Date;
}

export interface StripOptions {
  /** First hour drawn and planned, 0–23. */
  startHour: number;
  /** Hour the strip ends. */
  endHour: number;
  /** Minutes given to each to-do. */
  minutes: number;
  /** Minutes the start of a slot is rounded up to. */
  step: number;
}

export const STRIP_DEFAULTS: StripOptions = { startHour: 8, endHour: 18, minutes: 30, step: 15 };

function at(day: Date, hour: number): Date {
  const d = new Date(day);
  d.setHours(hour, 0, 0, 0);
  return d;
}

function roundUp(date: Date, step: number): Date {
  const ms = step * 60_000;
  return new Date(Math.ceil(date.getTime() / ms) * ms);
}

/** The free stretches of the working day from `now` on, between the events. */
export function freeGaps(events: readonly StripEvent[], now: Date, options: StripOptions = STRIP_DEFAULTS): Array<{ start: Date; end: Date }> {
  const dayStart = at(now, options.startHour);
  const dayEnd = at(now, options.endHour);
  let cursor = roundUp(new Date(Math.max(now.getTime(), dayStart.getTime())), options.step);
  const busy = events
    .map((e) => ({ start: new Date(e.startsAt), end: new Date(e.endsAt) }))
    .filter((e) => e.end > cursor && e.start < dayEnd)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const gaps: Array<{ start: Date; end: Date }> = [];
  for (const b of busy) {
    if (b.start > cursor) gaps.push({ start: cursor, end: b.start < dayEnd ? b.start : dayEnd });
    if (b.end > cursor) cursor = roundUp(b.end, options.step);
  }
  if (cursor < dayEnd) gaps.push({ start: cursor, end: dayEnd });
  return gaps.filter((g) => g.end.getTime() - g.start.getTime() >= options.minutes * 60_000);
}

/**
 * A slot for each open to-do, late ones first then in list order, each in
 * the earliest free time long enough for it. To-dos that do not fit today
 * get no slot.
 */
export function planSlots(
  events: readonly StripEvent[],
  todos: readonly StripTodo[],
  now: Date,
  options: StripOptions = STRIP_DEFAULTS,
): Slot[] {
  const gaps = freeGaps(events, now, options);
  const order = [...todos.filter((t) => t.late), ...todos.filter((t) => !t.late)];
  const length = options.minutes * 60_000;
  const slots: Slot[] = [];
  for (const todo of order) {
    const gap = gaps.find((g) => g.end.getTime() - g.start.getTime() >= length);
    if (!gap) break;
    const start = gap.start;
    const end = new Date(start.getTime() + length);
    slots.push({ todoId: todo.id, text: todo.text, start, end });
    gap.start = end;
  }
  return slots;
}

/** Where a time sits on the strip, 0–100 (clamped). */
export function stripPercent(date: Date, now: Date, options: StripOptions = STRIP_DEFAULTS): number {
  const start = at(now, options.startHour).getTime();
  const end = at(now, options.endHour).getTime();
  return Math.min(100, Math.max(0, ((date.getTime() - start) / (end - start)) * 100));
}

/** "10:30". */
export function hhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// --- Today's meetings beside what is to do (keeper-desktop KL-3) --------------

/**
 * The day's meetings in order, and before which of them it is now: `nowAt` is
 * the index the line goes before, the length when all have begun.
 */
export function dayMeetings<E extends StripEvent & { allDay: boolean; declined: boolean }>(events: readonly E[], now: Date): { meetings: E[]; nowAt: number } {
  const meetings = events.filter((e) => !e.allDay && !e.declined).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.key.localeCompare(b.key));
  const next = meetings.findIndex((e) => new Date(e.startsAt) > now);
  return { meetings, nowAt: next < 0 ? meetings.length : next };
}
