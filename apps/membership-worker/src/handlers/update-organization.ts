import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { MembershipRepository } from "@saas/db/membership";
import type { EventsRepository } from "@saas/db/events";
import type { UpdateOrganizationResponse } from "@saas/contracts/membership";
import { ORGANIZATION_NAME_MAX, ORGANIZATION_NAME_MIN } from "@saas/contracts/membership";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { createEventsRepository } from "@saas/db/events";
import { authorizeViaPolicy } from "../policy-client.js";
import { successResponse, errorResponse, validationError } from "../http.js";
import { parseOrgPublicId, orgPublicId } from "../ids.js";
import { organizationRoleOf } from "../organization-role.js";

// PATCH /v1/organizations/{org} — rename an organization (KP-6).
//
// The name is the one thing that can change. The slug is the organization's
// address (the app's URLs, links people have shared), so a rename leaves it
// alone, and a body that names any other field is refused rather than
// half-applied.
//
// Authorized by `organization.settings.update`, which the policy engine grants
// to owner and admin. Like every other route here, a caller who may not do it
// is told the organization is not found.

/** The policy action a rename is authorized by. */
export const RENAME_ACTION = "organization.settings.update";

export interface UpdateOrganizationDeps {
  repo: Pick<MembershipRepository, "listRoleAssignments" | "getOrganizationById" | "updateOrganizationName">;
  eventsRepo?: Pick<EventsRepository, "appendEventWithAudit">;
  now?: () => Date;
  generateId?: () => string;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

type Outcome =
  | { kind: "ok"; value: UpdateOrganizationResponse }
  | { kind: "not_found" }
  | { kind: "internal" };

export async function handleUpdateOrganization(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgIdParam: string,
  deps?: UpdateOrganizationDeps,
): Promise<Response> {
  const orgUuid = parseOrgPublicId(orgIdParam);
  if (!orgUuid) {
    return errorResponse("not_found", "Organization not found", 404, requestId);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return validationError(requestId, { body: ["Request body must be a JSON object"] });
  }

  const fields: Record<string, string[]> = {};
  const raw = (body as { name?: unknown }).name;
  // Surrounding whitespace is not part of a name; what is left must fit the
  // same bounds a new organization's name does.
  const name = typeof raw === "string" ? raw.trim() : "";
  if (typeof raw !== "string" || name.length < ORGANIZATION_NAME_MIN || name.length > ORGANIZATION_NAME_MAX) {
    fields.name = [`Must be between ${ORGANIZATION_NAME_MIN} and ${ORGANIZATION_NAME_MAX} characters`];
  }
  for (const key of Object.keys(body)) {
    if (key !== "name") fields[key] = ["Cannot be changed"];
  }
  if (Object.keys(fields).length > 0) {
    return validationError(requestId, fields);
  }

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  if (!env.POLICY_WORKER) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  const policyWorker = env.POLICY_WORKER;
  const now = deps?.now ? deps.now() : new Date();
  const genId = deps?.generateId ?? (() => randomHex(16));

  const rename = async (
    repo: UpdateOrganizationDeps["repo"],
    eventsRepo: UpdateOrganizationDeps["eventsRepo"],
  ): Promise<Outcome> => {
    const rolesResult = await repo.listRoleAssignments(orgUuid, actor.subjectId);
    if (!rolesResult.ok) return { kind: "not_found" };

    const authResult = await authorizeViaPolicy(policyWorker, {
      actor,
      action: RENAME_ACTION,
      resource: { kind: "organization", id: orgUuid, orgId: orgUuid },
      orgId: orgUuid,
      roleAssignments: rolesResult.value,
      requestId,
    });
    if (!authResult.allow) return { kind: "not_found" };

    const currentResult = await repo.getOrganizationById(orgUuid);
    if (!currentResult.ok) return { kind: "not_found" };
    const previousName = currentResult.value.name;

    let org = currentResult.value;
    // Saving the name it already has changes nothing and is not an event.
    if (name !== previousName) {
      const updated = await repo.updateOrganizationName(orgUuid, name, now);
      if (!updated.ok) return updated.error.kind === "not_found" ? { kind: "not_found" } : { kind: "internal" };
      org = updated.value;

      if (eventsRepo) {
        const eventResult = await eventsRepo.appendEventWithAudit({
          event: {
            id: genId(),
            type: "organization.renamed",
            version: 1,
            source: "membership-worker",
            occurredAt: now,
            actorType: actor.subjectType,
            actorId: actor.subjectId,
            orgId: orgUuid,
            subjectKind: "organization",
            subjectId: orgUuid,
            subjectName: org.name,
            requestId,
            payload: { orgId: orgPublicId(orgUuid), name: org.name, previousName, slug: org.slug },
          },
          audit: {
            id: genId(),
            category: "membership",
            description: `Organization ${orgPublicId(orgUuid)} renamed`,
          },
        });
        if (!eventResult.ok) throw new Error("event_append_failed");
      }
    }

    return {
      kind: "ok",
      value: {
        organization: {
          id: orgPublicId(org.id),
          name: org.name,
          slug: org.slug,
          status: org.status,
          createdAt: org.createdAt.toISOString(),
          role: organizationRoleOf(rolesResult.value),
        },
      },
    };
  };

  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const outcome = executor
      ? await executor.transaction((tx) => rename(createMembershipRepository(tx), createEventsRepository(tx)))
      : await rename(deps!.repo, deps!.eventsRepo);

    if (outcome.kind === "not_found") {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }
    if (outcome.kind === "internal") {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    return successResponse(outcome.value, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
