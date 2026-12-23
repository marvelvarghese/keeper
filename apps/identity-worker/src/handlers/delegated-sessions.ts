// keeper-automation KU-8: a session a signed-in person makes for an app of
// theirs, the web clipper first (design §6). Self-scoped, like the profile:
// the caller's own session is the only authority, and a delegated one has none
// here.

import type { IdentityRepository, Session } from "@saas/db/identity";
import { DELEGATED_LABEL_MAX, type DelegateSessionResponse, type DelegatedSessionsResponse, type PublicDelegatedSession } from "@saas/contracts/auth";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createSsoRepository } from "@saas/db/identity";
import type { Env } from "../env.js";
import { createAuthService, type DelegatedError } from "../services/auth.js";
import { errorResponse, extractBearerToken, successResponse, validationError } from "../http.js";
import { extractRequestContext } from "../request-context.js";
import { sessionPublicId } from "../ids.js";
import { ssoRequired } from "../sso/membership.js";

export interface DelegatedDeps {
  repo?: IdentityRepository;
  now?: () => Date;
}

const STATUS: Record<DelegatedError["error"], number> = { unauthenticated: 401, forbidden: 403, not_found: 404, internal_error: 500 };

async function run<T extends object>(
  request: Request,
  env: Env,
  requestId: string,
  deps: DelegatedDeps | undefined,
  ok: (value: T) => Response,
  act: (auth: ReturnType<typeof createAuthService>, token: string) => Promise<T | DelegatedError>,
): Promise<Response> {
  const token = extractBearerToken(request);
  if (!token) return errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const executor = deps?.repo ? null : createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = deps?.repo ?? createIdentityRepository(executor!);
    const sso = executor ? createSsoRepository(executor) : null;
    const auth = createAuthService({
      repo,
      now: deps?.now ?? (() => new Date()),
      ctx: extractRequestContext(request, requestId),
      ...(sso ? { ssoRequired: (email: string) => ssoRequired(sso, email) } : {}),
    });
    const result = await act(auth, token);
    if ("error" in result) return errorResponse(result.error, result.message, STATUS[result.error], requestId);
    return ok(result);
  } finally {
    if (executor) await executor.dispose();
  }
}

const toPublic = (s: Session): PublicDelegatedSession => ({
  id: sessionPublicId(s.id),
  label: s.label ?? "",
  createdAt: s.createdAt.toISOString(),
  lastUsedAt: s.lastSeenAt.toISOString(),
  expiresAt: s.expiresAt.toISOString(),
});

export async function handleDelegateSession(request: Request, env: Env, requestId: string, deps?: DelegatedDeps): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { label?: unknown } | null;
  const label = typeof body?.label === "string" ? body.label.trim() : "";
  if (label === "" || label.length > DELEGATED_LABEL_MAX) {
    return validationError(requestId, { label: [`Must be 1 to ${DELEGATED_LABEL_MAX} characters`] });
  }
  return run(
    request,
    env,
    requestId,
    deps,
    (made: { token: string; session: Session }) => {
      const response = successResponse<DelegateSessionResponse>({ token: made.token, session: toPublic(made.session) }, requestId, 201);
      response.headers.set("cache-control", "no-store");
      return response;
    },
    (auth, token) => auth.delegate(token, label),
  );
}

export async function handleListDelegated(request: Request, env: Env, requestId: string, deps?: DelegatedDeps): Promise<Response> {
  return run(
    request,
    env,
    requestId,
    deps,
    (listed: { sessions: Session[] }) => successResponse<DelegatedSessionsResponse>({ sessions: listed.sessions.map(toPublic) }, requestId),
    (auth, token) => auth.listDelegated(token),
  );
}

export async function handleRevokeDelegated(request: Request, env: Env, requestId: string, id: string, deps?: DelegatedDeps): Promise<Response> {
  return run(request, env, requestId, deps, (done: { success: true }) => successResponse(done, requestId), (auth, token) => auth.revokeDelegated(token, id));
}
