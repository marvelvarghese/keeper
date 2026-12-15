// A member's read-only calendar (keeper-meetings KG7, KG-15; design §11).
//
//   GET    /v1/organizations/{org}/integrations/calendar
//   POST   /v1/organizations/{org}/integrations/calendar/{provider}/connect
//   DELETE /v1/organizations/{org}/integrations/calendar/{provider}
//   GET    /v1/organizations/{org}/integrations/calendar/events?from=&to=
//   GET    /ingress/calendar/{provider}/callback       (the OAuth redirect)
//
// The connection is the member's own: every query is scoped by the org and
// the actor's subject id, and only a signed-in person (subject type `user`)
// may connect one. The connect flow is the GitHub one's discipline (state.ts):
// an HMAC-signed state carrying a nonce whose hash is stored on the pending
// row and consumed once by the callback. Tokens are stored as AES-256-GCM
// envelopes (encryption.ts). Keeper only reads events, and never writes to
// the calendar.

import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import {
  CALENDAR_EVENTS_MAX_WINDOW_MS,
  GOOGLE_CALENDAR_SCOPE,
  isCalendarProvider,
  type CalendarEvent,
  type CalendarProviderId,
  type ConnectCalendarResponse,
  type DisconnectCalendarResponse,
  type ListCalendarAccountsResponse,
  type ListCalendarEventsResponse,
  type PublicCalendarAccount,
} from "@saas/contracts/calendar";
import {
  createCalendarAccountsRepository,
  type CalendarAccount,
  type CalendarAccountsRepository,
} from "@saas/db/integrations";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createEncryptionAdapter, type CiphertextEnvelope, type EncryptionAdapter } from "../encryption.js";
import { fetchAuthorizationContext } from "../membership-client.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { generateUuid } from "../ids.js";
import {
  CONNECT_STATE_TTL_MS,
  generateStateNonce,
  hashStateNonce,
  signConnectState,
  verifyConnectState,
} from "../state.js";
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleCode,
  listGoogleEvents,
  refreshGoogleToken,
  revokeGoogleToken,
  type FetchLike,
  type GoogleClient,
} from "../calendar/google.js";

/** The state's provider tag, so a GitHub state can never complete a calendar connect. */
const STATE_PROVIDER = "calendar-google";

export const GOOGLE_CALENDAR_CALLBACK_PATH = "/ingress/calendar/google/callback";

/** Test seam: a fake executor, a fake fetch and a clock; production omits them. */
export interface CalendarDeps {
  executor?: SqlExecutor;
  fetchImpl?: FetchLike;
  now?: () => Date;
}

interface Ready {
  repo: CalendarAccountsRepository;
  crypto: EncryptionAdapter;
  google: GoogleClient;
  fetchImpl: FetchLike;
  now: Date;
  done: () => Promise<void>;
}

function googleClient(env: Env): GoogleClient | null {
  const clientId = env.GOOGLE_CALENDAR_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const base = env.CALENDAR_OAUTH_REDIRECT_BASE_URL?.trim().replace(/\/+$/, "");
  if (!clientId || !clientSecret || !base || !env.INTEGRATIONS_STATE_SECRET) return null;
  return { clientId, clientSecret, redirectUri: `${base}${GOOGLE_CALENDAR_CALLBACK_PATH}` };
}

/** The providers this deployment can connect. */
export function availableCalendarProviders(env: Env): CalendarProviderId[] {
  return googleClient(env) && env.SECRET_ENCRYPTION_KEY ? ["google"] : [];
}

async function prepare(env: Env, deps: CalendarDeps | undefined): Promise<Ready | null> {
  const google = googleClient(env);
  const crypto = await createEncryptionAdapter(env.SECRET_ENCRYPTION_KEY);
  if (!google || !crypto || (!deps?.executor && !env.PLATFORM_DB)) return null;
  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const owned = !deps?.executor;
  return {
    repo: createCalendarAccountsRepository(executor),
    crypto,
    google,
    fetchImpl: deps?.fetchImpl ?? ((input, init) => fetch(input, init)),
    now: deps?.now?.() ?? new Date(),
    done: async () => {
      if (owned && "dispose" in executor && typeof (executor as { dispose?: unknown }).dispose === "function") {
        await (executor as unknown as { dispose: () => Promise<void> }).dispose();
      }
    },
  };
}

