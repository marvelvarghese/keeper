// Internal service-binding client for pages-worker and membership-worker.
//
// Every call to pages-worker carries the resolved member's x-actor-* headers
// plus x-agent-connection-id so pages-worker enforces RBAC, read/write access,
// rootPageId tree confinement, and agent attribution on every operation.

import type {
  BacklinksResponse,
  SearchPagesResponse,
  AppendBlocksResponse,
  CommentResponse,
  CreateCommentRequest,
  DeleteBlockResponse,
  GetPageContentResponse,
  GetPageResponse,
  ListCommentsResponse,
  ListPageVersionsResponse,
  ListPagesResponse,
  ListTeamspacesResponse,
  PublicAgentConnection,
  PublicPage,
  PutGrantResponse,
  ResolveAgentTokenResponse,
  RestorePageVersionResponse,
  TrashPageResponse,
  UpdateBlockResponse,
  UpdateCommentResponse,
} from "@saas/contracts/pages";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import type {
  AggregateRequest,
  AggregateResponse,
  CreateRelationConfig,
  PropertyConfig,
  PropertyType,
  PropertyValue,
  PublicDatabase,
  PublicProperty,
  QueryDatabaseRequest,
  QueryDatabaseResponse,
} from "@saas/contracts/databases";
import type { FindKnownResponse } from "@saas/contracts/knowledge";
import type { UseTemplateResponse } from "@saas/contracts/templates";
import type { Env } from "./env.js";

const PAGES_INTERNAL_ORIGIN = "https://pages.internal";
const MEMBERSHIP_INTERNAL_ORIGIN = "https://membership.internal";
const INTERNAL_CALLER = "mcp-worker";

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

/** KR-6: an exported page is returned whole up to this many characters. */
const EXPORT_TEXT_MAX = 524_288;

export class PagesClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "PagesClientError";
  }
}

export function assertSafeId(value: string, label: string): string {
  if (!SAFE_ID_RE.test(value)) {
    throw new PagesClientError(`Invalid ${label}.`, 400, "invalid_id");
  }
  return value;
}

interface ApiSuccessEnvelope<T> {
  data?: T;
}

interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
  };
}

function mapHttpError(status: number, body: ApiErrorEnvelope | null, retryAfter: string | null): PagesClientError {
  const code = body?.error?.code;

  if (status === 404) {
    if (code === "block_not_found") {
      return new PagesClientError("Block not found on this page.", 404, code);
    }
    return new PagesClientError(
      "Page not found (or this connection does not have access to it).",
      404,
      code ?? "not_found",
    );
  }
  if (status === 409) {
    if (code === "page_in_trash") {
      return new PagesClientError(
        "This page is in the trash. Restore it before making changes.",
        409,
        code,
      );
    }
    if (code === "page_cycle") {
      return new PagesClientError(
        "Cannot move a page into itself or one of its own sub-pages.",
        409,
        code,
      );
    }
    return new PagesClientError(
      body?.error?.message ?? "The request conflicted with the current page state.",
      409,
      code,
    );
  }
  if (status === 413 && code === "template_too_large") {
    return new PagesClientError("This template is too large to copy (more than 200 pages).", 413, code);
  }
  if (status === 413) {
    return new PagesClientError(
      "Page content is too large to save.",
      413,
      code ?? "doc_too_large",
    );
  }
  if (status === 429) {
    const wait = retryAfter ? ` Retry after ${retryAfter}s.` : "";
    return new PagesClientError(`Rate limited.${wait}`, 429, code ?? "rate_limited");
  }
  if (status === 400 || status === 422) {
    return new PagesClientError(
      body?.error?.message ?? "Invalid request parameters.",
      status,
      code,
    );
  }
  // KT-5: the workspace turned it off; the connection is not what is wrong.
  if (status === 403 && code === "turned_off_by_workspace") {
    return new PagesClientError(body?.error?.message ?? "The workspace has this turned off.", status, code);
  }
  if (status === 401 || status === 403) {
    return new PagesClientError(
      "This connection is not authorized for that action.",
      status,
      code,
    );
  }
  return new PagesClientError("Keeper service error; please try again.", status, code);
}

/**
 * Resolve a `kpa_…` bearer token through `pages-worker`'s internal endpoint.
 * Returns `null` when the token is unknown or revoked.
 */
