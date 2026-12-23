// Microsoft 365 and Outlook calendars, read-only (keeper-meetings KG-16).
//
// The Microsoft identity platform's authorization code flow (v2.0 endpoints)
// and Microsoft Graph's calendar view of the member's default calendar. The
// only permission ever asked for is `Calendars.Read`; `offline_access` beside
// it is what makes Microsoft issue a refresh token at all.
//
// Two differences from Google matter to the caller: every refresh answers a
// new refresh token that replaces the old one, and there is no endpoint with
// which an app holding only Calendars.Read can end its own grant, so
// disconnecting deletes Keeper's tokens and the member can remove the app
// from their Microsoft account.

import {
  calendarEventKey,
  MICROSOFT_CALENDAR_SCOPE,
  type CalendarAttendee,
  type CalendarEvent,
  type CalendarResponseStatus,
} from "@saas/contracts/calendar";
import {
  tokenRequest,
  videoHostLink,
  videoLinkIn,
  type CalendarAddressResult,
  type CalendarEventsResult,
  type CalendarProvider,
  type FetchLike,
  type OAuthClient,
} from "./provider.js";

// `common`: work, school and personal Microsoft accounts.
export const MICROSOFT_AUTHORIZE_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
export const MICROSOFT_TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GRAPH = "https://graph.microsoft.com/v1.0";

const REQUESTED_SCOPE = `offline_access ${MICROSOFT_CALENDAR_SCOPE}`;

export const MICROSOFT_EVENTS_PAGE_SIZE = 100;
/** Graph may answer short pages, and cancelled events count in them: read a few. */
export const MICROSOFT_EVENTS_MAX_PAGES = 3;

const EVENT_FIELDS = [
  "id",
  "seriesMasterId",
  "subject",
  "start",
  "end",
  "isAllDay",
  "isCancelled",
  "isOrganizer",
  "organizer",
  "attendees",
  "responseStatus",
  "showAs",
  "location",
  "onlineMeeting",
  "onlineMeetingUrl",
  "body",
].join(",");

/** The answers that mean the member has to sign in and consent again. */
const GONE_ERRORS = ["invalid_grant", "interaction_required", "consent_required", "login_required"];

export function buildMicrosoftAuthorizeUrl(
  client: Pick<OAuthClient, "clientId" | "redirectUri">,
  state: string,
  codeChallenge: string,
  scope: string = REQUESTED_SCOPE,
): string {
  const url = new URL(MICROSOFT_AUTHORIZE_URL);
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", client.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", scope);
  // Many people are signed in to a work and a personal account: ask which.
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/**
 * Microsoft names a Graph scope with or without its resource, in any case, and
 * may name none at all when it granted what was asked for.
 */
export function grantsCalendarsRead(scopes: string[] | null): boolean {
  if (scopes === null) return true;
  return scopes.some((s) => s.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, "") === "calendars.read");
}

// ── The calendar view ───────────────────────────────────────

interface GraphTime {
  dateTime?: string;
  timeZone?: string;
}

interface GraphAddress {
  name?: string | null;
  address?: string | null;
}

export interface GraphEvent {
  id?: string;
  /** On an occurrence or an exception: the series' id. */
  seriesMasterId?: string | null;
  subject?: string | null;
  start?: GraphTime;
  end?: GraphTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  organizer?: { emailAddress?: GraphAddress } | null;
  attendees?: { type?: string; status?: { response?: string } | null; emailAddress?: GraphAddress }[] | null;
  responseStatus?: { response?: string } | null;
  showAs?: string;
  location?: { displayName?: string | null } | null;
  onlineMeeting?: { joinUrl?: string | null } | null;
  onlineMeetingUrl?: string | null;
  body?: { content?: string | null } | null;
}

function response(status: string | undefined): CalendarResponseStatus {
  switch (status) {
    case "accepted":
    case "organizer":
      return "accepted";
    case "declined":
      return "declined";
    case "tentativelyAccepted":
      return "tentative";
    case "notResponded":
      return "needs_action";
    default:
      return "unknown";
  }
}

