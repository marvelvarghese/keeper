import type {
  CreateGroupRequest,
  DeleteGroupResponse,
  GetGroupResponse,
  GroupMemberResponse,
  GroupResponse,
  ListGroupsResponse,
  RemoveTeamspaceMemberResponse,
  SetTeamspaceGroupResponse,
  SetTeamspaceMemberRequest,
  UpdateGroupRequest,
} from "@saas/contracts/membership";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * Groups (keeper-teams KT-4): named sets of a workspace's members. Every
 * member reads them; owners and admins change them. A page is shared with one
 * through `pages.grant(org, page, { groupId }, role)`.
 */
export class GroupsClient {
  constructor(private readonly transport: Transport) {}

  private path(orgId: string, groupId?: string): string {
    const base = `/v1/organizations/${encodeURIComponent(orgId)}/groups`;
    return groupId === undefined ? base : `${base}/${encodeURIComponent(groupId)}`;
  }

  private teamspacePath(orgId: string, teamspaceId: string, groupId: string): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(teamspaceId)}/groups/${encodeURIComponent(groupId)}`;
  }

  list(orgId: string, opts: RequestOptions = {}): Promise<ListGroupsResponse> {
    return this.transport.request<ListGroupsResponse>({ method: "GET", path: this.path(orgId) }, opts);
  }

  /** The group and who is in it. */
  get(orgId: string, groupId: string, opts: RequestOptions = {}): Promise<GetGroupResponse> {
    return this.transport.request<GetGroupResponse>({ method: "GET", path: this.path(orgId, groupId) }, opts);
  }

  /** `ConflictError` when a group has the name already. */
  create(orgId: string, body: CreateGroupRequest, opts: RequestOptions = {}): Promise<GroupResponse> {
    return this.transport.request<GroupResponse>({ method: "POST", path: this.path(orgId), body }, opts);
  }

  update(orgId: string, groupId: string, body: UpdateGroupRequest, opts: RequestOptions = {}): Promise<GroupResponse> {
    return this.transport.request<GroupResponse>({ method: "PATCH", path: this.path(orgId, groupId), body }, opts);
  }

  /** Its people lose what only the group gave them. */
  delete(orgId: string, groupId: string, opts: RequestOptions = {}): Promise<DeleteGroupResponse> {
    return this.transport.request<DeleteGroupResponse>({ method: "DELETE", path: this.path(orgId, groupId) }, opts);
  }

  /** Add a member of the workspace (`usr_…`). */
  addMember(orgId: string, groupId: string, userId: string, opts: RequestOptions = {}): Promise<GroupMemberResponse> {
    return this.transport.request<GroupMemberResponse>({ method: "PUT", path: `${this.path(orgId, groupId)}/members/${encodeURIComponent(userId)}` }, opts);
  }

  removeMember(orgId: string, groupId: string, userId: string, opts: RequestOptions = {}): Promise<GroupMemberResponse> {
    return this.transport.request<GroupMemberResponse>({ method: "DELETE", path: `${this.path(orgId, groupId)}/members/${encodeURIComponent(userId)}` }, opts);
  }

  /** Give a group a role in a teamspace; its people have it while they are in the group. */
  setInTeamspace(orgId: string, teamspaceId: string, groupId: string, body: SetTeamspaceMemberRequest, opts: RequestOptions = {}): Promise<SetTeamspaceGroupResponse> {
    return this.transport.request<SetTeamspaceGroupResponse>({ method: "PUT", path: this.teamspacePath(orgId, teamspaceId, groupId), body }, opts);
  }

  removeFromTeamspace(orgId: string, teamspaceId: string, groupId: string, opts: RequestOptions = {}): Promise<RemoveTeamspaceMemberResponse> {
    return this.transport.request<RemoveTeamspaceMemberResponse>({ method: "DELETE", path: this.teamspacePath(orgId, teamspaceId, groupId) }, opts);
  }
}
