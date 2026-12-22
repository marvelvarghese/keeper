// keeper-sharing KS-7 (design §2.2): a workspace's name and slug, for
// pages-worker to show a guest the workspaces that shared with them. Internal
// only: answered over the service binding to a caller that names itself
// pages-worker, never routed by api-edge, and it says nothing beyond the
// name and the slug.

import type { Env } from "../env.js";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository, type MembershipRepository } from "@saas/db/membership";
import { errorResponse, successResponse } from "../http.js";
import { orgPublicId, parseOrgPublicId } from "../ids.js";

export const SUMMARY_CALLERS: ReadonlySet<string> = new Set(["pages-worker"]);

export async function handleOrganizationSummary(
  request: Request,
  env: Env,
  requestId: string,
  orgParam: string,
  deps?: { repo: Pick<MembershipRepository, "getOrganizationById"> },
): Promise<Response> {
  if (!SUMMARY_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  const orgId = parseOrgPublicId(orgParam);
  if (!orgId) return errorResponse("not_found", "Organization not found", 404, requestId);
  if (!deps && !env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  try {
    const repo = deps?.repo ?? createMembershipRepository(createSqlExecutor(env.PLATFORM_DB!));
    const org = await repo.getOrganizationById(orgId);
    if (!org.ok) {
      return org.error.kind === "not_found"
        ? errorResponse("not_found", "Organization not found", 404, requestId)
        : errorResponse("internal_error", "Service unavailable", 503, requestId);
    }
    return successResponse({ organization: { id: orgPublicId(org.value.id), name: org.value.name, slug: org.value.slug } }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
