import type {
  AppendMarkdownRequest,
  AppendMarkdownResponse,
  GetPageMarkdownResponse,
  DeletePublicLinkResponse,
  PublicLinkResponse,
  AccessRole,
  DeleteGrantResponse,
  GetPageAccessResponse,
  GrantPrincipal,
  PageRestrictionResponse,
  PutGrantResponse,
  ReclaimPageResponse,
  RestrictedPagesResponse,
  BacklinksResponse,
  SearchPagesResponse,
  CreatePageRequest,
  CreatePageResponse,
  DeleteFavoriteResponse,
  GetFileResponse,
  GetPageDocResponse,
  GetPageResponse,
  LinkPreviewResponse,
  ListFavoritesResponse,
  ListPageBlocksResponse,
  LibrarySort,
  ListLibraryResponse,
  ListPagesResponse,
  ListRecentsResponse,
  ListTrashResponse,
  CreateRoomTicketRequest,
  CommentResponse,
  CreateCommentRequest,
  GetPageVersionResponse,
  ListInboxResponse,
  UpdateInboxItemRequest,
  UpdateInboxItemResponse,
  ListCommentsResponse,
  UpdateCommentResponse,
  ListPageVersionsResponse,
  MergePageDocRequest,
  CreateSyncedBlockRequest,
  CreateSyncedBlockResponse,
  GetSyncedBlockResponse,
  GetSyncedDocResponse,
  MergeSyncedDocRequest,
  MergeSyncedDocResponse,
  ResolveEmbedResponse,
  ListRemindersResponse,
  PublicPageVersion,
  RestorePageVersionResponse,
  MergePageDocResponse,
  PublicLibraryPage,
  PublicPage,
  PurgePageResponse,
  PutFavoriteResponse,
  RestorePageResponse,
  RoomTicketResponse,
  SeedPageDocResponse,
  TrashPageResponse,
  UpdatePageRequest,
  UpdatePageResponse,
  UploadFileResponse,
} from "@saas/contracts/pages";

import { base64ToBytes, bytesToBase64 } from "./base64.js";
import type { RequestOptions, Transport } from "./transport.js";

/** Query for {@link PagesClient.list}. */
export interface ListPagesQuery {
  /**
   * The page whose children to list. Omit it, or pass `null` or `"root"`, for
   * the top level.
   */
  parent?: string | null;
  /** KT-2: only this teamspace's top level (`prj_…`), or with null the workspace section's. With no `parent`. */
  teamspace?: string | null;
  /**
   * KG-33: `"filed"` leaves out the meetings at the top of the workspace
   * section, and marks every page listed that holds a meeting (`meeting`).
   */
  meetings?: "filed";
  /** Page size (server default 50, at most 100). */
  limit?: number;
  /** Opaque continuation cursor: a previous call's `nextCursor`. */
  cursor?: string;
}

/** Query for {@link PagesClient.listTrash}. */
export interface ListTrashQuery {
  limit?: number;
  cursor?: string;
}

/** Query for {@link PagesClient.listVersions} (KC-4). */
export interface ListVersionsQuery {
  /** 1–100; the server's default is 50. */
  limit?: number;
  cursor?: string;
}

/** A version with its document, as {@link PagesClient.getVersion} returns it. */
export interface PageVersionWithState {
  version: PublicPageVersion;
  /** The version's whole Yjs document: `Y.applyUpdate(doc, state)` into a fresh doc to preview it. */
  state: Uint8Array;
}

/** Query for {@link PagesClient.listRecents}. */
export interface ListRecentsQuery {
  /** How many to return (server default 20). */
  limit?: number;
}

/**
 * One page of pages, with the server's continuation cursor (`meta.cursor`).
 * `nextCursor` is `null` when there is nothing more; otherwise pass it back
 * as `query.cursor`.
 */
/** Query for {@link PagesClient.library} (KG-23). */
export interface LibraryQuery {
  /** `edited` (newest first, the default) or `title` (A to Z). */
  sort?: LibrarySort;
  /** Only pages the caller created. */
  mine?: boolean;
  /** Only pages under (or being) this top-level page. */
  root?: string;
  /** Page size (server default 50, at most 100). */
  limit?: number;
  cursor?: string;
}

export interface LibraryPageResult {
  pages: PublicLibraryPage[];
  nextCursor: string | null;
}

export interface PagesPage {
  pages: PublicPage[];
  nextCursor: string | null;
}

/** A page's document as {@link PagesClient.getDoc} returns it. */
export interface PageDoc {
  /** The whole Yjs document as one state update: `Y.applyUpdate(doc, state)`. */
  state: Uint8Array;
  /** Bumps by one on every merge that changes the document; 0 = none stored. */
  seq: number;
  /**
   * The highest editor schema version that wrote the document (KB-1). An app
   * whose own version is lower must open the page read-only.
   */
  schemaVersion: number;
}

