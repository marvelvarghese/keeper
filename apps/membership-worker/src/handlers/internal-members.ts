// keeper-teams KT-6 (design §5.2, §5.3): identity-worker adds a person to a
// workspace that has verified their email's domain, at the role the workspace
// chose. Internal only: answered over the service binding to a caller that
// names itself identity-worker, never routed by api-edge.
//
// Whether the person may join is identity-worker's to decide (the domain, the
// connection); that the workspace has room, and that nobody took them out of
// it before (which a directory may undo, KT-7), is checked here. Somebody the workspace invited joins as what they
// were invited to be, or joining first would take their invitation from them.

import type { Env } from "../env.js";
import type { InternalRemoveMemberResponse, MembersStandingResponse } from "@saas/contracts/scim";
import { SSO_ROLES, type InternalJoinResponse } from "@saas/contracts/sso";
import { createSqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import { asUuid, isUuid } from "@saas/db/ids";
import { activeMembers, createMembershipRepository, joinOrganization, memberStanding } from "@saas/db/membership";
import { checkBillingEntitlement, decideMembersLimit } from "../billing-client.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { removeFromOrganization } from "./remove-member.js";
import { invitationPublicId, memberPublicId, orgPublicId } from "../ids.js";

export const MEMBER_JOIN_CALLERS: ReadonlySet<string> = new Set(["identity-worker"]);
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const isScimToken = (id: unknown): id is string => typeof id === "string" && /^scim_[0-9a-f]{32}$/.test(id);
const STANDING_MAX = 200;
const JOINED = {
  domain: "Joined with an email at a verified domain",
  sso: "Joined by signing in through the identity provider",
  scim: "Added a person to the workspace",
};

export async function handleInternalJoin(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!MEMBER_JOIN_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) return errorResponse("not_found", "Not found", 404, requestId);
  const unavailable = () => errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!env.PLATFORM_DB) return unavailable();
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { orgId: org, subjectId, email, via, by, check, leaveInvitation } = body ?? {};
  const role = SSO_ROLES.find((r) => r === body?.role);
  if (typeof org !== "string" || !isUuid(org) || typeof subjectId !== "string" || !USER_ID_RE.test(subjectId) || !role || (via !== "domain" && via !== "sso" && via !== "scim"))
    return validationError(requestId, { body: ["orgId, subjectId (usr_…), role and via are required"] });
  if (via === "scim" && !isScimToken(by)) return validationError(requestId, { by: ["The SCIM token's id is required"] });

  const orgId = asUuid(org);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const repo = createMembershipRepository(executor);
  const now = new Date();
  const [organization, found] = await Promise.all([repo.getOrganizationById(orgId), memberStanding(executor, orgId, subjectId, typeof email === "string" ? email : null, now)]);
  if (!organization.ok) return organization.error.kind === "not_found" ? errorResponse("not_found", "Organization not found", 404, requestId) : unavailable();
  if (!found.ok) return unavailable();
  const { standing, invitation } = found.value;
  const { name, slug } = organization.value;
  const answer = (outcome: InternalJoinResponse["outcome"]) =>
    successResponse({ outcome, organization: { id: orgPublicId(orgId), name, slug } } satisfies InternalJoinResponse, requestId);
  if (standing === "active") return answer("member");
  if (invitation && leaveInvitation === true) return answer("invited");
  if (standing === "removed" && !invitation && via !== "scim") return answer("removed");
  if (check === true) return answer("can_join");

  // The limit an invitation meets, so this is no way around it. One already
  // sent has its place counted.
  if (!invitation) {
    if (!env.BILLING_WORKER) return unavailable();
    const entitlement = await checkBillingEntitlement(env.BILLING_WORKER, orgPublicId(orgId), "limit.members", requestId);
    const count = await repo.countBillableMembers(orgId, now);
    if (entitlement.kind === "service_error" || !count.ok) return unavailable();
    const gate = decideMembersLimit(entitlement.decision, count.value);
    if (gate.kind === "service_error") return unavailable();
    if (gate.kind === "deny") return answer("full");
  }

  const memberId = found.value.memberId ?? crypto.randomUUID();
  const given = invitation?.role ?? role;
  const event = {
    id: crypto.randomUUID(),
    type: "membership.joined",
    version: 1,
    source: "membership-worker",
    occurredAt: now,
    ...(via === "scim" ? { actorType: "scim", actorId: String(by) } : { actorType: "user", actorId: subjectId }),
    orgId,
    subjectKind: "member",
    subjectId: memberId,
    requestId,
    payload: { memberId: memberPublicId(memberId), role: given, via, ...(via === "scim" ? { subjectId } : {}), ...(invitation ? { invitationId: invitationPublicId(invitation.id) } : {}) },
  };
  const audit = {
    id: crypto.randomUUID(),
    category: "membership",
    description: JOINED[via],
  };
  const joined = await joinOrganization(executor, {
    orgId,
    subjectId,
    was: found.value,
    memberId,
    roleAssignmentId: crypto.randomUUID(),
    role: given,
    restore: via === "scim",
    at: now,
    record: (only) => eventWithAuditStatements({ event, audit }, only(EVENT_PARAMS + 1)),
  });
  if (!joined.ok) return unavailable();
  return answer(joined.value ? "joined" : "member");
}

