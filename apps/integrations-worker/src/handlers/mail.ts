// A member's own mail, to send with (keeper-followup KX-3, design §3).
//
//   GET    /v1/organizations/{org}/integrations/mail
//   POST   /v1/organizations/{org}/integrations/mail/{provider}/connect
//   POST   /v1/organizations/{org}/integrations/mail/{provider}/complete
//   DELETE /v1/organizations/{org}/integrations/mail/{provider}
//   GET    /ingress/mail/{provider}/callback        (the OAuth redirect)
//   POST   /v1/internal/mail/send                   (meetings-worker only)
//
// The connection is made as the calendar's is, step for step (calendar.ts says
// why each is there), and kept apart from it: another consent, another row,
// other tokens. The one thing it is for is the last route, which sends one
// message, once, when a member has pressed Send on it. It is not in the edge's
// routes, and answers only meetings-worker, which holds the draft and sees to
// it that a second press finds nothing to send.
//
// Nothing of a message is ever logged, nor to whom it went.

import { isEmailAddress } from "@saas/contracts/follow-ups";
import {
  isMailProvider,
  isPlainAddress,
  MAIL_CONNECTED_PATH,
  MAIL_PROVIDERS,
  mailCallbackPath,
  type CompleteMailResponse,
  type ConnectMailResponse,
  type DisconnectMailResponse,
  type ListMailAccountsResponse,
  type MailNotSentReason,
  type MailProviderId,
  type PublicMailAccount,
  type SendMailResponse,
} from "@saas/contracts/mail";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createCalendarAccountsRepository, createMailAccountsRepository, type CalendarAccount } from "@saas/db/integrations";
import { revokeGoogleToken } from "../calendar/google.js";
import type { FetchLike } from "../calendar/provider.js";
import { createEncryptionAdapter } from "../encryption.js";
import type { Env } from "../env.js";
import { errorResponse, notFound, successResponse, validationError } from "../http.js";
import { generateUuid, parseOrgPublicId } from "../ids.js";
import { googleMail } from "../mail/google.js";
import { microsoftMail } from "../mail/microsoft.js";
import { idTokenClaims, type Mail, type MailProvider } from "../mail/provider.js";
import type { ActorContext } from "../router.js";
import { CONNECT_STATE_TTL_MS, generateStateNonce, hashStateNonce, signConnectState, verifyConnectState } from "../state.js";
import {
  accessToken,
  appOrigins,
  calendarPopupPage,
  CODE_CHALLENGE_RE,
  CODE_VERIFIER_RE,
  logTokenFailure,
  open,
  otherConnectionLives,
  readJson,
  redirectTo,
  requireMember,
  seal,
  type CalendarDeps,
  type Ready,
} from "./calendar.js";

/** meetings-worker waits longer than two of each. */
const TOKEN_TIMEOUT_MS = 10_000;
const SEND_TIMEOUT_MS = 25_000;
const BODY_MAX = 200_000;
const RECIPIENTS_MAX = 50;

const stateTag = (provider: MailProviderId) => `mail-${provider}`;

export function mailCallbackProvider(pathname: string): MailProviderId | null {
  return MAIL_PROVIDERS.find((p) => mailCallbackPath(p) === pathname) ?? null;
}

function clientIds(env: Env, provider: MailProviderId) {
  return provider === "google"
    ? { id: env.GOOGLE_MAIL_CLIENT_ID?.trim(), secret: env.GOOGLE_MAIL_CLIENT_SECRET }
    : { id: env.MICROSOFT_MAIL_CLIENT_ID?.trim(), secret: env.MICROSOFT_MAIL_CLIENT_SECRET };
}

/** The provider with this deployment's mail client, or null while that is not set up. */
function configured(env: Env, provider: MailProviderId): MailProvider | null {
  const { id, secret } = clientIds(env, provider);
  const base = env.CALENDAR_OAUTH_REDIRECT_BASE_URL?.trim().replace(/\/+$/, "");
  if (!id || !secret || !base || !env.INTEGRATIONS_STATE_SECRET || !env.SECRET_ENCRYPTION_KEY || appOrigins(env).length === 0) return null;
  const client = { clientId: id, clientSecret: secret, redirectUri: `${base}${mailCallbackPath(provider)}` };
  return provider === "google" ? googleMail(client) : microsoftMail(client);
}

