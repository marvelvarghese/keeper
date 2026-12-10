import type { Env } from "../env.js";
import type { MembershipRepository, OrganizationInvitation } from "@saas/db/membership";
import type { InvitationPreviewStatus, PreviewInvitationResponse } from "@saas/contracts/membership";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { successResponse, errorResponse, validationError } from "../http.js";
import { orgPublicId, hashToken } from "../ids.js";
import { maskEmail } from "../invite-link.js";

// POST /v1/invitations/preview — what an invitation link may show (KP-6).
//
// The app's `/invite/<token>` screen has a token and nothing else: not the
// workspace it is for, which the accept route needs in its path. This answers
// that, for a signed-in caller, with as little as the screen needs:
//
//   - the workspace's id (to address `POST …/invitations/accept`) and name;
//   - the invited address, masked;
//   - whether the invited address is the caller's own.
//
// What it must not become is an oracle. Anybody can sign in and post guesses,
// so every token that does not name a joinable invitation answers one and the
// same 404, with one exception that tells nobody anything new: the invited
// person themselves (their session's email is the invited address) is told
// whether their own invitation has expired, been revoked or already been
// used. A stranger holding a spent or revoked token learns nothing from it,
// and a stranger holding a live one learns the workspace's name and a masked
// address, which is what the link was sent to show.
//
// The token travels in the body, never the address, so it is in no request
// log; it is hashed before the one read it is used for and appears in no
// response, event or log line.

export interface PreviewActorContext {
  subjectId: string;
  subjectType: string;
  email: string;
}

const TOKEN_RE = /^[0-9a-f]{64}$/;

export interface PreviewInvitationDeps {
  repo: Pick<MembershipRepository, "findInvitationByTokenHash" | "getOrganizationById">;
  hashToken?: (raw: string) => Promise<string>;
  now?: () => Date;
}

function notFound(requestId: string): Response {
  return errorResponse("not_found", "Invitation not found", 404, requestId);
}

function statusOf(inv: OrganizationInvitation, now: Date): InvitationPreviewStatus {
  if (inv.revokedAt !== null || inv.status === "revoked") return "revoked";
  if (inv.acceptedAt !== null || inv.status === "accepted") return "accepted";
  if (inv.expiresAt <= now) return "expired";
  return "pending";
}

export async function handlePreviewInvitation(
  request: Request,
  env: Env,
  requestId: string,
  actor: PreviewActorContext,
  deps?: PreviewInvitationDeps,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }

  if (!body || typeof body !== "object") {
    return validationError(requestId, { body: ["Request body must be a JSON object"] });
  }

  const { token } = body as { token?: unknown };
  if (typeof token !== "string") {
    return validationError(requestId, { token: ["An invitation token is required"] });
  }
  // A string that cannot be a token is an unknown token: the same 404, so the
  // shape of a real one is not something this route confirms.
  if (!TOKEN_RE.test(token)) return notFound(requestId);

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const hashFn = deps?.hashToken ?? hashToken;
  const tokenHash = await hashFn(token);
  const now = deps?.now ? deps.now() : new Date();

  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);

    const found = await repo.findInvitationByTokenHash(tokenHash);
    if (!found.ok) {
      if (found.error.kind === "not_found") return notFound(requestId);
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    const inv = found.value;
    const status = statusOf(inv, now);
    const emailMatches = inv.emailLower === actor.email.trim().toLowerCase();
    // Only the invited person is told a spent invitation exists.
    if (status !== "pending" && !emailMatches) return notFound(requestId);

    const orgResult = await repo.getOrganizationById(inv.orgId);
    if (!orgResult.ok) {
      if (orgResult.error.kind === "not_found") return notFound(requestId);
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    const response: PreviewInvitationResponse = {
      invitation: {
        organizationId: orgPublicId(inv.orgId),
        organizationName: orgResult.value.name,
        emailHint: maskEmail(inv.emailLower),
        emailMatches,
        status,
      },
    };
    return successResponse(response, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
