// keeper-teams KT-6 (design §5.1, §5.3): a workspace's email domains and its
// identity provider, for the people who run it.
//
//   GET/POST          /v1/organizations/{org}/domains
//   PATCH/DELETE      /v1/organizations/{org}/domains/{dom}
//   POST              /v1/organizations/{org}/domains/{dom}/verify
//   GET/POST          /v1/organizations/{org}/sso/connections
//   GET/PATCH/DELETE  /v1/organizations/{org}/sso/connections/{sso}
//
// Owners and admins see all of it and look after domains. Only an owner
// changes a connection: whoever controls it decides who the provider says a
// person is, so an admin could sign in as an owner. An API key does neither.

import {
  SSO_ERROR_CODES, SSO_PROTOCOLS, SSO_ROLES,
  type PublicOrgDomain, type PublicSsoConnection, type SsoProtocol, type SsoRole,
} from "@saas/contracts/sso";
import { createSqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import { createSsoRepository, type DomainChanges, type OrgDomain, type RecordSsoChange, type SsoChange, type SsoConnection, type SsoRepository } from "@saas/db/identity";
import type { Uuid } from "@saas/db/ids";
import type { Env } from "../env.js";
import { errorResponse, methodNotAllowed, successResponse, validationError } from "../http.js";
import { parseOrgPublicId } from "../ids.js";
import { fetchAuthorizationContext } from "../membership-client.js";
import { authorizeViaPolicy } from "../policy-client.js";
import { DOMAIN_ID_RE, newId, SSO_ID_RE, ssoUrls } from "../sso/config.js";
import { hasTxtRecord, isPublicMailDomain, normalizeDomain, recordName, recordValue } from "../sso/domains.js";
import { CHECK_MS, lapse } from "../sso/live-domain.js";
import { discover, publicHttpsUrl } from "../sso/oidc.js";
import { hasSecretKey, sealSecret } from "../sso/secret-box.js";

const PATH_RE = /^\/v1\/organizations\/([^/]+)\/(domains|sso\/connections)(?:\/([^/]+))?(\/verify)?$/;
export const isSsoAdminPath = (pathname: string): boolean => PATH_RE.test(pathname);

const NAME_MAX = 80;
const SECRET_MAX = 2000;
const CERTIFICATES_MAX = 5;

interface Ctx {
  env: Env;
  requestId: string;
  orgParam: string;
  orgId: Uuid;
  actorId: string;
  isOwner: boolean;
  repo: SsoRepository;
}

const notFound = (requestId: string) => errorResponse("not_found", "Not found", 404, requestId);
const unavailable = (requestId: string) => errorResponse("internal_error", "Service unavailable", 503, requestId);

export async function handleSsoAdmin(request: Request, env: Env, requestId: string): Promise<Response> {
  const [, orgParam, area, id, verify] = PATH_RE.exec(new URL(request.url).pathname) ?? [];
  const actorId = request.headers.get("x-actor-subject-id");
  const actorType = request.headers.get("x-actor-subject-type");
  if (!actorId || !actorType) return errorResponse("unauthorized", "Unauthorized", 401, requestId);
  const orgId = orgParam ? parseOrgPublicId(orgParam) : null;
  if (!orgId || actorType !== "user") return notFound(requestId);
  if (!env.PLATFORM_DB || !env.MEMBERSHIP_WORKER || !env.POLICY_WORKER) return unavailable(requestId);

  const context = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER, actorId, actorType, orgId, requestId);
  if (!context.ok) return notFound(requestId);
  const allowed = await authorizeViaPolicy(env.POLICY_WORKER, actorId, actorType, "organization.sso.manage", { kind: "organization", orgId }, context.memberships, requestId);
  if (!allowed.allow) return notFound(requestId);

  const isOwner = context.memberships.some((m) => m.role === "owner" && !m.scope.projectId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const ctx: Ctx = { env, requestId, orgParam: orgParam!, orgId, actorId, isOwner, repo: createSsoRepository(executor) };
  try {
    const method = request.method;
    if (area === "domains") {
      if (!id) {
        if (method === "GET") return await listDomains(ctx);
        return method === "POST" ? await addDomain(ctx, request) : methodNotAllowed(requestId);
      }
      if (!DOMAIN_ID_RE.test(id)) return notFound(requestId);
      if (verify) return method === "POST" ? await verifyDomain(ctx, id) : methodNotAllowed(requestId);
      if (method === "PATCH") return await updateDomain(ctx, id, request);
      return method === "DELETE" ? await removeDomain(ctx, id) : methodNotAllowed(requestId);
    }
    if (verify) return notFound(requestId);
    if (!id) {
      if (method === "GET") return await listConnections(ctx);
      return method === "POST" ? await createConnection(ctx, request) : methodNotAllowed(requestId);
    }
    if (!SSO_ID_RE.test(id)) return notFound(requestId);
    if (method === "GET") return await getConnection(ctx, id);
    if (method === "PATCH") return await updateConnection(ctx, id, request);
    return method === "DELETE" ? await removeConnection(ctx, id) : methodNotAllowed(requestId);
  } finally {
    await executor.dispose();
  }
}

// ── What a change records, and what a refused one answers ───────────────────

function record(ctx: Ctx, type: string, subject: { kind: "email_domain" | "sso_connection"; id: string; name: string }, description: string, payload: Record<string, unknown> = {}): RecordSsoChange {
  const event = {
    id: crypto.randomUUID(),
    type,
    version: 1,
    source: "identity-worker",
    occurredAt: new Date(),
    actorType: "user",
    actorId: ctx.actorId,
    orgId: ctx.orgId,
    subjectKind: subject.kind,
    subjectId: subject.id,
    subjectName: subject.name,
    requestId: ctx.requestId,
    payload: { orgId: ctx.orgParam, id: subject.id, ...payload },
  };
  const audit = { id: crypto.randomUUID(), category: "security", description };
  return (only) => eventWithAuditStatements({ event, audit }, only(EVENT_PARAMS + 1));
}

/** The response of a change that was not made; null when it was. */
function refused(ctx: Ctx, change: SsoChange, thing: "domain" | "connection"): Response | null {
  const conflict = (code: string, message: string) => errorResponse(code, message, 409, ctx.requestId);
  switch (change.kind) {
    case "done":
      return null;
    case "not_found":
      return notFound(ctx.requestId);
    case "exists":
      return conflict("conflict", "This workspace already has that domain");
    case "taken":
      return conflict(SSO_ERROR_CODES.DOMAIN_TAKEN, "Another workspace has verified that domain");
    case "limit":
      return errorResponse("precondition_failed", `This workspace has as many ${thing}s as it can`, 412, ctx.requestId);
    case "not_verified":
      return conflict("precondition_failed", "Verify the domain first");
    case "needs_connection":
      return thing === "domain"
        ? conflict(SSO_ERROR_CODES.NEEDS_CONNECTION, "Sign in once through an active connection before requiring it")
        : conflict(SSO_ERROR_CODES.NEEDS_CONNECTION, "A domain requires single sign-on, so this has to keep working. Stop requiring it first");
    case "another_active":
      return conflict(SSO_ERROR_CODES.ANOTHER_ACTIVE, "Another connection is active. Turn it off first");
    case "stale":
      return conflict("conflict", "The connection has changed since. Try again");
  }
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

const roleOf = (value: unknown): SsoRole | undefined => SSO_ROLES.find((r) => r === value);

// ── Domains ─────────────────────────────────────────────────────────────────

const publicDomain = (d: OrgDomain): PublicOrgDomain => ({
  id: d.id,
  domain: d.domain,
  record: { name: recordName(d.domain), value: recordValue(d.token) },
  verifiedAt: d.verifiedAt?.toISOString() ?? null,
  recordMissingSince: d.missingSince?.toISOString() ?? null,
  autoJoin: d.autoJoin,
  autoJoinRole: d.autoJoinRole,
  requireSso: d.requireSso,
});

async function answerDomain(ctx: Ctx, id: string, status = 200): Promise<Response> {
  const domain = await ctx.repo.getDomain(ctx.orgId, id);
  if (!domain.ok) return unavailable(ctx.requestId);
  return domain.value ? successResponse({ domain: publicDomain(domain.value) }, ctx.requestId, status) : notFound(ctx.requestId);
}

async function listDomains(ctx: Ctx): Promise<Response> {
  const domains = await ctx.repo.listDomains(ctx.orgId);
  return domains.ok ? successResponse({ domains: domains.value.map(publicDomain) }, ctx.requestId) : unavailable(ctx.requestId);
}

async function addDomain(ctx: Ctx, request: Request): Promise<Response> {
  const body = await bodyOf(request);
  const domain = typeof body?.domain === "string" ? normalizeDomain(body.domain) : null;
  if (!domain) return validationError(ctx.requestId, { domain: ["Enter a domain, such as example.com"] });
  if (isPublicMailDomain(domain)) return errorResponse(SSO_ERROR_CODES.PUBLIC_DOMAIN, "Anyone can have an email there, so no workspace can own it", 422, ctx.requestId);
  // Another workspace may hold it: whoever's record is in DNS when this one is verified has it.
  const id = newId("dom");
  const token = Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, "0")).join("");
  const added = await ctx.repo.addDomain({
    id, orgId: ctx.orgId, domain, token, by: ctx.actorId, at: new Date(),
    record: record(ctx, "email_domain.added", { kind: "email_domain", id, name: domain }, `Added the email domain ${domain}`),
  });
  if (!added.ok) return unavailable(ctx.requestId);
  return refused(ctx, added.value, "domain") ?? answerDomain(ctx, id, 201);
}

