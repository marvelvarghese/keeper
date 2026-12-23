import type {
  CreateSsoConnectionRequest,
  ListOrgDomainsResponse,
  ListSsoConnectionsResponse,
  OrgDomainResponse,
  SsoConnectionResponse,
  UpdateOrgDomainRequest,
  UpdateSsoConnectionRequest,
} from "@saas/contracts/sso";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * A workspace's email domains and its identity provider (keeper-teams KT-6).
 * Owners and admins, signed in as people: an API key answers 404. Only owners
 * change connections.
 */
export class SsoClient {
  constructor(private readonly transport: Transport) {}

  private domain(orgId: string, domainId?: string): string {
    const base = `/v1/organizations/${encodeURIComponent(orgId)}/domains`;
    return domainId === undefined ? base : `${base}/${encodeURIComponent(domainId)}`;
  }

  private connection(orgId: string, connectionId?: string): string {
    const base = `/v1/organizations/${encodeURIComponent(orgId)}/sso/connections`;
    return connectionId === undefined ? base : `${base}/${encodeURIComponent(connectionId)}`;
  }

  listDomains(orgId: string, opts: RequestOptions = {}): Promise<ListOrgDomainsResponse> {
    return this.transport.request<ListOrgDomainsResponse>({ method: "GET", path: this.domain(orgId) }, opts);
  }

  /** The answer names the TXT record that proves it. */
  addDomain(orgId: string, domain: string, opts: RequestOptions = {}): Promise<OrgDomainResponse> {
    return this.transport.request<OrgDomainResponse>({ method: "POST", path: this.domain(orgId), body: { domain } }, opts);
  }

  /** `ConflictError` (`domain_record_not_found`) while the record is not there. */
  verifyDomain(orgId: string, domainId: string, opts: RequestOptions = {}): Promise<OrgDomainResponse> {
    return this.transport.request<OrgDomainResponse>({ method: "POST", path: `${this.domain(orgId, domainId)}/verify` }, opts);
  }

  updateDomain(orgId: string, domainId: string, body: UpdateOrgDomainRequest, opts: RequestOptions = {}): Promise<OrgDomainResponse> {
    return this.transport.request<OrgDomainResponse>({ method: "PATCH", path: this.domain(orgId, domainId), body }, opts);
  }

  removeDomain(orgId: string, domainId: string, opts: RequestOptions = {}): Promise<{ deleted: true }> {
    return this.transport.request<{ deleted: true }>({ method: "DELETE", path: this.domain(orgId, domainId) }, opts);
  }

  listConnections(orgId: string, opts: RequestOptions = {}): Promise<ListSsoConnectionsResponse> {
    return this.transport.request<ListSsoConnectionsResponse>({ method: "GET", path: this.connection(orgId) }, opts);
  }

  /** A name and a protocol are enough for a draft; its `provider` is what to enter at the identity provider. */
  createConnection(orgId: string, body: CreateSsoConnectionRequest, opts: RequestOptions = {}): Promise<SsoConnectionResponse> {
    return this.transport.request<SsoConnectionResponse>({ method: "POST", path: this.connection(orgId), body }, opts);
  }

  getConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<SsoConnectionResponse> {
    return this.transport.request<SsoConnectionResponse>({ method: "GET", path: this.connection(orgId, connectionId) }, opts);
  }

  updateConnection(orgId: string, connectionId: string, body: UpdateSsoConnectionRequest, opts: RequestOptions = {}): Promise<SsoConnectionResponse> {
    return this.transport.request<SsoConnectionResponse>({ method: "PATCH", path: this.connection(orgId, connectionId), body }, opts);
  }

  removeConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<{ deleted: true }> {
    return this.transport.request<{ deleted: true }>({ method: "DELETE", path: this.connection(orgId, connectionId) }, opts);
  }
}
