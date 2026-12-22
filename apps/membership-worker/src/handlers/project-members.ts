// keeper-teams KT-1 (design §1.3): the people of a teamspace. A teamspace is
// a project; its people are project-scoped role assignments, which this
// worker owns.
//
//   GET    /v1/organizations/{org}/projects/{prj}/members        a member of it, or teamspace.manage
//   PUT    /v1/organizations/{org}/projects/{prj}/members/{usr}  teamspace.manage
//   DELETE /v1/organizations/{org}/projects/{prj}/members/{usr}  teamspace.manage, or oneself
//   PUT    /v1/internal/membership/project-members               pages-worker only
//
// Joining an open teamspace is not decided here: whether a teamspace is open
// is pages-worker's (kp_teamspaces), so pages-worker checks it and uses the
// internal route, as it does to give a new teamspace its owner.
//
// Changing who is in a teamspace is a person's act: an API key never does it
// (the same rule as sharing a page, keeper-sharing KS-7).

import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type {
  ListTeamspaceMembersResponse,
  RemoveTeamspaceMemberResponse,
  SetTeamspaceMemberResponse,
} from "@saas/contracts/membership";
import { TEAMSPACE_ROLES, type TeamspaceRole } from "@saas/contracts/membership";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import { createMembershipRepository, createProjectMembersRepository, type RoleAssignment } from "@saas/db/membership";
import { asUuid, isUuid, type Uuid } from "@saas/db/ids";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parseOrgPublicId, parseProjectPublicId, projectPublicId } from "../ids.js";
import { authorizeViaPolicy } from "../policy-client.js";

const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
export const PROJECT_MEMBER_CALLERS: ReadonlySet<string> = new Set(["pages-worker"]);

function denied(requestId: string): Response {
  return errorResponse("not_found", "Teamspace not found", 404, requestId);
}

function unavailable(requestId: string): Response {
  return errorResponse("internal_error", "Service unavailable", 503, requestId);
}

function isRole(value: unknown): value is TeamspaceRole {
  return typeof value === "string" && (TEAMSPACE_ROLES as readonly string[]).includes(value);
}

interface Scope {
  executor: SqlExecutor;
  orgId: Uuid;
  projectId: Uuid;
  manages: boolean;
  /** The caller holds a role in this teamspace. */
  member: boolean;
}

/** The caller's standing in the teamspace, or the response that refuses them. */
async function scopeOf(env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string): Promise<Scope | Response> {
  const orgId = parseOrgPublicId(orgParam);
  const projectId = parseProjectPublicId(projectParam);
  if (!orgId || !projectId) return denied(requestId);
  if (!env.PLATFORM_DB || !env.POLICY_WORKER) return unavailable(requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const roles = await createMembershipRepository(executor).listRoleAssignments(orgId, actor.subjectId);
  if (!roles.ok) return unavailable(requestId);
  const { allow: manages } = await authorizeViaPolicy(env.POLICY_WORKER, {
    actor,
    action: "teamspace.manage",
    resource: { kind: "teamspace", id: projectId, orgId, projectId },
    orgId,
    roleAssignments: roles.value,
    requestId,
  });
  const member = roles.value.some((r: RoleAssignment) => r.scopeKind === "project" && r.scopeRef === projectId);
  if (!manages && !member) return denied(requestId);
  const known = await createProjectMembersRepository(executor).isTeamspace(orgId, projectId);
  if (!known.ok) return unavailable(requestId);
  if (!known.value) return denied(requestId);
  return { executor, orgId, projectId, manages, member };
}

async function audit(
  executor: SqlExecutor,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  projectId: Uuid,
  type: "teamspace.member.added" | "teamspace.member.removed",
  payload: Record<string, unknown>,
  description: string,
): Promise<void> {
  const result = await createEventsRepository(executor).appendEventWithAudit({
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "membership-worker",
      occurredAt: new Date(),
      actorType: actor.subjectType,
      actorId: actor.subjectId,
      orgId,
      projectId,
      subjectKind: "teamspace",
      subjectId: projectId,
      requestId,
      payload,
    },
    audit: { id: crypto.randomUUID(), category: "teamspaces", description, projectId },
  });
  // The change stands; losing its audit entry must be seen, not hidden.
  if (!result.ok) console.error("[membership] teamspace audit entry not written", { requestId, type });
}

