import type {
  AcceptInvitationRequest,
  AcceptInvitationResponse,
  CreateInvitationRequest,
  CreateInvitationResponse,
  ListInvitationsResponse,
  ListMembersResponse,
  ListTeamspaceMembersResponse,
  PreviewInvitationRequest,
  PreviewInvitationResponse,
  PublicInvitation,
  PublicMember,
  RemoveMemberResponse,
  RemoveTeamspaceMemberResponse,
  RevokeInvitationResponse,
  SetTeamspaceMemberRequest,
  SetTeamspaceMemberResponse,
  UpdateMemberRoleRequest,
  UpdateMemberRoleResponse,
} from "@saas/contracts/membership";

import type { RequestOptions, Transport } from "./transport.js";

/** One page of a list: `limit` is 1–100 (the API's default is 50). */
export interface PageQuery {
  limit?: number;
  /** The `cursor` a previous page returned. */
  cursor?: string;
}

/** The API's largest page. */
export const MAX_PAGE_SIZE = 100;

/**
 * Hard ceiling on pages one `listAll…` call fetches (10,000 rows at the
 * largest page size). A server that never ends its cursor chain cannot keep a
 * caller in a loop; reaching the ceiling throws.
 */
const MAX_PAGES = 100;

function pageQuery(query: PageQuery): Record<string, string | number | undefined> {
  return { limit: query.limit, cursor: query.cursor };
}

/**
 * Memberships resource client.
 *
 * Covers the org-facade member + invitation surface served by
 * `apps/membership-worker`. The flat-method shape mirrors Stripe's
 * `client.invitations.create()` style; sub-resources are namespaced via
 * the verb (`listMembers`, `listInvitations`) so call sites stay grep-able.
 */
export class MembershipsClient {
  constructor(private readonly transport: Transport) {}

  // -------------------------------------------------------------------------
  // Members
  // -------------------------------------------------------------------------