/** KT-7. POST /v1/internal/membership/members/standing `{ orgId, subjectIds }`: which of them are members now. */
export async function handleMembersStanding(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!MEMBER_JOIN_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) return errorResponse("not_found", "Not found", 404, requestId);
  const unavailable = () => errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!env.PLATFORM_DB) return unavailable();
  const { orgId, subjectIds } = ((await request.json().catch(() => null)) as Record<string, unknown> | null) ?? {};
  if (typeof orgId !== "string" || !isUuid(orgId) || !Array.isArray(subjectIds) || subjectIds.length > STANDING_MAX || !subjectIds.every((id) => typeof id === "string"))
    return validationError(requestId, { body: [`orgId and at most ${STANDING_MAX} subjectIds are required`] });
  const active = await activeMembers(createSqlExecutor(env.PLATFORM_DB), asUuid(orgId), subjectIds as string[]);
  return active.ok ? successResponse({ active: active.value } satisfies MembersStandingResponse, requestId) : unavailable();
}

/**
 * KT-7. POST /v1/internal/membership/members/remove `InternalRemoveMemberRequest`:
 * the directory took a person out. The same as an admin removing them, but
 * they keep their place in its groups unless it lets go of them, and no owner
 * goes: admins make the tokens, and only an owner removes an owner. That the
 * token may is identity-worker's to know. Somebody who is out already is
 * kept out, and what an earlier removal left behind is cleared.
 */
export async function handleInternalRemove(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!MEMBER_JOIN_CALLERS.has(request.headers.get("x-internal-caller") ?? "")) return errorResponse("not_found", "Not found", 404, requestId);
  const unavailable = () => errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!env.PLATFORM_DB) return unavailable();
  const { orgId: org, subjectId, by, email, done, forget } = ((await request.json().catch(() => null)) as Record<string, unknown> | null) ?? {};
  if (typeof org !== "string" || !isUuid(org) || typeof subjectId !== "string" || !USER_ID_RE.test(subjectId) || !isScimToken(by))
    return validationError(requestId, { body: ["orgId, subjectId (usr_…) and by (scim_…) are required"] });
  const orgId = asUuid(org);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const answer = (removal: InternalRemoveMemberResponse) => successResponse(removal, requestId);
  const removed = await removeFromOrganization(env, executor, requestId, { subjectId: by, subjectType: "scim" }, orgId, subjectId, new Date(), {
    description: "Removed a person from the workspace", keepOwner: true, keepManagedGroups: forget !== true, email: typeof email === "string" ? email : null, done: typeof done === "string" ? done : null, bar: true,
  });
  if (!("error" in removed)) return answer({ outcome: "removed", since: removed.since });
  if (removed.error === "internal") return unavailable();
  return answer(removed.error === "removed" ? { outcome: "not_a_member", since: removed.since } : { outcome: "last_owner" });
}