/** Graph's times carry no offset; Keeper asks for UTC and reads nothing else. */
function instant(t: GraphTime | undefined, allDay: boolean): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(\.\d+)?Z?$/.exec(t?.dateTime ?? "");
  if (!m) return null;
  if (allDay) return `${m[1]}T00:00:00.000Z`;
  if (t?.timeZone !== "UTC") return null;
  const parsed = Date.parse(`${m[1]}T${m[2]}Z`);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function sameAddress(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

function people(e: GraphEvent, accountAddress: string | null): CalendarAttendee[] {
  const organizer = e.organizer?.emailAddress?.address?.trim() || null;
  const list: CalendarAttendee[] = (e.attendees ?? [])
    .filter((a) => a.type !== "resource")
    .map((a) => {
      const email = a.emailAddress?.address?.trim() || null;
      const runs = sameAddress(email, organizer);
      const name = a.emailAddress?.name?.trim() || null;
      return {
        // Outlook repeats the address as the name of someone it does not know.
        name: sameAddress(name, email) ? null : name,
        email,
        self: sameAddress(email, accountAddress) || (runs && e.isOrganizer === true),
        organizer: runs,
        response: runs ? ("accepted" as const) : response(a.status?.response),
      };
    });
  // Outlook keeps the organizer out of the attendees; Google lists them. An
  // event with nobody invited has none in either.
  if (list.length > 0 && organizer && !list.some((a) => a.organizer)) {
    const name = e.organizer?.emailAddress?.name?.trim() || null;
    list.unshift({
      name: sameAddress(name, organizer) ? null : name,
      email: organizer,
      self: e.isOrganizer === true || sameAddress(organizer, accountAddress),
      organizer: true,
      response: "accepted",
    });
  }
  // The member's own answer is on the event, whichever address was invited.
  const own = response(e.responseStatus?.response);
  if (own !== "unknown") for (const a of list) if (a.self && !a.organizer) a.response = own;
  return list;
}

/** Microsoft's event, as Keeper shows it; null for what is not a meeting. */
export function mapMicrosoftEvent(e: GraphEvent, accountAddress: string | null): CalendarEvent | null {
  if (!e.id || e.isCancelled === true) return null;
  const allDay = e.isAllDay === true;
  const startsAt = instant(e.start, allDay);
  const endsAt = instant(e.end, allDay);
  if (!startsAt || !endsAt) return null;
  const attendees = people(e, accountAddress);
  // "Out of office" and "working elsewhere" with nobody invited are a status.
  if (attendees.length === 0 && (e.showAs === "oof" || e.showAs === "workingElsewhere")) return null;
  const location = e.location?.displayName?.trim() || null;
  const online = [e.onlineMeeting?.joinUrl, e.onlineMeetingUrl].map((u) => (u ? videoHostLink(u) : null)).find(Boolean);
  return {
    provider: "microsoft",
    id: e.id,
    seriesId: e.seriesMasterId || null,
    key: calendarEventKey("microsoft", e.id),
    title: e.subject?.trim() || "Untitled event",
    startsAt,
    endsAt,
    allDay,
    attendees,
    conferenceUrl: online ?? videoLinkIn([location, e.body?.content]),
    location,
    declined: e.responseStatus?.response === "declined",
  };
}

/** The 403s a new consent or sign-in can settle; a missing mailbox or licence is not one. */
const CONSENT_ERRORS = ["ErrorAccessDenied", "AccessDenied", "Authorization_RequestDenied"];

async function refusal(res: Response): Promise<"unauthorized" | "forbidden" | "failed"> {
  if (res.status === 401) return "unauthorized";
  if (res.status !== 403) return "failed";
  if ((res.headers.get("www-authenticate") ?? "").includes("insufficient_claims")) return "forbidden";
  const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
  return CONSENT_ERRORS.includes(body?.error?.code ?? "") ? "forbidden" : "failed";
}

/** The next page, if it is Graph's own calendar view: the member's token goes with it. */
function nextPage(link: unknown): string | null {
  if (typeof link !== "string") return null;
  try {
    const url = new URL(link);
    const own = url.origin === "https://graph.microsoft.com" && url.pathname.startsWith("/v1.0/") && !url.username && !url.password;
    return own ? link : null;
  } catch {
    return null;
  }
}

async function listMicrosoftEvents(
  fetchImpl: FetchLike,
  accessToken: string,
  from: Date,
  to: Date,
  accountAddress: string | null,
): Promise<CalendarEventsResult> {
  const url = new URL(`${GRAPH}/me/calendarView`);
  url.searchParams.set("startDateTime", from.toISOString());
  url.searchParams.set("endDateTime", to.toISOString());
  url.searchParams.set("$orderby", "start/dateTime");
  url.searchParams.set("$top", String(MICROSOFT_EVENTS_PAGE_SIZE));
  url.searchParams.set("$select", EVENT_FIELDS);
  const events: CalendarEvent[] = [];
  let page: string | null = url.toString();
  let more = false;
  try {
    for (let n = 0; page && n < MICROSOFT_EVENTS_MAX_PAGES; n += 1) {
      const res = await fetchImpl(page, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          // Immutable ids: a meeting remembers its event by id.
          prefer: 'outlook.timezone="UTC", outlook.body-content-type="text", IdType="ImmutableId"',
        },
      });
      if (!res.ok) return { ok: false, reason: await refusal(res) };
      const json = (await res.json()) as { value?: GraphEvent[]; "@odata.nextLink"?: unknown };
      for (const e of json.value ?? []) {
        const event = mapMicrosoftEvent(e, accountAddress);
        if (event) events.push(event);
      }
      more = Boolean(json["@odata.nextLink"]);
      page = nextPage(json["@odata.nextLink"]);
    }
  } catch {
    return { ok: false, reason: "failed" };
  }
  return { ok: true, events, partial: more };
}