  /**
   * GET /v1/organizations/:orgId/members — the first page (50 by default).
   * Every member of the organization may call it. For a whole organization use
   * {@link listAllMembers}.
   */
  listMembers(orgId: string, opts: RequestOptions = {}): Promise<ListMembersResponse> {
    return this.transport.request<ListMembersResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/members`,
      },
      opts,
    );
  }

  /** One page of members and the cursor of the next (`null` on the last). */
  async listMembersPage(
    orgId: string,
    query: PageQuery = {},
    opts: RequestOptions = {},
  ): Promise<{ members: PublicMember[]; cursor: string | null }> {
    const { data, meta } = await this.transport.requestWithEnvelope<ListMembersResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/members`,
        query: pageQuery(query),
      },
      opts,
    );
    return { members: data.members, cursor: meta.cursor ?? null };
  }

  /** Every member, following the cursor from page to page at the largest page size. */
  async listAllMembers(orgId: string, opts: RequestOptions = {}): Promise<PublicMember[]> {
    return collectPages((cursor) =>
      this.listMembersPage(orgId, { limit: MAX_PAGE_SIZE, ...(cursor ? { cursor } : {}) }, opts).then(
        (page) => ({ items: page.members, cursor: page.cursor }),
      ),
    );
  }

  /** PATCH /v1/organizations/:orgId/members/:memberId */
  updateMemberRole(
    orgId: string,
    memberId: string,
    body: UpdateMemberRoleRequest,
    opts: RequestOptions = {},
  ): Promise<UpdateMemberRoleResponse> {
    return this.transport.request<UpdateMemberRoleResponse>(
      {
        method: "PATCH",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(memberId)}`,
        body,
      },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/members/:memberId */
  removeMember(
    orgId: string,
    memberId: string,
    opts: RequestOptions = {},
  ): Promise<RemoveMemberResponse> {
    return this.transport.request<RemoveMemberResponse>(
      {
        method: "DELETE",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(memberId)}`,
      },
      opts,
    );
  }

  // -------------------------------------------------------------------------
  // Teamspace members (keeper-teams KT-1): a teamspace is a project (`prj_…`)
  // -------------------------------------------------------------------------

  /**
   * GET /v1/organizations/:orgId/projects/:projectId/members — the people of a
   * teamspace, named. For its members and the workspace's owners and admins.
   */
  listTeamspaceMembers(orgId: string, projectId: string, opts: RequestOptions = {}): Promise<ListTeamspaceMembersResponse> {
    return this.transport.request<ListTeamspaceMembersResponse>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/members` },
      opts,
    );
  }

  /**
   * PUT /v1/organizations/:orgId/projects/:projectId/members/:userId — add a
   * workspace member (`usr_…`) or change their role. `ConflictError` when it
   * would leave the teamspace without an owner.
   */
  setTeamspaceMember(orgId: string, projectId: string, userId: string, body: SetTeamspaceMemberRequest, opts: RequestOptions = {}): Promise<SetTeamspaceMemberResponse> {
    return this.transport.request<SetTeamspaceMemberResponse>(
      {
        method: "PUT",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
        body,
      },
      opts,
    );
  }

  /** DELETE …/projects/:projectId/members/:userId — remove someone, or leave with your own id. */
  removeTeamspaceMember(orgId: string, projectId: string, userId: string, opts: RequestOptions = {}): Promise<RemoveTeamspaceMemberResponse> {
    return this.transport.request<RemoveTeamspaceMemberResponse>(
      {
        method: "DELETE",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      },
      opts,
    );
  }

  // -------------------------------------------------------------------------
  // Invitations
  // -------------------------------------------------------------------------

  /** GET /v1/organizations/:orgId/invitations */
  listInvitations(
    orgId: string,
    opts: RequestOptions = {},
  ): Promise<ListInvitationsResponse> {
    return this.transport.request<ListInvitationsResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/invitations`,
      },
      opts,
    );
  }

  /** One page of invitations and the cursor of the next (`null` on the last). */
  async listInvitationsPage(
    orgId: string,
    query: PageQuery = {},
    opts: RequestOptions = {},
  ): Promise<{ invitations: PublicInvitation[]; cursor: string | null }> {
    const { data, meta } = await this.transport.requestWithEnvelope<ListInvitationsResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/invitations`,
        query: pageQuery(query),
      },
      opts,
    );
    return { invitations: data.invitations, cursor: meta.cursor ?? null };
  }

  /** Every invitation, in any state, following the cursor from page to page. */
  async listAllInvitations(orgId: string, opts: RequestOptions = {}): Promise<PublicInvitation[]> {
    return collectPages((cursor) =>
      this.listInvitationsPage(orgId, { limit: MAX_PAGE_SIZE, ...(cursor ? { cursor } : {}) }, opts).then(
        (page) => ({ items: page.invitations, cursor: page.cursor }),
      ),
    );
  }

  /**
   * POST /v1/invitations/preview
   *
   * What an invitation link is for: the workspace (its id addresses
   * {@link acceptInvitation}), the invited address masked, and whether it is
   * the signed-in caller's. The token goes in the body, never the address.
   * `NotFoundError` for a token that names no joinable invitation.
   */
  previewInvitation(
    body: PreviewInvitationRequest,
    opts: RequestOptions = {},
  ): Promise<PreviewInvitationResponse> {
    return this.transport.request<PreviewInvitationResponse>(
      { method: "POST", path: "/v1/invitations/preview", body },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/invitations
   *
   * Pass `idempotencyKey` in `opts` for safe retry semantics.
   */
  createInvitation(
    orgId: string,
    body: CreateInvitationRequest,
    opts: RequestOptions = {},
  ): Promise<CreateInvitationResponse> {
    return this.transport.request<CreateInvitationResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/invitations`,
        body,
      },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/invitations/:invitationId */
  revokeInvitation(
    orgId: string,
    invitationId: string,
    opts: RequestOptions = {},
  ): Promise<RevokeInvitationResponse> {
    return this.transport.request<RevokeInvitationResponse>(
      {
        method: "DELETE",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(invitationId)}`,
      },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/invitations/accept
   *
   * Accept an invitation via the one-time token returned at create time.
   */
  acceptInvitation(
    orgId: string,
    body: AcceptInvitationRequest,
    opts: RequestOptions = {},
  ): Promise<AcceptInvitationResponse> {
    return this.transport.request<AcceptInvitationResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/invitations/accept`,
        body,
      },
      opts,
    );
  }
}

/** Follow a cursor chain to its end. Stops on a repeated cursor or at MAX_PAGES. */
async function collectPages<T>(
  fetchPage: (cursor: string | null) => Promise<{ items: T[]; cursor: string | null }>,
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchPage(cursor);
    all.push(...result.items);
    if (!result.cursor) return all;
    if (seen.has(result.cursor)) throw new Error("Pagination cursor repeated");
    seen.add(result.cursor);
    cursor = result.cursor;
  }
  throw new Error("Pagination did not end");
}