export async function resolveAgentToken(
  env: Env,
  token: string,
  requestId: string,
): Promise<PublicAgentConnection | null> {
  if (!env.PAGES_WORKER) {
    throw new PagesClientError("Pages service is not configured.", 503, "unavailable");
  }

  const res = await env.PAGES_WORKER.fetch(
    `${PAGES_INTERNAL_ORIGIN}/v1/internal/pages/agent-connections/resolve`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-caller": INTERNAL_CALLER,
        "x-request-id": requestId,
      },
      body: JSON.stringify({ token }),
    },
  );

  if (res.status === 404 || res.status === 401) {
    return null;
  }

  if (!res.ok) {
    throw new PagesClientError("Unable to verify agent token.", res.status);
  }

  const json = (await res.json()) as ApiSuccessEnvelope<ResolveAgentTokenResponse>;
  const conn = json.data?.connection ?? null;
  if (!conn || conn.revokedAt !== null) {
    return null;
  }
  return conn;
}

/**
 * Verify an OAuth grant's `agc_…` connection id is still active (not revoked)
 * via `pages-worker`'s internal resolve endpoint.
 */
export async function resolveAgentConnectionById(
  env: Env,
  connectionId: string,
  requestId: string,
): Promise<PublicAgentConnection | null> {
  if (!env.PAGES_WORKER) {
    throw new PagesClientError("Pages service is not configured.", 503, "unavailable");
  }

  const res = await env.PAGES_WORKER.fetch(
    `${PAGES_INTERNAL_ORIGIN}/v1/internal/pages/agent-connections/resolve`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-caller": INTERNAL_CALLER,
        "x-request-id": requestId,
      },
      body: JSON.stringify({ connectionId }),
    },
  );

  if (res.status === 404 || res.status === 401) {
    return null;
  }
  if (!res.ok) {
    throw new PagesClientError("Unable to verify agent connection.", res.status);
  }

  const json = (await res.json()) as ApiSuccessEnvelope<ResolveAgentTokenResponse>;
  const conn = json.data?.connection ?? null;
  if (!conn || conn.revokedAt !== null || conn.via !== "oauth") {
    return null;
  }
  return conn;
}

/**
 * Create an OAuth-backed agent connection in `pages-worker` on behalf of the
 * approving member. `pages-worker` enforces org membership, `page.update` for
 * write access, and `rootPageId` readability.
 */
export async function createOAuthAgentConnection(
  env: Env,
  actor: { subjectId: string; subjectType: string },
  input: {
    orgId: string;
    name: string;
    access: "read" | "write";
    rootPageId?: string | null;
    oauthClientId: string;
  },
  requestId: string,
): Promise<PublicAgentConnection> {
  if (!env.PAGES_WORKER) {
    throw new PagesClientError("Pages service is not configured.", 503, "unavailable");
  }
  assertSafeId(input.orgId, "orgId");
  if (input.rootPageId !== undefined && input.rootPageId !== null) {
    assertSafeId(input.rootPageId, "rootPageId");
  }

  const res = await env.PAGES_WORKER.fetch(
    `${PAGES_INTERNAL_ORIGIN}/v1/organizations/${encodeURIComponent(input.orgId)}/agent-connections`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-subject-id": actor.subjectId,
        "x-actor-subject-type": actor.subjectType,
        "x-internal-caller": INTERNAL_CALLER,
        "x-request-id": requestId,
      },
      body: JSON.stringify({
        name: input.name,
        access: input.access,
        rootPageId: input.rootPageId ?? null,
        via: "oauth",
        oauthClientId: input.oauthClientId,
      }),
    },
  );

  if (!res.ok) {
    let errBody: ApiErrorEnvelope | null = null;
    try {
      errBody = (await res.json()) as ApiErrorEnvelope;
    } catch {
      errBody = null;
    }
    throw mapHttpError(res.status, errBody, res.headers.get("retry-after"));
  }

  const json = (await res.json()) as ApiSuccessEnvelope<{ connection: PublicAgentConnection }>;
  if (!json.data?.connection) {
    throw new PagesClientError("Unexpected empty response from pages service.", 502);
  }
  return json.data.connection;
}

export class PagesClient {
  private orgSlugPromise: Promise<string | null> | null = null;

  constructor(
    private readonly env: Env,
    public readonly connection: PublicAgentConnection,
    private readonly requestId: string,
  ) {}

  private actorHeaders(includeAgentConnection = true): Record<string, string> {
    const headers: Record<string, string> = {
      "x-actor-subject-id": this.connection.userId,
      "x-actor-subject-type": "user",
      "x-request-id": this.requestId,
      "x-internal-caller": INTERNAL_CALLER,
    };
    if (includeAgentConnection) {
      headers["x-agent-connection-id"] = this.connection.id;
    }
    return headers;
  }