/** The calendar's owner: readable with Calendars.Read, unlike `/me`. */
async function ownerAddress(fetchImpl: FetchLike, accessToken: string): Promise<CalendarAddressResult> {
  try {
    const res = await fetchImpl(`${GRAPH}/me/calendar?$select=owner`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
    // No mailbox, no licence for one, or not one Graph reaches.
    if (res.status === 403 || res.status === 404) return { ok: false, reason: "unreadable" };
    if (!res.ok) return { ok: true, address: null };
    const json = (await res.json()) as { owner?: GraphAddress | null };
    return { ok: true, address: json.owner?.address?.trim() || null };
  } catch {
    return { ok: true, address: null };
  }
}

export function microsoftCalendar(client: OAuthClient, scope: string = REQUESTED_SCOPE): CalendarProvider {
  const credentials = { client_id: client.clientId, client_secret: client.clientSecret, scope };
  return {
    id: "microsoft",
    company: "Microsoft",
    authorizeUrl: (state, codeChallenge) => buildMicrosoftAuthorizeUrl(client, state, codeChallenge, scope),
    exchangeCode: (fetchImpl, code, codeVerifier, now) =>
      tokenRequest(
        fetchImpl,
        MICROSOFT_TOKEN_URL,
        { ...credentials, code, code_verifier: codeVerifier, redirect_uri: client.redirectUri, grant_type: "authorization_code" },
        now,
        GONE_ERRORS,
      ),
    refresh: (fetchImpl, refreshToken, now) =>
      tokenRequest(
        fetchImpl,
        MICROSOFT_TOKEN_URL,
        { ...credentials, refresh_token: refreshToken, grant_type: "refresh_token" },
        now,
        GONE_ERRORS,
      ),
    canReadEvents: grantsCalendarsRead,
    accountAddress: (fetchImpl, accessToken) => ownerAddress(fetchImpl, accessToken),
    listEvents: listMicrosoftEvents,
  };
}
