import type { Env } from "../env.js";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createSsoRepository } from "@saas/db/identity";
import { createAuthService } from "../services/auth.js";
import { successResponse, errorResponse, validationError } from "../http.js";
import { extractRequestContext } from "../request-context.js";
import { ensureFirstWorkspace, parseSignInIntent } from "../first-workspace.js";
import { ssoRequired, ssoRequiredResponse } from "../sso/membership.js";

// KR-14: which of the two the challenge was sent is checked with the code.
const CODE_RE = /^(?:\d{6}|\d{8})$/;

export async function handleLoginComplete(request: Request, env: Env, requestId: string): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }

  if (!body || typeof body !== "object") {
    return validationError(requestId, { body: ["Request body must be a JSON object"] });
  }

  const { challengeId, code, intent: rawIntent } = body as { challengeId?: unknown; code?: unknown; intent?: unknown };
  const errors: Record<string, string[]> = {};

  // Why the person is signing in, when the app says (KP-6). A plain enum,
  // checked before the code is: an unknown value is refused, never guessed.
  const intent = parseSignInIntent(rawIntent);
  if (!intent.ok) {
    errors["intent"] = ["Unknown intent"];
  }

  if (typeof challengeId !== "string" || !challengeId.trim()) {
    errors["challengeId"] = ["challengeId is required"];
  }
  if (typeof code !== "string" || !CODE_RE.test(code)) {
    errors["code"] = ["A valid code of 6 or 8 digits is required"];
  }

  if (Object.keys(errors).length > 0) {
    return validationError(requestId, errors);
  }

  if (!env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createIdentityRepository(executor);
    const ctx = extractRequestContext(request, requestId);
    // KT-6: a code sent before the workspace began to require SSO is no way around it.
    const sso = createSsoRepository(executor);
    const auth = createAuthService({ repo, now: () => new Date(), ctx, permit: async (email) => !(await ssoRequired(sso, email)) });
    const result = await auth.completeLogin(challengeId as string, code as string);

    if ("error" in result) {
      if (result.error === "email_not_permitted") return ssoRequiredResponse(requestId);
      const statusMap: Record<string, number> = {
        not_found: 404,
        precondition_failed: 422,
        wrong_code_length: 422,
        internal_error: 500,
      };
      return errorResponse(result.error, result.message, statusMap[result.error] ?? 500, requestId);
    }

    // A user who belongs to no organization gets their workspace before the
    // console loads (FIRST_WORKSPACE; the Solo personal org under SOLO_MODE).
    // Best-effort, and no requests at all when both switches are off. A
    // sign-in to accept an invitation skips the FIRST_WORKSPACE step only.
    await ensureFirstWorkspace(env, requestId, result.user, intent.ok ? intent.intent : null, sso);

    return successResponse(
      {
        token: result.token,
        tokenType: "bearer" as const,
        expiresAt: result.expiresAt.toISOString(),
        user: result.user,
      },
      requestId,
      200,
    );
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}