async function verifyDomain(ctx: Ctx, id: string): Promise<Response> {
  const found = await ctx.repo.getDomain(ctx.orgId, id);
  if (!found.ok) return unavailable(ctx.requestId);
  const domain = found.value;
  if (!domain) return notFound(ctx.requestId);
  if (domain.verifiedAt) return answerDomain(ctx, id);
  const there = await hasTxtRecord(domain.domain, recordValue(domain.token));
  if (there === null) return errorResponse("internal_error", "Couldn't look the domain up. Try again", 503, ctx.requestId);
  if (!there) return errorResponse(SSO_ERROR_CODES.NOT_FOUND_IN_DNS, "The TXT record isn't there yet. DNS can take a while to change", 409, ctx.requestId);
  // Another workspace has it, and keeps it for as long as its own record is there.
  const holder = await ctx.repo.forDomain(domain.domain);
  if (!holder.ok) return unavailable(ctx.requestId);
  if (holder.value && holder.value.domain.id !== id) {
    const theirs = holder.value.domain;
    const kept = await hasTxtRecord(theirs.domain, recordValue(theirs.token));
    if (kept === null) return errorResponse("internal_error", "Couldn't look the domain up. Try again", 503, ctx.requestId);
    if (kept) return refused(ctx, { kind: "taken" }, "domain")!;
    if (!(await lapse(ctx.repo, theirs))) return unavailable(ctx.requestId);
  }
  const now = new Date();
  const verified = await ctx.repo.markVerified({
    id, orgId: ctx.orgId, at: now, checkAt: new Date(now.getTime() + CHECK_MS),
    record: record(ctx, "email_domain.verified", { kind: "email_domain", id, name: domain.domain }, `Verified the email domain ${domain.domain}`),
  });
  if (!verified.ok) return unavailable(ctx.requestId);
  return refused(ctx, verified.value, "domain") ?? answerDomain(ctx, id);
}

