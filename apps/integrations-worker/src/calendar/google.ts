// Google Calendar, read-only (keeper-meetings KG-15).
//
// The OAuth web-server flow with `access_type=offline` for a refresh token,
// the token refresh, revocation, and `events.list` on the primary calendar.
// The only scope ever asked for is `calendar.events.readonly` (KX-3's mail asks
// for its own, for tokens of its own: src/mail/google.ts). Every network
// call goes through an injected `fetch` so the tests run offline.

import {
  calendarEventKey,
  GOOGLE_CALENDAR_SCOPE,
  type CalendarAttendee,
  type CalendarEvent,
  type CalendarResponseStatus,
} from "@saas/contracts/calendar";
import {
  tokenRequest,
  videoHostLink,
  videoLinkIn,
  type CalendarProvider,
  type CalendarTokenResult,
  type FetchLike,
  type OAuthClient,
} from "./provider.js";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

/** The most events one window answers; a day rarely holds more. */
export const GOOGLE_EVENTS_PAGE_SIZE = 100;

export function buildGoogleAuthorizeUrl(
  client: Pick<OAuthClient, "clientId" | "redirectUri">,
  state: string,
  codeChallenge: string,
  scope: string = GOOGLE_CALENDAR_SCOPE,
): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", client.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scope);
  // A refresh token is only issued with offline access, and again on a
  // reconnect only when consent is shown.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("state", state);
  // PKCE: the code is useless without the verifier the member's browser kept.
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function exchangeGoogleCode(
  fetchImpl: FetchLike,
  client: OAuthClient,
  code: string,
  codeVerifier: string,
  now: Date,
): Promise<CalendarTokenResult> {
  return tokenRequest(
    fetchImpl,
    GOOGLE_TOKEN_URL,
    {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code,
      code_verifier: codeVerifier,
      redirect_uri: client.redirectUri,
      grant_type: "authorization_code",
    },
    now,
    ["invalid_grant"],
  );
}

export function refreshGoogleToken(
  fetchImpl: FetchLike,
  client: Pick<OAuthClient, "clientId" | "clientSecret">,
  refreshToken: string,
  now: Date,
): Promise<CalendarTokenResult> {
  return tokenRequest(
    fetchImpl,
    GOOGLE_TOKEN_URL,
    {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    },
    now,
    ["invalid_grant"],
  );
}

