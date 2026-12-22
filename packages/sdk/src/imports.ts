import type { ImportJobResponse, ImportSource, ListImportJobsResponse } from "@saas/contracts/imports";
import type { RequestOptions, Transport } from "./transport.js";

/** Options for {@link ImportsClient.create}. */
export interface CreateImportOptions extends Omit<RequestOptions, "idempotencyKey"> {
  /** `markdown` (a folder of Markdown, zipped) or `notion` (Notion's Markdown & CSV export). */
  source: ImportSource;
  /** The page the imported tree goes under; omit for the top level. */
  parentId?: string;
  /** Overrides `file.name` (default `"import.zip"`). */
  name?: string;
}

/**
 * Import jobs (`client.imports`, KR-4): upload a zip, then follow the job as
 * pages-worker turns it into pages a step at a time. A member sees only the
 * imports they started.
 */
export class ImportsClient {
  constructor(private readonly transport: Transport) {}

  /**
   * POST /v1/organizations/:orgId/imports?source=…&parentId=…
   *
   * The zip is the raw body (`Content-Length`, `x-file-name`); answers 202
   * with the job, queued. Never retried by idempotency key: send it again to
   * start another.
   */
  create(orgId: string, zip: File | Blob | Uint8Array, opts: CreateImportOptions): Promise<ImportJobResponse> {
    const isBytes = zip instanceof Uint8Array;
    const size = isBytes ? zip.byteLength : zip.size;
    const rawName = opts.name ?? (!isBytes && "name" in zip && typeof zip.name === "string" ? zip.name : "");
    const name = rawName.trim().length > 0 ? rawName : "import.zip";
    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      "content-type": "application/zip",
      "content-length": String(size),
      "x-file-name": encodeURIComponent(name),
    };
    const reqOpts: RequestOptions = { headers };
    if (opts.signal !== undefined) reqOpts.signal = opts.signal;
    if (opts.requestId !== undefined) reqOpts.requestId = opts.requestId;
    const query: Record<string, string> = { source: opts.source };
    if (opts.parentId) query.parentId = opts.parentId;
    const rawBody: BodyInit = isBytes ? new Uint8Array(zip) : zip;
    return this.transport.request<ImportJobResponse>(
      { method: "POST", path: `${orgPath(orgId)}/imports`, query, rawBody },
      reqOpts,
    );
  }

  /** GET /v1/organizations/:orgId/imports — the caller's 20 most recent. */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListImportJobsResponse> {
    return this.transport.request<ListImportJobsResponse>({ method: "GET", path: `${orgPath(orgId)}/imports` }, opts);
  }

  /** GET /v1/organizations/:orgId/imports/:importId */
  get(orgId: string, importId: string, opts: RequestOptions = {}): Promise<ImportJobResponse> {
    return this.transport.request<ImportJobResponse>(
      { method: "GET", path: `${orgPath(orgId)}/imports/${encodeURIComponent(importId)}` },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/imports/:importId/cancel — pages already made stay. */
  cancel(orgId: string, importId: string, opts: RequestOptions = {}): Promise<ImportJobResponse> {
    return this.transport.request<ImportJobResponse>(
      { method: "POST", path: `${orgPath(orgId)}/imports/${encodeURIComponent(importId)}/cancel` },
      opts,
    );
  }
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}
