// keeper-teams KT-6 (design §5.3): signing in through a workspace's identity
// provider.
//
//   POST /v1/auth/sso/start                 { email, returnTo } → where to go, or { sso: false }
//   GET  /v1/auth/sso/{sso}/begin           sets this browser's cookie, on to the provider
//   GET  /v1/auth/sso/oidc/{sso}/callback   the provider's answer → session → the app
//   POST /v1/auth/sso/saml/{sso}/acs        the same, as a form the provider's page posts
//   GET  /v1/auth/sso/saml/{sso}/metadata   what a SAML provider asks for to be set up
//
// `begin` exists because the app and the API are on different sites: a cookie
// set in answer to the app's own request would be a third party's, and many
// browsers keep none of those.
//
// Who a provider can speak for is decided by the domain, every time: the email
// it gives, and the account that leads to, must both be at a domain the
// connection's own workspace has verified. A provider cannot sign anybody else in.

import { SSO_NOTICE_FULL, type SsoCallbackError, type SsoStartResponse } from "@saas/contracts/sso";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createSsoRepository, type SsoConnection, type SsoProtocol, type SsoRepository } from "@saas/db/identity";
import type { Env } from "../env.js";
import { ensureFirstWorkspace, parseSignInIntent } from "../first-workspace.js";
import { errorResponse, notFound, methodNotAllowed, successResponse, validationError } from "../http.js";
import { generateSecurityEventId, parseSessionToken } from "../ids.js";
import { isAllowedReturnTo } from "../oauth/config.js";
import { extractRequestContext } from "../request-context.js";
import { createAuthService } from "../services/auth.js";
import { readSsoCookie, SIGN_IN_MS, ssoCookie, ssoUrls, TICKET_MS, type SsoUrls } from "../sso/config.js";
import { domainOf } from "../sso/domains.js";
import { liveDomain } from "../sso/live-domain.js";
import { joinWorkspace } from "../sso/membership.js";
import { authorizeUrl, discover, exchangeCode, randomToken, verifyIdToken } from "../sso/oidc.js";
import { hasSecretKey, openSecret } from "../sso/secret-box.js";
import type { SamlSettings } from "../sso/saml.js";

const START = "/v1/auth/sso/start";
const STEP_RE = /^\/v1\/auth\/sso\/(?:(sso_[0-9a-f]{32})\/(begin)|oidc\/(sso_[0-9a-f]{32})\/(callback)|saml\/(sso_[0-9a-f]{32})\/(acs|metadata))$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FORM_MAX = 400 * 1024;
const GOOGLE = "https://accounts.google.com";

export const isSsoSignInPath = (pathname: string): boolean => pathname.startsWith("/v1/auth/sso/");

/** What a sign-in carries between its steps, in the database under a random key that is good once. */
interface Trip {
  /** Where the app wants the person back. */
  returnTo: string;
  invite: boolean;
  email: string;
  /** The cookie of the browser that began it. */
  browser?: string;
  state?: string;
  nonce?: string;
  verifier?: string;
  request?: { id: string; at: string };
}

interface Ctx {
  request: Request;
  env: Env;
  requestId: string;
  executor: SqlExecutor;
  sso: SsoRepository;
}

