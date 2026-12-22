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
  PublicTeamspaceMember,
  RemoveTeamspaceMemberResponse,
  SetTeamspaceMemberResponse,
} from "@saas/contracts/membership";
import { TEAMSPACE_ROLES, type TeamspaceRole } from "@saas/contracts/membership";
import { createSqlExecutor, executeBatch, type SqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements, type AppendEventWithAuditInput } from "@saas/db/events";
import {
  createGroupsRepository, createMembershipRepository, createProjectMembersRepository, higherRole,
  type RecordChange, type RoleAssignment, type SetProjectMemberMode,
} from "@saas/db/membership";
import { asUuid, isUuid, type Uuid } from "@saas/db/ids";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parseOrgPublicId, parseProjectPublicId, projectPublicId } from "../ids.js";
import { authorizeViaPolicy } from "../policy-client.js";
import { recheckTeamspaces } from "../teamspace-recheck.js";

const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
export const PROJECT_MEMBER_CALLERS: ReadonlySet<string> = new Set(["pages-worker"]);

export function denied(requestId: string): Response {
  return errorResponse("not_found", "Teamspace not found", 404, requestId);
}

export function unavailable(requestId: string): Response {
  return errorResponse("internal_error", "Service unavailable", 503, requestId);
}

export function isRole(value: unknown): value is TeamspaceRole {
  return typeof value === "string" && (TEAMSPACE_ROLES as readonly string[]).includes(value);
}

export interface Scope {
  executor: SqlExecutor;
  orgId: Uuid;
  projectId: Uuid;
  manages: boolean;
  /** The caller holds a role in this teamspace, their own or a group's. */
  member: boolean;
}

/** The caller's standing in the teamspace, or the response that refuses them. */
export async function scopeOf(env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string): Promise<Scope | Response> {
  const orgId = parseOrgPublicId(orgParam);
  const projectId = parseProjectPublicId(projectParam);
  if (!orgId || !projectId) return denied(requestId);
  if (!env.PLATFORM_DB || !env.POLICY_WORKER) return unavailable(requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const [roles, groups] = await Promise.all([
    createMembershipRepository(executor).listRoleAssignments(orgId, actor.subjectId),
    actor.subjectType === "user" ? createGroupsRepository(executor).ofSubject(orgId, actor.subjectId) : { ok: true as const, value: { groupIds: [], projectRoles: [] } },
  ]);
  if (!roles.ok || !groups.ok) return unavailable(requestId);
  const { allow: manages } = await authorizeViaPolicy(env.POLICY_WORKER, {
    actor,
    action: "teamspace.manage",
    resource: { kind: "teamspace", id: projectId, orgId, projectId },
    orgId,
    roleAssignments: roles.value,
    groups: groups.value,
    requestId,
  });
  // A project-scoped API key holds a role here too; it is not one of the people.
  const member =
    actor.subjectType === "user" &&
    (roles.value.some((r: RoleAssignment) => r.scopeKind === "project" && r.scopeRef === projectId) || groups.value.projectRoles.some((r) => r.projectId === projectId));
  if (!manages && !member) return denied(requestId);
  const known = await createProjectMembersRepository(executor).isTeamspace(orgId, projectId);
  if (!known.ok) return unavailable(requestId);
  if (!known.value) return denied(requestId);
  return { executor, orgId, projectId, manages, member };
}

export interface Change {
  type: "teamspace.member.added" | "teamspace.member.removed";
  payload: Record<string, unknown>;
  description: string;
}

/** The event and audit entry of one change to who is in a teamspace. */
export function changeEvent(requestId: string, actor: ActorContext, orgId: Uuid, projectId: Uuid, { type, payload, description }: Change): AppendEventWithAuditInput {
  return {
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
      payload: { projectId: projectPublicId(projectId), ...payload },
    },
    audit: { id: crypto.randomUUID(), category: "teamspaces", description, projectId },
  };
}

/** Writes the change's audit entry in the batch that makes the change: neither lands alone. */
function recording(requestId: string, actor: ActorContext, orgId: Uuid, projectId: Uuid, change: (previousRole: TeamspaceRole | null) => Change): RecordChange {
  return (previousRole, only) => eventWithAuditStatements(changeEvent(requestId, actor, orgId, projectId, change(previousRole)), only(EVENT_PARAMS + 1));
}

