// keeper-teams KT-6 (design §5.2): "Join <workspace>" in the switcher, for
// somebody who has an account already and whose email is at a domain that lets
// people in.
//
//   GET  /v1/auth/joinable-workspaces
//   POST /v1/auth/joinable-workspaces  { orgId }

import type { JoinableWorkspacesResponse } from "@saas/contracts/sso";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createSsoRepository } from "@saas/db/identity";
import type { Env } from "../env.js";
import { errorResponse, extractBearerToken, methodNotAllowed, successResponse } from "../http.js";
import { parseOrgPublicId, parseSessionToken } from "../ids.js";
import { createAuthService } from "../services/auth.js";
import { joinableDomain, joinWorkspace } from "../sso/membership.js";

export async function handleJoinableWorkspaces(request: Request, env: Env, requestId: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return methodNotAllowed(requestId);
  const token = extractBearerToken(request);
  // A person's session: an API key has no email.
  if (!token || !parseSessionToken(token)) return errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId);
  const unavailable = () => errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!env.PLATFORM_DB) return unavailable();
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const session = await createAuthService({ repo: createIdentityRepository(executor), now: () => new Date() }).getSession(token);
    if ("error" in session) return errorResponse("unauthenticated", session.message, 401, requestId);
    // KU-8: nor is this for the person's web clipper.
    if (session.session.label !== null) return errorResponse("forbidden", "A connected app cannot do this", 403, requestId);
    const domain = await joinableDomain(createSsoRepository(executor), session.user.email);
    const ask = (check: boolean) => joinWorkspace(env, requestId, { orgId: domain!.orgId, subjectId: session.user.id, email: session.user.email, role: domain!.autoJoinRole, via: "domain", check });

    if (request.method === "GET") {
      const found = domain ? await ask(true) : null;
      return successResponse({ workspaces: found?.outcome === "can_join" ? [found.organization] : [] } satisfies JoinableWorkspacesResponse, requestId);
    }
    const body = (await request.json().catch(() => null)) as { orgId?: unknown } | null;
    const orgId = typeof body?.orgId === "string" ? parseOrgPublicId(body.orgId) : null;
    if (!domain || orgId !== domain.orgId) return errorResponse("not_found", "Not found", 404, requestId);
    const joined = await ask(false);
    if (!joined) return unavailable();
    if (joined.outcome === "full") return errorResponse("precondition_failed", "That workspace has as many members as its plan allows", 412, requestId);
    if (joined.outcome === "removed") return errorResponse("not_found", "Not found", 404, requestId);
    return successResponse({ workspace: joined.organization }, requestId);
  } catch {
    return unavailable();
  } finally {
    await executor.dispose();
  }
}
