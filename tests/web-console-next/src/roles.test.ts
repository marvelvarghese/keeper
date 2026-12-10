import {
  ASSIGNABLE_ROLES,
  canChangeRole,
  canManageMembers,
  canPurgePages,
  canRemoveMember,
  grantableRoles,
  roleLabel,
  roleOptionsFor,
  workspaceRoleOf,
} from "@web-console-next/lib/roles";
import { ORGANIZATION_ROLES } from "@saas/contracts/membership";

describe("roleLabel", () => {
  it("names the baseline's roles Keeper's way", () => {
    expect(roleLabel("owner")).toBe("Owner");
    expect(roleLabel("admin")).toBe("Admin");
    expect(roleLabel("builder")).toBe("Member");
    expect(roleLabel("viewer")).toBe("Viewer");
    expect(roleLabel("billing_admin")).toBe("Billing admin");
  });
  it("shows a role it does not know as it came", () => {
    expect(roleLabel("project_admin")).toBe("project_admin");
  });
});

describe("the roles Keeper gives out", () => {
  it("are baseline role values, unchanged on the wire", () => {
    for (const role of ASSIGNABLE_ROLES) expect(ORGANIZATION_ROLES).toContain(role);
  });
  it("leave out billing_admin, which has no meaning in Keeper", () => {
    expect(ASSIGNABLE_ROLES).toEqual(["owner", "admin", "builder", "viewer"]);
  });
});

describe("workspaceRoleOf", () => {
  it("reads the organization-wide assignment", () => {
    expect(workspaceRoleOf([{ role: "admin", scopeKind: "organization" }])).toBe("admin");
  });
  it("takes the highest when there are several", () => {
    expect(
      workspaceRoleOf([
        { role: "viewer", scopeKind: "organization" },
        { role: "owner", scopeKind: "organization" },
      ]),
    ).toBe("owner");
  });
  it("ignores project-scoped assignments", () => {
    expect(workspaceRoleOf([{ role: "project_admin", scopeKind: "project" }])).toBeNull();
    expect(workspaceRoleOf([])).toBeNull();
  });
});

describe("who may manage members", () => {
  it("is owners and admins, as the policy engine grants it", () => {
    expect(canManageMembers("owner")).toBe(true);
    expect(canManageMembers("admin")).toBe(true);
    expect(canManageMembers("builder")).toBe(false);
    expect(canManageMembers("viewer")).toBe(false);
    expect(canManageMembers("billing_admin")).toBe(false);
    expect(canManageMembers(null)).toBe(false);
  });

  it("an owner may give any role; an admin may not make an owner", () => {
    expect(grantableRoles("owner")).toEqual(["owner", "admin", "builder", "viewer"]);
    expect(grantableRoles("admin")).toEqual(["admin", "builder", "viewer"]);
    expect(grantableRoles("builder")).toEqual([]);
    expect(grantableRoles(null)).toEqual([]);
  });
});

describe("acting on one member", () => {
  const base = { isSelf: false, ownerCount: 2 };

  it("an owner changes and removes anyone else", () => {
    for (const targetRole of ["owner", "admin", "builder", "viewer"]) {
      expect(canChangeRole({ ...base, actorRole: "owner", targetRole })).toBe(true);
      expect(canRemoveMember({ ...base, actorRole: "owner", targetRole })).toBe(true);
    }
  });

  it("an admin manages everyone but owners", () => {
    expect(canChangeRole({ ...base, actorRole: "admin", targetRole: "builder" })).toBe(true);
    expect(canRemoveMember({ ...base, actorRole: "admin", targetRole: "admin" })).toBe(true);
    expect(canChangeRole({ ...base, actorRole: "admin", targetRole: "owner" })).toBe(false);
    expect(canRemoveMember({ ...base, actorRole: "admin", targetRole: "owner" })).toBe(false);
  });

  it("members and viewers manage nobody", () => {
    for (const actorRole of ["builder", "viewer", "billing_admin", null]) {
      expect(canChangeRole({ ...base, actorRole, targetRole: "viewer" })).toBe(false);
      expect(canRemoveMember({ ...base, actorRole, targetRole: "viewer" })).toBe(false);
    }
  });

  it("the last owner keeps their role and their place", () => {
    const last = { actorRole: "owner", targetRole: "owner", ownerCount: 1 };
    expect(canChangeRole({ ...last, isSelf: true })).toBe(false);
    expect(canRemoveMember({ ...last, isSelf: false })).toBe(false);
    // With a second owner, one of them may step down.
    expect(canChangeRole({ ...last, ownerCount: 2, isSelf: true })).toBe(true);
  });

  it("nobody removes themselves", () => {
    expect(canRemoveMember({ actorRole: "owner", targetRole: "owner", isSelf: true, ownerCount: 2 })).toBe(false);
    expect(canRemoveMember({ actorRole: "admin", targetRole: "admin", isSelf: true, ownerCount: 1 })).toBe(false);
  });
});

describe("roleOptionsFor", () => {
  it("is what the actor may grant", () => {
    expect(roleOptionsFor("owner", "viewer")).toEqual(["owner", "admin", "builder", "viewer"]);
    expect(roleOptionsFor("admin", "builder")).toEqual(["admin", "builder", "viewer"]);
  });
  it("keeps the member's present role in the menu when it is not grantable", () => {
    expect(roleOptionsFor("owner", "billing_admin")).toEqual([
      "owner",
      "admin",
      "builder",
      "viewer",
      "billing_admin",
    ]);
  });
  it("lets only owners and admins delete a page for good", () => {
    expect(canPurgePages("owner")).toBe(true);
    expect(canPurgePages("admin")).toBe(true);
    for (const role of ["builder", "viewer", "billing_admin", null, undefined]) {
      expect(canPurgePages(role)).toBe(false);
    }
  });
});
