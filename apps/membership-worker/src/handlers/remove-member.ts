import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { Leaving, MembershipRepository, RecordGroupChange } from "@saas/db/membership";
import type { SqlExecutor } from "@saas/db/d1";
import { uuidFromPublicId, type Uuid } from "@saas/db/ids";
import type { EventsRepository } from "@saas/db/events";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository, leaveOrganization } from "@saas/db/membership";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import { authorizeViaPolicy } from "../policy-client.js";
import { isOrganizationOwner } from "../organization-role.js";
import { successResponse, errorResponse } from "../http.js";
import { recheckTeamspaces } from "../teamspace-recheck.js";
import { recordGroupChange } from "./groups.js";
import { recordTeamspacesLeft } from "./project-members.js";
import { invitationPublicId, memberPublicId, orgPublicId, parseMemberPublicId, parseOrgPublicId, projectPublicId } from "../ids.js";

export interface RemoveMemberDeps {
  repo: Pick<MembershipRepository, "listRoleAssignments" | "getMemberById" | "removeMember" | "countActiveOwners" | "revokeAllRoleAssignments">;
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

export async function handleRemoveMember(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgIdParam: string,
  memberIdParam: string,
  deps?: RemoveMemberDeps,
): Promise<Response> {
  const orgUuid = parseOrgPublicId(orgIdParam);
  if (!orgUuid) {
    return errorResponse("not_found", "Organization not found", 404, requestId);
  }

  const memberUuid = parseMemberPublicId(memberIdParam);
  if (!memberUuid) {
    return errorResponse("not_found", "Member not found", 404, requestId);
  }

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  if (!env.POLICY_WORKER) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  const policyWorker = env.POLICY_WORKER;
  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);

