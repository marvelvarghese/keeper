// keeper-teams KT-4 (design §2): workspace groups.
//
//   GET/POST          /v1/organizations/{org}/groups                    read: every member; write: owners and admins
//   GET/PATCH/DELETE  /v1/organizations/{org}/groups/{grp}
//   PUT/DELETE        /v1/organizations/{org}/groups/{grp}/members/{usr}
//   PUT/DELETE        /v1/organizations/{org}/projects/{prj}/groups/{grp}   teamspace.manage
//   POST              /v1/internal/membership/groups/lookup             pages-worker only
//
// A group gives its people what it was given (pages shared with it, a role in
// a teamspace), so changing who is in one changes what people can open. That
// is a person's act: an API key never does it, as with teamspaces. A group
// SCIM manages keeps its name and people from the identity provider (409).
//
// The answer never names the teamspaces or pages a group was given: their
// names are not every member's to read.

import type {
  DeleteGroupResponse, GetGroupResponse, GroupMemberResponse, GroupResponse, ListGroupsResponse, LookupGroupsResponse, PublicGroup, SetTeamspaceGroupResponse, TeamspaceRole,
} from "@saas/contracts/membership";
import { GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, TEAMSPACE_ROLES } from "@saas/contracts/membership";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements, type AppendEventWithAuditInput } from "@saas/db/events";
import { asUuid, isUuid, type Uuid } from "@saas/db/ids";
import { createGroupsRepository, createMembershipRepository, type Group, type GroupChange, type GroupsRepository, type RecordGroupChange } from "@saas/db/membership";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { orgPublicId, parseOrgPublicId } from "../ids.js";
import { authorizeViaPolicy } from "../policy-client.js";
import type { ActorContext } from "../router.js";
import { recheckTeamspaces } from "../teamspace-recheck.js";
import { PROJECT_MEMBER_CALLERS, changeEvent, isRole, readBody, scopeOf, unavailable } from "./project-members.js";

const GROUP_ID_RE = /^grp_[0-9a-f]{32}$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const LOOKUP_MAX = 500;

const newGroupId = () => `grp_${crypto.randomUUID().replace(/-/g, "")}`;

function toPublic(group: Group): PublicGroup {
  return {
    id: group.id,
    name: group.name,
    description: group.description,
    memberCount: group.memberCount,
    managedBy: group.scimId === null ? "keeper" : "scim",
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  };
}

function notFound(requestId: string): Response {
  return errorResponse("not_found", "Group not found", 404, requestId);
}

interface Access {
  executor: SqlExecutor;
  repo: GroupsRepository;
  orgId: Uuid;
}

/** The workspace's groups for someone who may do `action`, or the response that refuses them. */
async function open(env: Env, requestId: string, actor: ActorContext, orgParam: string, action: "organization.group.read" | "organization.group.write"): Promise<Access | Response> {
  const orgId = parseOrgPublicId(orgParam);
  if (!orgId) return notFound(requestId);
  if (action === "organization.group.write" && actor.subjectType !== "user") return notFound(requestId);
  if (!env.PLATFORM_DB || !env.POLICY_WORKER) return unavailable(requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const roles = await createMembershipRepository(executor).listRoleAssignments(orgId, actor.subjectId);
  if (!roles.ok) return unavailable(requestId);
  const { allow } = await authorizeViaPolicy(env.POLICY_WORKER, {
    actor, action, resource: { kind: "group", orgId }, orgId, roleAssignments: roles.value, requestId,
  });
  if (!allow) return notFound(requestId);
  return { executor, repo: createGroupsRepository(executor), orgId };
}

/** The audit entry of a change to a group, written in the batch that makes the change. */
export function recordGroupChange(requestId: string, actor: ActorContext, orgId: Uuid, group: { id: string; name: string }, type: string, description: string, payload: Record<string, unknown> = {}): RecordGroupChange {
  const input: AppendEventWithAuditInput = {
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "membership-worker",
      occurredAt: new Date(),
      actorType: actor.subjectType,
      actorId: actor.subjectId,
      orgId,
      subjectKind: "group",
      subjectId: group.id,
      subjectName: group.name,
      requestId,
      payload: { groupId: group.id, orgId: orgPublicId(orgId), ...payload },
    },
    audit: { id: crypto.randomUUID(), category: "groups", description },
  };
  return (only) => eventWithAuditStatements(input, only(EVENT_PARAMS + 1));
}

/** How often a change is tried again when what it was decided on has moved. */
const TRIES = 4;