const withTimeout = (fetchImpl: FetchLike, ms: number): FetchLike => (input, init) => fetchImpl(input, { ...init, redirect: "manual", signal: AbortSignal.timeout(ms) });

async function prepare(env: Env, deps: CalendarDeps | undefined): Promise<Ready | null> {
  const crypto = await createEncryptionAdapter(env.SECRET_ENCRYPTION_KEY);
  if (!crypto || (!deps?.executor && !env.PLATFORM_DB)) return null;
  const owned = deps?.executor ? null : createSqlExecutor(env.PLATFORM_DB!);
  return {
    repo: createMailAccountsRepository(deps?.executor ?? owned!),
    crypto,
    fetchImpl: withTimeout(deps?.fetchImpl ?? ((input, init) => fetch(input, init)), TOKEN_TIMEOUT_MS),
    now: deps?.now?.() ?? new Date(),
    done: async () => void (await owned?.dispose()),
  };
}

const unavailable = (requestId: string) => errorResponse("internal_error", "Service unavailable", 503, requestId);
const notConfigured = (requestId: string) => errorResponse("mail_not_configured", "Sending from your own mail is not set up on this deployment", 503, requestId);

const toPublic = (a: CalendarAccount): PublicMailAccount => ({ provider: a.provider, status: a.status, address: a.accountEmail, connectedAt: a.connectedAt?.toISOString() ?? null });

export async function handleListMailAccounts(env: Env, requestId: string, actor: ActorContext, orgId: Uuid, deps?: CalendarDeps): Promise<Response> {
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  const listed = await createMailAccountsRepository(deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!)).listForMember(orgId, actor.subjectId);
  if (!listed.ok) return unavailable(requestId);
  return successResponse({ accounts: listed.value.map(toPublic), available: MAIL_PROVIDERS.filter((p) => configured(env, p) !== null) } satisfies ListMailAccountsResponse, requestId);
}

export async function handleConnectMail(request: Request, env: Env, requestId: string, actor: ActorContext, orgId: Uuid, provider: string, deps?: CalendarDeps): Promise<Response> {
  if (!isMailProvider(provider)) return notFound(requestId, "mail");
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  const body = await readJson(request);
  const fields: Record<string, string[]> = {};
  const codeChallenge = body?.codeChallenge;
  if (typeof codeChallenge !== "string" || !CODE_CHALLENGE_RE.test(codeChallenge)) fields.codeChallenge = ["Must be a PKCE S256 challenge (43 base64url characters)"];
  const appOrigin = typeof body?.appOrigin === "string" ? body.appOrigin.replace(/\/+$/, "") : "";
  if (!appOrigins(env).includes(appOrigin)) fields.appOrigin = ["Must be one of this deployment's app origins"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const mail = configured(env, provider);
  const ready = mail ? await prepare(env, deps) : null;
  if (!mail || !ready) return notConfigured(requestId);
  try {
    const nonce = generateStateNonce();
    const expiresAt = new Date(ready.now.getTime() + CONNECT_STATE_TTL_MS);
    const begun = await ready.repo.beginConnect({ id: generateUuid() as Uuid, orgId, subjectId: actor.subjectId, provider, stateNonceHash: await hashStateNonce(nonce), stateExpiresAt: expiresAt, returnOrigin: appOrigin });
    if (!begun.ok) return unavailable(requestId);
    const state = await signConnectState({ n: nonce, p: stateTag(provider), c: begun.value.id, o: orgId, exp: expiresAt.getTime() }, env.INTEGRATIONS_STATE_SECRET!);
    return successResponse({ authorizeUrl: mail.authorizeUrl(state, codeChallenge as string), expiresAt: expiresAt.toISOString() } satisfies ConnectMailResponse, requestId, 201);
  } finally {
    await ready.done();
  }
}

/** Any browser may arrive here, so nothing is stored; the app completes it as the member who started. */
export async function handleMailCallback(request: Request, env: Env, provider: MailProviderId, deps?: CalendarDeps): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const [state, code, error] = [query.get("state"), query.get("code"), query.get("error")];
  const again = () => calendarPopupPage("error", "Mail not connected", "This link has expired or was already used. Start again from the follow-up.");
  const ready = configured(env, provider) ? await prepare(env, deps) : null;
  if (!ready) return calendarPopupPage("error", "Mail is not available", "Sending from your own mail is not set up here.");
  try {
    const payload = state ? await verifyConnectState(state, env.INTEGRATIONS_STATE_SECRET!, ready.now.getTime()) : null;
    if (!payload || payload.p !== stateTag(provider)) return again();
    const pending = await ready.repo.peekState(await hashStateNonce(payload.n), ready.now);
    const origin = pending.ok ? pending.value.returnOrigin : null;
    if (!pending.ok || pending.value.id !== payload.c || pending.value.orgId !== payload.o || !origin || !appOrigins(env).includes(origin)) return again();
    const fragment = new URLSearchParams({ provider, state: state! });
    if (code && !error) fragment.set("code", code);
    else fragment.set("error", error ?? "no_code");
    return redirectTo(`${origin}${MAIL_CONNECTED_PATH}#${fragment.toString()}`);
  } finally {
    await ready.done();
  }
}

