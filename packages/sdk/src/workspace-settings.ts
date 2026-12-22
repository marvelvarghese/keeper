import type {
  UnpublishAllResponse,
  UpdateWorkspaceSettingsRequest,
  WorkspaceSettingsResponse,
} from "@saas/contracts/pages";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * keeper-teams KT-5: what a workspace lets its people do: invite guests,
 * publish to the web, export, make teamspaces. For its owners and admins; the
 * API answers 404 to everyone else.
 */
export class WorkspaceSettingsClient {
  constructor(private readonly transport: Transport) {}

  /** GET …/workspace-settings: the settings, and how many public links work now. */
  get(orgId: string, opts: RequestOptions = {}): Promise<WorkspaceSettingsResponse> {
    return this.transport.request<WorkspaceSettingsResponse>({ method: "GET", path: base(orgId) }, opts);
  }

  /** PATCH …/workspace-settings: the settings named change, the rest stay. */
  update(orgId: string, body: UpdateWorkspaceSettingsRequest, opts: RequestOptions = {}): Promise<WorkspaceSettingsResponse> {
    return this.transport.request<WorkspaceSettingsResponse>({ method: "PATCH", path: base(orgId), body }, opts);
  }

  /** POST …/workspace-settings/unpublish-all: every public link to a page or a form stops working. */
  unpublishAll(orgId: string, opts: RequestOptions = {}): Promise<UnpublishAllResponse> {
    return this.transport.request<UnpublishAllResponse>({ method: "POST", path: `${base(orgId)}/unpublish-all` }, opts);
  }
}

function base(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}/workspace-settings`;
}
