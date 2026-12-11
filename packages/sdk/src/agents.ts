import type {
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
