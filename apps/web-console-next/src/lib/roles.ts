/**
 * Workspace roles as Keeper shows them, and who may do what to whom.
 *
 * The values on the wire are the baseline's organization roles, unchanged
 * (`packages/contracts/src/membership.ts`); only the labels are Keeper's. The
 * permission rules mirror `packages/policy-engine`: every member may see the
 * members; inviting, changing a role, removing a member, renaming the
 * workspace and managing meeting templates are granted to `owner` and `admin`
 * only. The API is what enforces
 * them; this file is why the app does not show a control that would be
 * refused.
 *
 * The signed-in person's role is a fact the API states: every workspace it
 * returns carries `role`. Nothing here is worked out from which requests fail.
 *
 * Dependency-free.
 */

/** The roles a person can be given in Keeper, highest first. */
export const ASSIGNABLE_ROLES = ["owner", "admin", "builder", "viewer"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

const LABELS: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  builder: "Member",
  viewer: "Viewer",
  // Not offered in Keeper, but a baseline account may still hold it.
  billing_admin: "Billing admin",
};

/** The label for a wire role; an unknown role is shown as it came. */
export function roleLabel(role: string): string {
  return LABELS[role] ?? role;
}

const RANK: readonly string[] = ["owner", "admin", "builder", "viewer", "billing_admin"];

export interface RoleAssignmentLike {
  role: string;
  scopeKind: string;
}

/**
 * A member's workspace role: the highest of their organization-wide
 * assignments, or null when they hold none (a project-only member).
 */
export function workspaceRoleOf(roles: ReadonlyArray<RoleAssignmentLike>): string | null {
  const held = roles.filter((r) => r.scopeKind === "organization").map((r) => r.role);
  if (held.length === 0) return null;
  for (const role of RANK) if (held.includes(role)) return role;
  return held[0]!;
}

/** Owners and admins invite, change roles and remove members. */
export function canManageMembers(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Owners and admins delete a page for good (`page.purge`); everyone else only trashes. */
export function canPurgePages(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Owners and admins add, edit and delete the workspace's meeting templates (`meeting.template.manage`, KG-8). */
export function canManageMeetingTemplates(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Owners and admins rename the workspace. */
export function canRenameWorkspace(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/**
 * The roles an actor may give out. An owner may give any; an admin may not
 * make an owner. Nobody else may give a role at all.
 */
export function grantableRoles(actorRole: string | null | undefined): AssignableRole[] {
  if (actorRole === "owner") return [...ASSIGNABLE_ROLES];
  if (actorRole === "admin") return ASSIGNABLE_ROLES.filter((r) => r !== "owner");
  return [];
}

export interface MemberActionInput {
  /** The signed-in person's workspace role. */
  actorRole: string | null | undefined;
  /** The role of the member the action is about. */
  targetRole: string | null | undefined;
  /** Is that member the signed-in person? */
  isSelf: boolean;
  /** How many owners the workspace has. */
  ownerCount: number;
}

function mayActOn({ actorRole, targetRole, ownerCount }: MemberActionInput): boolean {
  if (!canManageMembers(actorRole)) return false;
  // An admin does not manage owners.
  if (targetRole === "owner" && actorRole !== "owner") return false;
  // A workspace keeps an owner: the API refuses to change or remove the last.
  if (targetRole === "owner" && ownerCount <= 1) return false;
  return true;
}

/** May the actor change this member's role? */
export function canChangeRole(input: MemberActionInput): boolean {
  return mayActOn(input);
}

/** May the actor remove this member? Nobody removes themselves here. */
export function canRemoveMember(input: MemberActionInput): boolean {
  return !input.isSelf && mayActOn(input);
}

/**
 * The options of one member's role menu: what the actor may grant, plus the
 * role the member holds now when it is not among them, so the menu can show it.
 */
export function roleOptionsFor(
  actorRole: string | null | undefined,
  currentRole: string | null | undefined,
): string[] {
  const options: string[] = grantableRoles(actorRole);
  if (currentRole && !options.includes(currentRole)) options.push(currentRole);
  return options;
}