/** The response of a change that was not made; null when it was. */
function refused(requestId: string, change: GroupChange): Response | null {
  switch (change.kind) {
    case "done":
    case "unchanged":
      return null;
    case "not_found":
      return notFound(requestId);
    case "managed":
      return errorResponse("conflict", "Your identity provider manages this group", 409, requestId, { reason: "managed_by_scim" });
    case "name_taken":
      return errorResponse("conflict", "A group with this name exists", 409, requestId, { reason: "name_taken" });
    case "not_a_member":
      return validationError(requestId, { userId: ["Must be a member of the workspace"] });
    case "stale":
      return errorResponse("conflict", "Someone else is changing this; try again", 409, requestId, { reason: "changed" });
    case "limit":
      return errorResponse("conflict", "The workspace or the group is full", 409, requestId, { reason: "limit" });
  }
}

type Fields = Record<string, string[]>;

function readName(value: unknown, fields: Fields): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > GROUP_NAME_MAX) fields.name = [`Must be 1 to ${GROUP_NAME_MAX} characters`];
  return name;
}

function readDescription(value: unknown, fields: Fields): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.trim().length > GROUP_DESCRIPTION_MAX) {
    fields.description = [`Must be at most ${GROUP_DESCRIPTION_MAX} characters`];
    return null;
  }
  return value.trim() || null;
}

async function answer(repo: GroupsRepository, requestId: string, orgId: Uuid, groupId: string, status = 200): Promise<Response> {
  const group = await repo.get(orgId, groupId);
  if (!group.ok) return unavailable(requestId);
  if (!group.value) return notFound(requestId);
  return successResponse({ group: toPublic(group.value) } satisfies GroupResponse, requestId, status);
}

export async function handleListGroups(env: Env, requestId: string, actor: ActorContext, orgParam: string): Promise<Response> {
  const at = await open(env, requestId, actor, orgParam, "organization.group.read");
  if (at instanceof Response) return at;
  const groups = await at.repo.list(at.orgId);
  if (!groups.ok) return unavailable(requestId);
  return successResponse({ groups: groups.value.map(toPublic) } satisfies ListGroupsResponse, requestId);
}

export async function handleCreateGroup(request: Request, env: Env, requestId: string, actor: ActorContext, orgParam: string): Promise<Response> {
  const at = await open(env, requestId, actor, orgParam, "organization.group.write");
  if (at instanceof Response) return at;
  const body = await readBody(request);
  const fields: Fields = {};
  const name = readName(body?.name, fields);
  const description = readDescription(body?.description, fields);
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const id = newGroupId();
  const made = await at.repo.create({
    id, orgId: at.orgId, name, description, actor: actor.subjectId, at: new Date(),
    record: recordGroupChange(requestId, actor, at.orgId, { id, name }, "group.created", `Created the group "${name}"`),
  });
  if (!made.ok) return unavailable(requestId);
  return refused(requestId, made.value) ?? answer(at.repo, requestId, at.orgId, id, 201);
}

/** The group a request names, for `action`, or the response that refuses. */
async function named(env: Env, requestId: string, actor: ActorContext, orgParam: string, groupId: string, action: "organization.group.read" | "organization.group.write"): Promise<(Access & { group: Group }) | Response> {
  const at = await open(env, requestId, actor, orgParam, action);
  if (at instanceof Response) return at;
  if (!GROUP_ID_RE.test(groupId)) return notFound(requestId);
  const group = await at.repo.get(at.orgId, groupId);
  if (!group.ok) return unavailable(requestId);
  if (!group.value) return notFound(requestId);
  return { ...at, group: group.value };
}

export async function handleGetGroup(env: Env, requestId: string, actor: ActorContext, orgParam: string, groupId: string): Promise<Response> {
  const at = await named(env, requestId, actor, orgParam, groupId, "organization.group.read");
  if (at instanceof Response) return at;
  const members = await at.repo.members(at.orgId, groupId);
  if (!members.ok) return unavailable(requestId);
  const body: GetGroupResponse = { group: toPublic(at.group), members: members.value.map((m) => ({ userId: m.userId, addedAt: m.addedAt.toISOString() })) };
  return successResponse(body, requestId);
}

export async function handleUpdateGroup(request: Request, env: Env, requestId: string, actor: ActorContext, orgParam: string, groupId: string): Promise<Response> {
  const at = await named(env, requestId, actor, orgParam, groupId, "organization.group.write");
  if (at instanceof Response) return at;
  const body = await readBody(request);
  if (!body) return validationError(requestId, { body: ["Must be a JSON object"] });
  return changeGroup(at, requestId, actor, groupId, body, 1);
}