export async function handleCompleteMail(request: Request, env: Env, requestId: string, actor: ActorContext, orgId: Uuid, provider: string, deps?: CalendarDeps): Promise<Response> {
  if (!isMailProvider(provider)) return notFound(requestId, "mail");
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  const body = await readJson(request);
  const { code, state, codeVerifier: verifier } = body ?? {};
  const fields: Record<string, string[]> = {};
  if (typeof code !== "string" || code.length === 0 || code.length > 4096) fields.code = ["Required"];
  if (typeof state !== "string" || state.length === 0 || state.length > 2048) fields.state = ["Required"];
  if (typeof verifier !== "string" || !CODE_VERIFIER_RE.test(verifier)) fields.codeVerifier = ["Must be a PKCE verifier"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const mail = configured(env, provider);
  const ready = mail ? await prepare(env, deps) : null;
  if (!mail || !ready) return notConfigured(requestId);
  const expired = () => errorResponse("mail_link_expired", "This connection has expired or is not yours. Start again.", 404, requestId);
  try {
    const payload = await verifyConnectState(state as string, env.INTEGRATIONS_STATE_SECRET!, ready.now.getTime());
    if (!payload || payload.p !== stateTag(provider) || payload.o !== orgId) return expired();
    const consumed = await ready.repo.consumeState(await hashStateNonce(payload.n), ready.now, orgId, actor.subjectId);
    if (!consumed.ok || consumed.value.id !== payload.c) return expired();
    const account = consumed.value;
    /** Nothing of a connection that did not come about is kept; one that was there stays. */
    const refuse = async (errorCode: string, message: string): Promise<Response> => {
      if (account.status === "pending") await ready.repo.remove(orgId, actor.subjectId, provider);
      return errorResponse(errorCode, message, 422, requestId);
    };
    const exchanged = await mail.exchangeCode(ready.fetchImpl, code as string, verifier as string, ready.now);
    if (!exchanged.ok || !exchanged.tokens.refreshToken) {
      if (!exchanged.ok) logTokenFailure(stateTag(provider), exchanged);
      return await refuse("mail_not_connected", `${mail.company} did not complete the connection. Start again.`);
    }
    if (!mail.canSend(exchanged.tokens.scopes)) return await refuse("mail_scope_missing", "Keeper needs permission to send. Start again and allow it.");
    const address = mail.address(idTokenClaims(exchanged.tokens.idToken));
    if (!isEmailAddress(address) || !isPlainAddress(address)) return await refuse("mail_address_unknown", `${mail.company} did not say which address this is. Try another account.`);
    const activated = await ready.repo.activate(account.id, {
      accountEmail: address,
      refreshTokenCiphertext: await seal(ready.crypto, exchanged.tokens.refreshToken),
      accessTokenCiphertext: await seal(ready.crypto, exchanged.tokens.accessToken),
      accessExpiresAt: exchanged.tokens.expiresAt,
    });
    // Another account in its place: this was the last copy of the old one's token, which can send.
    if (activated.ok && provider === "google" && account.status === "active" && account.accountEmail !== address) {
      await revokeGoogle(env, deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!), actor.subjectId, account, deps);
    }
    return activated.ok ? successResponse({ account: toPublic(activated.value) } satisfies CompleteMailResponse, requestId) : unavailable(requestId);
  } finally {
    await ready.done();
  }
}

