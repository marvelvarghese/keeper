// The member's calendar in the app (keeper-meetings KG-15): the rules,
// without React, so the tests can run them.
//
// Today lists the day's events; Take notes makes a meeting page titled from
// the event with an Attendees line; and a meeting that is starting is offered
// once: "Weekly sync is starting. Take notes and record?"

import type { CalendarEvent, CalendarProviderId, ListCalendarEventsResponse, MeetingCalendarEvent } from "@saas/contracts/calendar";
import { MEETING_CALENDAR_ATTENDEES_MAX } from "@saas/contracts/calendar";
import { MEETING_TITLE_MAX_LENGTH } from "@saas/contracts/meetings";

export const CALENDAR_NAMES: Record<CalendarProviderId, string> = { google: "Google Calendar", microsoft: "Microsoft 365" };

/** What to tell the member about a calendar Keeper could not read, or not to the end. */
export function problemMessage(problem: ListCalendarEventsResponse["problems"][number]): string {
  const name = CALENDAR_NAMES[problem.provider];
  if (problem.reason === "reconnect") return `Keeper can't read ${name} any more.`;
  if (problem.reason === "partial") return `${name} has more events than Keeper can show here.`;
  return `Keeper can't read ${name} right now. It will try again.`;
}

/** What disconnecting does, provider by provider: Google is told; Microsoft has no way to be. */
export function disconnectNote(provider: CalendarProviderId): string {
  const base = "Keeper deletes its access to your calendar. Meetings you already made from events stay as they are.";
  return provider === "microsoft"
    ? `${base} To also remove Keeper from your Microsoft account's list of apps, do that in your Microsoft account.`
    : base;
}

/** Why the provider sent the member back without a code. */
export function refusalMessage(provider: CalendarProviderId): string {
  return provider === "microsoft"
    ? "Keeper was not given access to your calendar. If Microsoft asked for an administrator's approval, your organization has to allow Keeper first."
    : "Keeper was not given access to your calendar.";
}

/** Local midnight to local midnight of `now`'s day. */
export function dayWindow(now: Date): { from: Date; to: Date } {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { from, to };
}

export type EventPhase = "past" | "now" | "soon" | "later";

/** `soon`: starts within the next 15 minutes. */
export const SOON_MS = 15 * 60 * 1000;

export function eventPhase(event: Pick<CalendarEvent, "startsAt" | "endsAt">, now: Date): EventPhase {
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  const t = now.getTime();
  if (t >= end) return "past";
  if (t >= start) return "now";
  if (start - t <= SOON_MS) return "soon";
  return "later";
}