/** Only the fields sent change: someone else's change to the other is kept. */
async function changeGroup(at: Access & { group: Group }, requestId: string, actor: ActorContext, groupId: string, body: Record<string, unknown>, attempt: number): Promise<Response> {
  const { group } = at;
  const fields: Fields = {};
  const name = "name" in body ? readName(body.name, fields) : group.name;
  const description = "description" in body ? readDescription(body.description, fields) : group.description;
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  if (group.scimId === null && name === group.name && description === group.description) return answer(at.repo, requestId, at.orgId, groupId);
  const changed = await at.repo.update({
    id: groupId, orgId: at.orgId, was: { name: group.name, description: group.description }, name, description, at: new Date(),
    record: recordGroupChange(requestId, actor, at.orgId, { id: groupId, name }, "group.updated", name === group.name ? `Changed the description of the group "${name}"` : `Renamed the group "${group.name}" to "${name}"`, {
      before: { name: group.name, description: group.description }, after: { name, description },
    }),
  });
  if (!changed.ok) return unavailable(requestId);
  if (changed.value.kind === "stale" && attempt < TRIES) {
    const now = await at.repo.get(at.orgId, groupId);
    if (!now.ok) return unavailable(requestId);
    return now.value ? changeGroup({ ...at, group: now.value }, requestId, actor, groupId, body, attempt + 1) : notFound(requestId);
  }
  return refused(requestId, changed.value) ?? answer(at.repo, requestId, at.orgId, groupId);
}

export async function handleDeleteGroup(env: Env, requestId: string, actor: ActorContext, orgParam: string, groupId: string): Promise<Response> {
  const at = await named(env, requestId, actor, orgParam, groupId, "organization.group.write");
  if (at instanceof Response) return at;
  const projects = await at.repo.projectsOf(at.orgId, groupId);
  if (!projects.ok) return unavailable(requestId);
  const removed = await at.repo.remove({
    id: groupId, orgId: at.orgId, at: new Date(), projects: projects.value,
    // Each teamspace's history says the group left it. The group's own entry
    // does not name them.
    recordProject: (projectId) => {
      const event = changeEvent(requestId, actor, at.orgId, asUuid(projectId), {
        type: "teamspace.member.removed",
        payload: { groupId, reason: "group_deleted" },
        description: `The group "${at.group.name}" was deleted, and left the teamspace with it`,
      });
      return (only) => eventWithAuditStatements(event, only(EVENT_PARAMS + 1));
    },
    record: recordGroupChange(requestId, actor, at.orgId, at.group, "group.deleted", `Deleted the group "${at.group.name}"`, { memberCount: at.group.memberCount }),
  });
  if (!removed.ok) return unavailable(requestId);
  const no = refused(requestId, removed.value);
  if (no) return no;
  await recheckTeamspaces(env, requestId, at.orgId, projects.value, [groupId]);
  return successResponse({ deleted: true } satisfies DeleteGroupResponse, requestId);
}

function changeMember(member: boolean) {
  return async (env: Env, requestId: string, actor: ActorContext, orgParam: string, groupId: string, userId: string): Promise<Response> => {
    const at = await named(env, requestId, actor, orgParam, groupId, "organization.group.write");
    if (at instanceof Response) return at;
    if (!USER_ID_RE.test(userId)) return errorResponse("not_found", "Member not found", 404, requestId);
    const { repo, orgId, group } = at;
    const record = recordGroupChange(
      requestId, actor, orgId, group, member ? "group.member.added" : "group.member.removed",
      member ? `Added a person to the group "${group.name}"` : `Removed a person from the group "${group.name}"`, { subjectId: userId },
    );
    const changed = member
      ? await repo.addMember({ groupId, orgId, userId, actor: actor.subjectId, at: new Date(), record })
      : await repo.removeMember({ groupId, orgId, userId, record });
    if (!changed.ok) return unavailable(requestId);
    if (!member && changed.value.kind === "not_found") return errorResponse("not_found", "Member not found", 404, requestId);
    const no = refused(requestId, changed.value);
    if (no) return no;
    if (changed.value.kind === "done") {
      const projects = await repo.projectsOf(orgId, groupId);
      await recheckTeamspaces(env, requestId, orgId, projects.ok ? projects.value : [], [groupId]);
    }
    return successResponse({ groupId, userId, member } satisfies GroupMemberResponse, requestId);
  };
}
export const handleSetGroupMember = changeMember(true);
export const handleRemoveGroupMember = changeMember(false);

// ── A group in a teamspace ───────────────────────────────────

/** The teamspace and the group for someone who manages the teamspace. */
async function teamspaceGroup(env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string, groupId: string) {
  const teamspaceNotFound = () => errorResponse("not_found", "Teamspace not found", 404, requestId);
  if (actor.subjectType !== "user") return teamspaceNotFound();
  const scope = await scopeOf(env, requestId, actor, orgParam, projectParam);
  if (scope instanceof Response) return scope;
  if (!scope.manages) return teamspaceNotFound();
  const repo = createGroupsRepository(scope.executor);
  const group = GROUP_ID_RE.test(groupId) ? await repo.get(scope.orgId, groupId) : { ok: true as const, value: null };
  if (!group.ok) return unavailable(requestId);
  if (!group.value) return notFound(requestId);
  const previousRole = await repo.projectRole(scope.orgId, scope.projectId, groupId);
  if (!previousRole.ok) return unavailable(requestId);
  return { ...scope, repo, group: group.value, previousRole: previousRole.value };
}