/** Ends the permission at Google, unless another connection may live by it. */
async function revokeGoogle(env: Env, executor: SqlExecutor, subjectId: string, account: CalendarAccount, deps: CalendarDeps | undefined): Promise<boolean> {
  if (await otherConnectionLives(env, createCalendarAccountsRepository(executor), subjectId, account.accountEmail)) return false;
  if (account.accountEmail) {
    const others = await createMailAccountsRepository(executor).countOtherActiveForAccount(account.id, "google", account.accountEmail);
    if (!others.ok || others.value > 0) return false;
  }
  const crypto = await createEncryptionAdapter(env.SECRET_ENCRYPTION_KEY);
  const token = crypto ? await open(crypto, account.refreshTokenCiphertext) : null;
  return token ? revokeGoogleToken(withTimeout(deps?.fetchImpl ?? ((i, init) => fetch(i, init)), TOKEN_TIMEOUT_MS), token) : false;
}

export async function handleDisconnectMail(env: Env, requestId: string, actor: ActorContext, orgId: Uuid, provider: string, deps?: CalendarDeps): Promise<Response> {
  if (!isMailProvider(provider)) return notFound(requestId, "mail");
  const denied = await requireMember(env, actor, orgId, requestId);
  if (denied) return denied;
  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const repo = createMailAccountsRepository(executor);
  const found = await repo.getForMember(orgId, actor.subjectId, provider);
  if (!found.ok && found.error.kind !== "not_found") return unavailable(requestId);

  let revoked = false;
  if (provider === "google" && found.ok) {
    revoked = await revokeGoogle(env, executor, actor.subjectId, found.value, deps);
  }
  const removed = await repo.remove(orgId, actor.subjectId, provider);
  return removed.ok ? successResponse({ disconnected: removed.value.deleted, revoked } satisfies DisconnectMailResponse, requestId) : unavailable(requestId);
}

// ── POST /v1/internal/mail/send ─────────────────────────────

function readMail(body: Record<string, unknown> | null): { orgId: Uuid; provider: MailProviderId; mail: Mail } | null {
  const { provider, from, to, subject, body: text } = body ?? {};
  const orgId = typeof body?.orgId === "string" ? parseOrgPublicId(body.orgId) : null;
  const plain = (a: unknown): a is string => isEmailAddress(a) && isPlainAddress(a);
  if (!orgId || !isMailProvider(provider) || !plain(from) || !Array.isArray(to) || to.length === 0 || to.length > RECIPIENTS_MAX || !to.every(plain)) return null;
  if (typeof subject !== "string" || subject.length > 1_000 || typeof text !== "string" || !text.trim()) return null;
  return { orgId, provider, mail: { from, to, subject, body: text } };
}

/**
 * Sends one message as its member. Every answer but `unknown` is certain, and
 * an answer that is not one of ours has to be taken for `unknown` by the caller.
 * It tries again only after a 401, which is Google's and Microsoft's word for
 * having done nothing.
 */
export async function handleSendMail(request: Request, env: Env, requestId: string, actor: ActorContext | null, deps?: CalendarDeps): Promise<Response> {
  if (request.headers.get("x-internal-caller") !== "meetings-worker" || !actor) return notFound(requestId, "mail");
  const answer = (outcome: SendMailResponse) => successResponse(outcome, requestId);
  const not = (reason: MailNotSentReason) => answer({ outcome: "not_sent", reason });
  const given = readMail(await readJson(request, BODY_MAX));
  if (!given) return not("refused");
  if (!env.MEMBERSHIP_WORKER || (await requireMember(env, actor, given.orgId, requestId))) return not("unavailable");
  const { provider, orgId, mail } = given;
  const api = configured(env, provider);
  const ready = api ? await prepare(env, deps) : null;
  if (!api || !ready) return not("not_connected");
  try {
    const found = await ready.repo.getForMember(orgId, actor.subjectId, provider);
    if (!found.ok) return not(found.error.kind === "not_found" ? "not_connected" : "unavailable");
    const account = found.value;
    if (account.status !== "active") return not("not_connected");
    if (account.accountEmail !== mail.from) return not("account_changed");
    const send = withTimeout(deps?.fetchImpl ?? ((input, init) => fetch(input, init)), SEND_TIMEOUT_MS);
    for (const refresh of [false, true]) {
      const token = await accessToken(ready, { id: stateTag(provider), refresh: api.refresh }, account, refresh);
      if (!token.ok) return not(token.reason);
      const result = await api.send(send, token.token, mail);
      if (result === "sent" || result === "unknown") return answer({ outcome: result });
      if (result === "unauthorized") continue;
      return not(result === "forbidden" ? "reconnect" : result);
    }
    return not("reconnect");
  } finally {
    await ready.done().catch(() => undefined);
  }
}
