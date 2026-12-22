import type {
  CreateTeamspaceRequest,
  ListTeamspacesResponse,
  TeamspaceResponse,
  UpdateTeamspaceRequest,
} from "@saas/contracts/pages";
import type { RequestOptions, Transport } from "./transport.js";

/** Query for {@link TeamspacesClient.list}. */
export interface ListTeamspacesQuery {
  /** Also the private ones, for a workspace owner or admin (their settings, not their pages). */
  all?: boolean;
  /** Also the archived ones, for their people and for workspace owners and admins. */
  archived?: boolean;
}

/**
 * keeper-teams KT-2: teamspaces, sections of the workspace with their own
 * people. A teamspace's people are `client.memberships.*Teamspace*`.
 */
export class TeamspacesClient {
  constructor(private readonly transport: Transport) {}

  /** GET …/teamspaces: the caller's, and the open and closed ones, in sidebar order. */
  list(orgId: string, query: ListTeamspacesQuery = {}, opts: RequestOptions = {}): Promise<ListTeamspacesResponse> {
    const params: Record<string, string | number | undefined> = {};
    if (query.all) params.all = "1";
    if (query.archived) params.archived = "1";
    return this.transport.request<ListTeamspacesResponse>({ method: "GET", path: base(orgId), query: params }, opts);
  }

  /** POST …/teamspaces: the caller becomes its owner. */
  create(orgId: string, body: CreateTeamspaceRequest, opts: RequestOptions = {}): Promise<TeamspaceResponse> {
    return this.transport.request<TeamspaceResponse>({ method: "POST", path: base(orgId), body }, opts);
  }

  /** PATCH …/teamspaces/{prj}: its owner, or a workspace owner or admin. */
  update(orgId: string, teamspaceId: string, body: UpdateTeamspaceRequest, opts: RequestOptions = {}): Promise<TeamspaceResponse> {
    return this.transport.request<TeamspaceResponse>({ method: "PATCH", path: one(orgId, teamspaceId), body }, opts);
  }

  /** POST …/teamspaces/{prj}/archive: it leaves the sidebar and takes no new top-level pages. */
  archive(orgId: string, teamspaceId: string, opts: RequestOptions = {}): Promise<TeamspaceResponse> {
    return this.transport.request<TeamspaceResponse>({ method: "POST", path: `${one(orgId, teamspaceId)}/archive` }, opts);
  }

  unarchive(orgId: string, teamspaceId: string, opts: RequestOptions = {}): Promise<TeamspaceResponse> {
    return this.transport.request<TeamspaceResponse>({ method: "POST", path: `${one(orgId, teamspaceId)}/unarchive` }, opts);
  }

  /** POST …/teamspaces/{prj}/join: an open one, with its default role. */
  join(orgId: string, teamspaceId: string, opts: RequestOptions = {}): Promise<TeamspaceResponse> {
    return this.transport.request<TeamspaceResponse>({ method: "POST", path: `${one(orgId, teamspaceId)}/join` }, opts);
  }
}

function base(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}/teamspaces`;
}

function one(orgId: string, teamspaceId: string): string {
  return `${base(orgId)}/${encodeURIComponent(teamspaceId)}`;
}
