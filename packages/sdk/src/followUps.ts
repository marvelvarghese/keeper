import type { CreateFollowUpRequest, FollowUpResponse, GetFollowUpResponse, SendFollowUpRequest, SendFollowUpResponse, UpdateFollowUpRequest } from "@saas/contracts/follow-ups";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * The member's own drafts of the message that follows a meeting
 * (`client.followUps`, keeper-followup KX-2), and sending one from
 * their own Gmail or Outlook (KX-3): only ever call `send` when they press Send.
 */
export class FollowUpsClient {
  constructor(private readonly transport: Transport) {}

  private path(orgId: string, id?: string): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}/follow-ups${id ? `/${encodeURIComponent(id)}` : ""}`;
  }

  /** Their draft of this page, if there is one, and who was invited to its meeting. */
  get(orgId: string, pageId: string, options: RequestOptions = {}): Promise<GetFollowUpResponse> {
    return this.transport.request<GetFollowUpResponse>({ method: "GET", path: this.path(orgId), query: { pageId } }, options);
  }

  /** Writes one from the page's notes, in place of the one they had. */
  create(orgId: string, body: CreateFollowUpRequest, options: RequestOptions = {}): Promise<FollowUpResponse> {
    return this.transport.request<FollowUpResponse>({ method: "POST", path: this.path(orgId), body }, options);
  }

  update(orgId: string, id: string, body: UpdateFollowUpRequest, options: RequestOptions = {}): Promise<FollowUpResponse> {
    return this.transport.request<FollowUpResponse>({ method: "PATCH", path: this.path(orgId, id), body }, options);
  }

  async delete(orgId: string, id: string, options: RequestOptions = {}): Promise<void> {
    await this.transport.request<unknown>({ method: "DELETE", path: this.path(orgId, id) }, options);
  }

  /** Once: what is not `not_sent` for certain must not be sent again before the member has looked in their Sent. */
  send(orgId: string, id: string, body: SendFollowUpRequest, options: RequestOptions = {}): Promise<SendFollowUpResponse> {
    return this.transport.request<SendFollowUpResponse>({ method: "POST", path: `${this.path(orgId, id)}/send`, body }, options);
  }

  /** What the member found in their Sent, of one whose fate is not known. */
  settle(orgId: string, id: string, sent: boolean, options: RequestOptions = {}): Promise<SendFollowUpResponse> {
    return this.transport.request<SendFollowUpResponse>({ method: "POST", path: `${this.path(orgId, id)}/settle`, body: { sent } }, options);
  }
}
