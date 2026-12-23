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
  /** Null when the answer names none, which is not the same as granting none. */
  scopes: string[] | null;
  /** The OpenID Connect token, where `openid` was asked for (KX-3). */
  idToken?: string | null;
}

export type CalendarTokenResult =
  | { ok: true; tokens: CalendarTokens }
  /** `revoked`: the grant is gone, the member must connect again. */
  | {
      ok: false;
      reason: "revoked" | "failed";
      /** The OAuth error code, for the operator's log: never the provider's own words. */
      error: string;
    };

export type CalendarEventsResult =
  /** `partial`: the provider had more than Keeper read. */
  | { ok: true; events: CalendarEvent[]; partial?: boolean }
  /** `unauthorized`: a new token may do; `forbidden`: only the member connecting again may. */
  | { ok: false; reason: "unauthorized" | "forbidden" | "failed" };

/** `unreadable`: the account has no calendar Keeper can read, now or later. */
export type CalendarAddressResult = { ok: true; address: string | null } | { ok: false; reason: "unreadable" };

export interface CalendarProvider {
  id: CalendarProviderId;
  /** Who the member signs in with, for messages. */
  company: string;
  authorizeUrl(state: string, codeChallenge: string): string;
  exchangeCode(fetchImpl: FetchLike, code: string, codeVerifier: string, now: Date): Promise<CalendarTokenResult>;
  refresh(fetchImpl: FetchLike, refreshToken: string, now: Date): Promise<CalendarTokenResult>;
  /** Whether a grant's scopes let Keeper read events. */
  canReadEvents(scopes: string[] | null): boolean;
  /** The connected calendar's own address; null when it could not be read this time. */
  accountAddress(fetchImpl: FetchLike, accessToken: string, now: Date): Promise<CalendarAddressResult>;
  /** Events that overlap [from, to), soonest first. */
  listEvents(fetchImpl: FetchLike, accessToken: string, from: Date, to: Date, accountAddress: string | null): Promise<CalendarEventsResult>;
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
    return { ok: false, reason: "failed", error: "unreachable" };
  }
  let json: Record<string, unknown> = {};
  try {
    json = ((await res.json()) ?? {}) as Record<string, unknown>;
  } catch {
    // fall through with no fields
  }
  if (!res.ok) {
    // A code is a short word; anything else is not repeated into a log.
    const error = typeof json.error === "string" && /^[a-z_]{1,64}$/.test(json.error) ? json.error : "unknown";
    return { ok: false, reason: goneErrors.includes(error) ? "revoked" : "failed", error };
  }
  const accessToken = typeof json.access_token === "string" ? json.access_token : null;
  if (!accessToken) return { ok: false, reason: "failed", error: "no_access_token" };
  const expiresIn = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : 3600;
  return {
    ok: true,
    tokens: {
      accessToken,
      // A minute early, so a token is never used in its last seconds.
      expiresAt: new Date(now.getTime() + (expiresIn - 60) * 1000),
      refreshToken: typeof json.refresh_token === "string" && json.refresh_token ? json.refresh_token : null,
      scopes: typeof json.scope === "string" ? json.scope.split(/\s+/).filter(Boolean) : null,
      idToken: typeof json.id_token === "string" ? json.id_token : null,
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
