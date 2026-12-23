// keeper-meetings KG7 (KG-15): a member's read-only calendar.
//
// A member connects their own calendar to a workspace. Keeper asks only to
// read events (Google `calendar.events.readonly`, Microsoft
// `Calendars.Read`), keeps the refresh token
// encrypted in integrations-worker and never writes to the calendar. The
// routes live under the integrations surface:
//
//   GET    /v1/organizations/{org}/integrations/calendar
//   POST   /v1/organizations/{org}/integrations/calendar/{provider}/connect
//   POST   /v1/organizations/{org}/integrations/calendar/{provider}/complete
//   DELETE /v1/organizations/{org}/integrations/calendar/{provider}
//   GET    /v1/organizations/{org}/integrations/calendar/events?from=&to=
//
// and the OAuth callback, which the provider redirects the browser to:
//
//   GET    /ingress/calendar/{provider}/callback
//
// The callback stores nothing: it sends the browser on to the app's
// `CALENDAR_CONNECTED_PATH` with the code and state in the URL fragment, and
// the signed-in member completes the connection there (`…/complete`). Only
// the member who started the flow can complete it, and only with the PKCE
// verifier their browser kept, so a consent link sent to someone else
// connects nothing.

export const CALENDAR_PROVIDERS = ["google", "microsoft"] as const;
export type CalendarProviderId = (typeof CALENDAR_PROVIDERS)[number];

export function isCalendarProvider(value: unknown): value is CalendarProviderId {
  return typeof value === "string" && (CALENDAR_PROVIDERS as readonly string[]).includes(value);
}

/** The read-only scope Keeper asks Google for. Nothing broader, ever. */
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";

/** The read-only scope Keeper asks Microsoft for (KG-16). Nothing broader, ever. */
export const MICROSOFT_CALENDAR_SCOPE = "https://graph.microsoft.com/Calendars.Read";

/** Where a provider's OAuth redirect arrives at the edge. */
export function calendarCallbackPath(provider: CalendarProviderId): string {
  return `/ingress/calendar/${provider}/callback`;
}

/** The widest window `GET …/calendar/events` answers for (one call). */
export const CALENDAR_EVENTS_MAX_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;

/** What the app sees of a connection. Never a token. */
export interface PublicCalendarAccount {
  provider: CalendarProviderId;
  /** `pending` while the OAuth window is open; `active` once connected. */
  status: "pending" | "active";
  /** The calendar's own address (Google: the primary calendar's id; Microsoft: its owner). */
  accountEmail: string | null;
  connectedAt: string | null;
}

/** `GET …/integrations/calendar` */
export interface ListCalendarAccountsResponse {
  accounts: PublicCalendarAccount[];
  /** Providers this deployment can connect (their OAuth client is configured). */
  available: CalendarProviderId[];
}

/** Where the provider's redirect lands in the app (code and state in the fragment). */
export const CALENDAR_CONNECTED_PATH = "/calendar/connected";

/** `POST …/integrations/calendar/{provider}/connect` */
export interface ConnectCalendarRequest {
  /** PKCE S256 challenge: base64url SHA-256 of the verifier the browser keeps, 43 characters. */
  codeChallenge: string;
  /** The app origin the member is on (one of the deployment's app origins). */
  appOrigin: string;
}

/** `POST …/integrations/calendar/{provider}/connect` — open `authorizeUrl` in a popup. */
export interface ConnectCalendarResponse {
  authorizeUrl: string;
  /** When the single-use state in the URL stops working. */
  expiresAt: string;
}

/** `POST …/integrations/calendar/{provider}/complete`, from the page the provider returned to. */
export interface CompleteCalendarRequest {
  code: string;
  state: string;
  /** The PKCE verifier whose challenge started the flow. */
  codeVerifier: string;
}

export interface CompleteCalendarResponse {
  account: PublicCalendarAccount;
}

/** `DELETE …/integrations/calendar/{provider}` */
export interface DisconnectCalendarResponse {
  disconnected: boolean;
}

export type CalendarResponseStatus = "accepted" | "declined" | "tentative" | "needs_action" | "unknown";

export interface CalendarAttendee {
  /** The display name the calendar has, else null. */
  name: string | null;
  email: string | null;
  /** This attendee is the member who connected the calendar. */
  self: boolean;
  organizer: boolean;
  response: CalendarResponseStatus;
}

export interface CalendarEvent {
  provider: CalendarProviderId;
  /** The provider's event id (for a recurring event, this occurrence's id). */
  id: string;
  /** KX-5: the provider's id of the recurring event this is one of; null or absent for a single one. */
  seriesId?: string | null;
  /** `<provider>:<id>`: what a meeting made from it remembers. */
  key: string;
  title: string;
  /** ISO-8601 instants; for an all-day event, midnight UTC of its dates. */
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  attendees: CalendarAttendee[];
  /** The video call link (Meet, Zoom, Teams…) when the event has one. */
  conferenceUrl: string | null;
  location: string | null;
  /** The member declined this event. */
  declined: boolean;
}

/** `GET …/integrations/calendar/events?from=<ISO>&to=<ISO>` — starts within the window. */
export interface ListCalendarEventsResponse {
  events: CalendarEvent[];
  /**
   * Connections that could not be read this time, e.g. the member revoked
   * Keeper's access at the provider (`reconnect`) or the provider failed
   * (`unavailable`), and those with more events than were read (`partial`).
   */
  problems: { provider: CalendarProviderId; reason: "reconnect" | "unavailable" | "partial" }[];
}

/**
 * What a meeting made from an event keeps (KG-15): sent on
 * `POST …/meetings` as `calendarEvent`, answered on the meeting.
 */
export interface MeetingCalendarEvent {
  provider: CalendarProviderId;
  eventId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  attendees: { name: string | null; email: string | null }[];
  /** KE-2: the member's own address in this calendar, which may not be the one they sign in with. */
  ownAddress?: string;
  /** KE-2: the day it was on for the member, `YYYY-MM-DD`. */
  day?: string;
  /** KX-5: the recurring event it is one of. */
  seriesId?: string;
}

/** The most attendees a meeting keeps from its event. */
export const MEETING_CALENDAR_ATTENDEES_MAX = 100;

export function calendarEventKey(provider: CalendarProviderId, eventId: string): string {
  return `${provider}:${eventId}`;
}