/**
 * Someone left the workspace, and with it their teamspaces: an audit entry for
 * each. Removing a person is never held up by the teamspaces they own, so one
 * may be left with no owner. Those are returned and marked in the entry; the
 * workspace's owners and admins can give them one (teamspace.manage).
 */
export async function recordTeamspacesLeft(
  executor: SqlExecutor,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  subjectId: string,
  ended: readonly RoleAssignment[],
): Promise<string[]> {
  const highest = new Map<Uuid, TeamspaceRole>();
  for (const row of ended) {
    if (row.scopeKind !== "project" || row.subjectType !== "user" || !row.scopeRef || !isRole(row.role)) continue;
    const projectId = asUuid(row.scopeRef);
    const held = highest.get(projectId);
    if (!held || TEAMSPACE_ROLES.indexOf(row.role) < TEAMSPACE_ROLES.indexOf(held)) highest.set(projectId, row.role);
  }
  if (highest.size === 0) return [];
  const owned = [...highest].filter(([, role]) => role === "project_admin").map(([projectId]) => projectId);
  const orphans = await createProjectMembersRepository(executor).withoutOwner(orgId, owned);
  if (!orphans.ok) throw new Error("teamspace_owner_lookup_failed");
  const ownerless = new Set(orphans.value);
  const statements = [...highest].flatMap(([projectId, previousRole]) =>
    eventWithAuditStatements(
      changeEvent(requestId, actor, orgId, projectId, {
        type: "teamspace.member.removed",
        payload: { subjectId, previousRole, self: actor.subjectId === subjectId, reason: "left_workspace", ownerless: ownerless.has(projectId) },
        description: ownerless.has(projectId)
          ? "The only owner of a teamspace left the workspace; it has no owner"
          : "A person left a teamspace with the workspace",
      }),
    ),
  );
  for (let i = 0; i < statements.length; i += 50) await executeBatch(executor, statements.slice(i, i + 50));
  return [...ownerless].map(projectPublicId);
}