export async function handleListProjectMembers(env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string): Promise<Response> {
  const scope = await scopeOf(env, requestId, actor, orgParam, projectParam);
  if (scope instanceof Response) return scope;
  const members = await createProjectMembersRepository(scope.executor).list(scope.orgId, scope.projectId);
  if (!members.ok) return unavailable(requestId);
  const body: ListTeamspaceMembersResponse = {
    members: members.value.map((m) => ({ subjectType: "user", subjectId: m.subjectId, role: m.role, via: "direct", joinedAt: m.since.toISOString() })),
  };
  return successResponse(body, requestId);
}

/** Give a person a role in the teamspace, and say what happened. */
async function setRole(
  executor: SqlExecutor,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  projectId: Uuid,
  subjectId: string,
  role: TeamspaceRole,
): Promise<Response> {
  const result = await createProjectMembersRepository(executor).set({ id: crypto.randomUUID(), orgId, projectId, subjectId, role, at: new Date() });
  if (!result.ok) return unavailable(requestId);
  switch (result.value.kind) {
    case "not_a_member":
      return validationError(requestId, { subjectId: ["Must be a member of the workspace"] });
    case "last_owner":
      return errorResponse("conflict", "A teamspace needs at least one owner", 409, requestId, { reason: "last_owner" });
    case "set": {
      const previousRole = result.value.previousRole;
      await audit(
        executor, requestId, actor, orgId, projectId, "teamspace.member.added",
        { projectId: projectPublicId(projectId), subjectId, role, previousRole, self: actor.subjectId === subjectId },
        previousRole ? `Changed a teamspace role from ${previousRole} to ${role}` : actor.subjectId === subjectId ? `Joined a teamspace as ${role}` : `Added a person to a teamspace as ${role}`,
      );
      break;
    }
    case "unchanged":
      break;
  }
  const body: SetTeamspaceMemberResponse = { member: { subjectId, role } };
  return successResponse(body, requestId);
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function handleSetProjectMember(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgParam: string,
  projectParam: string,
  subjectId: string,
): Promise<Response> {
  if (actor.subjectType !== "user" || !USER_ID_RE.test(subjectId)) return denied(requestId);
  const scope = await scopeOf(env, requestId, actor, orgParam, projectParam);
  if (scope instanceof Response) return scope;
  if (!scope.manages) return denied(requestId);
  const body = await readBody(request);
  if (!isRole(body?.role)) return validationError(requestId, { role: [`Must be one of: ${TEAMSPACE_ROLES.join(", ")}`] });
  return setRole(scope.executor, requestId, actor, scope.orgId, scope.projectId, subjectId, body.role);
}

export async function handleRemoveProjectMember(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgParam: string,
  projectParam: string,
  subjectId: string,
): Promise<Response> {
  if (actor.subjectType !== "user" || !USER_ID_RE.test(subjectId)) return denied(requestId);
  const scope = await scopeOf(env, requestId, actor, orgParam, projectParam);
  if (scope instanceof Response) return scope;
  const self = subjectId === actor.subjectId;
  if (!scope.manages && !self) return denied(requestId);
  const { executor, orgId, projectId } = scope;
  const result = await createProjectMembersRepository(executor).remove({ orgId, projectId, subjectId, at: new Date() });
  if (!result.ok) return unavailable(requestId);
  if (result.value.kind === "last_owner") {
    return errorResponse("conflict", "A teamspace needs at least one owner", 409, requestId, { reason: "last_owner" });
  }
  if (result.value.kind === "not_found") return errorResponse("not_found", "Member not found", 404, requestId);
  await audit(
    executor, requestId, actor, orgId, projectId, "teamspace.member.removed",
    { projectId: projectPublicId(projectId), subjectId, previousRole: result.value.previousRole, self },
    self ? "Left a teamspace" : "Removed a person from a teamspace",
  );
  const body: RemoveTeamspaceMemberResponse = { removed: true };
  return successResponse(body, requestId);
}

/**
 * PUT /v1/internal/membership/project-members — pages-worker, for a person who
 * created a teamspace or joined an open one. The caller has decided that the
 * person may; the person named must still be a member of the workspace, and it
 * is always the actor themselves: this route adds nobody else.
 */
export async function handleInternalSetProjectMember(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!PROJECT_MEMBER_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const body = await readBody(request);
  const { orgId, projectId, subjectId, role } = body ?? {};
  if (typeof orgId !== "string" || !isUuid(orgId) || typeof projectId !== "string" || !isUuid(projectId) || typeof subjectId !== "string" || !USER_ID_RE.test(subjectId) || !isRole(role)) {
    return validationError(requestId, { body: ["orgId, projectId, subjectId (usr_…) and role are required"] });
  }
  return setRole(createSqlExecutor(env.PLATFORM_DB), requestId, { subjectId, subjectType: "user" }, asUuid(orgId), asUuid(projectId), subjectId, role);
}
