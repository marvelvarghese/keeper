// KG-15: the calendar event a meeting is made from.
//
// The app sends what integrations-worker answered for the event; this side
// only checks its shape and bounds before storing it in
// `kg_meetings.calendar_event`. It is the member's own calendar data: shown
// back to its creator only (present.ts) and given to Enhance as the attendee
// list.

import {
  calendarEventKey,
  isCalendarProvider,
  MEETING_CALENDAR_ATTENDEES_MAX,
  type MeetingCalendarEvent,
} from "@saas/contracts/calendar";
import { MEETING_TITLE_MAX_LENGTH } from "@saas/contracts/meetings";

const EVENT_ID_MAX = 1024;
const PERSON_FIELD_MAX = 320;

function isInstant(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function shortText(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > max) return undefined;
  return value;
}

export type CalendarEventParse =
  | { ok: true; event: MeetingCalendarEvent; key: string }
  | { ok: false; reason: string };

/** Validates `body.calendarEvent`; returns a copy holding only the known fields. */
export function parseMeetingCalendarEvent(value: unknown): CalendarEventParse {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "Must be an object" };
  }
  const v = value as Record<string, unknown>;
  if (!isCalendarProvider(v.provider)) return { ok: false, reason: "provider must be google or microsoft" };
  if (typeof v.eventId !== "string" || v.eventId.length === 0 || v.eventId.length > EVENT_ID_MAX) {
    return { ok: false, reason: `eventId must be a string of 1 to ${EVENT_ID_MAX} characters` };
  }
  if (typeof v.title !== "string" || v.title.length > MEETING_TITLE_MAX_LENGTH) {
    return { ok: false, reason: `title must be a string of at most ${MEETING_TITLE_MAX_LENGTH} characters` };
  }
  if (!isInstant(v.startsAt) || !isInstant(v.endsAt)) {
    return { ok: false, reason: "startsAt and endsAt must be ISO-8601 instants" };
  }
  if (!Array.isArray(v.attendees) || v.attendees.length > MEETING_CALENDAR_ATTENDEES_MAX) {
    return { ok: false, reason: `attendees must be a list of at most ${MEETING_CALENDAR_ATTENDEES_MAX}` };
  }
  const attendees: MeetingCalendarEvent["attendees"] = [];
  for (const a of v.attendees) {
    if (!a || typeof a !== "object" || Array.isArray(a)) return { ok: false, reason: "Each attendee must be an object" };
    const person = a as Record<string, unknown>;
    const name = shortText(person.name ?? null, PERSON_FIELD_MAX);
    const email = shortText(person.email ?? null, PERSON_FIELD_MAX);
    if (name === undefined || email === undefined) {
      return { ok: false, reason: `Attendee names and emails must be strings of at most ${PERSON_FIELD_MAX} characters` };
    }
    attendees.push({ name, email });
  }
  // KE-2: neither is worth refusing a meeting for.
  const ownAddress = typeof v.ownAddress === "string" && v.ownAddress.includes("@") && v.ownAddress.length <= PERSON_FIELD_MAX ? v.ownAddress : null;
  const day = typeof v.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.day) && !Number.isNaN(Date.parse(v.day)) ? v.day : null;
  const seriesId = typeof v.seriesId === "string" && v.seriesId.length > 0 && v.seriesId.length <= EVENT_ID_MAX ? v.seriesId : null;
  const event: MeetingCalendarEvent = {
    provider: v.provider,
    eventId: v.eventId,
    title: v.title,
    startsAt: new Date(v.startsAt).toISOString(),
    endsAt: new Date(v.endsAt).toISOString(),
    attendees,
    ...(ownAddress ? { ownAddress } : {}),
    ...(day ? { day } : {}),
    ...(seriesId ? { seriesId } : {}),
  };
  return { ok: true, event, key: calendarEventKey(event.provider, event.eventId) };
}

/** Reads a stored event back; anything malformed reads as none. */
export function storedCalendarEvent(value: unknown): MeetingCalendarEvent | null {
  const parsed = parseMeetingCalendarEvent(value);
  return parsed.ok ? parsed.event : null;
}

/** The attendee list Enhance is given: names where the calendar has them, else addresses. */
export function attendeeNames(event: MeetingCalendarEvent | null): string[] {
  if (!event) return [];
  // One line each: a display name an outside organizer set may hold line
  // breaks, which must not add lines of their own to the prompt.
  const flat = (s: string | null) => (s ?? "").replace(/\s+/g, " ").trim();
  return event.attendees.map((a) => flat(a.name) || flat(a.email)).filter((s) => s.length > 0);
}