export async function handleListProjectMembers(env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string): Promise<Response> {
  const scope = await scopeOf(env, requestId, actor, orgParam, projectParam);
  if (scope instanceof Response) return scope;
  const [members, groups] = await Promise.all([
    createProjectMembersRepository(scope.executor).list(scope.orgId, scope.projectId),
    createGroupsRepository(scope.executor).groupsOfProject(scope.orgId, scope.projectId),
  ]);
  if (!members.ok || !groups.ok) return unavailable(requestId);
  // A person's own role is the line that can be changed here, with the group
  // that also lets them in; whoever is in the teamspace only through groups is
  // listed at the highest of those.
  const direct = new Set(members.value.map((m) => m.subjectId));
  const throughGroups = new Map<string, PublicTeamspaceMember>();
  for (const group of groups.value) {
    for (const subjectId of group.userIds) {
      const held = throughGroups.get(subjectId);
      if (held && higherRole(held.role, group.role) === held.role) continue;
      throughGroups.set(subjectId, { subjectType: "user", subjectId, role: group.role, via: group.groupId, joinedAt: group.addedAt.toISOString() });
    }
  }
  const body: ListTeamspaceMembersResponse = {
    members: [
      ...members.value.map((m) => {
        const also = throughGroups.get(m.subjectId);
        return {
          subjectType: "user" as const, subjectId: m.subjectId, role: m.role, via: "direct", joinedAt: m.since.toISOString(),
          ...(also ? { alsoVia: { groupId: also.via, role: also.role } } : {}),
        };
      }),
      ...[...throughGroups.values()].filter((m) => !direct.has(m.subjectId)),
    ],
    groups: groups.value.map((g) => ({ groupId: g.groupId, name: g.name, role: g.role, memberCount: g.userIds.length })),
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
  mode: SetProjectMemberMode = "set",
): Promise<Response> {
  const self = actor.subjectId === subjectId;
  const result = await createProjectMembersRepository(executor).set({
    id: crypto.randomUUID(), orgId, projectId, subjectId, role, at: new Date(), mode,
    record: recording(requestId, actor, orgId, projectId, (previousRole) => ({
      type: "teamspace.member.added",
      payload: { subjectId, role, previousRole, self },
      description: previousRole ? `Changed a teamspace role from ${previousRole} to ${role}` : self ? `Joined a teamspace as ${role}` : `Added a person to a teamspace as ${role}`,
    })),
  });
  if (!result.ok) return unavailable(requestId);
  switch (result.value.kind) {
    case "not_a_member":
      return validationError(requestId, { subjectId: ["Must be a member of the workspace"] });
    case "last_owner":
      return errorResponse("conflict", "A teamspace needs at least one owner", 409, requestId, { reason: "last_owner" });
    case "exists":
      return errorResponse("conflict", "The project is a teamspace already", 409, requestId, { reason: "exists" });
    case "set":
    case "unchanged":
      break;
  }
  const body: SetTeamspaceMemberResponse = { member: { subjectId, role: result.value.kind === "unchanged" ? result.value.role : role } };
  return successResponse(body, requestId);
}

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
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
  const response = await setRole(scope.executor, requestId, actor, scope.orgId, scope.projectId, subjectId, body.role);
  if (response.ok) await recheckTeamspaces(env, requestId, scope.orgId, [scope.projectId]);
  return response;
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
  const result = await createProjectMembersRepository(executor).remove({
    orgId, projectId, subjectId, at: new Date(),
    record: recording(requestId, actor, orgId, projectId, (previousRole) => ({
      type: "teamspace.member.removed",
      payload: { subjectId, previousRole, self },
      description: self ? "Left a teamspace" : "Removed a person from a teamspace",
    })),
  });
  if (!result.ok) return unavailable(requestId);
  if (result.value.kind === "last_owner") {
    return errorResponse("conflict", "A teamspace needs at least one owner", 409, requestId, { reason: "last_owner" });
  }
  if (result.value.kind === "not_found") {
    // KT-4: someone who is in only through a group leaves by leaving the group.
    const groups = await createGroupsRepository(executor).ofSubject(orgId, subjectId);
    if (!groups.ok) return unavailable(requestId);
    if (groups.value.projectRoles.some((r) => r.projectId === projectId)) {
      return errorResponse("conflict", self ? "You are in this teamspace through a group" : "They are in this teamspace through a group", 409, requestId, { reason: "through_group" });
    }
    return errorResponse("not_found", "Member not found", 404, requestId);
  }
  await recheckTeamspaces(env, requestId, orgId, [projectId]);
  const body: RemoveTeamspaceMemberResponse = { removed: true };
  return successResponse(body, requestId);
}

/**
 * PUT /v1/internal/membership/project-members — pages-worker, for a person who
 * created a teamspace or joined an open one. The caller has decided that the
 * person may; the person named must still be a member of the workspace, and it
 * is always the actor themselves: this route adds nobody else.
 *
 * `mode: "create"` makes them the owner of a project nobody has ever held a
 * role in (409 otherwise); `mode: "join"` gives a role below owner to someone
 * who has none, and leaves the role of anyone who has. The answer names the
 * role they hold.
 */
export async function handleInternalSetProjectMember(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!PROJECT_MEMBER_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const body = await readBody(request);
  const { orgId, projectId, subjectId, role, mode } = body ?? {};
  if (typeof orgId !== "string" || !isUuid(orgId) || typeof projectId !== "string" || !isUuid(projectId) || typeof subjectId !== "string" || !USER_ID_RE.test(subjectId) || !isRole(role)) {
    return validationError(requestId, { body: ["orgId, projectId, subjectId (usr_…) and role are required"] });
  }
  if (!(mode === "create" && role === "project_admin") && !(mode === "join" && role !== "project_admin")) {
    return validationError(requestId, { mode: ["create (as project_admin) or join (as any other role)"] });
  }
  return setRole(createSqlExecutor(env.PLATFORM_DB), requestId, { subjectId, subjectType: "user" }, asUuid(orgId), asUuid(projectId), subjectId, role, mode);
}
