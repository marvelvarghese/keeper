// Google Calendar, read-only (keeper-meetings KG-15).
//
// The OAuth web-server flow with `access_type=offline` for a refresh token,
// the token refresh, revocation, and `events.list` on the primary calendar.
// The only scope ever asked for is `calendar.events.readonly`. Every network
// call goes through an injected `fetch` so the tests run offline.

import {
  calendarEventKey,
  GOOGLE_CALENDAR_SCOPE,
  type CalendarAttendee,
  type CalendarEvent,
  type CalendarResponseStatus,
} from "@saas/contracts/calendar";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

/** The most events one window answers; a day rarely holds more. */
export const GOOGLE_EVENTS_PAGE_SIZE = 100;

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function buildGoogleAuthorizeUrl(client: Pick<GoogleClient, "clientId" | "redirectUri">, state: string): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", client.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_CALENDAR_SCOPE);
  // A refresh token is only issued with offline access, and again on a
  // reconnect only when consent is shown.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("state", state);
  return url.toString();
}

export interface GoogleTokens {
  accessToken: string;
  expiresAt: Date;
  refreshToken: string | null;
  scopes: string[];
}

export type GoogleTokenResult =
  | { ok: true; tokens: GoogleTokens }
  /** `revoked`: the grant is gone (invalid_grant), the member must connect again. */
  | { ok: false; reason: "revoked" | "failed" };

async function tokenRequest(fetchImpl: FetchLike, body: Record<string, string>, now: Date): Promise<GoogleTokenResult> {
  let res: Response;
  try {
    res = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(body).toString(),
    });
  } catch {
    return { ok: false, reason: "failed" };
  }
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    // fall through with no fields
  }
  if (!res.ok) {
    return { ok: false, reason: json.error === "invalid_grant" ? "revoked" : "failed" };
  }
  const accessToken = typeof json.access_token === "string" ? json.access_token : null;
  if (!accessToken) return { ok: false, reason: "failed" };
  const expiresIn = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : 3600;
  return {
    ok: true,
    tokens: {
      accessToken,
      // A minute early, so a token is never used in its last seconds.
      expiresAt: new Date(now.getTime() + (expiresIn - 60) * 1000),
      refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : null,
      scopes: typeof json.scope === "string" ? json.scope.split(/\s+/).filter(Boolean) : [],
    },
  };
}

export function exchangeGoogleCode(
  fetchImpl: FetchLike,
  client: GoogleClient,
  code: string,
  now: Date,
): Promise<GoogleTokenResult> {
  return tokenRequest(
    fetchImpl,
    {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code,
      redirect_uri: client.redirectUri,
      grant_type: "authorization_code",
    },
    now,
  );
}

export function refreshGoogleToken(
  fetchImpl: FetchLike,
  client: Pick<GoogleClient, "clientId" | "clientSecret">,
  refreshToken: string,
  now: Date,
): Promise<GoogleTokenResult> {
  return tokenRequest(
    fetchImpl,
    {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    },
    now,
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
const VIDEO_LINK_RE = /https:\/\/[^\s"<>]*(zoom\.us\/[jwmy]|teams\.microsoft\.com\/l\/meetup-join|teams\.live\.com\/meet|meet\.google\.com\/|webex\.com\/|whereby\.com\/|around\.co\/)[^\s"<>]*/i;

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
  const entry = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video" && p.uri?.startsWith("https://"));
  if (entry?.uri) return entry.uri;
  if (e.hangoutLink?.startsWith("https://")) return e.hangoutLink;
  for (const text of [e.location, e.description]) {
    const m = text ? VIDEO_LINK_RE.exec(text) : null;
    if (m) return m[0];
  }
  return null;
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
  if (res.status === 401 || res.status === 403) return { ok: false, reason: "unauthorized" };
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
