import type {
  GuestsResponse,
  RemoveGuestResponse,
  SharedPagesResponse,
  SharedWithMeResponse,
} from "@saas/contracts/pages";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * KS-7: what was shared with the caller, and a workspace's guests. Page
 * grants and restrictions live on {@link PagesClient} (`access`, `grant`,
 * `revokeGrant`, `restrict`, `unrestrict`).
 */
export class SharingClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/shared-with-me: the pages shared with the caller's email, per workspace. */
  sharedWithMe(opts: RequestOptions = {}): Promise<SharedWithMeResponse> {
    return this.transport.request<SharedWithMeResponse>({ method: "GET", path: "/v1/shared-with-me" }, opts);
  }

  /** GET …/shared: pages granted to the caller in this workspace whose parent they cannot open. */
  shared(orgId: string, opts: RequestOptions = {}): Promise<SharedPagesResponse> {
    return this.transport.request<SharedPagesResponse>({ method: "GET", path: `${orgPath(orgId)}/shared` }, opts);
  }

  /** GET …/guests (owners and admins): each guest email and how many pages it holds. */
  guests(orgId: string, opts: RequestOptions = {}): Promise<GuestsResponse> {
    return this.transport.request<GuestsResponse>({ method: "GET", path: `${orgPath(orgId)}/guests` }, opts);
  }

  /** DELETE …/guests/{email} (owners and admins): remove every grant the guest holds here. */
  removeGuest(orgId: string, email: string, opts: RequestOptions = {}): Promise<RemoveGuestResponse> {
    return this.transport.request<RemoveGuestResponse>(
      { method: "DELETE", path: `${orgPath(orgId)}/guests/${encodeURIComponent(email)}` },
      opts,
    );
  }
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}