/** Make a change to the group's role over the role it has now, so the entry names the one it replaced. */
async function onRole(
  at: { repo: GroupsRepository; orgId: Uuid; projectId: Uuid; previousRole: TeamspaceRole | null },
  groupId: string,
  change: (was: TeamspaceRole | null) => ReturnType<GroupsRepository["setProjectRole"]>,
): ReturnType<GroupsRepository["setProjectRole"]> {
  let changed = await change(at.previousRole);
  for (let attempt = 1; attempt < TRIES && changed.ok && changed.value.kind === "stale"; attempt++) {
    const now = await at.repo.projectRole(at.orgId, at.projectId, groupId);
    if (!now.ok) return now;
    changed = await change(now.value);
  }
  return changed;
}

/**
 * PUT …/projects/{prj}/groups/{grp} `{ role }`. A group that owns a teamspace
 * does not stand in for its last owner (KT-1): anyone could empty the group.
 */
export async function handleSetTeamspaceGroup(request: Request, env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string, groupId: string): Promise<Response> {
  const at = await teamspaceGroup(env, requestId, actor, orgParam, projectParam, groupId);
  if (at instanceof Response) return at;
  const role = (await readBody(request))?.role;
  if (!isRole(role)) return validationError(requestId, { role: [`Must be one of: ${TEAMSPACE_ROLES.join(", ")}`] });
  const changed = await onRole(at, groupId, (was) => {
    const event = changeEvent(requestId, actor, at.orgId, at.projectId, {
      type: "teamspace.member.added",
      payload: { groupId, role, previousRole: was },
      description: was ? `Changed the role of the group "${at.group.name}" in a teamspace from ${was} to ${role}` : `Added the group "${at.group.name}" to a teamspace as ${role}`,
    });
    return at.repo.setProjectRole({
      groupId, orgId: at.orgId, projectId: at.projectId, was, role, actor: actor.subjectId, at: new Date(),
      record: (only) => eventWithAuditStatements(event, only(EVENT_PARAMS + 1)),
    });
  });
  if (!changed.ok) return unavailable(requestId);
  const no = refused(requestId, changed.value);
  if (no) return no;
  if (changed.value.kind === "done") await recheckTeamspaces(env, requestId, at.orgId, [at.projectId]);
  return successResponse({ group: { groupId, role } } satisfies SetTeamspaceGroupResponse, requestId);
}

export async function handleRemoveTeamspaceGroup(env: Env, requestId: string, actor: ActorContext, orgParam: string, projectParam: string, groupId: string): Promise<Response> {
  const at = await teamspaceGroup(env, requestId, actor, orgParam, projectParam, groupId);
  if (at instanceof Response) return at;
  const changed = await onRole(at, groupId, (was) => {
    const event = changeEvent(requestId, actor, at.orgId, at.projectId, {
      type: "teamspace.member.removed",
      payload: { groupId, previousRole: was },
      description: `Removed the group "${at.group.name}" from a teamspace`,
    });
    return at.repo.removeProjectRole({
      groupId, orgId: at.orgId, projectId: at.projectId, was,
      record: (only) => eventWithAuditStatements(event, only(EVENT_PARAMS + 1)),
    });
  });
  if (!changed.ok) return unavailable(requestId);
  const no = refused(requestId, changed.value);
  if (no) return no;
  await recheckTeamspaces(env, requestId, at.orgId, [at.projectId]);
  return successResponse({ removed: true }, requestId);
}

// ── POST /v1/internal/membership/groups/lookup ───────────────

/** The live ones of `groupIds`, for pages-worker: a page is shared with a group that exists. */
export async function handleLookupGroups(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!PROJECT_MEMBER_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const { orgId, groupIds } = (await readBody(request)) ?? {};
  if (typeof orgId !== "string" || !isUuid(orgId) || !Array.isArray(groupIds) || groupIds.length > LOOKUP_MAX || !groupIds.every((id) => typeof id === "string")) {
    return validationError(requestId, { body: [`orgId and at most ${LOOKUP_MAX} groupIds are required`] });
  }
  const groups = await createGroupsRepository(createSqlExecutor(env.PLATFORM_DB)).existing(asUuid(orgId), groupIds as string[]);
  if (!groups.ok) return unavailable(requestId);
  const body: LookupGroupsResponse = { groups: groups.value.map((g) => ({ id: g.id, name: g.name, memberCount: g.memberCount })) };
  return successResponse(body, requestId);
}