async function updateDomain(ctx: Ctx, id: string, request: Request): Promise<Response> {
  const body = await bodyOf(request);
  const errors: Record<string, string[]> = {};
  const changes: DomainChanges = {};
  for (const [name, value] of Object.entries(body ?? {})) {
    if ((name === "autoJoin" || name === "requireSso") && typeof value === "boolean") changes[name] = value;
    else if (name === "autoJoinRole" && roleOf(value)) changes.autoJoinRole = roleOf(value)!;
    else errors[name] = ["Unknown setting or value"];
  }
  if (!body || Object.keys(errors).length > 0 || Object.keys(changes).length === 0)
    return validationError(ctx.requestId, Object.keys(errors).length > 0 ? errors : { body: ["Name a setting to change"] });
  const found = await ctx.repo.getDomain(ctx.orgId, id);
  if (!found.ok) return unavailable(ctx.requestId);
  if (!found.value) return notFound(ctx.requestId);
  const was = found.value;
  const said: string[] = [];
  if (changes.autoJoin !== undefined && changes.autoJoin !== was.autoJoin) said.push(changes.autoJoin ? "let people join without an invitation" : "stopped letting people join without an invitation");
  if (changes.autoJoinRole && changes.autoJoinRole !== was.autoJoinRole) said.push(`gave people who join the role ${changes.autoJoinRole}`);
  if (changes.requireSso !== undefined && changes.requireSso !== was.requireSso) said.push(changes.requireSso ? "required single sign-on" : "stopped requiring single sign-on");
  if (said.length === 0) return answerDomain(ctx, id);
  const changed = await ctx.repo.updateDomain({
    id, orgId: ctx.orgId, changes, at: new Date(),
    record: record(ctx, "email_domain.updated", { kind: "email_domain", id, name: was.domain }, `For ${was.domain}: ${said.join(", ")}`, { ...changes }),
  });
  if (!changed.ok) return unavailable(ctx.requestId);
  return refused(ctx, changed.value, "domain") ?? answerDomain(ctx, id);
}

