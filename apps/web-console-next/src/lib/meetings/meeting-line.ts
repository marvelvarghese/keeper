// KP-18: the line under a meeting page's title, as the canvas has it:
// "Today, 15:30, with Asha, Tomás and Linh".

import type { PublicMeeting } from "@saas/contracts/meetings";

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dayWord(at: Date, now: Date): string {
  const d0 = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((d0 - n0) / DAY_MS);
  if (diff === 0) return "Today";
  if (diff === -1) return "Yesterday";
  if (diff === 1) return "Tomorrow";
  return `${DAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]}`;
}

function names(list: string[]): string {
  if (list.length <= 1) return list.join("");
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** Who else is at it, by name. */
export function meetingPeople(meeting: Pick<PublicMeeting, "calendarEvent">, selfEmail?: string | null): string[] {
  const self = selfEmail?.trim().toLowerCase() ?? null;
  return (meeting.calendarEvent?.attendees ?? [])
    .filter((a) => !(self && a.email?.trim().toLowerCase() === self))
    .map((a) => a.name?.trim() || a.email?.trim().split("@")[0] || "")
    .filter((s) => s.length > 0);
}

/** The meeting's day, time and who else was there; the member's own address is left out. */
export function meetingLine(
  meeting: Pick<PublicMeeting, "calendarEvent" | "startedAt" | "createdAt">,
  now: Date,
  selfEmail?: string | null,
  /** False where they are shown beside it. */
  withPeople = true,
): string {
  const at = new Date(meeting.calendarEvent?.startsAt ?? meeting.startedAt ?? meeting.createdAt);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const others = meetingPeople(meeting, selfEmail);
  const who = withPeople && others.length > 0 ? `, with ${names(others)}` : "";
  return `${dayWord(at, now)}, ${time}${who}`;
}
