import type { GetOrganizationResponse } from "@saas/contracts/membership";
import type { MembershipRepository, RoleAssignment } from "@saas/db/membership";
import type { Uuid } from "@saas/db/ids";
import { orgPublicId } from "../ids.js";
import { organizationRoleOf } from "../organization-role.js";

export type PolicyAuthorizer = (
  actor: ActorContext,
  action: string,
  orgId: string,
  roleAssignments: RoleAssignment[],
) => Promise<{ allow: boolean }>;

export interface ActorContext {
  subjectId: string;
  subjectType: string;
}

export interface OrganizationServiceDeps {
  repo: Pick<MembershipRepository, "listRoleAssignments" | "getOrganizationById" | "getActiveMemberBySubject">;
  now: () => Date;
}

export type GetOrgResult =
  | { ok: true; value: GetOrganizationResponse }
  | { ok: false; code: string; message: string; status: number };

export function createOrganizationService(deps: OrganizationServiceDeps) {
  const { repo } = deps;

  return {
    async getOrganization(actor: ActorContext, orgUuid: Uuid, authorize?: PolicyAuthorizer): Promise<GetOrgResult> {
      const rolesResult = await repo.listRoleAssignments(orgUuid, actor.subjectId);
      if (!rolesResult.ok) {
        return { ok: false, code: "not_found", message: "Organization not found", status: 404 };
      }

      const roleAssignments = rolesResult.value;

      if (authorize) {
        const authResult = await authorize(actor, "organization.read", orgUuid, roleAssignments);
        if (!authResult.allow) {
          return { ok: false, code: "not_found", message: "Organization not found", status: 404 };
        }
      } else {
        // Fallback: fail closed when no authorizer is available
        return { ok: false, code: "not_found", message: "Organization not found", status: 404 };
      }

      const orgResult = await repo.getOrganizationById(orgUuid);
      if (!orgResult.ok) {
        return { ok: false, code: "not_found", message: "Organization not found", status: 404 };
      }

      // The caller's own role and membership (KP-6), so a client is told what
      // it may do instead of working it out from which requests are refused.
      // The member row is only the source of `joinedAt`: a caller authorized
      // without one (or a read that fails) gets `membership: null`, never an
      // error on an organization they may read.
      const role = organizationRoleOf(roleAssignments);
      const memberResult = role ? await repo.getActiveMemberBySubject(orgUuid, actor.subjectId) : null;

      const org = orgResult.value;
      return {
        ok: true,
        value: {
          organization: {
            id: orgPublicId(org.id),
            name: org.name,
            slug: org.slug,
            createdAt: org.createdAt.toISOString(),
            role,
          },
          membership:
            role && memberResult?.ok
              ? { role, joinedAt: memberResult.value.createdAt.toISOString() }
              : null,
        },
      };
    },
  };
}