function notConfigured(requestId: string): Response {
  return errorResponse("calendar_not_configured", "Calendar connections are not set up on this deployment", 503, requestId);
}

/**
 * A person who belongs to the workspace. Agents and service principals have
 * no calendar of their own; anyone else answers 404, as for a workspace that
 * does not exist.
 */
async function requireMember(env: Env, actor: ActorContext, orgId: Uuid, requestId: string): Promise<Response | null> {
  if (actor.subjectType !== "user") return errorResponse("not_found", "Not found", 404, requestId);
  const context = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER!, actor.subjectId, actor.subjectType, orgId, requestId);
  if (!context.ok || context.memberships.length === 0) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  return null;
}

function toPublic(account: CalendarAccount): PublicCalendarAccount {
  return {
    provider: account.provider,
    status: account.status,
    accountEmail: account.accountEmail,
    connectedAt: account.connectedAt?.toISOString() ?? null,
  };
}

async function seal(crypto: EncryptionAdapter, value: string): Promise<string> {
  return JSON.stringify(await crypto.encrypt(value));
}

async function open(crypto: EncryptionAdapter, sealed: string | null): Promise<string | null> {
  if (!sealed) return null;
  try {
    return await crypto.decrypt(JSON.parse(sealed) as CiphertextEnvelope);
  } catch {
    return null;
  }
}

function parseProvider(raw: string, requestId: string): CalendarProviderId | Response {
  return isCalendarProvider(raw) ? raw : errorResponse("not_found", "Not found", 404, requestId);
}

// ── GET …/integrations/calendar ─────────────────────────────