/** The events Today lists: timed ones, not declined, in start order. */
export function todaysMeetings(events: readonly CalendarEvent[]): CalendarEvent[] {
  return events
    .filter((e) => !e.allDay && !e.declined)
    .slice()
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

function hhmm(iso: string, locale?: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

/** `10:30 – 11:00` in the reader's clock. */
export function eventTimeRange(event: Pick<CalendarEvent, "startsAt" | "endsAt">, locale?: string): string {
  return `${hhmm(event.startsAt, locale)} – ${hhmm(event.endsAt, locale)}`;
}

/** The people besides the member, names where the calendar has them. */
export function otherAttendees(event: Pick<CalendarEvent, "attendees">): string[] {
  return event.attendees
    .filter((a) => !a.self)
    .map((a) => (a.name?.trim() || a.email?.trim() || ""))
    .filter((s) => s.length > 0);
}

/** `Ada, Jonah and Priya` / `Ada, Jonah and 4 others`. */
export function attendeeSummary(event: Pick<CalendarEvent, "attendees">, max = 3): string {
  const people = otherAttendees(event);
  if (people.length === 0) return "Just you";
  if (people.length <= max) {
    return people.length === 1 ? people[0]! : `${people.slice(0, -1).join(", ")} and ${people[people.length - 1]}`;
  }
  const rest = people.length - (max - 1);
  return `${people.slice(0, max - 1).join(", ")} and ${rest} others`;
}

/** The first line of a meeting page made from an event. Everyone invited, the member too. */
export function attendeesLine(event: Pick<CalendarEvent, "attendees">): string | null {
  const everyone = event.attendees
    .map((a) => (a.name?.trim() || a.email?.trim() || ""))
    .filter((s) => s.length > 0);
  return everyone.length > 0 ? `Attendees: ${everyone.join(", ")}` : null;
}

/** The meeting page's title: the event's, within the meeting title limit. */
export function meetingTitleFor(event: Pick<CalendarEvent, "title">): string {
  const title = event.title.trim() || "Untitled event";
  return title.length > MEETING_TITLE_MAX_LENGTH ? title.slice(0, MEETING_TITLE_MAX_LENGTH) : title;
}

/** `YYYY-MM-DD` of an instant, by this device's clock. */
function localDate(iso: string): string {
  const at = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** What `POST …/meetings` is told about the event. */
export function meetingCalendarEvent(event: CalendarEvent): MeetingCalendarEvent {
  const own = event.attendees.find((a) => a.self && a.email)?.email;
  return {
    provider: event.provider,
    eventId: event.id,
    title: meetingTitleFor(event),
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    attendees: event.attendees
      .slice(0, MEETING_CALENDAR_ATTENDEES_MAX)
      .map((a) => ({ name: a.name?.slice(0, 320) ?? null, email: a.email?.slice(0, 320) ?? null })),
    // KE-2: which of them is the member, and the day it was for them.
    ...(own ? { ownAddress: own } : {}),
    day: localDate(event.startsAt),
    ...(event.seriesId ? { seriesId: event.seriesId } : {}),
  };
}

// ── The ask ──────────────────────────────────────────────────

/** Ask from two minutes before the start until ten minutes in. */
export const ASK_BEFORE_MS = 2 * 60 * 1000;
export const ASK_UNTIL_MS = 10 * 60 * 1000;

/**
 * Worth asking about: a timed event the member did not decline, with at least
 * one other person or a call link (a reminder to self is not a meeting).
 */
export function isMeetingLike(event: CalendarEvent): boolean {
  if (event.allDay || event.declined) return false;
  return otherAttendees(event).length > 0 || event.conferenceUrl !== null;
}

/**
 * The event to ask about now, if any: one that is starting, not yet asked
 * about (`dismissed` holds event keys), and that has no meeting yet
 * (`hasMeeting`). The earliest start wins.
 */
export function eventToAskAbout(
  events: readonly CalendarEvent[],
  now: Date,
  dismissed: ReadonlySet<string>,
  hasMeeting: (key: string) => boolean,
): CalendarEvent | null {
  const t = now.getTime();
  const candidates = events.filter((e) => {
    if (!isMeetingLike(e) || dismissed.has(e.key) || hasMeeting(e.key)) return false;
    const start = Date.parse(e.startsAt);
    const end = Date.parse(e.endsAt);
    return t >= start - ASK_BEFORE_MS && t < Math.min(end, start + ASK_UNTIL_MS);
  });
  candidates.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return candidates[0] ?? null;
}

/** `Weekly sync is starting` / `Weekly sync started 4 minutes ago`. */
export function askHeadline(event: Pick<CalendarEvent, "title" | "startsAt">, now: Date): string {
  const title = event.title.trim() || "Your meeting";
  const minutes = Math.floor((now.getTime() - Date.parse(event.startsAt)) / 60_000);
  if (minutes < 1) return `${title} is starting`;
  return `${title} started ${minutes === 1 ? "a minute" : `${minutes} minutes`} ago`;
}

// ── Remembering what was dismissed ───────────────────────────

const DISMISSED_KEY = "keeper:calendar-dismissed";
/** A dismissal is kept for a day, then forgotten. */
const DISMISS_TTL_MS = 24 * 60 * 60 * 1000;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function storage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readDismissed(now: Date, store: StorageLike | null = storage()): Set<string> {
  if (!store) return new Set();
  try {
    const raw = JSON.parse(store.getItem(DISMISSED_KEY) ?? "{}") as Record<string, number>;
    return new Set(Object.entries(raw).filter(([, at]) => now.getTime() - at < DISMISS_TTL_MS).map(([k]) => k));
  } catch {
    return new Set();
  }
}

export function dismissEvent(key: string, now: Date, store: StorageLike | null = storage()): void {
  if (!store) return;
  try {
    const raw = JSON.parse(store.getItem(DISMISSED_KEY) ?? "{}") as Record<string, number>;
    const kept: Record<string, number> = {};
    for (const [k, at] of Object.entries(raw)) if (now.getTime() - at < DISMISS_TTL_MS) kept[k] = at;
    kept[key] = now.getTime();
    store.setItem(DISMISSED_KEY, JSON.stringify(kept));
  } catch {
    // A full or blocked store: the ask may come back; nothing worse.
  }
}

// ── Record as the page opens ─────────────────────────────────

const RECORD_ON_OPEN = "keeper:record-on-open:";

function session(): StorageLike | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/** "Take notes and record": the meeting bar of `pageId` starts recording when it opens. */
export function requestRecordOnOpen(pageId: string, store: StorageLike | null = session()): void {
  try {
    store?.setItem(RECORD_ON_OPEN + pageId, "1");
  } catch {
    // Not kept: the member presses Record themselves.
  }
}

/** Whether `pageId` was asked to record on open; asking clears it (once only). */
export function takeRecordOnOpen(pageId: string, store: StorageLike | null = session()): boolean {
  try {
    if (store?.getItem(RECORD_ON_OPEN + pageId) !== "1") return false;
    store.removeItem(RECORD_ON_OPEN + pageId);
    return true;
  } catch {
    return false;
  }
}

// ── Connecting: PKCE and the return page ─────────────────────

const PKCE_KEY = "keeper:calendar-pkce";
/** A started connect is good for as long as its state (ten minutes). */
const PKCE_TTL_MS = 10 * 60 * 1000;

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PKCE verifier (43 base64url characters) and its S256 challenge. */
export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const raw = new Uint8Array(32);
  globalThis.crypto.getRandomValues(raw);
  const verifier = base64url(raw);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

interface PendingConnect {
  orgId: string;
  provider: string;
  verifier: string;
  at: number;
}

/**
 * Kept in localStorage, not sessionStorage: the provider returns in the
 * popup, a window of its own on the same origin.
 */
export function rememberConnect(pending: Omit<PendingConnect, "at">, now: Date, store: StorageLike | null = storage()): void {
  try {
    store?.setItem(PKCE_KEY, JSON.stringify({ ...pending, at: now.getTime() }));
  } catch {
    // Not kept: completing fails with "start again".
  }
}

/** The connect this browser started, once (it is cleared), if still fresh. */
export function takeConnect(now: Date, store: StorageLike | null = storage()): PendingConnect | null {
  try {
    const raw = store?.getItem(PKCE_KEY);
    if (!raw) return null;
    store?.removeItem(PKCE_KEY);
    const p = JSON.parse(raw) as PendingConnect;
    if (typeof p.verifier !== "string" || typeof p.orgId !== "string" || now.getTime() - p.at > PKCE_TTL_MS) return null;
    return p;
  } catch {
    return null;
  }
}

/** What the provider's redirect put in the URL fragment. */
export function readConnectedFragment(hash: string): { provider: string; state: string; code: string | null; error: string | null } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const state = params.get("state");
  const provider = params.get("provider");
  if (!state || !provider) return null;
  return { provider, state, code: params.get("code"), error: params.get("error") };
}

// ── KG-20: a call the desktop app noticed ─────────────────────

/**
 * The calendar event this call most likely is: a meeting-like event on now
 * (from five minutes before its start to its end), the latest started first.
 */
export function eventForCall(events: readonly CalendarEvent[], now: Date): CalendarEvent | null {
  const t = now.getTime();
  const on = events.filter(
    (e) => isMeetingLike(e) && t >= Date.parse(e.startsAt) - 5 * 60_000 && t < Date.parse(e.endsAt),
  );
  on.sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  return on[0] ?? null;
}
