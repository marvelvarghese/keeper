import type {
  ListTemplatesResponse,
  MarkTemplateResponse,
  UnmarkTemplateResponse,
  UseTemplateRequest,
  UseTemplateResponse,
} from "@saas/contracts/templates";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * Templates (`client.templates`, KR-7): any page can be marked a template;
 * using one copies it, its sub-pages and its databases into new pages.
 */
export class TemplatesClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/organizations/:orgId/templates — the templates the caller can open, newest first. */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListTemplatesResponse> {
    return this.transport.request<ListTemplatesResponse>({ method: "GET", path: `${orgPath(orgId)}/templates` }, opts);
  }

  /** PUT /v1/organizations/:orgId/pages/:pageId/template — mark a page (edit access). Twice is once. */
  mark(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<MarkTemplateResponse> {
    return this.transport.request<MarkTemplateResponse>(
      { method: "PUT", path: `${orgPath(orgId)}/pages/${encodeURIComponent(pageId)}/template` },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/pages/:pageId/template — unmark it; the page stays. */
  unmark(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<UnmarkTemplateResponse> {
    return this.transport.request<UnmarkTemplateResponse>(
      { method: "DELETE", path: `${orgPath(orgId)}/pages/${encodeURIComponent(pageId)}/template` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/templates/:templateId/use — copy it under
   * `parentId` (or at the top level). Answers 201 with the top copy; 413
   * `template_too_large` past 200 pages. Pass `idempotencyKey` to retry safely.
   */
  use(orgId: string, templateId: string, body: UseTemplateRequest = {}, opts: RequestOptions = {}): Promise<UseTemplateResponse> {
    return this.transport.request<UseTemplateResponse>(
      { method: "POST", path: `${orgPath(orgId)}/templates/${encodeURIComponent(templateId)}/use`, body },
      opts,
    );
  }
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}