/** What {@link PagesClient.saveDoc} sends. */
export interface SaveDocInput {
  /** A Yjs update (v1 encoding), e.g. `Y.encodeStateAsUpdate(doc, lastSyncedVector)`. */
  update: Uint8Array;
  /**
   * The caller's state vector AFTER its own changes
   * (`Y.encodeStateVector(doc)`). With it the answer holds only what the
   * caller lacks; without it, the whole document.
   */
  stateVector?: Uint8Array;
  /**
   * The sending app's editor schema version (`BLOCKS_SCHEMA_VERSION` of
   * `@saas/blocks`, KB-1). Without it the server takes version 1. A save
   * from a version lower than the document's fails with `SchemaTooNewError`.
   */
  schemaVersion?: number;
  /** KC-13: a save the person asked for (Cmd-S): a history checkpoint of its own. */
  checkpoint?: boolean;
}

/** What {@link PagesClient.saveDoc} returns. */
export interface SavedDoc {
  seq: number;
  /** What the caller lacks, as a Yjs update. Applying it is idempotent. */
  update: Uint8Array;
}

/**
 * Options for a document save. There is no `idempotencyKey`: merging a Yjs
 * update twice changes nothing, so a save is retried by sending it again, and
 * the edge ignores the header on this route.
 */
export type SaveDocOptions = Omit<RequestOptions, "idempotencyKey">;

/** Options for {@link PagesClient.uploadFile}. */
export interface UploadFileOptions extends Omit<RequestOptions, "idempotencyKey"> {
  /** Overrides `file.name` (default `"untitled"` for Blobs/Uint8Arrays). */
  name?: string;
  /** Overrides `file.type` (default `"application/octet-stream"`). */
  mime?: string;
}

/**
 * Pages resource client: the page tree, each page's document and block
 * projection, the trash, and the caller's own favorites and recents.
 *
 * Org-scoped: every method takes `orgId` (`org_…`) first. Maps to
 * `apps/pages-worker` through the api-edge `pages-facade`.
 *
 * Errors beyond the baseline's: `PageInTrashError` (409 `page_in_trash`),
 * `PageCycleError` (409 `page_cycle`) and `DocTooLargeError` (413
 * `doc_too_large`). A missing page and a page the caller may not see both
 * answer the baseline's `NotFoundError`, with one body.
 */
export class PagesClient {
  constructor(private readonly transport: Transport) {}

  // -------------------------------------------------------------------------
  // The tree
  // -------------------------------------------------------------------------

