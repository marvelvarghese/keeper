// KP-6 — the constants the workspace basics added to the contracts.
import {
  INVITATION_PREVIEW_STATUSES,
  ORGANIZATION_NAME_MAX,
  ORGANIZATION_NAME_MIN,
  type GetOrganizationResponse,
  type InvitationPreview,
  type PublicMember,
  type PublicOrganization,
} from "@saas/contracts/membership";
import { INTERNAL_USERS_LOOKUP_MAX, SIGN_IN_INTENTS, type LoginCompleteRequest } from "@saas/contracts/auth";
import { ORGANIZATION_ACTIONS } from "@saas/contracts/policy";
import type { EnqueueNotificationRequest } from "@saas/contracts/notifications";

describe("contracts: workspace basics (KP-6)", () => {
  it("bounds an organization name at 1 to 100", () => {
    expect([ORGANIZATION_NAME_MIN, ORGANIZATION_NAME_MAX]).toEqual([1, 100]);
  });

  it("knows one sign-in intent, invite", () => {
    expect([...SIGN_IN_INTENTS]).toEqual(["invite"]);
    const body: LoginCompleteRequest = { challengeId: "chl_1", code: "123456", intent: "invite" };
    expect(body.intent).toBe("invite");
  });

  it("names the states an invitation preview can report", () => {
    expect([...INVITATION_PREVIEW_STATUSES]).toEqual(["pending", "expired", "revoked", "accepted"]);
  });

  it("takes one members page per internal user lookup", () => {
    expect(INTERNAL_USERS_LOOKUP_MAX).toBe(100);
  });

  it("authorizes a rename by an action the policy contract declares", () => {
    expect(ORGANIZATION_ACTIONS).toContain("organization.settings.update");
    expect(ORGANIZATION_ACTIONS).toContain("organization.member.list");
  });

  it("carries the caller's role on an organization, and their membership on a read", () => {
    const organization: PublicOrganization = { id: "org_1", name: "Acme", slug: "acme", createdAt: "x", role: "viewer" };
    const read: GetOrganizationResponse = { organization, membership: { role: "viewer", joinedAt: "x" } };
    expect(read.organization.role).toBe(read.membership?.role);
    const projectOnly: PublicOrganization = { ...organization, role: null };
    expect(projectOnly.role).toBeNull();
  });

  it("names a member, optionally", () => {
    const bare: PublicMember = { id: "mem_1", subjectType: "user", subjectId: "usr_1", status: "active", joinedAt: "x", roles: [] };
    const named: PublicMember = { ...bare, displayName: "Ada", email: "ada@example.com" };
    expect(named.email).toBe("ada@example.com");
    expect(bare.displayName).toBeUndefined();
  });

  it("previews an invitation with five fields and no more", () => {
    const preview: InvitationPreview = {
      organizationId: "org_1",
      organizationName: "Acme",
      emailHint: "a***@example.com",
      emailMatches: true,
      status: "pending",
    };
    expect(Object.keys(preview).sort()).toEqual(["emailHint", "emailMatches", "organizationId", "organizationName", "status"]);
  });

  it("separates what a notification stores from what it only sends", () => {
    const request: EnqueueNotificationRequest = {
      orgId: "org_1",
      category: "invitation",
      templateKey: "invitation.created",
      templateData: { role: "viewer" },
      transientTemplateData: { inviteUrl: "https://app.example.com/invite/x" },
      recipient: { channel: "email", address: "a@example.com" },
    };
    expect(request.templateData).not.toHaveProperty("inviteUrl");
  });
});