async function removeDomain(ctx: Ctx, id: string): Promise<Response> {
  const found = await ctx.repo.getDomain(ctx.orgId, id);
  if (!found.ok) return unavailable(ctx.requestId);
  if (!found.value) return notFound(ctx.requestId);
  const removed = await ctx.repo.removeDomain({
    id, orgId: ctx.orgId,
    record: record(ctx, "email_domain.removed", { kind: "email_domain", id, name: found.value.domain }, `Removed the email domain ${found.value.domain}`),
  });
  if (!removed.ok) return unavailable(ctx.requestId);
  return refused(ctx, removed.value, "domain") ?? successResponse({ deleted: true }, ctx.requestId);
}

// ── Connections ─────────────────────────────────────────────────────────────

/** What a connection says to its workspace: that there is a secret, never the secret. */
function publicConnection(env: Env, c: SsoConnection): PublicSsoConnection {
  const urls = ssoUrls(env, c.id);
  return {
    id: c.id,
    protocol: c.protocol,
    name: c.name,
    defaultRole: c.defaultRole,
    status: c.status,
    lastSignInAt: c.lastSignInAt?.toISOString() ?? null,
    oidc: c.protocol === "oidc" ? { issuer: c.issuer ?? "", clientId: c.clientId ?? "", hasClientSecret: c.clientSecretEnc !== null, acceptUnverifiedEmail: c.acceptUnverifiedEmail } : null,
    saml: c.protocol === "saml" ? { entityId: c.idpEntityId ?? "", ssoUrl: c.idpSsoUrl ?? "", certificates: c.idpCertificates } : null,
    provider: {
      redirectUrl: (c.protocol === "oidc" ? urls?.oidcCallback : urls?.samlAcs) ?? "",
      entityId: c.protocol === "saml" ? (urls?.samlEntityId ?? null) : null,
    },
  };
}

/** The workspace's own connection, whatever the path says. */
async function ownConnection(ctx: Ctx, id: string): Promise<SsoConnection | Response> {
  const found = await ctx.repo.getConnection(id);
  if (!found.ok) return unavailable(ctx.requestId);
  return found.value?.orgId === ctx.orgId ? found.value : notFound(ctx.requestId);
}

const ownersOnly = (ctx: Ctx) => errorResponse("forbidden", "Only an owner can change how people sign in", 403, ctx.requestId);

async function listConnections(ctx: Ctx): Promise<Response> {
  const connections = await ctx.repo.listConnections(ctx.orgId);
  if (!connections.ok) return unavailable(ctx.requestId);
  return successResponse(
    { connections: connections.value.map((c) => publicConnection(ctx.env, c)), oidcAvailable: hasSecretKey(ctx.env), canChange: ctx.isOwner },
    ctx.requestId,
  );
}

async function getConnection(ctx: Ctx, id: string, status = 200): Promise<Response> {
  const c = await ownConnection(ctx, id);
  return c instanceof Response ? c : successResponse({ connection: publicConnection(ctx.env, c) }, ctx.requestId, status);
}

/** A certificate as PEM, from PEM or its bare base64; null when it is not one. */
function pemOf(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 16_384) return null;
  const pem = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(raw);
  if (!pem && raw.includes("-----")) return null;
  const base64 = (pem ? pem[1]! : raw).replace(/\s+/g, "");
  let der: string;
  try {
    der = atob(base64);
  } catch {
    return null;
  }
  // An X.509 certificate is one DER sequence, as long as it says it is.
  if (der.length < 200 || der.charCodeAt(0) !== 0x30 || der.charCodeAt(1) !== 0x82) return null;
  if (((der.charCodeAt(2) << 8) | der.charCodeAt(3)) + 4 !== der.length) return null;
  return `-----BEGIN CERTIFICATE-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`;
}

type Errors = Record<string, string[]>;

/**
 * Reads the protocol's own settings over what is there; `errors` gains a line
 * for each that will not do. A connection may have none while it is a draft:
 * a provider asks for our addresses, which carry its id, before it says its own.
 */
