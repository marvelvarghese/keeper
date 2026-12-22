export interface PublicOrganization {
  id: string;
  name: string;
  slug: string;
  /**
   * Lifecycle status (e.g. 'active', 'suspended'). Optional — populated by the
   * organization list so the console can surface a frozen-child warning (MO3);
   * other endpoints may omit it.
   */
  status?: string;
  createdAt: string;
  /**
   * The caller's organization-wide role here (`owner`, `admin`, …): the
   * highest of their active organization-scoped assignments, or null when they
   * hold none (a project-only member). Set by every route that returns an
   * organization to a signed-in caller, so a client never has to infer it.
   */
  role: string | null;
}

/** The caller's own membership of an organization. */
export interface OrganizationMembership {
  role: string;
  joinedAt: string;
}

export interface CreateOrganizationRequest {
  name: string;
  slug?: string;
}

export interface CreateOrganizationResponse {
  organization: PublicOrganization;
  membership: OrganizationMembership;
}

/** PATCH /v1/organizations/{org}. The name is all that can change; the slug stays. */
export interface UpdateOrganizationRequest {
  name: string;
}

export interface UpdateOrganizationResponse {
  organization: PublicOrganization;
}

/** Membership's bounds on an organization name, for create and rename alike. */
export const ORGANIZATION_NAME_MIN = 1;
export const ORGANIZATION_NAME_MAX = 100;

export interface ListOrganizationsResponse {
  organizations: PublicOrganization[];
}

export interface GetOrganizationResponse {
  organization: PublicOrganization;
  /**
   * The caller's membership, in the shape `POST /v1/organizations` returns it.
   * Null for a caller that is authorized without a member row.
   */
  membership: OrganizationMembership | null;
}

export interface PublicMemberRoleAssignment {
  role: string;
  scopeKind: string;
}

export interface PublicMember {
  id: string;
  subjectType: string;
  subjectId: string;
  status: string;
  joinedAt: string;
  roles: PublicMemberRoleAssignment[];
  /**
   * Who the member is, on `GET …/members` only. api-edge composes both from
   * identity-worker after membership has authorized the list. Null for a
   * member that is not a user (a service principal), for a user identity no
   * longer knows, and when identity could not be asked.
   */
  displayName?: string | null;
  email?: string | null;
}

export interface ListMembersResponse {
  members: PublicMember[];
}

export const ORGANIZATION_ROLES = ["owner", "admin", "builder", "viewer", "billing_admin"] as const;
export type InvitationRole = (typeof ORGANIZATION_ROLES)[number];

export interface CreateInvitationRequest {
  email: string;
  role: InvitationRole;
}

