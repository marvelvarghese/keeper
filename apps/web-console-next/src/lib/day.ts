/**
 * KG-28: what Home sends for the member's day, and how it shows what came
 * back. Dependency-free.
 */

import type { CalendarEvent } from "@saas/contracts/calendar";

export interface EventLike {
  key: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay?: boolean;
  declined?: boolean;
  attendees: ReadonlyArray<{ self?: boolean }>;
}

/** Today's timed events the member did not decline, as the server takes them. */
export function dayEventsBody(events: readonly EventLike[]) {
  return events
    .filter((e) => !e.allDay && !e.declined)
    .slice(0, 40)
    .map((e) => ({
      key: e.key,
      title: e.title,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      others: e.attendees.filter((a) => !a.self).length,
    }));
}

/** A key that changes when an event that matters to the brief does. */
export function eventsSignature(events: readonly EventLike[]): string {
  return dayEventsBody(events)
    .map((e) => `${e.key}@${e.startsAt}-${e.endsAt}#${e.others}`)
    .sort()
    .join("|");
}

/** "Up to date, last change 10:14", or "Updated just now" for a minute after a rewrite. */
export function statusLine(writtenAt: string | null | undefined, now: Date): string {
  if (!writtenAt) return "";
  const at = new Date(writtenAt);
  if (now.getTime() - at.getTime() < 60_000) return "Updated just now";
  return `Up to date, last change ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** "3 changes today" (the first entry is the brief being written, not a change). */
export function changesLabel(count: number): string {
  const changes = Math.max(0, count - 1);
  if (changes === 0) return "What it read";
  return `${changes} ${changes === 1 ? "change" : "changes"} today`;
}

/** The sentences that are new since the last answer, to mark for a moment. */
export function newSentences(before: readonly string[] | null, after: readonly string[]): Set<number> {
  if (!before) return new Set();
  const seen = new Set(before);
  return new Set(after.map((s, i) => (seen.has(s) ? -1 : i)).filter((i) => i >= 0));
}

/** Who else is at a meeting, by first name: "Asha, Tomás and 2 more"; null with nobody to name. */
export function othersLine(event: { attendees: ReadonlyArray<{ self?: boolean; name?: string | null; email?: string | null }> } | undefined): string | null {
  const names = (event?.attendees ?? [])
    .filter((a) => !a.self)
    .map((a) => a.name?.trim().split(/\s+/)[0] || a.email?.split("@")[0] || "")
    .filter(Boolean);
  if (names.length === 0) return null;
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** KE-9: how many days after today Home looks for the next meeting, so that Friday sees Monday. */
export const COMING_DAYS = 3;

/** KE-9: from the end of `now`'s day, that many days on, by this device's clock. */
export function comingWindow(now: Date): { from: Date; to: Date } {
  const at = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return { from: at(1), to: at(1 + COMING_DAYS) };
}

/** KE-9: the first of these with someone else in it, not declined. */
export function comingMeeting(events: readonly CalendarEvent[]): CalendarEvent | null {
  const with_ = events.filter((e) => !e.allDay && !e.declined && e.attendees.some((a) => !a.self && (a.email || a.name)));
  return with_.sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;
}

/** KE-9: "Tomorrow", "Monday": a day within the next week. */
export function comingDay(iso: string, now: Date): string {
  const day = new Date(iso);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const away = Math.round((midnight(day) - midnight(now)) / 86_400_000);
  return away <= 0 ? "Today" : away === 1 ? "Tomorrow" : ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day.getDay()]!;
}

/** "10:30", the member's clock. */
export function clockOf(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