  /**
   * POST /v1/organizations/:orgId/pages
   *
   * Pass `idempotencyKey` in `opts` for safe retry semantics.
   *
   * `body.id` (KN-1) creates the page with an id the caller chose: a v4 UUID
   * as `pg_<32 hex>` (`isClientPageId` in `@saas/contracts/pages`), else
   * `ValidationError`. Sending the same create again resolves with the page
   * that exists (the server answers 200, not 201); the same id with another
   * parent or title, in the trash, or taken elsewhere rejects with
   * `ConflictError`.
   */
  create(
    orgId: string,
    body: CreatePageRequest = {},
    opts: RequestOptions = {},
  ): Promise<CreatePageResponse> {
    return this.transport.request<CreatePageResponse>(
      { method: "POST", path: `${orgPath(orgId)}/pages`, body },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/pages?parent=<pageId|root>
   *
   * One page's children in sidebar order (each with `hasChildren`), or the
   * top level. Cursor-paged: see {@link PagesPage}.
   */
  /** Every page the caller can open, flat and sorted: the library (KG-23). */
  async library(orgId: string, query: LibraryQuery = {}, opts: RequestOptions = {}): Promise<LibraryPageResult> {
    const params: Record<string, string | number | undefined> = { all: "1" };
    if (query.sort !== undefined) params.sort = query.sort;
    if (query.mine) params.mine = "1";
    if (query.root !== undefined) params.root = query.root;
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    const { data, meta } = await this.transport.requestWithEnvelope<ListLibraryResponse>(
      { method: "GET", path: `${orgPath(orgId)}/pages`, query: params },
      opts,
    );
    return { pages: data.pages, nextCursor: meta.cursor ?? null };
  }

  async list(
    orgId: string,
    query: ListPagesQuery = {},
    opts: RequestOptions = {},
  ): Promise<PagesPage> {
    const params: Record<string, string | number | undefined> = {};
    if (query.parent !== undefined) params.parent = query.parent ?? "root";
    if (query.teamspace !== undefined) params.teamspace = query.teamspace ?? "none";
    if (query.meetings !== undefined) params.meetings = query.meetings;
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    const { data, meta } = await this.transport.requestWithEnvelope<ListPagesResponse>(
      { method: "GET", path: `${orgPath(orgId)}/pages`, query: params },
      opts,
    );
    return { pages: data.pages, nextCursor: meta.cursor ?? null };
  }

  /**
   * GET /v1/organizations/:orgId/pages/:pageId
   *
   * The page and its breadcrumb. For a person this also records the visit
   * that {@link listRecents} reads.
   */
  get(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<GetPageResponse> {
    return this.transport.request<GetPageResponse>(
      { method: "GET", path: pagePath(orgId, pageId) },
      opts,
    );
  }

  /**
   * PATCH /v1/organizations/:orgId/pages/:pageId
   *
   * Rename, re-decorate, move (`parentId`) or reorder (`afterId` /
   * `beforeId`). Throws `PageCycleError` for a move under the page itself or
   * one of its descendants, `PageInTrashError` for a page in the trash.
   */
  update(
    orgId: string,
    pageId: string,
    body: UpdatePageRequest,
    opts: RequestOptions = {},
  ): Promise<UpdatePageResponse> {
    return this.transport.request<UpdatePageResponse>(
      { method: "PATCH", path: pagePath(orgId, pageId), body },
      opts,
    );
  }

  /**
   * DELETE /v1/organizations/:orgId/pages/:pageId
   *
   * Moves the page and its live descendants to the trash.
   */
  trash(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<TrashPageResponse> {
    return this.transport.request<TrashPageResponse>(
      { method: "DELETE", path: pagePath(orgId, pageId) },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/restore
   *
   * Brings back exactly what that trashing took. Only the page that was
   * trashed can be restored — for a page that went with an enclosing one,
   * `PageInTrashError.trashedRoot` names the page to restore instead.
   */
  restore(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<RestorePageResponse> {
    return this.transport.request<RestorePageResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/restore` },
      opts,
    );
  }

  /**
   * DELETE /v1/organizations/:orgId/pages/:pageId?permanent=1
   *
   * Deletes a page that is in the trash, with its subtree, for good. A page
   * that is not in the trash answers `ConflictError`.
   */
  purge(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PurgePageResponse> {
    return this.transport.request<PurgePageResponse>(
      { method: "DELETE", path: pagePath(orgId, pageId), query: { permanent: 1 } },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/trash — trashed roots, newest first. */
  async listTrash(
    orgId: string,
    query: ListTrashQuery = {},
    opts: RequestOptions = {},
  ): Promise<PagesPage> {
    const params: Record<string, string | number | undefined> = {};
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    const { data, meta } = await this.transport.requestWithEnvelope<ListTrashResponse>(
      { method: "GET", path: `${orgPath(orgId)}/trash`, query: params },
      opts,
    );
    return { pages: data.pages, nextCursor: meta.cursor ?? null };
  }

  // -------------------------------------------------------------------------
  // The document
  // -------------------------------------------------------------------------

  /**
   * GET /v1/organizations/:orgId/pages/:pageId/doc
   *
   * The whole document as bytes, ready for `Y.applyUpdate`.
   */
  async getDoc(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PageDoc> {
    const raw = await this.getDocRaw(orgId, pageId, opts);
    // A server from before KB-1 sends no version: its documents are all version 1.
    return { state: base64ToBytes(raw.state), seq: raw.seq, schemaVersion: raw.schemaVersion ?? 1 };
  }

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/room-ticket (KC-2)
   *
   * A single-use, 60-second ticket for the page's live room. Open the socket
   * at `apiOrigin + url + "?ticket=" + ticket` from the app's origin; ask for a
   * new ticket on every reconnect. 404 when the page cannot be opened.
   */
  createRoomTicket(
    orgId: string,
    pageId: string,
    body: CreateRoomTicketRequest = {},
    opts: RequestOptions = {},
  ): Promise<RoomTicketResponse> {
    return this.transport.request<RoomTicketResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/room-ticket`, body },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/pages/:pageId/versions (KC-4)
   *
   * The page's versions, newest first, with who wrote each and why. Pass
   * `nextCursor` back as `cursor` for older ones.
   */
  listVersions(
    orgId: string,
    pageId: string,
    query: ListVersionsQuery = {},
    opts: RequestOptions = {},
  ): Promise<ListPageVersionsResponse> {
    const params: Record<string, string | number | undefined> = {};
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    return this.transport.request<ListPageVersionsResponse>(
      { method: "GET", path: `${pagePath(orgId, pageId)}/versions`, query: params },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/pages/:pageId/versions/:versionId (KC-4): one version and its document. */
  async getVersion(
    orgId: string,
    pageId: string,
    versionId: string,
    opts: RequestOptions = {},
  ): Promise<PageVersionWithState> {
    const raw = await this.transport.request<GetPageVersionResponse>(
      { method: "GET", path: `${pagePath(orgId, pageId)}/versions/${encodeURIComponent(versionId)}` },
      opts,
    );
    return { version: raw.version, state: base64ToBytes(raw.state) };
  }

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/versions/:versionId/restore (KC-4)
   *
   * Make the page that version's content. The restore is a version itself,
   * and the state just before it is kept, so it can be undone. Open editors
   * receive it through the live room or their next pull.
   */
  restoreVersion(
    orgId: string,
    pageId: string,
    versionId: string,
    opts: RequestOptions = {},
  ): Promise<RestorePageVersionResponse> {
    return this.transport.request<RestorePageVersionResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/versions/${encodeURIComponent(versionId)}/restore` },
      opts,
    );
  }

  /**
   * KS-2: the workspace's pages by their full text, best first, 20 at a time.
   * Each result's snippet marks the matched words with SEARCH_MARK_START and
   * SEARCH_MARK_END (never HTML); `blockId` is the block to open the page at.
   */
  search(orgId: string, q: string, cursor?: string, opts: RequestOptions = {}): Promise<SearchPagesResponse> {
    return this.transport.request<SearchPagesResponse>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/search`, query: { q, ...(cursor ? { cursor } : {}) } },
      opts,
    );
  }

  /**
   * KG-32: the same search over meetings' pages only: the best 20, and
   * `nextCursor` is always null.
   */
  searchMeetings(orgId: string, q: string, opts: RequestOptions = {}): Promise<SearchPagesResponse> {
    return this.transport.request<SearchPagesResponse>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/search`, query: { q, only: "meetings" } },
      opts,
    );
  }

  /** KG-33: the same search over pages the caller may change, best first: the first 20. */
  searchEditable(orgId: string, q: string, opts: RequestOptions = {}): Promise<SearchPagesResponse> {
    return this.transport.request<SearchPagesResponse>(
      { method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/search`, query: { q, can: "edit" } },
      opts,
    );
  }

  /** KS-2: the live pages that link to this one. */
  backlinks(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<BacklinksResponse> {
    return this.transport.request<BacklinksResponse>({ method: "GET", path: `${pagePath(orgId, pageId)}/backlinks` }, opts);
  }

  /**
   * KS-7: who has access to the page and why, the caller's level, and the
   * nearest restriction at or above it.
   */
  access(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<GetPageAccessResponse> {
    return this.transport.request<GetPageAccessResponse>({ method: "GET", path: `${pagePath(orgId, pageId)}/access` }, opts);
  }

  /**
   * KS-7: give a person (`{ userId }`), an email (`{ email }`, a guest) or the
   * workspace (`{ workspace: true }`) a role on the page, or change theirs.
   * Needs full access. An email grant sends the page.shared email.
   */
  grant(orgId: string, pageId: string, principal: GrantPrincipal, role: AccessRole, opts: RequestOptions & { onlyRaise?: boolean } = {}): Promise<PutGrantResponse> {
    const { onlyRaise, ...rest } = opts;
    return this.transport.request<PutGrantResponse>(
      { method: "PUT", path: `${pagePath(orgId, pageId)}/grants`, body: { principal, role, ...(onlyRaise ? { onlyRaise } : {}) } },
      rest,
    );
  }

  /** KS-7: remove a grant that sits on this page. Needs full access. */
  revokeGrant(orgId: string, pageId: string, grantId: string, opts: RequestOptions = {}): Promise<DeleteGrantResponse> {
    return this.transport.request<DeleteGrantResponse>(
      { method: "DELETE", path: `${pagePath(orgId, pageId)}/grants/${encodeURIComponent(grantId)}` },
      opts,
    );
  }

  /**
   * KS-7: stop the page inheriting access from above. The caller keeps full
   * access through a grant written in the same batch.
   */
  restrict(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PageRestrictionResponse> {
    return this.transport.request<PageRestrictionResponse>({ method: "PUT", path: `${pagePath(orgId, pageId)}/restriction` }, opts);
  }

  /** KS-7: let the page inherit access from above again. */
  unrestrict(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PageRestrictionResponse> {
    return this.transport.request<PageRestrictionResponse>({ method: "DELETE", path: `${pagePath(orgId, pageId)}/restriction` }, opts);
  }

  /** KS-9: the page's public link, or `publicLink: null` when it is not published. */
  publicLink(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PublicLinkResponse> {
    return this.transport.request<PublicLinkResponse>({ method: "GET", path: `${pagePath(orgId, pageId)}/public-link` }, opts);
  }

  /**
   * KS-9: publish the page to the web (full access), or change whether search
   * engines may index it. The slug stays the same once made.
   */
  publish(orgId: string, pageId: string, options: { indexable?: boolean } = {}, opts: RequestOptions = {}): Promise<PublicLinkResponse> {
    return this.transport.request<PublicLinkResponse>({ method: "PUT", path: `${pagePath(orgId, pageId)}/public-link`, body: options }, opts);
  }

  /** KS-9: take the page off the web. */
  unpublish(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<DeletePublicLinkResponse> {
    return this.transport.request<DeletePublicLinkResponse>({ method: "DELETE", path: `${pagePath(orgId, pageId)}/public-link` }, opts);
  }

  /** KS-7: an owner takes full access to a restricted page no one holds full on. */
  reclaim(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<ReclaimPageResponse> {
    return this.transport.request<ReclaimPageResponse>({ method: "POST", path: `${pagePath(orgId, pageId)}/access/reclaim` }, opts);
  }

  /** KS-7: owners — restricted pages with no full holder left in the workspace. */
  restrictedPages(orgId: string, opts: RequestOptions = {}): Promise<RestrictedPagesResponse> {
    return this.transport.request<RestrictedPagesResponse>({ method: "GET", path: `${orgPath(orgId)}/restricted-pages` }, opts);
  }

  /**
   * GET /v1/organizations/:orgId/pages/:pageId/comments (KC-6)
   *
   * The page's comment threads in the order they were started, each with its
   * comments in order. `state` is `open` (default), `resolved` or `all`.
   */
  listComments(
    orgId: string,
    pageId: string,
    state: "open" | "resolved" | "all" = "open",
    opts: RequestOptions = {},
  ): Promise<ListCommentsResponse> {
    return this.transport.request<ListCommentsResponse>(
      { method: "GET", path: `${pagePath(orgId, pageId)}/comments`, query: { state } },
      opts,
    );
  }

  /** POST …/comments (KC-6): a new thread on `blockId`, or a reply when `threadId` is given. */
  addComment(orgId: string, pageId: string, body: CreateCommentRequest, opts: RequestOptions = {}): Promise<CommentResponse> {
    return this.transport.request<CommentResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/comments`, body },
      opts,
    );
  }

  /** PATCH …/comments/:commentId (KC-6): new words, by the author only. */
  editComment(
    orgId: string,
    pageId: string,
    commentId: string,
    text: string,
    opts: RequestOptions = {},
  ): Promise<UpdateCommentResponse> {
    return this.transport.request<UpdateCommentResponse>(
      { method: "PATCH", path: `${pagePath(orgId, pageId)}/comments/${encodeURIComponent(commentId)}`, body: { body: text } },
      opts,
    );
  }

  /** PATCH …/comments/:threadId (KC-6): resolve (or, with false, reopen) a thread through its first comment. */
  resolveComment(
    orgId: string,
    pageId: string,
    threadId: string,
    resolved = true,
    opts: RequestOptions = {},
  ): Promise<UpdateCommentResponse> {
    return this.transport.request<UpdateCommentResponse>(
      { method: "PATCH", path: `${pagePath(orgId, pageId)}/comments/${encodeURIComponent(threadId)}`, body: { resolved } },
      opts,
    );
  }

  /** DELETE …/comments/:commentId (KC-6): by its author, or an owner or admin; the comment stays as "deleted". */
  deleteComment(orgId: string, pageId: string, commentId: string, opts: RequestOptions = {}): Promise<CommentResponse> {
    return this.transport.request<CommentResponse>(
      { method: "DELETE", path: `${pagePath(orgId, pageId)}/comments/${encodeURIComponent(commentId)}` },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/pages?q= (KM-3, used by KC-8's `@` menu)
   *
   * Pages whose title holds `q`, case-insensitive, at most `limit` (1–20,
   * default 20). An empty `q` answers none.
   */
  async searchTitles(orgId: string, q: string, limit = 20, opts: RequestOptions = {}): Promise<PublicPage[]> {
    const res = await this.transport.request<{ pages: PublicPage[] }>(
      { method: "GET", path: `${orgPath(orgId)}/pages`, query: { q, limit } },
      opts,
    );
    return res.pages;
  }

  /**
   * GET /v1/organizations/:orgId/inbox (KC-9): the signed-in member's own
   * items, newest first, 50 a page, and their unread count. `filter` is
   * `unread` (default), `all` (not archived) or `archived`.
   */
  listInbox(
    orgId: string,
    query: { filter?: "unread" | "all" | "archived"; cursor?: string } = {},
    opts: RequestOptions = {},
  ): Promise<ListInboxResponse> {
    const params: Record<string, string | undefined> = {};
    if (query.filter) params.filter = query.filter;
    if (query.cursor) params.cursor = query.cursor;
    return this.transport.request<ListInboxResponse>({ method: "GET", path: `${orgPath(orgId)}/inbox`, query: params }, opts);
  }

  /** PATCH /v1/organizations/:orgId/inbox/:itemId (KC-9): mark one of your items read or archived (or not). */
  updateInboxItem(
    orgId: string,
    itemId: string,
    body: UpdateInboxItemRequest,
    opts: RequestOptions = {},
  ): Promise<UpdateInboxItemResponse> {
    return this.transport.request<UpdateInboxItemResponse>(
      { method: "PATCH", path: `${orgPath(orgId)}/inbox/${encodeURIComponent(itemId)}`, body },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/inbox/read-all (KC-9). */
  readAllInbox(orgId: string, opts: RequestOptions = {}): Promise<{ read: number; unreadCount: number }> {
    return this.transport.request<{ read: number; unreadCount: number }>(
      { method: "POST", path: `${orgPath(orgId)}/inbox/read-all` },
      opts,
    );
  }

  /** {@link getDoc} with the wire shape: `state` stays base64. */
  getDocRaw(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<GetPageDocResponse> {
    return this.transport.request<GetPageDocResponse>(
      { method: "GET", path: `${pagePath(orgId, pageId)}/doc` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/doc
   *
   * Merge a Yjs update into the page's document, and pull what others wrote:
   * apply the returned `update` to the local document. One call is both the
   * save and the pull.
   *
   * Errors to branch on:
   * - `ConflictError` (409 `conflict`): the page was being written by others
   *   and the server gave up merging. Nothing was lost — send the same update
   *   again.
   * - `DocTooLargeError` (413 `doc_too_large`): the merged document would
   *   exceed `maxBytes`. Retrying cannot help; stop saving and tell the user.
   * - `PageInTrashError` (409 `page_in_trash`): the page is read-only until
   *   it is restored.
   * - `SchemaTooNewError` (409 `schema_too_new`): the page was written by an
   *   app with a newer editor schema than `input.schemaVersion`. Nothing was
   *   merged; stop editing and reload the app.
   * - `RateLimitError` (429): wait `retryAfterSeconds`, then send again.
   */
  async saveDoc(
    orgId: string,
    pageId: string,
    input: SaveDocInput,
    opts: SaveDocOptions = {},
  ): Promise<SavedDoc> {
    const body: MergePageDocRequest = { update: bytesToBase64(input.update) };
    if (input.stateVector !== undefined) body.stateVector = bytesToBase64(input.stateVector);
    if (input.schemaVersion !== undefined) body.schemaVersion = input.schemaVersion;
    if (input.checkpoint) body.checkpoint = true;
    const raw = await this.saveDocRaw(orgId, pageId, body, opts);
    return { seq: raw.seq, update: base64ToBytes(raw.update) };
  }

  /**
   * Pull what others wrote without saving anything: a {@link saveDoc} of an
   * empty update. Pass `Y.encodeStateVector(doc)` to get only what the local
   * document lacks; without it the answer is the whole document.
   *
   * It is a POST to the document route, so it needs the right to edit the
   * page and counts as a document save for rate limiting. A caller that may
   * only read uses {@link getDoc}.
   */
  pullDoc(
    orgId: string,
    pageId: string,
    stateVector?: Uint8Array,
    opts: SaveDocOptions = {},
    schemaVersion?: number,
  ): Promise<SavedDoc> {
    const input: SaveDocInput = { update: EMPTY_YJS_UPDATE };
    if (stateVector !== undefined) input.stateVector = stateVector;
    if (schemaVersion !== undefined) input.schemaVersion = schemaVersion;
    return this.saveDoc(orgId, pageId, input, opts);
  }

  /** {@link saveDoc} with the wire shape: `update` and `stateVector` stay base64. */
  saveDocRaw(
    orgId: string,
    pageId: string,
    body: MergePageDocRequest,
    opts: SaveDocOptions = {},
  ): Promise<MergePageDocResponse> {
    return this.transport.request<MergePageDocResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/doc`, body },
      withoutIdempotencyKey(opts),
    );
  }

  /**
   * GET /v1/organizations/:orgId/pages/:pageId/blocks
   *
   * The document's blocks, flattened in document order, with the `seq` they
   * were projected from.
   */
  getBlocks(
    orgId: string,
    pageId: string,
    opts: RequestOptions = {},
  ): Promise<ListPageBlocksResponse> {
    return this.transport.request<ListPageBlocksResponse>(
      { method: "GET", path: `${pagePath(orgId, pageId)}/blocks` },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/embeds/resolve?url= (KB-5)
   *
   * What a link embeds as, with the provider's title and a frame height.
   * Fails with `not_embeddable` (422) for a link off the allow-list.
   */
  resolveEmbed(orgId: string, url: string, opts: RequestOptions = {}): Promise<ResolveEmbedResponse> {
    return this.transport.request<ResolveEmbedResponse>(
      { method: "GET", path: `${orgPath(orgId)}/embeds/resolve?url=${encodeURIComponent(url)}` },
      opts,
    );
  }

  /** GET …/reminders?mine=1 (KB-7): the caller's scheduled reminders, soonest first. */
  listMyReminders(orgId: string, opts: RequestOptions = {}): Promise<ListRemindersResponse> {
    return this.transport.request<ListRemindersResponse>({ method: "GET", path: `${orgPath(orgId)}/reminders?mine=1` }, opts);
  }

  // -------------------------------------------------------------------------
  // Synced blocks (keeper-blocks KB-4)
  // -------------------------------------------------------------------------

  /**
   * POST /v1/organizations/:orgId/synced-blocks
   *
   * Make a synced block on `originPageId` (edit access needed), with `blocks`
   * as its first content or one empty paragraph. Put it in a page as a
   * `syncedBlock` block whose `syncedId` is the answer's id.
   */
  createSyncedBlock(orgId: string, body: CreateSyncedBlockRequest, opts: RequestOptions = {}): Promise<CreateSyncedBlockResponse> {
    return this.transport.request<CreateSyncedBlockResponse>(
      { method: "POST", path: `${orgPath(orgId)}/synced-blocks`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/synced-blocks/:id — the block and the pages showing it that the caller may open. */
  getSyncedBlock(orgId: string, syncedId: string, opts: RequestOptions = {}): Promise<GetSyncedBlockResponse> {
    return this.transport.request<GetSyncedBlockResponse>(
      { method: "GET", path: syncedPath(orgId, syncedId) },
      opts,
    );
  }

  /** GET …/synced-blocks/:id/doc — a synced block's document, as {@link getDoc} gives a page's. */
  async getSyncedDoc(orgId: string, syncedId: string, opts: RequestOptions = {}): Promise<PageDoc> {
    const raw = await this.transport.request<GetSyncedDocResponse>(
      { method: "GET", path: `${syncedPath(orgId, syncedId)}/doc` },
      opts,
    );
    return { state: base64ToBytes(raw.state), seq: raw.seq, schemaVersion: raw.schemaVersion ?? 1 };
  }

  /** POST …/synced-blocks/:id/doc — merge into a synced block's document, as {@link saveDoc} does a page's. */
  async saveSyncedDoc(
    orgId: string,
    syncedId: string,
    input: Omit<SaveDocInput, "checkpoint">,
    opts: SaveDocOptions = {},
  ): Promise<SavedDoc> {
    const body: MergeSyncedDocRequest = { update: bytesToBase64(input.update) };
    if (input.stateVector !== undefined) body.stateVector = bytesToBase64(input.stateVector);
    if (input.schemaVersion !== undefined) body.schemaVersion = input.schemaVersion;
    const raw = await this.transport.request<MergeSyncedDocResponse>(
      { method: "POST", path: `${syncedPath(orgId, syncedId)}/doc`, body },
      withoutIdempotencyKey(opts),
    );
    return { seq: raw.seq, update: base64ToBytes(raw.update) };
  }

  /** What others wrote to a synced document, without saving anything (an empty {@link saveSyncedDoc}). */
  pullSyncedDoc(
    orgId: string,
    syncedId: string,
    stateVector?: Uint8Array,
    opts: SaveDocOptions = {},
    schemaVersion?: number,
  ): Promise<SavedDoc> {
    const input: Omit<SaveDocInput, "checkpoint"> = { update: EMPTY_YJS_UPDATE };
    if (stateVector !== undefined) input.stateVector = stateVector;
    if (schemaVersion !== undefined) input.schemaVersion = schemaVersion;
    return this.saveSyncedDoc(orgId, syncedId, input, opts);
  }

  // -------------------------------------------------------------------------
  // Favorites and recents — the caller's own
  // -------------------------------------------------------------------------

  /** GET /v1/organizations/:orgId/favorites */
  listFavorites(orgId: string, opts: RequestOptions = {}): Promise<ListFavoritesResponse> {
    return this.transport.request<ListFavoritesResponse>(
      { method: "GET", path: `${orgPath(orgId)}/favorites` },
      opts,
    );
  }

  /**
   * PUT /v1/organizations/:orgId/favorites/:pageId
   *
   * Idempotent: a page that is already a favorite keeps its place.
   */
  addFavorite(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PutFavoriteResponse> {
    return this.transport.request<PutFavoriteResponse>(
      { method: "PUT", path: favoritePath(orgId, pageId) },
      opts,
    );
  }

  /**
   * DELETE /v1/organizations/:orgId/favorites/:pageId
   *
   * Idempotent: `removed` is false when the page was not a favorite.
   */
  removeFavorite(
    orgId: string,
    pageId: string,
    opts: RequestOptions = {},
  ): Promise<DeleteFavoriteResponse> {
    return this.transport.request<DeleteFavoriteResponse>(
      { method: "DELETE", path: favoritePath(orgId, pageId) },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/recents — most recently opened first. */
  listRecents(
    orgId: string,
    query: ListRecentsQuery = {},
    opts: RequestOptions = {},
  ): Promise<ListRecentsResponse> {
    const params: Record<string, string | number | undefined> = {};
    if (query.limit !== undefined) params.limit = query.limit;
    return this.transport.request<ListRecentsResponse>(
      { method: "GET", path: `${orgPath(orgId)}/recents`, query: params },
      opts,
    );
  }

  // -------------------------------------------------------------------------
  // Files, seed guard and link previews
  // -------------------------------------------------------------------------

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/files
   *
   * Uploads a file to a page. The body is sent raw with `Content-Type`,
   * `Content-Length` and `x-file-name` (URI-encoded).
   */
  uploadFile(
    orgId: string,
    pageId: string,
    file: File | Blob | Uint8Array,
    opts: UploadFileOptions = {},
  ): Promise<UploadFileResponse> {
    const isBytes = file instanceof Uint8Array;
    const size = isBytes ? file.byteLength : file.size;
    const rawName = opts.name ?? (!isBytes && "name" in file && typeof file.name === "string" ? file.name : "");
    const name = rawName.trim().length > 0 ? rawName : "untitled";
    const rawMime = opts.mime ?? (!isBytes && file.type ? file.type : "");
    const mime = rawMime.trim().length > 0 ? rawMime : "application/octet-stream";

    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      "content-type": mime,
      "content-length": String(size),
      "x-file-name": encodeURIComponent(name),
    };

    const reqOpts: RequestOptions = withoutIdempotencyKey({ ...opts, headers });
    // Copy Uint8Array into a fresh ArrayBuffer-backed view so TS DOM BodyInit accepts it.
    const rawBody: BodyInit = isBytes ? new Uint8Array(file) : file;
    return this.transport.request<UploadFileResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/files`, rawBody },
      reqOpts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/pages/:pageId/content?format=markdown (KU-1)
   *
   * The page's content as Markdown. `blockIds` puts an id comment before each
   * block, for {@link appendMarkdown}'s `after`.
   */
  getMarkdown(
    orgId: string,
    pageId: string,
    options: { blockIds?: boolean } = {},
    opts: Omit<RequestOptions, "idempotencyKey"> = {},
  ): Promise<GetPageMarkdownResponse> {
    return this.transport.request<GetPageMarkdownResponse>(
      {
        method: "GET",
        path: `${pagePath(orgId, pageId)}/content`,
        query: { format: "markdown", ...(options.blockIds ? { blockIds: 1 } : {}) },
      },
      withoutIdempotencyKey(opts),
    );
  }

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/content (KU-1)
   *
   * Append Markdown after a block, or at the end. It changes no block that is
   * there, so it is safe while people type.
   */
  appendMarkdown(
    orgId: string,
    pageId: string,
    body: AppendMarkdownRequest,
    opts: RequestOptions = {},
  ): Promise<AppendMarkdownResponse> {
    return this.transport.request<AppendMarkdownResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/content`, body },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/pages/:pageId/export?format=…&subtree=0|1 (KR-6)
   *
   * One page as Markdown or HTML, or with `subtree` the page and the pages
   * under it the caller can read, as a zip. Resolves with the file and the
   * name the server gave it.
   */
  async exportPage(
    orgId: string,
    pageId: string,
    options: { format: "markdown" | "html"; subtree?: boolean },
    opts: Omit<RequestOptions, "idempotencyKey"> = {},
  ): Promise<{ blob: Blob; fileName: string }> {
    const response = await this.transport.requestRaw(
      {
        method: "GET",
        path: `${pagePath(orgId, pageId)}/export`,
        query: { format: options.format, subtree: options.subtree ? 1 : 0 },
      },
      withoutIdempotencyKey(opts),
    );
    const disposition = response.headers.get("content-disposition") ?? "";
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    const plain = /filename="([^"]*)"/i.exec(disposition)?.[1];
    let fileName = plain ?? "export";
    if (encoded) {
      try {
        fileName = decodeURIComponent(encoded);
      } catch {
        // keep the ASCII name
      }
    }
    return { blob: await response.blob(), fileName };
  }

  /**
   * GET /v1/organizations/:orgId/files/:fileId
   *
   * Returns file metadata and a short-lived signed `downloadUrl` that can be
   * fetched without an `Authorization` header.
   */
  getFile(
    orgId: string,
    fileId: string,
    opts: RequestOptions = {},
  ): Promise<GetFileResponse> {
    return this.transport.request<GetFileResponse>(
      { method: "GET", path: `${orgPath(orgId)}/files/${encodeURIComponent(fileId)}` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/pages/:pageId/seed
   *
   * Seeds a page's document only if it is still at `seq = 0`. Safe under
   * concurrent callers: only one root is ever created.
   */
  seed(
    orgId: string,
    pageId: string,
    opts: RequestOptions = {},
  ): Promise<SeedPageDocResponse> {
    return this.transport.request<SeedPageDocResponse>(
      { method: "POST", path: `${pagePath(orgId, pageId)}/seed` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/link-previews
   *
   * Fetches bookmark metadata (`title`, `description`, `siteName`) for a URL.
   */
  linkPreview(
    orgId: string,
    url: string,
    opts: RequestOptions = {},
  ): Promise<LinkPreviewResponse> {
    return this.transport.request<LinkPreviewResponse>(
      { method: "POST", path: `${orgPath(orgId)}/link-previews`, body: { url } },
      opts,
    );
  }
}

/** `Y.encodeStateAsUpdate(new Y.Doc())`: a Yjs update (v1) that holds nothing. */
const EMPTY_YJS_UPDATE = new Uint8Array([0, 0]);

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}

function syncedPath(orgId: string, syncedId: string): string {
  return `${orgPath(orgId)}/synced-blocks/${encodeURIComponent(syncedId)}`;
}

function pagePath(orgId: string, pageId: string): string {
  return `${orgPath(orgId)}/pages/${encodeURIComponent(pageId)}`;
}

function favoritePath(orgId: string, pageId: string): string {
  return `${orgPath(orgId)}/favorites/${encodeURIComponent(pageId)}`;
}

/**
 * Drop an `idempotencyKey` that reached a document save anyway (a general
 * `RequestOptions` object passed along): the options type leaves it out, the
 * compiler does not stop a wider object.
 */
function withoutIdempotencyKey(opts: RequestOptions): RequestOptions {
  if (opts.idempotencyKey === undefined) return opts;
  const rest: RequestOptions = {};
  if (opts.signal !== undefined) rest.signal = opts.signal;
  if (opts.requestId !== undefined) rest.requestId = opts.requestId;
  if (opts.headers !== undefined) rest.headers = opts.headers;
  if (opts.keepalive !== undefined) rest.keepalive = opts.keepalive;
  return rest;
}
