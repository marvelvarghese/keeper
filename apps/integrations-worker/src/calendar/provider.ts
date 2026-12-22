// What the calendar handlers need from a provider (keeper-meetings KG-15,
// KG-16). The connect flow, the storage and the membership checks are shared
// (handlers/calendar.ts); a provider only speaks to its own endpoints. Every
// network call goes through an injected `fetch` so the tests run offline.

import type { CalendarEvent, CalendarProviderId } from "@saas/contracts/calendar";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface CalendarTokens {
  accessToken: string;
  expiresAt: Date;
  /** Null when the answer carries none (Google's refresh); Microsoft sends a new one each time. */
  refreshToken: string | null;
  scopes: string[];
}

export type CalendarTokenResult =
  | { ok: true; tokens: CalendarTokens }
  /** `revoked`: the grant is gone, the member must connect again. */
  | { ok: false; reason: "revoked" | "failed" };

export type CalendarEventsResult =
  | { ok: true; events: CalendarEvent[] }
  | { ok: false; reason: "unauthorized" | "failed" };

export interface CalendarProvider {
  id: CalendarProviderId;
  /** Who the member signs in with, for messages. */
  company: string;
  authorizeUrl(state: string, codeChallenge: string): string;
  exchangeCode(fetchImpl: FetchLike, code: string, codeVerifier: string, now: Date): Promise<CalendarTokenResult>;
  refresh(fetchImpl: FetchLike, refreshToken: string, now: Date): Promise<CalendarTokenResult>;
  /** Whether a grant's scopes let Keeper read events. */
  canReadEvents(scopes: string[]): boolean;
  /** The connected calendar's own address; null when it cannot be read. */
  accountAddress(fetchImpl: FetchLike, accessToken: string, now: Date): Promise<string | null>;
  /** Events that overlap [from, to), soonest first. */
  listEvents(fetchImpl: FetchLike, accessToken: string, from: Date, to: Date, accountAddress: string | null): Promise<CalendarEventsResult>;
  /** Best effort; absent where the provider has no endpoint to revoke one app's grant. */
  revoke?(fetchImpl: FetchLike, refreshToken: string): Promise<boolean>;
}

/** One request to an OAuth 2.0 token endpoint; `goneErrors` are the errors that end the grant. */
export async function tokenRequest(
  fetchImpl: FetchLike,
  url: string,
  body: Record<string, string>,
  now: Date,
  goneErrors: readonly string[],
): Promise<CalendarTokenResult> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(body).toString(),
    });
  } catch {
    return { ok: false, reason: "failed" };
  }
  let json: Record<string, unknown> = {};
  try {
    json = ((await res.json()) ?? {}) as Record<string, unknown>;
  } catch {
    // fall through with no fields
  }
  if (!res.ok) {
    return { ok: false, reason: typeof json.error === "string" && goneErrors.includes(json.error) ? "revoked" : "failed" };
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
      refreshToken: typeof json.refresh_token === "string" && json.refresh_token ? json.refresh_token : null,
      scopes: typeof json.scope === "string" ? json.scope.split(/\s+/).filter(Boolean) : [],
    },
  };
}

// ── Join links ──────────────────────────────────────────────

/** Hosts a "Join" link may point at (the host itself or a subdomain of it). */
const VIDEO_HOSTS = ["zoom.us", "zoom.com", "teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft", "meet.google.com", "webex.com", "whereby.com", "around.co", "gotomeeting.com", "bluejeans.com"];
const URL_RE = /https:\/\/[^\s"<>]+/gi;

/** A call link on a known video host, else null: an invite cannot make "Join" point anywhere else. */
export function videoHostLink(candidate: string): string | null {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  return VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? url.toString() : null;
}

/** The first call link written in any of the texts, in order. */
export function videoLinkIn(texts: (string | null | undefined)[]): string | null {
  for (const text of texts) {
    for (const m of text?.match(URL_RE) ?? []) {
      const link = videoHostLink(m.replace(/[).,;]+$/, ""));
      if (link) return link;
    }
  }
  return null;
}
