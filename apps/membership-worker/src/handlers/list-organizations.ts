import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { MembershipRepository } from "@saas/db/membership";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { successResponse, errorResponse, validationError } from "../http.js";
import { orgPublicId } from "../ids.js";
import { organizationRoleOf } from "../organization-role.js";
import { parsePageParams, encodeCursor } from "../pagination.js";

export interface ListOrganizationsDeps {
  repo: Pick<MembershipRepository, "listOrganizationsForSubjectPaged" | "listOrganizationRolesForSubject">;
}

export async function handleListOrganizations(
  env: Env,
  requestId: string,
  actor: ActorContext,
  url: URL,
  deps?: ListOrganizationsDeps,
): Promise<Response> {
  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const pageResult = parsePageParams(url);
  if (!pageResult.ok) {
    return validationError(requestId, { [pageResult.field]: [pageResult.reason] });
  }
  const { limit, cursor } = pageResult.value;

  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);
    const result = await repo.listOrganizationsForSubjectPaged(actor.subjectId, {
      limit,
      cursor: cursor ? { createdAt: cursor.createdAt, id: cursor.id } : null,
    });

    if (!result.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    const { items, nextCursor } = result.value;

    // The caller's role in each organization on the page (KP-6): one query for
    // the whole page. The list is the caller's own organizations, so the roles
    // are their own too; nothing here is about anybody else.
    const rolesResult = await repo.listOrganizationRolesForSubject(
      actor.subjectId,
      items.map((org) => org.id),
    );
    if (!rolesResult.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    const organizations = items.map((org) => ({
      id: orgPublicId(org.id),
      name: org.name,
      slug: org.slug,
      status: org.status,
      createdAt: org.createdAt.toISOString(),
      role: organizationRoleOf(rolesResult.value.get(org.id) ?? []),
    }));

    const cursorToken = nextCursor ? encodeCursor(nextCursor.createdAt, nextCursor.id) : null;
    return successResponse({ organizations }, requestId, 200, cursorToken);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
