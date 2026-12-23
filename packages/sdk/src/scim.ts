import type { CreateScimTokenRequest, CreateScimTokenResponse, ListScimTokensResponse, RevokeScimTokenResponse } from "@saas/contracts/scim";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * The tokens a workspace's identity provider provisions people and groups
 * with (keeper-teams KT-7). Owners and admins, signed in as people: an API key
 * answers 404. SCIM itself (`/scim/v2/{org}`) is the provider's to call.
 */
export class ScimClient {
  constructor(private readonly transport: Transport) {}

  private path(orgId: string, tokenId?: string): string {
    const base = `/v1/organizations/${encodeURIComponent(orgId)}/scim/tokens`;
    return tokenId === undefined ? base : `${base}/${encodeURIComponent(tokenId)}`;
  }

  listTokens(orgId: string, opts: RequestOptions = {}): Promise<ListScimTokensResponse> {
    return this.transport.request<ListScimTokensResponse>({ method: "GET", path: this.path(orgId) }, opts);
  }

  /** The answer has the token's secret, this once. */
  createToken(orgId: string, body: CreateScimTokenRequest, opts: RequestOptions = {}): Promise<CreateScimTokenResponse> {
    return this.transport.request<CreateScimTokenResponse>({ method: "POST", path: this.path(orgId), body }, opts);
  }

  /** It stops working at once. The people and groups it provisioned stay. */
  revokeToken(orgId: string, tokenId: string, opts: RequestOptions = {}): Promise<RevokeScimTokenResponse> {
    return this.transport.request<RevokeScimTokenResponse>({ method: "DELETE", path: this.path(orgId, tokenId) }, opts);
  }
}
