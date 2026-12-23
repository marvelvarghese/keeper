import type { RoleAssignment } from "@saas/db/membership";

// The caller's organization-wide role (KP-6).
//
// A subject may hold more than one active organization-scoped assignment; the
// API reports one role, the highest. The order is the baseline's organization
// roles from most to least able (packages/policy-engine); `billing_admin` is a
// narrow role, so it only wins when it is the only one held.

const RANK: readonly string[] = ["owner", "admin", "builder", "viewer", "billing_admin"];

/**
 * The highest active organization-scoped role among `assignments`, or null
 * when there is none (a project-only member, or no membership at all).
 */
export function organizationRoleOf(
  assignments: ReadonlyArray<Pick<RoleAssignment, "role" | "scopeKind" | "revokedAt">>,
): string | null {
  const held = assignments
    .filter((a) => a.scopeKind === "organization" && a.revokedAt === null)
    .map((a) => a.role);
  if (held.length === 0) return null;
  for (const role of RANK) if (held.includes(role)) return role;
  return held[0]!;
}

/**
 * Whether the caller is an owner of the workspace. The policy lets an admin
 * change roles, invite and remove; giving the owner role, changing an owner's
 * and removing an owner are an owner's alone, so those handlers ask this too.
 */
export function isOrganizationOwner(assignments: Parameters<typeof organizationRoleOf>[0]): boolean {
  return organizationRoleOf(assignments) === "owner";
}
