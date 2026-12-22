import type {
  CreateApiKeyRequest,
  PublicApiKey,
  PublicApiKeyCreateResult,
  PublicApiKeyRevokeResult,
} from "@saas/contracts/api-keys";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * API Keys resource client.
 *
 * Org-scoped surface served by `apps/identity-worker` via the api-edge
 * `org-facade` routes. The `create` response carries a one-time secret
 * material reveal — callers MUST persist it immediately; subsequent list
 * calls only return the prefix.
 */

export interface ListApiKeysResponse {
  apiKeys: PublicApiKey[];
}

export interface GetApiKeyResponse {
  apiKey: PublicApiKey;
}

export interface CreateApiKeyResponse {
  apiKey: PublicApiKeyCreateResult;
}

export interface RevokeApiKeyResponse {
  apiKey: PublicApiKeyRevokeResult;
}

export class ApiKeysClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/organizations/:orgId/api-keys */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListApiKeysResponse> {
    return this.transport.request<ListApiKeysResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/api-keys`,
      },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/api-keys, one page at a time, newest first,
   * revoked keys included (KU-2). `nextCursor` is null at the end.
   */
  async listPage(
    orgId: string,
    query: { limit?: number; cursor?: string } = {},
    opts: RequestOptions = {},
  ): Promise<ListApiKeysResponse & { nextCursor: string | null }> {
    const { data, meta } = await this.transport.requestWithEnvelope<ListApiKeysResponse>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/api-keys`, query: { ...query } },
      opts,
    );
    return { apiKeys: data.apiKeys, nextCursor: meta.cursor ?? null };
  }

  /** GET /v1/organizations/:orgId/api-keys/:apiKeyId */
  get(
    orgId: string,
    apiKeyId: string,
    opts: RequestOptions = {},
  ): Promise<GetApiKeyResponse> {
    return this.transport.request<GetApiKeyResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/api-keys/${encodeURIComponent(apiKeyId)}`,
      },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/api-keys
   *
   * The response carries a one-time-reveal `secret`. It is not replayed for an
   * idempotency key: a secret is not kept to be answered twice (KU-2).
   */
  create(
    orgId: string,
    body: CreateApiKeyRequest,
    opts: RequestOptions = {},
  ): Promise<CreateApiKeyResponse> {
    return this.transport.request<CreateApiKeyResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/api-keys`,
        body,
      },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/api-keys/:apiKeyId */
  revoke(
    orgId: string,
    apiKeyId: string,
    opts: RequestOptions = {},
  ): Promise<RevokeApiKeyResponse> {
    return this.transport.request<RevokeApiKeyResponse>(
      {
        method: "DELETE",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/api-keys/${encodeURIComponent(apiKeyId)}`,
      },
      opts,
    );
  }
}