export async function handleSsoSignIn(request: Request, env: Env, requestId: string): Promise<Response> {
  const { pathname } = new URL(request.url);
  const step = STEP_RE.exec(pathname);
  if (pathname !== START && !step) return notFound(requestId, pathname);
  const name = step ? (step[2] ?? step[4] ?? step[6])! : "start";
  if (request.method !== (name === "start" || name === "acs" ? "POST" : "GET")) return methodNotAllowed(requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const ctx: Ctx = { request, env, requestId, executor, sso: createSsoRepository(executor) };
  try {
    if (name === "start") return await start(ctx);
    const connection = await ctx.sso.getConnection((step![1] ?? step![3] ?? step![5])!);
    if (!connection.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    const c = connection.value;
    const urls = c ? ssoUrls(env, c.id) : null;
    const protocol: SsoProtocol | undefined = step![3] ? "oidc" : step![5] ? "saml" : c?.protocol;
    if (!c || !urls || c.protocol !== protocol) return notFound(requestId, pathname);
    if (name === "metadata") return metadata(urls);
    if (name === "begin") return await begin(ctx, c, urls);
    return name === "callback" ? await oidcCallback(ctx, c, urls) : await samlAcs(ctx, c, urls);
  } finally {
    await executor.dispose();
  }
}

/** Whether a sign-in can go through it now. */
const usable = (env: Env, c: SsoConnection): boolean => c.status === "active" && (c.protocol === "saml" || hasSecretKey(env));

async function start(ctx: Ctx): Promise<Response> {
  const { env, requestId, sso } = ctx;
  const body = (await ctx.request.json().catch(() => null)) as Record<string, unknown> | null;
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  if (!EMAIL_RE.test(email) || email.length > 320) return validationError(requestId, { email: ["A valid email address is required"] });
  const returnTo = typeof body?.returnTo === "string" ? body.returnTo : "";
  if (!returnTo || returnTo.length > 2048 || !isAllowedReturnTo(returnTo, env)) return validationError(requestId, { returnTo: ["A valid, allow-listed returnTo is required"] });
  const intent = parseSignInIntent(body?.intent);
  if (!intent.ok) return validationError(requestId, { intent: ["Unknown intent"] });

  const no = () => successResponse({ sso: false } satisfies SsoStartResponse, requestId);
  const domain = domainOf(email);
  if (!domain) return no();
  let c: SsoConnection | null | undefined;
  try {
    c = (await liveDomain(sso, domain))?.connection;
  } catch {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }
  const urls = c ? ssoUrls(env, c.id) : null;
  if (!c || !urls || !usable(env, c)) return no();
  const ticket = randomToken();
  if (!(await keep(ctx, `ticket:${ticket}`, c.id, { returnTo, invite: intent.intent === "invite", email }, TICKET_MS)))
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  return successResponse({ sso: true, name: c.name, redirectUrl: `${urls.begin}?ticket=${ticket}` } satisfies SsoStartResponse, requestId);
}

async function keep(ctx: Ctx, key: string, connectionId: string, trip: Trip, ms: number): Promise<boolean> {
  const now = new Date();
  const kept = await ctx.sso.keepOnce({ key, connectionId, value: JSON.stringify(trip), expiresAt: new Date(now.getTime() + ms), now });
  return kept.ok && kept.value;
}

async function take(ctx: Ctx, key: string, connectionId: string): Promise<Trip | null> {
  const taken = await ctx.sso.takeOnce(key, connectionId, new Date());
  return taken.ok && taken.value ? (JSON.parse(taken.value) as Trip) : null;
}

/** Said in the browser when there is no app to go back to: the sign-in is unknown, used or too old. */
function lost(): Response {
  return new Response("This sign-in has expired, or it didn't start in Keeper. Open Keeper and log in with your email to try again.\n", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function go(location: string, cookie?: string): Response {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (cookie) headers.append("set-cookie", cookie);
  // 303: a form that was posted here is not posted on.
  return new Response(null, { status: 303, headers });
}

/** Back to the app with what went wrong, which the security events keep. */
async function failed(ctx: Ctx, c: SsoConnection, trip: Trip, error: SsoCallbackError): Promise<Response> {
  const { requestId: id, ip, userAgent } = extractRequestContext(ctx.request, ctx.requestId);
  await createIdentityRepository(ctx.executor)
    .recordSecurityEvent({
      id: generateSecurityEventId(), eventType: "sso.sign_in.failed", outcome: "failure", requestId: id ?? null, ip: ip ?? null, userAgent: userAgent ?? null, occurredAt: new Date(),
      metadata: { connectionId: c.id, reason: error },
    })
    .catch(() => undefined);
  return go(`${trip.returnTo}#error=${error}`, trip.state ? ssoCookie(ctx.env, trip.state, "", c.protocol) : undefined);
}

async function begin(ctx: Ctx, c: SsoConnection, urls: SsoUrls): Promise<Response> {
  const { env } = ctx;
  const ticket = new URL(ctx.request.url).searchParams.get("ticket") ?? "";
  const trip = await take(ctx, `ticket:${ticket}`, c.id);
  if (!trip) return lost();
  if (!usable(env, c)) return failed(ctx, c, trip, "sso_unavailable");
  const browser = randomToken();
  const state = randomToken();
  let next: Trip;
  let location: string;
  try {
    if (c.protocol === "oidc") {
      const discovery = await discover(c.issuer!);
      if (!discovery) return failed(ctx, c, trip, "sso_unavailable");
      next = { ...trip, browser, state, nonce: randomToken(), verifier: randomToken() };
      location = await authorizeUrl(discovery, { clientId: c.clientId!, redirectUri: urls.oidcCallback, state, nonce: next.nonce!, verifier: next.verifier!, email: trip.email });
    } else {
      const { samlRequestUrl } = await import("../sso/saml.js");
      next = { ...trip, browser, state, request: { id: `_${crypto.randomUUID().replace(/-/g, "")}`, at: new Date().toISOString() } };
      location = await samlRequestUrl(samlSettings(c, urls), next.request!, state);
    }
  } catch {
    return failed(ctx, c, trip, "sso_unavailable");
  }
  if (!(await keep(ctx, `${c.protocol}:${state}`, c.id, next, SIGN_IN_MS))) return failed(ctx, c, trip, "sso_unavailable");
  return go(location, ssoCookie(env, state, browser, c.protocol));
}

const samlSettings = (c: SsoConnection, urls: SsoUrls): SamlSettings => ({
  spEntityId: urls.samlEntityId,
  acsUrl: urls.samlAcs,
  idpEntityId: c.idpEntityId!,
  idpSsoUrl: c.idpSsoUrl!,
  certificates: c.idpCertificates,
});

/** The trip an answer belongs to, if this browser began it. */
async function returned(ctx: Ctx, c: SsoConnection, state: string): Promise<Trip | null> {
  const trip = state ? await take(ctx, `${c.protocol}:${state}`, c.id) : null;
  return trip?.browser && trip.browser === readSsoCookie(ctx.request, state) ? trip : null;
}

async function oidcCallback(ctx: Ctx, c: SsoConnection, urls: SsoUrls): Promise<Response> {
  const { env } = ctx;
  const query = new URL(ctx.request.url).searchParams;
  const trip = await returned(ctx, c, query.get("state") ?? "");
  if (!trip) return lost();
  if (!usable(env, c)) return failed(ctx, c, trip, "sso_unavailable");
  const code = query.get("code");
  const from = query.get("iss");
  if (query.get("error") || !code || (from !== null && from !== c.issuer)) return failed(ctx, c, trip, "sso_failed");
  const discovery = await discover(c.issuer!);
  if (!discovery) return failed(ctx, c, trip, "sso_unavailable");
  let clientSecret: string;
  try {
    clientSecret = await openSecret(env, c.id, c.clientSecretEnc!);
  } catch {
    return failed(ctx, c, trip, "sso_unavailable");
  }
  const idToken = await exchangeCode(discovery, { clientId: c.clientId!, clientSecret, code, redirectUri: urls.oidcCallback, verifier: trip.verifier! });
  const who = idToken ? await verifyIdToken(discovery, idToken, { issuer: c.issuer!, clientId: c.clientId!, nonce: trip.nonce! }) : null;
  if (!who) return failed(ctx, c, trip, "sso_failed");
  if (!who.email) return failed(ctx, c, trip, "sso_email_missing");
  // An address people can set for themselves is anybody's. Only an owner can say
  // that it is not, for a provider that says nothing.
  if (who.emailVerified === false || (who.emailVerified === undefined && !c.acceptUnverifiedEmail)) return failed(ctx, c, trip, "sso_email_unverified");
  // Google calls a personal account's company address checked too, long after its
  // owner has left the company. `hd` is there only for the company's own accounts.
  if (c.issuer === GOOGLE && !(await isOurs(ctx, c, `x@${who.hostedDomain ?? ""}`))) return failed(ctx, c, trip, "sso_email_domain");
  return finish(ctx, c, trip, { subject: `${c.issuer}|${who.subject}`, email: who.email, name: who.name });
}

async function samlAcs(ctx: Ctx, c: SsoConnection, urls: SsoUrls): Promise<Response> {
  const { env, request } = ctx;
  // Read before the trip is taken, so a post too big or of another kind uses nothing up.
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return lost();
  if (Number(request.headers.get("content-length") ?? 0) > FORM_MAX) return lost();
  const text = await request.text();
  if (text.length > FORM_MAX) return lost();
  const form = new URLSearchParams(text);
  // An answer nobody here asked for (started at the provider) has no RelayState of ours.
  const trip = await returned(ctx, c, form.get("RelayState") ?? "");
  if (!trip?.request) return lost();
  if (!usable(env, c)) return failed(ctx, c, trip, "sso_unavailable");
  const { verifySamlResponse } = await import("../sso/saml.js");
  const keepAssertion = async (id: string, expiresAt: Date) => {
    const kept = await ctx.sso.keepOnce({ key: `assertion:${c.id}:${id}`, connectionId: c.id, value: "", expiresAt, now: new Date() });
    return kept.ok && kept.value;
  };
  const nameId = await verifySamlResponse(samlSettings(c, urls), trip.request, form.get("SAMLResponse") ?? "", keepAssertion);
  if (!nameId) return failed(ctx, c, trip, "sso_failed");
  if (!EMAIL_RE.test(nameId)) return failed(ctx, c, trip, "sso_email_missing");
  return finish(ctx, c, trip, { subject: `${c.idpEntityId}|${nameId.toLowerCase()}`, email: nameId, name: null });
}

/** Whether an email is at a domain the connection's workspace holds. Throws when that cannot be read. */
async function isOurs(ctx: Ctx, c: SsoConnection, email: string): Promise<boolean> {
  const domain = domainOf(email);
  return !!domain && (await liveDomain(ctx.sso, domain))?.domain.orgId === c.orgId;
}

/** The provider has said who this is: the account, the workspace, the session. */
async function finish(ctx: Ctx, c: SsoConnection, trip: Trip, who: { subject: string; email: string; name: string | null }): Promise<Response> {
  const { env, requestId, sso } = ctx;
  const ours = (email: string) => isOurs(ctx, c, email);
  const repo = createIdentityRepository(ctx.executor);
  try {
    if (!(await ours(who.email))) return failed(ctx, c, trip, "sso_email_domain");
    const auth = createAuthService({ repo, now: () => new Date(), ctx: extractRequestContext(ctx.request, requestId), permit: ours });
    const result = await auth.loginWithOAuth({ provider: `sso:${c.id}`, subject: who.subject, email: who.email, emailVerified: true, displayName: who.name });
    if ("error" in result) return failed(ctx, c, trip, result.error === "email_not_permitted" ? "sso_email_domain" : "sso_failed");

    // Somebody on their way to accept an invitation is left to: accepting gives them its role.
    const joined = await joinWorkspace(env, requestId, { orgId: c.orgId, subjectId: result.user.id, email: result.user.email, role: c.defaultRole, via: "sso", leaveInvitation: trip.invite });
    if (!joined) {
      // Signed in to nothing, with no word of why, is worse than trying again.
      const session = parseSessionToken(result.token);
      if (session) await repo.revokeSession(session.sessionId, new Date());
      return failed(ctx, c, trip, "sso_unavailable");
    }
    await sso.recordSignIn(c, new Date());
    if (joined.outcome === "removed" || joined.outcome === "full") await ensureFirstWorkspace(env, requestId, result.user, trip.invite ? "invite" : null);

    const notice = joined.outcome === "full" ? `&notice=${SSO_NOTICE_FULL}` : "";
    const fragment = `token=${encodeURIComponent(result.token)}&token_type=bearer&expires_at=${encodeURIComponent(result.expiresAt.toISOString())}${notice}`;
    return go(`${trip.returnTo}#${fragment}`, ssoCookie(env, trip.state!, "", c.protocol));
  } catch {
    return failed(ctx, c, trip, "sso_failed");
  }
}

function metadata(urls: SsoUrls): Response {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${urls.samlEntityId}">
  <md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:AssertionConsumerService index="0" isDefault="true" Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${urls.samlAcs}"/>
  </md:SPSSODescriptor>
</md:EntityDescriptor>
`;
  return new Response(xml, { headers: { "content-type": "application/samlmetadata+xml; charset=utf-8", "x-content-type-options": "nosniff" } });
}
