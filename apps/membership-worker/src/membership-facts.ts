import type { MembershipFact, TenancyRole, RoleScopeKind } from "@saas/contracts/policy";
import type { RoleAssignment, SubjectGroups } from "@saas/db/membership";

export function mapRoleAssignmentsToFacts(orgId: string, assignments: RoleAssignment[]): MembershipFact[] {
  return assignments.map((ra) => {
    const scope: MembershipFact["scope"] =
      ra.scopeKind === "project"
        ? { kind: "project" as RoleScopeKind, orgId, ...(ra.scopeRef ? { projectId: ra.scopeRef } : {}) }
        : { kind: "organization" as RoleScopeKind, orgId };
    return { kind: "role_assignment" as const, role: ra.role as TenancyRole, scope };
  });
}

/** KT-4: the teamspace roles a person's groups give them, as if they had them directly. */
export function groupRolesToFacts(orgId: string, groups: SubjectGroups): MembershipFact[] {
  return groups.projectRoles.map(({ projectId, role }) => ({
    kind: "role_assignment" as const,
    role: role as TenancyRole,
    scope: { kind: "project" as RoleScopeKind, orgId, projectId },
  }));
}