export interface PublicInvitation {
  id: string;
  email: string;
  role: string;
  status: string;
  invitedBy: string;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export interface CreateInvitationResponse {
  invitation: PublicInvitation;
  delivery?: { mode: string; token: string };
}

export interface ListInvitationsResponse {
  invitations: PublicInvitation[];
}

export interface RevokeInvitationResponse {
  invitation: PublicInvitation;
}

export interface UpdateMemberRoleRequest {
  role: string;
}

export interface UpdateMemberRoleResponse {
  member: PublicMember;
}

export interface RemoveMemberResponse {
  member: PublicMember;
  /** keeper-teams KT-1: teamspaces they were the only owner of (`prj_…`); an owner or admin can name a new one. */
  teamspacesWithoutOwner?: string[];
}

export interface AcceptInvitationRequest {
  token: string;
}

/** POST /v1/invitations/preview: what the holder of an invitation link may see. */
export interface PreviewInvitationRequest {
  token: string;
}

export const INVITATION_PREVIEW_STATUSES = ["pending", "expired", "revoked", "accepted"] as const;
export type InvitationPreviewStatus = (typeof INVITATION_PREVIEW_STATUSES)[number];

/**
 * An invitation as its link shows it to a signed-in person. It carries the
 * workspace's id (to address the accept route) and name, the invited address
 * masked, and whether that address is the caller's.
 *
 * `status` is anything but `pending` only for the invited person themselves.
 * For anybody else a token that is unknown, expired, revoked or used answers
 * the same 404.
 */
export interface InvitationPreview {
  organizationId: string;
  organizationName: string;
  /** The invited address, masked: `a***@example.com`. */
  emailHint: string;
  /** Is the signed-in person the one this was sent to? */
  emailMatches: boolean;
  status: InvitationPreviewStatus;
}

export interface PreviewInvitationResponse {
  invitation: InvitationPreview;
}

export interface AcceptInvitationResponse {
  invitation: PublicInvitation;
  membership: {
    id: string;
    role: string;
    joinedAt: string;
    status: string;
  };
}

// ── Teamspace members (keeper-teams KT-1) ────────────────────
// A teamspace is a project (`prj_…`); its people hold project-scoped roles.

export const TEAMSPACE_ROLES = ["project_admin", "project_builder", "project_viewer"] as const;
/** `project_admin` owns the teamspace, `project_builder` edits in it, `project_viewer` reads it. */
export type TeamspaceRole = (typeof TEAMSPACE_ROLES)[number];

export interface PublicTeamspaceMember {
  subjectType: "user";
  /** `usr_…` */
  subjectId: string;
  role: TeamspaceRole;
  /** `direct`, or the group (`grp_…`) that gives the role. */
  via: string;
  /** A direct member who is also in it through a group: the highest role a group gives, which holds when it is higher and stays when their own is removed. */
  alsoVia?: { groupId: string; role: TeamspaceRole };
  joinedAt: string;
  /** Composed by api-edge from identity-worker, as on `GET …/members`. */
  displayName?: string | null;
  email?: string | null;
}

/** GET /v1/organizations/{org}/projects/{prj}/members */
export interface ListTeamspaceMembersResponse {
  /** One line a person: their own role when they have one, else the highest a group gives them. */
  members: PublicTeamspaceMember[];
  /** KT-4: the groups that have a role in it. */
  groups?: PublicTeamspaceGroup[];
}

export interface PublicTeamspaceGroup {
  /** `grp_…` */
  groupId: string;
  name: string;
  role: TeamspaceRole;
  memberCount: number;
}

/** PUT /v1/organizations/{org}/projects/{prj}/members/{usr} */
export interface SetTeamspaceMemberRequest {
  role: TeamspaceRole;
}

export interface SetTeamspaceMemberResponse {
  member: { subjectId: string; role: TeamspaceRole };
}

/** DELETE /v1/organizations/{org}/projects/{prj}/members/{usr} */
export interface RemoveTeamspaceMemberResponse {
  removed: true;
}

// ── Groups (keeper-teams KT-4) ───────────────────────────────
// Named sets of a workspace's members, to share a page or a teamspace with.

export const GROUP_NAME_MAX = 80;
export const GROUP_DESCRIPTION_MAX = 300;

export interface PublicGroup {
  /** `grp_…` */
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
  /** `scim`: the identity provider manages its name and people; they are read-only here. */
  managedBy: "keeper" | "scim";
  createdAt: string;
  updatedAt: string;
}

/** GET /v1/organizations/{org}/groups — every member may read them. */
export interface ListGroupsResponse {
  groups: PublicGroup[];
}

/** GET /v1/organizations/{org}/groups/{grp} */
export interface GetGroupResponse {
  group: PublicGroup;
  members: Array<{ /** `usr_…` */ userId: string; addedAt: string }>;
}

/** POST /v1/organizations/{org}/groups */
export interface CreateGroupRequest {
  name: string;
  description?: string | null;
}

/** PATCH /v1/organizations/{org}/groups/{grp} */
export interface UpdateGroupRequest {
  name?: string;
  description?: string | null;
}

export interface GroupResponse {
  group: PublicGroup;
}

/** DELETE /v1/organizations/{org}/groups/{grp} */
export interface DeleteGroupResponse {
  deleted: true;
}

/** PUT and DELETE /v1/organizations/{org}/groups/{grp}/members/{usr} */
export interface GroupMemberResponse {
  groupId: string;
  userId: string;
  member: boolean;
}

/** PUT /v1/organizations/{org}/projects/{prj}/groups/{grp} */
export interface SetTeamspaceGroupResponse {
  group: { groupId: string; role: TeamspaceRole };
}

/** POST /v1/internal/membership/groups/lookup (pages-worker): the live ones of these groups. */
export interface LookupGroupsResponse {
  groups: Array<{ id: string; name: string; memberCount: number }>;
}