/** Best effort: disconnecting deletes Keeper's copy whatever Google answers. */
export async function revokeGoogleToken(fetchImpl: FetchLike, token: string): Promise<boolean> {
  try {
    const res = await fetchImpl(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── events.list ─────────────────────────────────────────────

interface GoogleEventTime {
  dateTime?: string;
  date?: string;
}

interface GoogleAttendee {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  responseStatus?: string;
  resource?: boolean;
}

interface GoogleEvent {
  id?: string;
  /** On one of a recurring event: that event's id. */
  recurringEventId?: string;
  status?: string;
  eventType?: string;
  summary?: string;
  start?: GoogleEventTime;
  end?: GoogleEventTime;
  location?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  attendees?: GoogleAttendee[];
  description?: string;
}

const NOT_MEETINGS = new Set(["workingLocation", "outOfOffice", "focusTime", "birthday"]);
function response(status: string | undefined): CalendarResponseStatus {
  switch (status) {
    case "accepted":
      return "accepted";
    case "declined":
      return "declined";
    case "tentative":
      return "tentative";
    case "needsAction":
      return "needs_action";
    default:
      return "unknown";
  }
}

function instant(t: GoogleEventTime | undefined): { iso: string; allDay: boolean } | null {
  if (t?.dateTime && !Number.isNaN(Date.parse(t.dateTime))) return { iso: new Date(t.dateTime).toISOString(), allDay: false };
  if (t?.date && /^\d{4}-\d{2}-\d{2}$/.test(t.date)) return { iso: `${t.date}T00:00:00.000Z`, allDay: true };
  return null;
}

function videoLink(e: GoogleEvent): string | null {
  for (const entry of e.conferenceData?.entryPoints ?? []) {
    const link = entry.entryPointType === "video" && entry.uri ? videoHostLink(entry.uri) : null;
    if (link) return link;
  }
  const hangout = e.hangoutLink ? videoHostLink(e.hangoutLink) : null;
  if (hangout) return hangout;
  return videoLinkIn([e.location, e.description]);
}

/** Google's event, as Keeper shows it; null for what is not a meeting. */
export function mapGoogleEvent(e: GoogleEvent): CalendarEvent | null {
  if (!e.id || e.status === "cancelled") return null;
  if (e.eventType && NOT_MEETINGS.has(e.eventType)) return null;
  const start = instant(e.start);
  const end = instant(e.end);
  if (!start || !end) return null;
  const attendees: CalendarAttendee[] = (e.attendees ?? [])
    .filter((a) => !a.resource)
    .map((a) => ({
      name: a.displayName?.trim() || null,
      email: a.email ?? null,
      self: a.self === true,
      organizer: a.organizer === true,
      response: response(a.responseStatus),
    }));
  const me = attendees.find((a) => a.self);
  return {
    provider: "google",
    id: e.id,
    seriesId: e.recurringEventId || null,
    key: calendarEventKey("google", e.id),
    title: e.summary?.trim() || "Untitled event",
    startsAt: start.iso,
    endsAt: end.iso,
    allDay: start.allDay,
    attendees,
    conferenceUrl: videoLink(e),
    location: e.location?.trim() || null,
    declined: me?.response === "declined",
  };
}

export type GoogleEventsResult =
  | { ok: true; events: CalendarEvent[]; calendarName: string | null }
  | { ok: false; reason: "unauthorized" | "failed" };

/** Events of the primary calendar that overlap [from, to), soonest first. */
export async function listGoogleEvents(
  fetchImpl: FetchLike,
  accessToken: string,
  from: Date,
  to: Date,
  pageSize = GOOGLE_EVENTS_PAGE_SIZE,
): Promise<GoogleEventsResult> {
  const url = new URL(EVENTS_URL);
  url.searchParams.set("timeMin", from.toISOString());
  url.searchParams.set("timeMax", to.toISOString());
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("orderBy", "startTime");
  url.searchParams.set("maxResults", String(pageSize));
  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
  } catch {
    return { ok: false, reason: "failed" };
  }
  if (res.status === 401) return { ok: false, reason: "unauthorized" };
  if (res.status === 403) {
    // 403 is also Google's quota and rate-limit answer: only a permission
    // reason means the grant is gone.
    const body = (await res.json().catch(() => null)) as { error?: { errors?: { reason?: string }[] } } | null;
    const reason = body?.error?.errors?.[0]?.reason ?? "";
    return { ok: false, reason: reason === "insufficientPermissions" || reason === "forbidden" ? "unauthorized" : "failed" };
  }
  if (!res.ok) return { ok: false, reason: "failed" };
  let json: { items?: GoogleEvent[]; summary?: string };
  try {
    json = (await res.json()) as { items?: GoogleEvent[]; summary?: string };
  } catch {
    return { ok: false, reason: "failed" };
  }
  const events = (json.items ?? []).map(mapGoogleEvent).filter((e): e is CalendarEvent => e !== null);
  return { ok: true, events, calendarName: typeof json.summary === "string" ? json.summary : null };
}

export function googleCalendar(client: OAuthClient): CalendarProvider {
  return {
    id: "google",
    company: "Google",
    authorizeUrl: (state, codeChallenge) => buildGoogleAuthorizeUrl(client, state, codeChallenge),
    exchangeCode: (fetchImpl, code, codeVerifier, now) => exchangeGoogleCode(fetchImpl, client, code, codeVerifier, now),
    refresh: (fetchImpl, refreshToken, now) => refreshGoogleToken(fetchImpl, client, refreshToken, now),
    canReadEvents: (scopes) => scopes?.includes(GOOGLE_CALENDAR_SCOPE) ?? false,
    // The primary calendar's name is its address; one cheap read tells it.
    accountAddress: async (fetchImpl, accessToken, now) => {
      const probe = await listGoogleEvents(fetchImpl, accessToken, now, new Date(now.getTime() + 60_000), 1);
      return { ok: true, address: probe.ok ? probe.calendarName : null };
    },
    listEvents: (fetchImpl, accessToken, from, to) => listGoogleEvents(fetchImpl, accessToken, from, to),
  };
}