async function readSettings(ctx: Ctx, was: SsoConnection, body: Record<string, unknown>, errors: Errors): Promise<SsoConnection> {
  const next = { ...was };
  const raw = body[was.protocol];
  const other = was.protocol === "oidc" ? "saml" : "oidc";
  if (body[other] !== undefined) errors[other] = [`This connection uses ${was.protocol.toUpperCase()}`];
  if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
    errors[was.protocol] = ["Must be an object"];
    return next;
  }
  if (raw === undefined && body.status !== "active") return next;
  const given = (raw ?? {}) as Record<string, unknown>;
  const text = (name: string, max: number): string | null | undefined => {
    const value = given[name];
    if (value === undefined) return undefined;
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed && trimmed.length <= max) return trimmed;
    errors[name] = ["Required"];
    return null;
  };
  if (was.protocol === "oidc") {
    const issuer = text("issuer", 2048);
    if (issuer) {
      if (publicHttpsUrl(issuer) && !new URL(issuer).search) next.issuer = issuer;
      else errors.issuer = ["Enter the issuer's https address"];
    }
    next.clientId = text("clientId", 512) ?? next.clientId;
    if (typeof given.acceptUnverifiedEmail === "boolean") next.acceptUnverifiedEmail = given.acceptUnverifiedEmail;
    else if (given.acceptUnverifiedEmail !== undefined) errors.acceptUnverifiedEmail = ["Must be true or false"];
    const secret = text("clientSecret", SECRET_MAX);
    if (secret) next.clientSecretEnc = await sealSecret(ctx.env, was.id, secret);
    // The secret goes to whoever the issuer names: a new issuer needs its own.
    else if (was.issuer !== null && next.issuer !== was.issuer && !errors.clientSecret) errors.clientSecret = ["Enter the new provider's client secret"];
    if (!next.issuer && !errors.issuer) errors.issuer = ["Required"];
    if (!next.clientId && !errors.clientId) errors.clientId = ["Required"];
    if (!next.clientSecretEnc && !errors.clientSecret) errors.clientSecret = ["Required"];
    return next;
  }
  next.idpEntityId = text("entityId", 1024) ?? next.idpEntityId;
  const ssoUrl = text("ssoUrl", 2048);
  if (ssoUrl) {
    if (publicHttpsUrl(ssoUrl)) next.idpSsoUrl = ssoUrl;
    else errors.ssoUrl = ["Enter an https address"];
  }
  if (given.certificates !== undefined) {
    const list = Array.isArray(given.certificates) ? given.certificates.map(pemOf) : [];
    const pems = list.filter((c): c is string => c !== null);
    if (list.length === 0 || list.length > CERTIFICATES_MAX || pems.length !== list.length) errors.certificates = ["Paste the provider's signing certificate"];
    else next.idpCertificates = [...new Set(pems)];
  }
  if (!next.idpEntityId && !errors.entityId) errors.entityId = ["Required"];
  if (!next.idpSsoUrl && !errors.ssoUrl) errors.ssoUrl = ["Required"];
  if (next.idpCertificates.length === 0 && !errors.certificates) errors.certificates = ["Required"];
  return next;
}

function readCommon(next: SsoConnection, body: Record<string, unknown>, errors: Errors): void {
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name && name.length <= NAME_MAX) next.name = name;
    else errors.name = [`Enter a name of at most ${NAME_MAX} characters`];
  }
  if (body.defaultRole !== undefined) {
    const role = roleOf(body.defaultRole);
    if (role) next.defaultRole = role;
    else errors.defaultRole = ["Must be viewer or builder"];
  }
}

const notConfigured = (ctx: Ctx) =>
  errorResponse(SSO_ERROR_CODES.NOT_CONFIGURED, "OpenID Connect isn't set up on this Keeper instance yet. SAML is available", 503, ctx.requestId);
const unreachable = (ctx: Ctx) =>
  errorResponse(SSO_ERROR_CODES.PROVIDER_UNREACHABLE, "That issuer has no OpenID Connect configuration Keeper can use. Check its address", 422, ctx.requestId);

