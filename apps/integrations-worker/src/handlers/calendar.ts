// A member's read-only calendar (keeper-meetings KG7: KG-15 Google,
// KG-16 Microsoft; design §11).
//
//   GET    /v1/organizations/{org}/integrations/calendar
//   POST   /v1/organizations/{org}/integrations/calendar/{provider}/connect
//   POST   /v1/organizations/{org}/integrations/calendar/{provider}/complete
//   DELETE /v1/organizations/{org}/integrations/calendar/{provider}
//   GET    /v1/organizations/{org}/integrations/calendar/events?from=&to=
//   GET    /ingress/calendar/{provider}/callback       (the OAuth redirect)
//
// The connection is the member's own: every query is scoped by the org and
// the actor's subject id, and only a signed-in person (subject type `user`)
// may connect one.
//
// The flow binds the consent to the member who started it. Connect stores a
// pending row with the hash of a single-use nonce (in an HMAC-signed state,
// state.ts) and the app origin; the authorize URL carries a PKCE challenge
// whose verifier only the member's browser holds. The callback, reached by
// any browser, stores nothing: it checks the state and sends the browser on
// to the app. There the signed-in member calls `complete`, which consumes the
// state only if the row is that member's in that workspace, and exchanges the
// code with the verifier. A consent link forwarded to someone else therefore
// connects nothing to the forwarder's account. Tokens are stored as
// AES-256-GCM envelopes (encryption.ts). Keeper never writes to the calendar.

