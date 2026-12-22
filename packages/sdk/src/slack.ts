import type { ListSlackDestinationsResponse, SlackDestinationInput, SlackDestinationResponse, SlackTestResponse } from "@saas/contracts/slack";
import type { RequestOptions, Transport } from "./transport.js";

const base = (orgId: string) => `/v1/organizations/${encodeURIComponent(orgId)}/slack-destinations`;
const item = (orgId: string, id: string) => `${base(orgId)}/${encodeURIComponent(id)}`;

/** KU-6: the Slack channels a workspace's automations can post to. */
export class SlackClient {
  constructor(private readonly transport: Transport) {}

  /** GET …/slack-destinations — any member. No URL is ever returned. */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListSlackDestinationsResponse> {
    return this.transport.request<ListSlackDestinationsResponse>({ method: "GET", path: base(orgId) }, opts);
  }

  /** POST …/slack-destinations — owners and admins. */
  create(orgId: string, body: SlackDestinationInput, opts: RequestOptions = {}): Promise<SlackDestinationResponse> {
    return this.transport.request<SlackDestinationResponse>({ method: "POST", path: base(orgId), body }, opts);
  }

  /** PATCH …/slack-destinations/:id — a new URL turns it on again. */
  update(orgId: string, id: string, body: Partial<SlackDestinationInput>, opts: RequestOptions = {}): Promise<SlackDestinationResponse> {
    return this.transport.request<SlackDestinationResponse>({ method: "PATCH", path: item(orgId, id), body }, opts);
  }

  delete(orgId: string, id: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request<{ id: string; deleted: true }>({ method: "DELETE", path: item(orgId, id) }, opts);
  }

  /** POST …/slack-destinations/:id/test — posts one line, and says whether it arrived. */
  test(orgId: string, id: string, opts: RequestOptions = {}): Promise<SlackTestResponse> {
    return this.transport.request<SlackTestResponse>({ method: "POST", path: `${item(orgId, id)}/test` }, opts);
  }
}
