import type {
  AgentConnectDecisionResponse,
  AgentConnectRequestPreview,
  ApproveAgentConnectRequest,
  CreateAgentConnectionRequest,
  CreateAgentConnectionResponse,
  ListAgentConnectionsResponse,
  RevokeAgentConnectionResponse,
} from "@saas/contracts/pages";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * Agent connections resource client (`client.agents`): list, create, and revoke
 * scoped agent grants (`agc_…`) in an organization.
 */
export class AgentsClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/organizations/:orgId/agent-connections */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListAgentConnectionsResponse> {
    return this.transport.request<ListAgentConnectionsResponse>(
      { method: "GET", path: `${orgPath(orgId)}/agent-connections` },
      opts,
    );
  }

  /** KT-5: every connection the workspace has had, revoked ones too; owners and admins (others get their own active ones). */
  listAll(orgId: string, opts: RequestOptions = {}): Promise<ListAgentConnectionsResponse> {
    return this.transport.request<ListAgentConnectionsResponse>(
      { method: "GET", path: `${orgPath(orgId)}/agent-connections`, query: { revoked: "1" } },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/agent-connections
   *
   * Returns `{ connection, token }` with `token` shown once.
   */
  create(
    orgId: string,
    body: CreateAgentConnectionRequest,
    opts: RequestOptions = {},
  ): Promise<CreateAgentConnectionResponse> {
    return this.transport.request<CreateAgentConnectionResponse>(
      { method: "POST", path: `${orgPath(orgId)}/agent-connections`, body },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/agent-connections/:connectionId */
  revoke(
    orgId: string,
    connectionId: string,
    opts: RequestOptions = {},
  ): Promise<RevokeAgentConnectionResponse> {
    return this.transport.request<RevokeAgentConnectionResponse>(
      {
        method: "DELETE",
        path: `${orgPath(orgId)}/agent-connections/${encodeURIComponent(connectionId)}`,
      },
      opts,
    );
  }
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}

/**
 * OAuth 2.1 agent consent client (`client.agentConnect`): read a pending
 * consent request and approve or deny it on behalf of the signed-in member.
 */
export class AgentConnectClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/agent-connect/:requestId */
  get(requestId: string, opts: RequestOptions = {}): Promise<AgentConnectRequestPreview> {
    return this.transport.request<AgentConnectRequestPreview>(
      { method: "GET", path: `/v1/agent-connect/${encodeURIComponent(requestId)}` },
      opts,
    );
  }

  /** POST /v1/agent-connect/:requestId/approve */
  approve(
    requestId: string,
    body: ApproveAgentConnectRequest,
    opts: RequestOptions = {},
  ): Promise<AgentConnectDecisionResponse> {
    return this.transport.request<AgentConnectDecisionResponse>(
      {
        method: "POST",
        path: `/v1/agent-connect/${encodeURIComponent(requestId)}/approve`,
        body,
      },
      opts,
    );
  }

  /** POST /v1/agent-connect/:requestId/deny */
  deny(requestId: string, opts: RequestOptions = {}): Promise<AgentConnectDecisionResponse> {
    return this.transport.request<AgentConnectDecisionResponse>(
      {
        method: "POST",
        path: `/v1/agent-connect/${encodeURIComponent(requestId)}/deny`,
      },
      opts,
    );
  }
}