import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import {
  CALENDAR_CONNECTED_PATH,
  CALENDAR_EVENTS_MAX_WINDOW_MS,
  CALENDAR_PROVIDERS,
  calendarCallbackPath,
  isCalendarProvider,
  type CalendarEvent,
  type CalendarProviderId,
  type CompleteCalendarResponse,
  type ConnectCalendarResponse,
  type DisconnectCalendarResponse,
  type ListCalendarAccountsResponse,
  type ListCalendarEventsResponse,
  type PublicCalendarAccount,
} from "@saas/contracts/calendar";
import {
  createCalendarAccountsRepository,
  createMailAccountsRepository,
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
import { googleCalendar, revokeGoogleToken } from "../calendar/google.js";
import { microsoftCalendar } from "../calendar/microsoft.js";
import type { CalendarProvider, FetchLike } from "../calendar/provider.js";

/** The state's provider tag: a GitHub state, or another calendar's, completes nothing here. */
function stateTag(provider: CalendarProviderId): string {
  return `calendar-${provider}`;
}

/** The provider whose OAuth redirect this path is, or null. */
export function calendarCallbackProvider(pathname: string): CalendarProviderId | null {
  return CALENDAR_PROVIDERS.find((p) => calendarCallbackPath(p) === pathname) ?? null;
}

/** Test seam: a fake executor, a fake fetch and a clock; production omits them. */
export interface CalendarDeps {
  executor?: SqlExecutor;
  fetchImpl?: FetchLike;
  now?: () => Date;
}

export interface Ready {
  repo: CalendarAccountsRepository;
  crypto: EncryptionAdapter;
  fetchImpl: FetchLike;
  now: Date;
  done: () => Promise<void>;
}

/** The provider with this deployment's OAuth client, or null while its client is not set up. */
function configuredProvider(env: Env, provider: CalendarProviderId): CalendarProvider | null {
  const [id, clientSecret] =
    provider === "google"
      ? [env.GOOGLE_CALENDAR_CLIENT_ID, env.GOOGLE_CALENDAR_CLIENT_SECRET]
      : [env.MICROSOFT_CALENDAR_CLIENT_ID, env.MICROSOFT_CALENDAR_CLIENT_SECRET];
  const clientId = id?.trim();
  const base = env.CALENDAR_OAUTH_REDIRECT_BASE_URL?.trim().replace(/\/+$/, "");
  if (!clientId || !clientSecret || !base || !env.INTEGRATIONS_STATE_SECRET) return null;
  const client = { clientId, clientSecret, redirectUri: `${base}${calendarCallbackPath(provider)}` };
  return provider === "google" ? googleCalendar(client) : microsoftCalendar(client);
}

/** The app origins the provider may send the browser back to. */
export function appOrigins(env: Env): string[] {
  return (env.CALENDAR_APP_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter((o) => /^https?:\/\/[^/]+$/.test(o));
}

/** The providers this deployment can connect. */
export function availableCalendarProviders(env: Env): CalendarProviderId[] {
  if (!env.SECRET_ENCRYPTION_KEY || appOrigins(env).length === 0) return [];
  return CALENDAR_PROVIDERS.filter((p) => configuredProvider(env, p) !== null);
}

async function prepare(env: Env, deps: CalendarDeps | undefined): Promise<Ready | null> {
  const crypto = await createEncryptionAdapter(env.SECRET_ENCRYPTION_KEY);
  if (!crypto || appOrigins(env).length === 0 || (!deps?.executor && !env.PLATFORM_DB)) return null;
  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const owned = !deps?.executor;
  return {
    repo: createCalendarAccountsRepository(executor),
    crypto,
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
export async function requireMember(env: Env, actor: ActorContext, orgId: Uuid, requestId: string): Promise<Response | null> {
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

export async function seal(crypto: EncryptionAdapter, value: string): Promise<string> {
  return JSON.stringify(await crypto.encrypt(value));
}

export async function open(crypto: EncryptionAdapter, sealed: string | null): Promise<string | null> {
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

export const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
export const CODE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

export async function readJson(request: Request, max = 8192): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => "");
  if (text.length > max) return null;
  try {
    const parsed = JSON.parse(text || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function handleConnectCalendar(
  request: Request,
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

  const body = await readJson(request);
  const fields: Record<string, string[]> = {};
  const codeChallenge = body?.codeChallenge;
  if (typeof codeChallenge !== "string" || !CODE_CHALLENGE_RE.test(codeChallenge)) {
    fields.codeChallenge = ["Must be a PKCE S256 challenge (43 base64url characters)"];
  }
  const appOrigin = typeof body?.appOrigin === "string" ? body.appOrigin.replace(/\/+$/, "") : null;
  if (!appOrigin || !appOrigins(env).includes(appOrigin)) fields.appOrigin = ["Must be one of this deployment's app origins"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const calendar = configuredProvider(env, provider);
  const ready = calendar ? await prepare(env, deps) : null;
  if (!calendar || !ready) return notConfigured(requestId);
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
      returnOrigin: appOrigin!,
    });
    if (!begun.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    const state = await signConnectState(
      { n: nonce, p: stateTag(provider), c: begun.value.id, o: orgId, exp: expiresAt.getTime() },
      env.INTEGRATIONS_STATE_SECRET!,
    );
    const data: ConnectCalendarResponse = {
      authorizeUrl: calendar.authorizeUrl(state, codeChallenge as string),
      expiresAt: expiresAt.toISOString(),
    };
    return successResponse(data, requestId, 201);
  } finally {
    await ready.done();
  }
}

// ── DELETE …/integrations/calendar/{provider} ───────────────

/**
 * How to end a grant at its provider. Needs only the token, so it works after
 * the client is taken out of the configuration: the row holds the last copy.
 * Microsoft has no endpoint for it.
 */
const REVOKE: Partial<Record<CalendarProviderId, typeof revokeGoogleToken>> = { google: revokeGoogleToken };

/**
 * KX-3: whether Google's permission may still serve the member's other kind of
 * connection (`other`: mail for the calendar, the calendar for mail). Google
 * ends all that was allowed to a project at once, and a client's id begins with
 * its project's number. A calendar's "address" can be its title, or missing, so
 * any connection of the same member counts; and what could not be counted does.
 */
export async function otherConnectionLives(env: Env, other: CalendarAccountsRepository, subjectId: string, address: string | null): Promise<boolean> {
  const project = (id: string | undefined) => id?.trim().split("-")[0] || null;
  const [calendar, mail] = [project(env.GOOGLE_CALENDAR_CLIENT_ID), project(env.GOOGLE_MAIL_CLIENT_ID)];
  if (calendar && mail && calendar !== mail) return false;
  const active = await other.countActiveOf("google", subjectId, address);
  return !active.ok || active.value > 0;
}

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
  // Tell the provider first (best effort), then forget the token whatever it
  // said. Google's revocation ends the whole grant to Keeper's client, so it
  // is skipped while the same Google account is connected elsewhere (another
  // workspace, another member's row). Microsoft has nothing to call: deleting
  // the row is the whole of it.
  const revoke = REVOKE[provider];
  const shared =
    revoke && found.ok && found.value.accountEmail
      ? await repo.countOtherActiveForAccount(found.value.id, provider, found.value.accountEmail)
      : null;
  // KX-3: nor while it may still serve the member's mail.
  const mails = revoke && found.ok && (await otherConnectionLives(env, createMailAccountsRepository(executor), actor.subjectId, found.value.accountEmail));
  if (revoke && found.ok && !(shared?.ok && shared.value > 0) && !mails) {
    const crypto = await createEncryptionAdapter(env.SECRET_ENCRYPTION_KEY);
    const token = crypto ? await open(crypto, found.value.refreshTokenCiphertext) : null;
    if (token) await revoke(deps?.fetchImpl ?? ((i, init) => fetch(i, init)), token);
  }
  const removed = await repo.remove(orgId, actor.subjectId, provider);
  if (!removed.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  const data: DisconnectCalendarResponse = { disconnected: removed.value.deleted };
  return successResponse(data, requestId);
}

// ── GET /ingress/calendar/{provider}/callback ───────────────────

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

export function redirectTo(url: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

/**
 * Any browser may arrive here, so nothing is stored: a valid, unexpired
 * state is sent on to the app origin that started the flow, with the provider's
 * answer in the URL fragment (never sent to a server, never in a log).
 */
export async function handleCalendarCallback(
  request: Request,
  env: Env,
  provider: CalendarProviderId,
  deps?: CalendarDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");

  const ready = configuredProvider(env, provider) ? await prepare(env, deps) : null;
  if (!ready) return calendarPopupPage("error", "Calendar is not available", "Calendar connections are not set up here.");
  try {
    if (!state) return calendarPopupPage("error", "Calendar not connected", START_AGAIN);
    const payload = await verifyConnectState(state, env.INTEGRATIONS_STATE_SECRET!, ready.now.getTime());
    if (!payload || payload.p !== stateTag(provider)) {
      return calendarPopupPage("error", "Calendar not connected", `This link has expired or was already used. ${START_AGAIN}`);
    }
    const pending = await ready.repo.peekState(await hashStateNonce(payload.n), ready.now);
    const origin = pending.ok ? pending.value.returnOrigin : null;
    if (!pending.ok || pending.value.id !== payload.c || pending.value.orgId !== payload.o || !origin || !appOrigins(env).includes(origin)) {
      return calendarPopupPage("error", "Calendar not connected", `This link has expired or was already used. ${START_AGAIN}`);
    }
    const fragment = new URLSearchParams({ provider, state });
    if (code && !error) fragment.set("code", code);
    else fragment.set("error", error ?? "no_code");
    return redirectTo(`${origin}${CALENDAR_CONNECTED_PATH}#${fragment.toString()}`);
  } finally {
    await ready.done();
  }
}

// ── POST …/integrations/calendar/{provider}/complete ────────

export async function handleCompleteCalendar(
  request: Request,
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

  const body = await readJson(request);
  const code = body?.code;
  const state = body?.state;
  const verifier = body?.codeVerifier;
  const fields: Record<string, string[]> = {};
  if (typeof code !== "string" || code.length === 0 || code.length > 4096) fields.code = ["Required"];
  if (typeof state !== "string" || state.length === 0 || state.length > 2048) fields.state = ["Required"];
  if (typeof verifier !== "string" || !CODE_VERIFIER_RE.test(verifier)) fields.codeVerifier = ["Must be a PKCE verifier"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const calendar = configuredProvider(env, provider);
  const ready = calendar ? await prepare(env, deps) : null;
  if (!calendar || !ready) return notConfigured(requestId);
  const expired = () =>
    errorResponse("calendar_link_expired", "This connection has expired or is not yours. Start again.", 404, requestId);
  try {
    const payload = await verifyConnectState(state as string, env.INTEGRATIONS_STATE_SECRET!, ready.now.getTime());
    if (!payload || payload.p !== stateTag(provider) || payload.o !== orgId) return expired();
    // Used up only by its owner: anyone else finds nothing and leaves it be.
    const consumed = await ready.repo.consumeState(await hashStateNonce(payload.n), ready.now, orgId, actor.subjectId);
    if (!consumed.ok || consumed.value.id !== payload.c) return expired();
    const account = consumed.value;
    const dropIfNew = async (): Promise<void> => {
      if (account.status === "pending") await ready.repo.remove(orgId, actor.subjectId, account.provider);
    };

    const exchanged = await calendar.exchangeCode(ready.fetchImpl, code as string, verifier as string, ready.now);
    if (!exchanged.ok || !exchanged.tokens.refreshToken) {
      if (!exchanged.ok) logTokenFailure(provider, exchanged);
      await dropIfNew();
      return errorResponse("calendar_not_connected", `${calendar.company} did not complete the connection. Start again.`, 422, requestId);
    }
    // Google lets a person untick a scope on its consent screen. Nothing is
    // kept; the grant is not revoked here, as it may also be the member's
    // sign-in grant to the same client.
    if (!calendar.canReadEvents(exchanged.tokens.scopes)) {
      await dropIfNew();
      return errorResponse(
        "calendar_scope_missing",
        "Keeper needs permission to see your calendar events. Start again and allow it.",
        422,
        requestId,
      );
    }

    const owner = await calendar.accountAddress(ready.fetchImpl, exchanged.tokens.accessToken, ready.now);
    if (!owner.ok) {
      await dropIfNew();
      return errorResponse("calendar_unreadable", `This ${calendar.company} account has no calendar Keeper can read. Try another account.`, 422, requestId);
    }
    const activated = await ready.repo.activate(account.id, {
      accountEmail: owner.address,
      refreshTokenCiphertext: await seal(ready.crypto, exchanged.tokens.refreshToken),
      accessTokenCiphertext: await seal(ready.crypto, exchanged.tokens.accessToken),
      accessExpiresAt: exchanged.tokens.expiresAt,
    });
    if (!activated.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    const data: CompleteCalendarResponse = { account: toPublic(activated.value) };
    return successResponse(data, requestId);
  } finally {
    await ready.done();
  }
}

// ── GET …/integrations/calendar/events ──────────────────────

/** Provider and OAuth error code only. An expired client secret shows here as `invalid_client`. */
export function logTokenFailure(provider: string, failure: { reason: "revoked" | "failed"; error: string }): void {
  if (failure.reason === "revoked") return; // the member's doing, and the member is told
  console.warn(JSON.stringify({ level: "warn", msg: "calendar.token.failed", provider, error: failure.error }));
}

type TokenOutcome = { ok: true; token: string } | { ok: false; reason: "reconnect" | "unavailable" };

export async function accessToken(ready: Ready, calendar: { id: string; refresh: CalendarProvider["refresh"] }, account: CalendarAccount, forceRefresh: boolean): Promise<TokenOutcome> {
  if (!forceRefresh && account.accessExpiresAt && account.accessExpiresAt.getTime() > ready.now.getTime() + 30_000) {
    const cached = await open(ready.crypto, account.accessTokenCiphertext);
    if (cached) return { ok: true, token: cached };
  }
  const refresh = await open(ready.crypto, account.refreshTokenCiphertext);
  if (!refresh || !account.refreshTokenCiphertext) return { ok: false, reason: "reconnect" };
  const refreshed = await calendar.refresh(ready.fetchImpl, refresh, ready.now);
  if (!refreshed.ok) {
    logTokenFailure(calendar.id, refreshed);
    return { ok: false, reason: refreshed.reason === "revoked" ? "reconnect" : "unavailable" };
  }
  const { tokens } = refreshed;
  await ready.repo.cacheTokens(account.id, {
    usedRefreshTokenCiphertext: account.refreshTokenCiphertext,
    accessTokenCiphertext: await seal(ready.crypto, tokens.accessToken),
    accessExpiresAt: tokens.expiresAt,
    // Microsoft replaces the refresh token on every use; Google sends none.
    refreshTokenCiphertext: tokens.refreshToken ? await seal(ready.crypto, tokens.refreshToken) : null,
  });
  return { ok: true, token: tokens.accessToken };
}

type ReadOutcome = { ok: true; events: CalendarEvent[]; partial?: boolean } | { ok: false; reason: "reconnect" | "unavailable" };

async function readEvents(
  ready: Ready,
  calendar: CalendarProvider,
  account: CalendarAccount,
  window: { from: Date; to: Date },
): Promise<ReadOutcome> {
  // The cached token may have been revoked early: one refresh, one retry.
  for (const forceRefresh of [false, true]) {
    const token = await accessToken(ready, calendar, account, forceRefresh);
    if (!token.ok) return token;
    const result = await calendar.listEvents(ready.fetchImpl, token.token, window.from, window.to, account.accountEmail);
    if (result.ok) return result;
    if (result.reason === "failed") return { ok: false, reason: "unavailable" };
    if (result.reason === "forbidden") return { ok: false, reason: "reconnect" };
  }
  return { ok: false, reason: "reconnect" };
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

    // Side by side, so one slow provider does not add to the other's wait.
    const read = await Promise.all(
      listed.value
        .filter((account) => account.status === "active")
        .map(async (account) => {
          const calendar = configuredProvider(env, account.provider);
          const outcome: ReadOutcome = calendar ? await readEvents(ready, calendar, account, window) : { ok: false, reason: "unavailable" };
          return { provider: account.provider, outcome };
        }),
    );
    const events: CalendarEvent[] = [];
    const problems: ListCalendarEventsResponse["problems"] = [];
    for (const { provider, outcome } of read) {
      if (!outcome.ok) problems.push({ provider, reason: outcome.reason });
      else {
        events.push(...outcome.events);
        if (outcome.partial) problems.push({ provider, reason: "partial" });
      }
    }
    events.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.title.localeCompare(b.title));
    const data: ListCalendarEventsResponse = { events, problems };
    return successResponse(data, requestId);
  } finally {
    await ready.done();
  }
}