export async function handleListCalendarAccounts(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  deps?: CalendarDeps,
): Promise<Response> {
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  const available = availableCalendarProviders(env);
  if (!deps?.executor && !env.PLATFORM_DB) return notConfigured(requestId);
  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const listed = await createCalendarAccountsRepository(executor).listForMember(orgId, actor.subjectId);
  if (!listed.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  const data: ListCalendarAccountsResponse = { accounts: listed.value.map(toPublic), available };
  return successResponse(data, requestId);
}

// ── POST …/integrations/calendar/{provider}/connect ─────────

export async function handleConnectCalendar(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  providerRaw: string,
  deps?: CalendarDeps,
): Promise<Response> {
  const provider = parseProvider(providerRaw, requestId);
  if (provider instanceof Response) return provider;
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  // Microsoft 365 is KG-16.
  if (provider !== "google") return errorResponse("not_found", "Not found", 404, requestId);

  const ready = await prepare(env, deps);
  if (!ready) return notConfigured(requestId);
  try {
    const nonce = generateStateNonce();
    const expiresAt = new Date(ready.now.getTime() + CONNECT_STATE_TTL_MS);
    const begun = await ready.repo.beginConnect({
      id: generateUuid() as Uuid,
      orgId,
      subjectId: actor.subjectId,
      provider,
      stateNonceHash: await hashStateNonce(nonce),
      stateExpiresAt: expiresAt,
    });
    if (!begun.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    const state = await signConnectState(
      { n: nonce, p: STATE_PROVIDER, c: begun.value.id, o: orgId, exp: expiresAt.getTime() },
      env.INTEGRATIONS_STATE_SECRET!,
    );
    const data: ConnectCalendarResponse = {
      authorizeUrl: buildGoogleAuthorizeUrl(ready.google, state),
      expiresAt: expiresAt.toISOString(),
    };
    return successResponse(data, requestId, 201);
  } finally {
    await ready.done();
  }
}

// ── DELETE …/integrations/calendar/{provider} ───────────────

export async function handleDisconnectCalendar(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  providerRaw: string,
  deps?: CalendarDeps,
): Promise<Response> {
  const provider = parseProvider(providerRaw, requestId);
  if (provider instanceof Response) return provider;
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  if (!deps?.executor && !env.PLATFORM_DB) return notConfigured(requestId);
  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const repo = createCalendarAccountsRepository(executor);

  const found = await repo.getForMember(orgId, actor.subjectId, provider);
  if (!found.ok && found.error.kind !== "not_found") {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }
  // Tell Google first (best effort), then forget the token whatever it said.
  if (found.ok && provider === "google") {
    const crypto = await createEncryptionAdapter(env.SECRET_ENCRYPTION_KEY);
    const token = crypto ? await open(crypto, found.value.refreshTokenCiphertext) : null;
    if (token) await revokeGoogleToken(deps?.fetchImpl ?? ((i, init) => fetch(i, init)), token);
  }
  const removed = await repo.remove(orgId, actor.subjectId, provider);
  if (!removed.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  const data: DisconnectCalendarResponse = { disconnected: removed.value.deleted };
  return successResponse(data, requestId);
}

// ── GET /ingress/calendar/google/callback ───────────────────

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The popup's last page: what happened, then it closes itself. */
export function calendarPopupPage(kind: "success" | "error", title: string, message: string): Response {
  const dot = kind === "success" ? "#1F7A80" : "#D7372B";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body{font-family:ui-sans-serif,system-ui,sans-serif;background:#F8F9FA;color:#17212B;
       display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
  .card{max-width:24rem;text-align:center;padding:2rem}
  .dot{width:.75rem;height:.75rem;border-radius:9999px;background:${dot};margin:0 auto 1rem}
  h1{font-size:1.125rem;font-weight:700;margin:0 0 .5rem}
  p{font-size:.9375rem;line-height:1.5;color:#4A5561;margin:0}
</style></head>
<body><div class="card"><div class="dot"></div>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)} You can close this window.</p></div>
<script>setTimeout(function(){window.close()},2500)</script>
</body></html>`;
  return new Response(html, {
    status: kind === "success" ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

const START_AGAIN = "Start again from Settings, Calendar.";

export async function handleGoogleCalendarCallback(
  request: Request,
  env: Env,
  requestId: string,
  deps?: CalendarDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");

  const ready = await prepare(env, deps);
  if (!ready) return calendarPopupPage("error", "Calendar is not available", "Calendar connections are not set up here.");
  try {
    if (!state) return calendarPopupPage("error", "Calendar not connected", START_AGAIN);
    const payload = await verifyConnectState(state, env.INTEGRATIONS_STATE_SECRET!, ready.now.getTime());
    if (!payload || payload.p !== STATE_PROVIDER) {
      return calendarPopupPage("error", "Calendar not connected", `This link has expired or was already used. ${START_AGAIN}`);
    }
    // Single use: the row's state is cleared in the same statement.
    const consumed = await ready.repo.consumeState(await hashStateNonce(payload.n), ready.now);
    if (!consumed.ok || consumed.value.id !== payload.c || consumed.value.orgId !== payload.o) {
      return calendarPopupPage("error", "Calendar not connected", `This link has expired or was already used. ${START_AGAIN}`);
    }
    const account = consumed.value;
    const dropIfNew = async (): Promise<void> => {
      if (account.status === "pending") await ready.repo.remove(account.orgId as Uuid, account.subjectId, account.provider);
    };

    // The member said no at Google, or Google refused.
    if (url.searchParams.get("error") || !code) {
      await dropIfNew();
      return calendarPopupPage("error", "Calendar not connected", "Keeper was not given access to your calendar.");
    }

    const exchanged = await exchangeGoogleCode(ready.fetchImpl, ready.google, code, ready.now);
    if (!exchanged.ok || !exchanged.tokens.refreshToken) {
      await dropIfNew();
      return calendarPopupPage("error", "Calendar not connected", `Google did not complete the connection. ${START_AGAIN}`);
    }
    // Google lets a person untick a scope on its consent screen.
    if (!exchanged.tokens.scopes.includes(GOOGLE_CALENDAR_SCOPE)) {
      await revokeGoogleToken(ready.fetchImpl, exchanged.tokens.refreshToken);
      await dropIfNew();
      return calendarPopupPage(
        "error",
        "Calendar not connected",
        `Keeper needs permission to see your calendar events. ${START_AGAIN}`,
      );
    }

    // The primary calendar's name is its address; one cheap read tells it.
    const probe = await listGoogleEvents(
      ready.fetchImpl,
      exchanged.tokens.accessToken,
      ready.now,
      new Date(ready.now.getTime() + 60_000),
      1,
    );
    const activated = await ready.repo.activate(account.id, {
      accountEmail: probe.ok ? probe.calendarName : null,
      refreshTokenCiphertext: await seal(ready.crypto, exchanged.tokens.refreshToken),
      accessTokenCiphertext: await seal(ready.crypto, exchanged.tokens.accessToken),
      accessExpiresAt: exchanged.tokens.expiresAt,
    });
    if (!activated.ok) {
      return calendarPopupPage("error", "Calendar not connected", `Something went wrong on our side. ${START_AGAIN}`);
    }
    return calendarPopupPage("success", "Calendar connected", "Keeper can now show your meetings.");
  } finally {
    await ready.done();
  }
}

// ── GET …/integrations/calendar/events ──────────────────────

type TokenOutcome = { ok: true; token: string } | { ok: false; reason: "reconnect" | "unavailable" };

async function accessToken(ready: Ready, account: CalendarAccount, forceRefresh: boolean): Promise<TokenOutcome> {
  if (!forceRefresh && account.accessExpiresAt && account.accessExpiresAt.getTime() > ready.now.getTime() + 30_000) {
    const cached = await open(ready.crypto, account.accessTokenCiphertext);
    if (cached) return { ok: true, token: cached };
  }
  const refresh = await open(ready.crypto, account.refreshTokenCiphertext);
  if (!refresh) return { ok: false, reason: "reconnect" };
  const refreshed = await refreshGoogleToken(ready.fetchImpl, ready.google, refresh, ready.now);
  if (!refreshed.ok) return { ok: false, reason: refreshed.reason === "revoked" ? "reconnect" : "unavailable" };
  await ready.repo.cacheAccessToken(account.id, await seal(ready.crypto, refreshed.tokens.accessToken), refreshed.tokens.expiresAt);
  return { ok: true, token: refreshed.tokens.accessToken };
}

function parseWindow(url: URL): { from: Date; to: Date } | { error: Record<string, string[]> } {
  const fromRaw = url.searchParams.get("from");
  const toRaw = url.searchParams.get("to");
  const from = fromRaw ? new Date(fromRaw) : null;
  const to = toRaw ? new Date(toRaw) : null;
  const fields: Record<string, string[]> = {};
  if (!from || Number.isNaN(from.getTime())) fields.from = ["Must be an ISO-8601 instant"];
  if (!to || Number.isNaN(to.getTime())) fields.to = ["Must be an ISO-8601 instant"];
  if (Object.keys(fields).length > 0) return { error: fields };
  if (to!.getTime() <= from!.getTime()) return { error: { to: ["Must be after from"] } };
  if (to!.getTime() - from!.getTime() > CALENDAR_EVENTS_MAX_WINDOW_MS) {
    return { error: { to: ["The window may be at most eight days"] } };
  }
  return { from: from!, to: to! };
}

export async function handleListCalendarEvents(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  deps?: CalendarDeps,
): Promise<Response> {
  const window = parseWindow(new URL(request.url));
  if ("error" in window) return validationError(requestId, window.error);
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;

  const ready = await prepare(env, deps);
  if (!ready) {
    const empty: ListCalendarEventsResponse = { events: [], problems: [] };
    return successResponse(empty, requestId);
  }
  try {
    const listed = await ready.repo.listForMember(orgId, actor.subjectId);
    if (!listed.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);

    const events: CalendarEvent[] = [];
    const problems: ListCalendarEventsResponse["problems"] = [];
    for (const account of listed.value) {
      if (account.status !== "active" || account.provider !== "google") continue;
      let token = await accessToken(ready, account, false);
      if (!token.ok) {
        problems.push({ provider: account.provider, reason: token.reason });
        continue;
      }
      let result = await listGoogleEvents(ready.fetchImpl, token.token, window.from, window.to);
      if (!result.ok && result.reason === "unauthorized") {
        // The cached token may have been revoked early: one refresh, one retry.
        token = await accessToken(ready, account, true);
        if (!token.ok) {
          problems.push({ provider: account.provider, reason: token.reason });
          continue;
        }
        result = await listGoogleEvents(ready.fetchImpl, token.token, window.from, window.to);
      }
      if (!result.ok) {
        problems.push({ provider: account.provider, reason: result.reason === "unauthorized" ? "reconnect" : "unavailable" });
        continue;
      }
      events.push(...result.events);
    }
    events.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.title.localeCompare(b.title));
    const data: ListCalendarEventsResponse = { events, problems };
    return successResponse(data, requestId);
  } finally {
    await ready.done();
  }
}
