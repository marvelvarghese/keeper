import type { Env } from "../env.js";
import type { IdentityRepository } from "@saas/db/identity";
import type { InternalUsersLookupResponse } from "@saas/contracts/auth";
import { INTERNAL_USERS_LOOKUP_MAX } from "@saas/contracts/auth";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository } from "@saas/db/identity";
import { successResponse, errorResponse, validationError } from "../http.js";
import { parseUserPublicId, userPublicId } from "../ids.js";

// POST /v1/internal/identity/users/lookup — who a set of user ids are (KP-6).
//
// The members list names people, and names live here. api-edge asks for a
// page of member ids at a time, after membership-worker has authorized the
// caller to see that page; this route makes no authorization decision of its
// own and so must never be reachable by anything but a trusted caller.
//
// Two guards, both required (see the router):
//
//   - the request came over a service binding. A binding's fetch carries the
//     URL its caller wrote, `https://identity.internal/…`; a request from the
//     internet can only arrive on this worker's own hostname. This worker has
//     a workers.dev address, so the header alone would not be enough.
//   - `x-internal-caller` names an allow-listed worker, the fleet's usual
//     internal-route sentinel (billing-worker's ALLOWED_INTERNAL_CALLERS).
//
// A request that fails either is told the route does not exist. api-edge
// routes nothing under `/v1/internal/`.
//
// It returns the id, email and display name of the users that exist, and
// nothing for an id that does not: an unknown id is not an error.

/** The host a service-binding caller addresses this worker by. */
export const INTERNAL_HOST = "identity.internal";
export const INTERNAL_CALLER_HEADER = "x-internal-caller";
/** Workers allowed to call identity's internal routes. Add one deliberately; no wildcards. */
// pages-worker (KC-10): the addresses and names for inbox emails.
export const ALLOWED_INTERNAL_CALLERS: ReadonlySet<string> = new Set(["api-edge", "pages-worker"]);

/** Did this request come from an allow-listed worker over a service binding? */
export function isInternalRequest(request: Request, url: URL): boolean {
  if (url.hostname !== INTERNAL_HOST) return false;
  const caller = request.headers.get(INTERNAL_CALLER_HEADER);
  return caller !== null && ALLOWED_INTERNAL_CALLERS.has(caller);
}

export interface UsersLookupDeps {
  repo: Pick<IdentityRepository, "getUsersByIds">;
}

export async function handleUsersLookup(
  request: Request,
  env: Env,
  requestId: string,
  deps?: UsersLookupDeps,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }

  const userIds = body && typeof body === "object" ? (body as { userIds?: unknown }).userIds : undefined;
  if (!Array.isArray(userIds) || userIds.some((id) => typeof id !== "string")) {
    return validationError(requestId, { userIds: ["Must be an array of user ids"] });
  }
  if (userIds.length > INTERNAL_USERS_LOOKUP_MAX) {
    return validationError(requestId, { userIds: [`At most ${INTERNAL_USERS_LOOKUP_MAX} ids per request`] });
  }

  // Ids that are not user ids (a service principal's, a typo) name no user.
  const uuids = [...new Set((userIds as string[]).map(parseUserPublicId).filter((id): id is string => id !== null))];
  if (uuids.length === 0) {
    return successResponse<InternalUsersLookupResponse>({ users: [] }, requestId);
  }

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createIdentityRepository(executor!);
    const result = await repo.getUsersByIds(uuids);
    if (!result.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    const response: InternalUsersLookupResponse = {
      users: result.value.map((u) => ({
        id: userPublicId(u.id),
        email: u.email,
        displayName: u.displayName,
      })),
    };
    return successResponse(response, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
