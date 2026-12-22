import type { PublicPageResponse } from "@saas/contracts/pages";

import type { RequestOptions, Transport } from "./transport.js";

/** KS-9: published pages, readable by anyone. Never sends the client's credential. */
export class PublicPagesClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/public/pages/{slug}[/{pageId}]: the published page, or a page below it. */
  get(slug: string, pageId?: string, opts: RequestOptions = {}): Promise<PublicPageResponse> {
    const path = `/v1/public/pages/${encodeURIComponent(slug)}${pageId ? `/${encodeURIComponent(pageId)}` : ""}`;
    return this.transport.request<PublicPageResponse>({ method: "GET", path }, { ...opts, anonymous: true });
  }
}
