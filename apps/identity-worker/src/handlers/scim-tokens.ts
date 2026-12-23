// keeper-teams KT-7 (design §6): the tokens a workspace gives its identity
// provider to provision people and groups with.
//
//   GET/POST  /v1/organizations/{org}/scim/tokens
//   DELETE    /v1/organizations/{org}/scim/tokens/{scim}
//   POST      /v1/internal/scim/resolve                   api-edge only
//
// Owners and admins, signed in as people. A token is not a session or an API
// key: /v1/auth/resolve does not know it, and it opens nothing but /scim/v2.

import { SCIM_LABEL_MAX, SCIM_TOKEN_PREFIX, SCIM_TOKEN_RE, SCIM_TOKENS_MAX, type PublicScimToken, type ResolveScimTokenResponse } from "@saas/contracts/scim";
import { createSqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import { createScimRepository, type RecordSsoChange, type ScimToken } from "@saas/db/identity";
import { hashSha256 } from "../crypto.js";
import type { Env } from "../env.js";
import { errorResponse, methodNotAllowed, successResponse, validationError } from "../http.js";
import { generateTokenSecret, parseOrgPublicId } from "../ids.js";
import { fetchAuthorizationContext } from "../membership-client.js";
import { authorizeViaPolicy } from "../policy-client.js";
import { isInternalRequest } from "./users-lookup.js";

const PATH_RE = /^\/v1\/organizations\/([^/]+)\/scim\/tokens(?:\/([^/]+))?$/;
const TOKEN_ID_RE = /^scim_[0-9a-f]{32}$/;
export const SCIM_RESOLVE_PATH = "/v1/internal/scim/resolve";
export const isScimTokensPath = (pathname: string): boolean => PATH_RE.test(pathname);

const notFound = (requestId: string) => errorResponse("not_found", "Not found", 404, requestId);
const unavailable = (requestId: string) => errorResponse("internal_error", "Service unavailable", 503, requestId);

const toPublic = (t: ScimToken): PublicScimToken => ({
  id: t.id,
  label: t.label,
  createdBy: t.createdBy,
  createdAt: t.createdAt.toISOString(),
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
});

export async function handleScimTokens(request: Request, env: Env, requestId: string): Promise<Response> {
  const [, orgParam, id] = PATH_RE.exec(new URL(request.url).pathname) ?? [];
  const actorId = request.headers.get("x-actor-subject-id");
  const actorType = request.headers.get("x-actor-subject-type");
  if (!actorId || !actorType) return errorResponse("unauthorized", "Unauthorized", 401, requestId);
  const orgId = orgParam ? parseOrgPublicId(orgParam) : null;
  if (!orgId || actorType !== "user") return notFound(requestId);
  if (!env.PLATFORM_DB || !env.MEMBERSHIP_WORKER || !env.POLICY_WORKER) return unavailable(requestId);
  const context = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER, actorId, actorType, orgId, requestId);
  if (!context.ok) return notFound(requestId);
  const allowed = await authorizeViaPolicy(env.POLICY_WORKER, actorId, actorType, "organization.scim.manage", { kind: "organization", orgId }, context.memberships, requestId);
  if (!allowed.allow) return notFound(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB);
  const repo = createScimRepository(executor);
  const record = (type: string, subject: { id: string; label: string }, description: string): RecordSsoChange => {
    const event = {
      id: crypto.randomUUID(), type, version: 1, source: "identity-worker", occurredAt: new Date(),
      actorType: "user", actorId, orgId, subjectKind: "scim_token", subjectId: subject.id, subjectName: subject.label, requestId,
      payload: { orgId: orgParam, id: subject.id },
    };
    return (only) => eventWithAuditStatements({ event, audit: { id: crypto.randomUUID(), category: "security", description } }, only(EVENT_PARAMS + 1));
  };
  try {
    if (!id && request.method === "GET") {
      const tokens = await repo.listTokens(orgId);
      return tokens.ok ? successResponse({ tokens: tokens.value.map(toPublic) }, requestId) : unavailable(requestId);
    }
    if (!id && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { label?: unknown } | null;
      const label = typeof body?.label === "string" ? body.label.trim() : "";
      if (!label || label.length > SCIM_LABEL_MAX) return validationError(requestId, { label: [`Must be 1 to ${SCIM_LABEL_MAX} characters`] });
      const token: ScimToken = { id: `scim_${crypto.randomUUID().replace(/-/g, "")}`, orgId, label, createdBy: actorId, createdAt: new Date(), lastUsedAt: null };
      const secret = `${SCIM_TOKEN_PREFIX}${generateTokenSecret()}`;
      const made = await repo.createToken({
        id: token.id, orgId, tokenHash: await hashSha256(secret), label, by: actorId, at: token.createdAt, max: SCIM_TOKENS_MAX,
        record: record("scim_token.created", token, `Created the SCIM token "${label}"`),
      });
      if (!made.ok) return unavailable(requestId);
      if (!made.value) return errorResponse("precondition_failed", `A workspace has at most ${SCIM_TOKENS_MAX} SCIM tokens. Revoke one first`, 412, requestId);
      const response = successResponse({ token: { ...toPublic(token), secret } }, requestId, 201);
      response.headers.set("cache-control", "no-store");
      return response;
    }
    if (id && request.method === "DELETE") {
      const tokens = TOKEN_ID_RE.test(id) ? await repo.listTokens(orgId) : { ok: true as const, value: [] };
      if (!tokens.ok) return unavailable(requestId);
      const token = tokens.value.find((t) => t.id === id);
      if (!token) return notFound(requestId);
      const revoked = await repo.revokeToken({ id, orgId, at: new Date(), record: record("scim_token.revoked", token, `Revoked the SCIM token "${token.label}"`) });
      if (!revoked.ok) return unavailable(requestId);
      return revoked.value ? successResponse({ revoked: true }, requestId) : notFound(requestId);
    }
    return methodNotAllowed(requestId);
  } finally {
    await executor.dispose();
  }
}

/** The workspace of a token, for api-edge; 404 for one that is not live. Not cached there: a revoked token stops at once. */
export async function handleResolveScimToken(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!isInternalRequest(request, new URL(request.url)) || request.headers.get("x-internal-caller") !== "api-edge") return notFound(requestId);
  if (request.method !== "POST") return methodNotAllowed(requestId);
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  if (typeof body?.token !== "string" || !SCIM_TOKEN_RE.test(body.token)) return notFound(requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const found = await createScimRepository(executor).useToken(await hashSha256(body.token), new Date());
    if (!found.ok) return unavailable(requestId);
    if (!found.value) return notFound(requestId);
    return successResponse({ tokenId: found.value.id, orgId: `org_${found.value.orgId.replace(/-/g, "")}` } satisfies ResolveScimTokenResponse, requestId);
  } finally {
    await executor.dispose();
  }
}
