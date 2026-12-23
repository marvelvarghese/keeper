import type { KnowledgeResponse, KnowledgeRole, LinkedPagesResponse, RemoveLinkResponse, SetUpKnowledgeRequest, UseDatabaseRequest } from "@saas/contracts/knowledge";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * keeper-knowledge KE-1: the signed-in member's own People, Companies and
 * Tasks databases, and which of their columns Keeper fills.
 */
export class KnowledgeClient {
  /** `teamspaceId`: a teamspace's own (KE-4: its Tasks) in place of the member's. */
  constructor(
    private readonly transport: Transport,
    private readonly teamspaceId?: string,
  ) {}

  /** A teamspace's Tasks, for those who can edit there. */
  ofTeamspace(teamspaceId: string): KnowledgeClient {
    return new KnowledgeClient(this.transport, teamspaceId);
  }

  private path(orgId: string, role = ""): string {
    return `${base(orgId)}${role && `/${role}`}${this.teamspaceId ? `?teamspace=${encodeURIComponent(this.teamspaceId)}` : ""}`;
  }

  /** GET …/knowledge */
  get(orgId: string, opts: RequestOptions = {}): Promise<KnowledgeResponse> {
    return this.transport.request<KnowledgeResponse>({ method: "GET", path: this.path(orgId) }, opts);
  }

  /** POST …/knowledge: makes the databases named (all without `roles`), or turns them back on. */
  setUp(orgId: string, body: SetUpKnowledgeRequest = {}, opts: RequestOptions = {}): Promise<KnowledgeResponse> {
    return this.transport.request<KnowledgeResponse>({ method: "POST", path: this.path(orgId), body }, opts);
  }

  /** PUT …/knowledge/{role}: uses a database the member has. 409 `database_shared` until `allowShared`, when others can open it. */
  use(orgId: string, role: KnowledgeRole, body: UseDatabaseRequest, opts: RequestOptions = {}): Promise<KnowledgeResponse> {
    return this.transport.request<KnowledgeResponse>({ method: "PUT", path: this.path(orgId, role), body }, opts);
  }

  /** DELETE …/knowledge/{role}: Keeper stops filling it; the database stays. */
  stop(orgId: string, role: KnowledgeRole, opts: RequestOptions = {}): Promise<KnowledgeResponse> {
    return this.transport.request<KnowledgeResponse>({ method: "DELETE", path: this.path(orgId, role) }, opts);
  }

  /** GET …/pages/{row}/linked: a person's or company's meetings and the pages that mention it (KE-3). */
  linked(orgId: string, rowId: string, opts: RequestOptions = {}): Promise<LinkedPagesResponse> {
    return this.transport.request<LinkedPagesResponse>({ method: "GET", path: linkedPath(orgId, rowId) }, opts);
  }

  /** DELETE …/pages/{row}/linked/{page}: takes the link away for good; the page is not touched. */
  removeLink(orgId: string, rowId: string, pageId: string, opts: RequestOptions = {}): Promise<RemoveLinkResponse> {
    return this.transport.request<RemoveLinkResponse>({ method: "DELETE", path: `${linkedPath(orgId, rowId)}/${encodeURIComponent(pageId)}` }, opts);
  }
}

function linkedPath(orgId: string, rowId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}/pages/${encodeURIComponent(rowId)}/linked`;
}

function base(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}/knowledge`;
}