async function createConnection(ctx: Ctx, request: Request): Promise<Response> {
  if (!ctx.isOwner) return ownersOnly(ctx);
  const body = await bodyOf(request);
  const protocol: SsoProtocol | undefined = SSO_PROTOCOLS.find((p) => p === body?.protocol);
  if (!body || !protocol) return validationError(ctx.requestId, { protocol: ["Must be oidc or saml"] });
  if (protocol === "oidc" && !hasSecretKey(ctx.env)) return notConfigured(ctx);
  const errors: Errors = {};
  const now = new Date();
  const blank: SsoConnection = {
    id: newId("sso"), orgId: ctx.orgId, protocol, name: "", issuer: null, clientId: null, clientSecretEnc: null, acceptUnverifiedEmail: false, idpEntityId: null, idpSsoUrl: null,
    idpCertificates: [], defaultRole: "viewer", status: "draft", lastSignInAt: null, createdAt: now, updatedAt: now,
  };
  const next = await readSettings(ctx, blank, { ...body, status: undefined }, errors);
  readCommon(next, body, errors);
  if (!next.name && !errors.name) errors.name = ["Required"];
  if (Object.keys(errors).length > 0) return validationError(ctx.requestId, errors);
  if (next.issuer && !(await discover(next.issuer))) return unreachable(ctx);
  const made = await ctx.repo.createConnection({
    connection: next, by: ctx.actorId, at: now,
    record: record(ctx, "sso_connection.created", { kind: "sso_connection", id: next.id, name: next.name }, `Added the sign-in connection "${next.name}"`, { protocol }),
  });
  if (!made.ok) return unavailable(ctx.requestId);
  return refused(ctx, made.value, "connection") ?? getConnection(ctx, next.id, 201);
}

async function updateConnection(ctx: Ctx, id: string, request: Request): Promise<Response> {
  const was = await ownConnection(ctx, id);
  if (was instanceof Response) return was;
  if (!ctx.isOwner) return ownersOnly(ctx);
  const body = await bodyOf(request);
  if (!body) return validationError(ctx.requestId, { body: ["Must be a JSON object"] });
  const errors: Errors = {};
  if (was.protocol === "oidc" && !hasSecretKey(ctx.env) && body.oidc !== undefined) return notConfigured(ctx);
  const next = await readSettings(ctx, was, body, errors);
  readCommon(next, body, errors);
  if (body.status === "active" || body.status === "disabled") next.status = body.status;
  else if (body.status !== undefined) errors.status = ["Must be active or disabled"];
  if (Object.keys(errors).length > 0) return validationError(ctx.requestId, errors);

  const provider = (c: SsoConnection) => JSON.stringify([c.issuer, c.clientId, c.clientSecretEnc, c.acceptUnverifiedEmail, c.idpEntityId, c.idpSsoUrl, c.idpCertificates]);
  const providerChanged = provider(was) !== provider(next);
  // Nobody has signed in with these settings yet. One more certificate, for a
  // provider about to change its key, leaves what worked working.
  const added = was.idpCertificates.every((pem) => next.idpCertificates.includes(pem)) && provider({ ...next, idpCertificates: was.idpCertificates }) === provider(was);
  const unproven = providerChanged && !added;
  const fields = [
    was.name !== next.name && "name",
    was.defaultRole !== next.defaultRole && "defaultRole",
    was.status !== next.status && "status",
    providerChanged && "provider",
  ].filter((f): f is string => f !== false);
  if (fields.length === 0) return getConnection(ctx, id);
  if (next.issuer && (next.issuer !== was.issuer || (next.status === "active" && was.status !== "active")) && !(await discover(next.issuer))) return unreachable(ctx);

  const turned = was.status !== next.status ? (next.status === "active" ? "Turned on" : "Turned off") : "Changed";
  const type = was.status !== next.status ? (next.status === "active" ? "sso_connection.enabled" : "sso_connection.disabled") : "sso_connection.updated";
  const changed = await ctx.repo.updateConnection({
    was, next, unproven, at: new Date(),
    record: record(ctx, type, { kind: "sso_connection", id, name: next.name }, `${turned} the sign-in connection "${next.name}"`, { fields, defaultRole: next.defaultRole }),
  });
  if (!changed.ok) return unavailable(ctx.requestId);
  return refused(ctx, changed.value, "connection") ?? getConnection(ctx, id);
}

async function removeConnection(ctx: Ctx, id: string): Promise<Response> {
  const was = await ownConnection(ctx, id);
  if (was instanceof Response) return was;
  if (!ctx.isOwner) return ownersOnly(ctx);
  const removed = await ctx.repo.removeConnection({
    id, orgId: ctx.orgId,
    record: record(ctx, "sso_connection.removed", { kind: "sso_connection", id, name: was.name }, `Removed the sign-in connection "${was.name}"`),
  });
  if (!removed.ok) return unavailable(ctx.requestId);
  return refused(ctx, removed.value, "connection") ?? successResponse({ deleted: true }, ctx.requestId);
}