    const rolesResult = await repo.listRoleAssignments(orgUuid, actor.subjectId);
    if (!rolesResult.ok) {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    const authResult = await authorizeViaPolicy(policyWorker, {
      actor,
      action: "organization.member.remove",
      resource: { kind: "member", id: memberUuid, orgId: orgUuid },
      orgId: orgUuid,
      roleAssignments: rolesResult.value,
      requestId,
    });

    if (!authResult.allow) {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    const byOwner = isOrganizationOwner(rolesResult.value);
    const ownersOnly = () => errorResponse("forbidden", "Only an owner can remove an owner", 403, requestId);

    const now = deps?.now ? deps.now() : new Date();
    const genId = deps?.generateId ?? (() => randomHex(16));

    if (executor) {
      const member = await repo.getMemberById(orgUuid, memberUuid);
      if (!member.ok) return errorResponse("not_found", "Member not found", 404, requestId);
      if (!byOwner) {
        const theirs = await repo.listRoleAssignments(orgUuid, member.value.subjectId);
        if (!theirs.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
        if (isOrganizationOwner(theirs.value)) return ownersOnly();
      }
      const result = await removeFromOrganization(env, executor, requestId, actor, orgUuid, member.value.subjectId, now, {
        description: `Member ${memberPublicId(memberUuid)} removed from organization`,
        // KR-16: asked again in the batch that removes them.
        keepOwner: !byOwner,
        genId,
      });
      if ("error" in result) {
        if (result.error === "removed") {
          return errorResponse("not_found", "Member not found", 404, requestId);
        }
        if (result.error === "last_owner") {
          if (!byOwner) return ownersOnly();
          return errorResponse("precondition_failed", "Cannot remove the last active owner", 422, requestId);
        }
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }

      const publicMember = {
        id: memberPublicId(member.value.id),
        subjectType: member.value.subjectType,
        subjectId: member.value.subjectId,
        status: "removed",
        joinedAt: member.value.createdAt.toISOString(),
        roles: [],
      };
      return successResponse({ member: publicMember, teamspacesWithoutOwner: result.teamspacesWithoutOwner }, requestId, 200);
    }

    // Unit tests with injected deps
    const memberResult = await repo.getMemberById(orgUuid, memberUuid);
    if (!memberResult.ok) {
      return errorResponse("not_found", "Member not found", 404, requestId);
    }

    const member = memberResult.value;
    const targetRoles = await repo.listRoleAssignments(orgUuid, member.subjectId);
    if (!targetRoles.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    const isOwner = targetRoles.value.some((r) => r.scopeKind === "organization" && r.role === "owner");
    if (isOwner && !byOwner) return ownersOnly();
    if (isOwner) {
      const ownerCount = await repo.countActiveOwners(orgUuid);
      if (!ownerCount.ok) {
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
      if (ownerCount.value <= 1) {
        return errorResponse("precondition_failed", "Cannot remove the last active owner", 422, requestId);
      }
    }

    const removeResult = await repo.removeMember(orgUuid, memberUuid, now);
    if (!removeResult.ok) {
      return errorResponse("not_found", "Member not found", 404, requestId);
    }

    const revokedRoles = await repo.revokeAllRoleAssignments(orgUuid, member.subjectId, now);
    const revokedCount = revokedRoles.ok ? revokedRoles.value.length : 0;
    const previousRoles = targetRoles.value.filter((r) => r.scopeKind === "organization").map((r) => r.role);

    if (deps?.eventsRepo) {
      const eventResult = await deps.eventsRepo.appendEventWithAudit({
        event: {
          id: genId(),
          type: "membership.removed",
          version: 1,
          source: "membership-worker",
          occurredAt: now,
          actorType: actor.subjectType,
          actorId: actor.subjectId,
          orgId: orgUuid,
          subjectKind: "member",
          subjectId: memberUuid,
          requestId,
          payload: { memberId: memberPublicId(memberUuid), previousRoles, revokedRoleCount: revokedCount },
        },
        audit: {
          id: genId(),
          category: "membership",
          description: `Member ${memberPublicId(memberUuid)} removed from organization`,
        },
      });

      if (!eventResult.ok) {
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
    }

    const publicMember = {
      id: memberPublicId(member.id),
      subjectType: member.subjectType,
      subjectId: member.subjectId,
      status: "removed",
      joinedAt: member.createdAt.toISOString(),
      roles: [],
    };
    return successResponse({ member: publicMember }, requestId, 200);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}

type Removed =
  | { error: "internal" | "last_owner" }
  | { error: "removed"; since: string }
  | { was: Leaving; since: string; teamspacesWithoutOwner: string[] };

export interface RemovalOptions {
  description: string;
  /** KT-7: see `LeaveInput`. */
  keepOwner?: boolean;
  keepManagedGroups?: boolean;
  email?: string | null;
  done?: string | null;
  bar?: boolean;
  genId?: () => string;
}

/**
 * Takes a member out of the workspace, their groups and their teamspaces, and ends the API keys they made and the
 * shares of its pages with their email address (KR-25), with
 * the entries that say so, all in one batch. Whether `actor` may is the
 * caller's to check. Open pages are asked to check again afterwards.
 */
export async function removeFromOrganization(
  env: Env,
  executor: SqlExecutor,
  requestId: string,
  actor: ActorContext,
  orgUuid: Uuid,
  subjectId: string,
  now: Date,
  { description, keepOwner = false, keepManagedGroups = false, email = null, done = null, bar = false, genId = () => randomHex(16) }: RemovalOptions,
): Promise<Removed> {
  const entry = (
    type: string,
    subject: { kind: string; id: string; name?: string },
    payload: Record<string, unknown>,
    text: string,
    { category = "membership", projectId = null }: { category?: string; projectId?: string | null } = {},
  ): RecordGroupChange => {
    const input = {
      event: {
        id: genId(), type, version: 1, source: "membership-worker", occurredAt: now, actorType: actor.subjectType, actorId: actor.subjectId,
        orgId: orgUuid, projectId, subjectKind: subject.kind, subjectId: subject.id, ...(subject.name === undefined ? {} : { subjectName: subject.name }), requestId, payload,
      },
      audit: { id: genId(), category, description: text, projectId },
    };
    return (only) => eventWithAuditStatements(input, only(EVENT_PARAMS + 1));
  };
  const left = await leaveOrganization(executor, {
    orgId: orgUuid,
    subjectId,
    at: now,
    keepOwner,
    keepManagedGroups,
    email,
    done,
    ...(bar ? { barAs: crypto.randomUUID() } : {}),
    record: (was) => [
      entry(
        "membership.removed",
        { kind: "member", id: was.memberId },
        {
          memberId: memberPublicId(was.memberId), subjectId,
          previousRoles: was.roles.filter((r) => r.scopeKind === "organization").map((r) => r.role), revokedRoleCount: was.roles.length,
          emailSharesEnded: was.emailShares,
        },
        was.emailShares > 0 ? `${description}; ${was.emailShares} ${was.emailShares === 1 ? "page" : "pages"} shared with their email closed to them` : description,
      ),
      ...recordTeamspacesLeft(requestId, actor, orgUuid, subjectId, was),
      ...was.groups
        .filter((group) => !group.kept)
        .map((group) => recordGroupChange(requestId, actor, orgUuid, group, "group.member.removed", `A person left the group "${group.name}" with the workspace`, { subjectId, reason: "left_workspace" })),
    ],
    recordInvitation: ({ id, role }) =>
      entry("invite.revoked", { kind: "invitation", id }, { invitationId: invitationPublicId(id), role }, `Invitation ${invitationPublicId(id)} revoked`),
    // As identity-worker writes it when somebody revokes a key by hand.
    recordKey: ({ id, label, prefix, projectId }) =>
      entry(
        "api_key.revoked",
        { kind: "api_key", id, name: label },
        { apiKeyId: id, orgId: orgPublicId(orgUuid), label, prefix, reason: "maker_left", madeBy: subjectId },
        `Revoked API key "${label}": its maker left the workspace`,
        { category: "api_keys", projectId },
      ),
    by: actor.subjectType === "scim" ? null : uuidFromPublicId(actor.subjectId),
  });
  if (!left.ok) return { error: "internal" };
  if (left.value.kind === "last_owner") return { error: "last_owner" };
  if (left.value.kind === "not_a_member") return { error: "removed", since: left.value.since };
  const { was, since, closedPages } = left.value;
  const projects = [...was.roles.flatMap((r) => (r.scopeKind === "project" && r.scopeRef ? [r.scopeRef] : [])), ...was.projectRoles.map((r) => r.projectId)];
  await recheckTeamspaces(env, requestId, orgUuid, [...new Set(projects)], was.groups.map((g) => g.id), subjectId.startsWith("usr_") ? subjectId : undefined, closedPages);
  return { was, since, teamspacesWithoutOwner: was.ownerless.map(projectPublicId) };
}