  private async requestPages<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (!this.env.PAGES_WORKER) {
      throw new PagesClientError("Pages service is not configured.", 503, "unavailable");
    }

    const headers = this.actorHeaders(true);
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const res = await this.env.PAGES_WORKER.fetch(`${PAGES_INTERNAL_ORIGIN}${path}`, init);

    if (!res.ok) {
      let errBody: ApiErrorEnvelope | null = null;
      try {
        errBody = (await res.json()) as ApiErrorEnvelope;
      } catch {
        errBody = null;
      }
      throw mapHttpError(res.status, errBody, res.headers.get("retry-after"));
    }

    const json = (await res.json()) as ApiSuccessEnvelope<T>;
    if (!json.data) {
      throw new PagesClientError("Unexpected empty response from pages service.", 502);
    }
    return json.data;
  }

  private orgBase(): string {
    return `/v1/organizations/${encodeURIComponent(this.connection.orgId)}`;
  }

  /** Fetch the workspace slug from membership-worker, cached for this request. */
  async getWorkspaceSlug(): Promise<string | null> {
    if (this.orgSlugPromise) return this.orgSlugPromise;

    this.orgSlugPromise = (async () => {
      if (!this.env.MEMBERSHIP_WORKER) return null;
      try {
        const res = await this.env.MEMBERSHIP_WORKER.fetch(
          `${MEMBERSHIP_INTERNAL_ORIGIN}/v1/organizations/${encodeURIComponent(this.connection.orgId)}`,
          {
            method: "GET",
            headers: this.actorHeaders(false),
          },
        );
        if (!res.ok) return null;
        const json = (await res.json()) as {
          data?: {
            slug?: string;
            organization?: { slug?: string };
          };
        };
        const slug = json.data?.organization?.slug ?? json.data?.slug;
        return typeof slug === "string" && slug.length > 0 ? slug : null;
      } catch {
        return null;
      }
    })();

    return this.orgSlugPromise;
  }

  /** Build `<APP_ORIGIN>/w/<slug>/p/<pageId>` (falls back to orgId if slug unavailable). */
  async pageUrl(pageId: string): Promise<string> {
    const origin = (this.env.APP_ORIGIN ?? "https://keeper.example.com").replace(/\/+$/, "");
    const slug = (await this.getWorkspaceSlug()) ?? this.connection.orgId;
    return `${origin}/w/${encodeURIComponent(slug)}/p/${encodeURIComponent(pageId)}`;
  }

  /** KS-3: the workspace's pages by their full text (title and body), best first, 20 a page. */
  async fullTextSearch(query: string): Promise<SearchPagesResponse> {
    const params = new URLSearchParams({ q: query });
    return this.requestPages<SearchPagesResponse>("GET", `${this.orgBase()}/search?${params.toString()}`);
  }

  /** KT-2: the teamspaces the member is in, and the open and closed ones; none for a confined connection. */
  async listTeamspaces(): Promise<ListTeamspacesResponse> {
    return this.requestPages<ListTeamspacesResponse>("GET", `${this.orgBase()}/teamspaces`);
  }

  /** KS-3: the live pages that link to a page. */
  async getBacklinks(pageId: string): Promise<BacklinksResponse> {
    assertSafeId(pageId, "pageId");
    return this.requestPages<BacklinksResponse>("GET", `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/backlinks`);
  }

  async searchPages(query: string, limit = 20): Promise<ListPagesResponse> {
    const params = new URLSearchParams();
    params.set("q", query);
    const clamped = Number.isFinite(limit) ? Math.min(Math.max(Math.round(limit), 1), 20) : 20;
    params.set("limit", String(clamped));
    return this.requestPages<ListPagesResponse>(
      "GET",
      `${this.orgBase()}/pages?${params.toString()}`,
    );
  }

  async listPages(parentId?: string): Promise<ListPagesResponse> {
    const params = new URLSearchParams();
    if (parentId !== undefined) {
      assertSafeId(parentId, "parentId");
      params.set("parent", parentId);
    }
    const qs = params.toString();
    return this.requestPages<ListPagesResponse>(
      "GET",
      `${this.orgBase()}/pages${qs ? `?${qs}` : ""}`,
    );
  }

  async getPage(pageId: string): Promise<GetPageResponse> {
    assertSafeId(pageId, "pageId");
    return this.requestPages<GetPageResponse>(
      "GET",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}`,
    );
  }

  async getPageContent(pageId: string): Promise<GetPageContentResponse> {
    assertSafeId(pageId, "pageId");
    return this.requestPages<GetPageContentResponse>(
      "GET",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/content`,
    );
  }

  /** KR-6: the page as the export route writes it (Markdown or HTML), at most `EXPORT_TEXT_MAX` characters. */
  async exportPage(pageId: string, format: "markdown" | "html"): Promise<string> {
    assertSafeId(pageId, "pageId");
    if (!this.env.PAGES_WORKER) throw new PagesClientError("Pages service is not configured.", 503, "unavailable");
    const res = await this.env.PAGES_WORKER.fetch(
      `${PAGES_INTERNAL_ORIGIN}${this.orgBase()}/pages/${encodeURIComponent(pageId)}/export?format=${format}`,
      // With the connection: pages-worker confines the agent as on every route.
      { method: "GET", headers: this.actorHeaders(true) },
    );
    if (!res.ok) {
      let errBody: ApiErrorEnvelope | null = null;
      try {
        errBody = (await res.json()) as ApiErrorEnvelope;
      } catch {
        errBody = null;
      }
      throw mapHttpError(res.status, errBody, res.headers.get("retry-after"));
    }
    const text = await res.text();
    return text.length > EXPORT_TEXT_MAX ? `${text.slice(0, EXPORT_TEXT_MAX)}\n\n[… cut at ${EXPORT_TEXT_MAX} characters]` : text;
  }

  async createPage(input: {
    title: string;
    parentId?: string;
    teamspaceId?: string;
  }): Promise<{ page: PublicPage }> {
    const payload: Record<string, unknown> = { title: input.title };
    if (input.parentId !== undefined) {
      assertSafeId(input.parentId, "parentId");
      payload.parentId = input.parentId;
    }
    if (input.teamspaceId !== undefined) payload.teamspaceId = input.teamspaceId;
    return this.requestPages<{ page: PublicPage }>(
      "POST",
      `${this.orgBase()}/pages`,
      payload,
    );
  }

  /** KR-7: copy a template (and its sub-pages) under `parentId`, or at the top. */
  async useTemplate(
    templateId: string,
    input: { parentId?: string; title?: string },
  ): Promise<UseTemplateResponse> {
    assertSafeId(templateId, "templateId");
    const payload: Record<string, unknown> = {};
    if (input.parentId !== undefined) {
      assertSafeId(input.parentId, "parentId");
      payload.parentId = input.parentId;
    }
    if (input.title !== undefined) payload.title = input.title;
    return this.requestPages<UseTemplateResponse>(
      "POST",
      `${this.orgBase()}/templates/${encodeURIComponent(templateId)}/use`,
      payload,
    );
  }

  async appendBlocks(
    pageId: string,
    blocks: readonly MarkdownBlock[],
    afterBlockId?: string,
  ): Promise<AppendBlocksResponse> {
    assertSafeId(pageId, "pageId");
    const payload: Record<string, unknown> = { blocks };
    if (afterBlockId !== undefined) {
      assertSafeId(afterBlockId, "afterBlockId");
      payload.afterBlockId = afterBlockId;
    }
    return this.requestPages<AppendBlocksResponse>(
      "POST",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/blocks`,
      payload,
    );
  }

  async replaceBlock(
    pageId: string,
    blockId: string,
    block: MarkdownBlock,
  ): Promise<UpdateBlockResponse> {
    assertSafeId(pageId, "pageId");
    assertSafeId(blockId, "blockId");
    return this.requestPages<UpdateBlockResponse>(
      "PATCH",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/blocks/${encodeURIComponent(blockId)}`,
      { block },
    );
  }

  async deleteBlock(pageId: string, blockId: string): Promise<DeleteBlockResponse> {
    assertSafeId(pageId, "pageId");
    assertSafeId(blockId, "blockId");
    return this.requestPages<DeleteBlockResponse>(
      "DELETE",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/blocks/${encodeURIComponent(blockId)}`,
    );
  }

  async movePage(
    pageId: string,
    parentId: string | null,
    afterId?: string,
  ): Promise<{ page: PublicPage }> {
    assertSafeId(pageId, "pageId");
    if (parentId !== null) {
      assertSafeId(parentId, "parentId");
    }
    const payload: Record<string, unknown> = { parentId };
    if (afterId !== undefined) {
      assertSafeId(afterId, "afterId");
      payload.afterId = afterId;
    }
    return this.requestPages<{ page: PublicPage }>(
      "PATCH",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}`,
      payload,
    );
  }

  // --- KS-8: share_page (pages-worker allows it only for mcp-worker, on a
  // write connection whose member holds full access to the page) ---

  async sharePage(
    pageId: string,
    principal: { email: string } | { userId: string },
    role: "view" | "comment" | "edit",
  ): Promise<PutGrantResponse> {
    assertSafeId(pageId, "pageId");
    if ("userId" in principal) assertSafeId(principal.userId, "userId");
    return this.requestPages<PutGrantResponse>(
      "PUT",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/grants`,
      { principal, role },
    );
  }

  // --- KC-11: history and comments (pages-worker enforces scope and access) ---

  async listVersions(pageId: string, cursor?: string): Promise<ListPageVersionsResponse> {
    assertSafeId(pageId, "pageId");
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.requestPages<ListPageVersionsResponse>(
      "GET",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/versions${query}`,
    );
  }

  async restoreVersion(pageId: string, versionId: string): Promise<RestorePageVersionResponse> {
    assertSafeId(pageId, "pageId");
    assertSafeId(versionId, "versionId");
    return this.requestPages<RestorePageVersionResponse>(
      "POST",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}/restore`,
    );
  }

  async listComments(pageId: string, state: "open" | "resolved" | "all"): Promise<ListCommentsResponse> {
    assertSafeId(pageId, "pageId");
    return this.requestPages<ListCommentsResponse>(
      "GET",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/comments?state=${state}`,
    );
  }

  async addComment(pageId: string, body: CreateCommentRequest): Promise<CommentResponse> {
    assertSafeId(pageId, "pageId");
    return this.requestPages<CommentResponse>("POST", `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/comments`, body);
  }

  async resolveComment(pageId: string, threadId: string, resolved: boolean): Promise<UpdateCommentResponse> {
    assertSafeId(pageId, "pageId");
    assertSafeId(threadId, "threadId");
    return this.requestPages<UpdateCommentResponse>(
      "PATCH",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}/comments/${encodeURIComponent(threadId)}`,
      { resolved },
    );
  }

  // --- KD-12: databases ---

  async getDatabase(databaseId: string): Promise<{ database: PublicDatabase }> {
    assertSafeId(databaseId, "databaseId");
    return this.requestPages("GET", `${this.orgBase()}/databases/${encodeURIComponent(databaseId)}`);
  }

  /** KE-8: people or companies by name, address or domain, with what is known of them. */
  async findKnown(role: "people" | "companies", q: string): Promise<FindKnownResponse> {
    return this.requestPages("GET", `${this.orgBase()}/knowledge/find?role=${role}&q=${encodeURIComponent(q)}`);
  }

  async queryDatabase(databaseId: string, body: QueryDatabaseRequest): Promise<QueryDatabaseResponse> {
    assertSafeId(databaseId, "databaseId");
    return this.requestPages("POST", `${this.orgBase()}/databases/${encodeURIComponent(databaseId)}/query`, body);
  }

  /** KA-4: grouped counts and sums. */
  async aggregateDatabase(databaseId: string, body: AggregateRequest): Promise<AggregateResponse> {
    assertSafeId(databaseId, "databaseId");
    return this.requestPages("POST", `${this.orgBase()}/databases/${encodeURIComponent(databaseId)}/aggregate`, body);
  }

  async createRow(
    databaseId: string,
    body: { title?: string; values?: Record<string, PropertyValue> },
  ): Promise<{ page: PublicPage; values: Record<string, PropertyValue> }> {
    assertSafeId(databaseId, "databaseId");
    return this.requestPages("POST", `${this.orgBase()}/databases/${encodeURIComponent(databaseId)}/rows`, body);
  }

  async updateValues(rowId: string, values: Record<string, PropertyValue>): Promise<{ id: string; values: Record<string, PropertyValue> }> {
    assertSafeId(rowId, "rowId");
    return this.requestPages("PATCH", `${this.orgBase()}/pages/${encodeURIComponent(rowId)}/values`, values);
  }

  async createProperty(
    databaseId: string,
    body: { name: string; type: PropertyType; config?: PropertyConfig | CreateRelationConfig },
  ): Promise<{ property: PublicProperty; reverseProperty?: PublicProperty | null }> {
    assertSafeId(databaseId, "databaseId");
    return this.requestPages("POST", `${this.orgBase()}/databases/${encodeURIComponent(databaseId)}/properties`, body);
  }

  async trashPage(pageId: string): Promise<TrashPageResponse> {
    assertSafeId(pageId, "pageId");
    return this.requestPages<TrashPageResponse>(
      "DELETE",
      `${this.orgBase()}/pages/${encodeURIComponent(pageId)}`,
    );
  }
}
