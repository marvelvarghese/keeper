// Pages: the wire types of `apps/pages-worker` (bounded context `pages`).
//
// A page's content is a Yjs document. The server stores it encoded
// (`kp_page_docs.state_b64`) and keeps a flat projection of its blocks
// (`kp_blocks`) that is rebuilt on every merge. Binary values (a Yjs update, a
// state vector, the encoded document) cross the wire as standard base64 inside
// JSON, because neither the SDK transport nor the SQL executor carries bytes.

/**
 * The name of the Yjs XML fragment that holds a page's BlockNote document.
 * The server projection and the browser editor must bind to the same name:
 * `ydoc.getXmlFragment(PAGE_DOC_FRAGMENT)`.
 */
export const PAGE_DOC_FRAGMENT = "document";

/** A page's encoded Yjs state may not exceed this many bytes (before base64). */
export const PAGE_DOC_MAX_BYTES = 1_048_576;

/**
 * KC-13: a person's saves (every second or two while they type) keep moving
 * their newest autosave checkpoint forward; after this long without a save
 * from them, the next save starts a new checkpoint. So history holds one
 * checkpoint per stretch of typing, whatever the clock says.
 */
export const PAGE_VERSION_PAUSE_MS = 30 * 1000;

/** Kept for the app's older bundles; no longer decides anything. */
export const PAGE_VERSION_AUTOSAVE_INTERVAL_MS = PAGE_VERSION_PAUSE_MS;

/**
 * How many versions a page keeps. The write that stores a version also drops
 * the page's versions beyond its newest this-many, in the same atomic batch.
 */
export const PAGE_VERSION_RETENTION = 100;

/**
 * The largest JSON body pages-worker reads on any route but the document
 * merge (whose cap follows `PAGE_DOC_MAX_BYTES`). Counted in bytes as the body
 * is read, so a body with no Content-Length is held to it too.
 */
export const PAGE_JSON_BODY_MAX_BYTES = 16_384;

/** Maximum uploaded file size: 50 MiB. */
export const FILE_MAX_BYTES = 50 * 1024 * 1024;

/** Lifetime of a signed file download URL, in seconds (1 hour). */
export const FILE_URL_TTL_SECONDS = 3600;

/** Stable in-document URI prefix for uploaded files: `keeper://file/file_<32hex>`. */
export const FILE_URL_PREFIX = "keeper://file/";

export const FILE_KINDS = ["image", "video", "audio", "file"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** Preset gradient cover names accepted by `PATCH …/pages/{id}` as `preset:<name>`. */
export const COVER_PRESETS = ["sand", "sky", "sage", "rose", "slate", "dusk"] as const;
export type CoverPreset = (typeof COVER_PRESETS)[number];

/**
 * A page id a client may choose for `POST …/pages` (`CreatePageRequest.id`,
 * KN-1): `pg_` and the 32 lowercase hex digits of a version 4 UUID (version
 * nibble `4`, variant nibble `8`–`b`), as `crypto.randomUUID()` makes one.
 */
export const CLIENT_PAGE_ID_PATTERN = /^pg_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

/** Whether `value` is a page id a client may choose (`CLIENT_PAGE_ID_PATTERN`). */
export function isClientPageId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_PAGE_ID_PATTERN.test(value);
}

export const PAGE_KINDS = ["page", "database", "row"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

export const PAGE_VERSION_REASONS = ["autosave", "agent", "restore", "manual"] as const;
export type PageVersionReason = (typeof PAGE_VERSION_REASONS)[number];

/**
 * Error codes pages-worker answers with, beyond the baseline `ERROR_CODES`.
 *
 * There is no code for a missing page: a page that does not exist and a page
 * the caller may not see answer with ONE body, the baseline's 404 `not_found`
 * ("Not found"), exactly as projects-worker answers for a project. A distinct
 * code would tell a caller without access which page ids exist.
 */
export const PAGE_ERROR_CODES = {
  /** 409 — a write to a page that is in the trash (restore it first). */
  PAGE_IN_TRASH: "page_in_trash",
  /** 409 — a move that would put a page under itself or one of its descendants. */
  PAGE_CYCLE: "page_cycle",
  /**
   * 413 — the merged document would exceed `PAGE_DOC_MAX_BYTES`, or its block
   * projection would not fit the one atomic batch that writes it.
   */
  DOC_TOO_LARGE: "doc_too_large",
  /** 413 — an uploaded file exceeds `FILE_MAX_BYTES` or its declared Content-Length. */
  FILE_TOO_LARGE: "file_too_large",
  /** 415 — an upload is missing a usable Content-Type. */
  UNSUPPORTED_MEDIA: "unsupported_media",
  /** 404 — a block id that does not exist in the page's document. */
  BLOCK_NOT_FOUND: "block_not_found",
  /** 404 — a comment id that is not one of this page's (KC-6). */
  COMMENT_NOT_FOUND: "comment_not_found",
  /** 404 — a version id that is not one of this page's (KC-4). */
  VERSION_NOT_FOUND: "version_not_found",
  /**
   * 409 — a document save from an app whose editor schema version is lower
   * than the one that last wrote the page (KB-1). Nothing was merged; the
   * app must reload before it edits. `details.schemaVersion` is the page's.
   */
  SCHEMA_TOO_NEW: "schema_too_new",
  /** 422 — a link off the embed allow-list (KB-5): it can be a bookmark, not an embed. */
  NOT_EMBEDDABLE: "not_embeddable",
  /** 403 — the workspace's settings turn this off (KT-5). `details.setting` names which. */
  TURNED_OFF: "turned_off_by_workspace",
  /** 409 — a write made for one version of the page (`expectedSeq`), which has another by now (KH-4). Nothing was written. */
  PAGE_CHANGED: "page_changed",
} as const;

export type PageErrorCode = (typeof PAGE_ERROR_CODES)[keyof typeof PAGE_ERROR_CODES];

/** Policy actions pages-worker authorizes against (see `@saas/policy-engine`). */
export const PAGE_ACTIONS = [
  "page.read",
  "page.create",
  "page.update",
  "page.delete",
  "page.purge",
  "page.comment",
] as const;

export type PageAction = (typeof PAGE_ACTIONS)[number];

export interface PublicPage {
  /** `pg_<32 hex>` */
  id: string;
  /** `org_<32 hex>` */
  orgId: string;
  /** The enclosing page, or null for a top-level page. */
  parentId: string | null;
  kind: PageKind;
  /** The database a `row` belongs to; null for every other kind. */
  databaseId: string | null;
  title: string;
  icon: string | null;
  cover: string | null;
  /** Fractional index among siblings; compare as plain (byte-order) strings. */
  position: string;
  /** Public subject id of the actor (`usr_…`, or a service principal's). */
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  /** Set while the page is in the trash. */
  trashedAt: string | null;
  /** The page whose trashing took this one with it (itself for a trashed root). */
  trashedRoot: string | null;
  /** True when the page has at least one child that is not in the trash. */
  hasChildren: boolean;
  /**
   * keeper-teams KT-2: the teamspace the page is in (`prj_<32 hex>`), or null
   * for the workspace section. A page is always in its parent's teamspace.
   */
  teamspaceId?: string | null;
  /**
   * KG-33: the page holds a meeting. Only in `GET …/pages?meetings=filed`,
   * which lists one level of the tree without the meetings at the top of the
   * workspace section (those are under Meetings in the app). Absent otherwise,
   * and for an agent kept to one page, whose top level is that page: absent
   * says nothing either way.
   */
  meeting?: boolean;
}

/** One step of a breadcrumb: an ancestor, outermost first. */
/** How the library (KG-23) orders pages. */
export const LIBRARY_SORTS = ["edited", "title"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

/** A page in the library: the page and the top-level page it sits under. */
export interface PublicLibraryPage extends PublicPage {
  root: { id: string; title: string };
}

/** `GET /v1/organizations/{org}/pages?all=1` */
export interface ListLibraryResponse {
  pages: PublicLibraryPage[];
}

export interface PublicPageCrumb {
  id: string;
  title: string;
  icon: string | null;
}

export interface CreatePageRequest {
  /**
   * The new page's id, chosen by the client (KN-1): a v4 UUID as
   * `pg_<32 hex>` (`isClientPageId`); anything else answers 422. Omit it and
   * the server makes one. The id is not a capability: whether the page may be
   * created is decided by its parent, as without one.
   *
   * Sending the same create again (the same id, parent and title, the page
   * not in the trash) answers 200 with the page that exists — a replay, with
   * no second document seed and no second place in the tree. The same id
   * with a different parent or title, a trashed page, or an id taken in
   * another workspace answers 409 `conflict`, with no details.
   */
  id?: string;
  /** Omit or null for a top-level page. */
  parentId?: string | null;
  /** KT-2: the teamspace of a top-level page; omit or null for the workspace section. Refused with a parent. */
  teamspaceId?: string | null;
  title?: string;
  icon?: string | null;
  /** Place the page right after this sibling; default is the end of the list. */
  afterId?: string;
  /** `page` (the default) or `database`; a row is made by `POST …/databases/{id}/rows`. */
  kind?: PageKind;
  /** KU-1: the page's first content, as Markdown (at most `PAGE_MARKDOWN_MAX_BYTES`). Not for a database. */
  content?: { markdown: string };
}

export interface CreatePageResponse {
  page: PublicPage;
}

export interface ListPagesResponse {
  pages: PublicPage[];
}

export interface GetPageResponse {
  page: PublicPage;
  /** The page's ancestors, outermost first; empty for a top-level page. */
  breadcrumb: PublicPageCrumb[];
}

export interface UpdatePageRequest {
  title?: string;
  icon?: string | null;
  cover?: string | null;
  /** Move under this page; null moves to the top level, of the page's own section unless `teamspaceId` says otherwise. */
  parentId?: string | null;
  /** KT-2: move to the top level of this teamspace, or with null of the workspace section. Refused with a parent. */
  teamspaceId?: string | null;
  /** Place right after this sibling (of the target parent). */
  afterId?: string;
  /** Place right before this sibling (of the target parent). */
  beforeId?: string;
}

export interface UpdatePageResponse {
  page: PublicPage;
}

// ── Teamspaces (keeper-teams KT-2) ───────────────────────────
//
// A teamspace is a project of the baseline (`prj_…`); its people are its
// project-scoped roles (`@saas/contracts/membership`), and these are its
// settings.

/** `open`: every member may read it and join. `closed`: listed, by invitation. `private`: only its people know of it. */
export const TEAMSPACE_ACCESS = ["open", "closed", "private"] as const;
export type TeamspaceAccessMode = (typeof TEAMSPACE_ACCESS)[number];
/** What joining an open teamspace gives. */
export const TEAMSPACE_DEFAULT_ROLES = ["project_builder", "project_viewer"] as const;
export type TeamspaceJoinRole = (typeof TEAMSPACE_DEFAULT_ROLES)[number];
export const TEAMSPACE_NAME_MAX = 100;

export interface PublicTeamspace {
  /** `prj_<32 hex>` */
  id: string;
  name: string;
  icon: string | null;
  access: TeamspaceAccessMode;
  defaultRole: TeamspaceJoinRole;
  /** Fractional index in the sidebar, among the teamspaces the caller may know of; compare as plain strings. A move takes one from the same list. */
  position: string;
  createdAt: string;
  archivedAt: string | null;
  /** The caller is one of its people. */
  joined: boolean;
  /** The caller's access to its pages before anything is shared with them. */
  level: "none" | "view" | "edit" | "full";
  /** The caller may change its settings and people. */
  canManage: boolean;
}

export interface CreateTeamspaceRequest {
  name: string;
  icon?: string | null;
  /** Default `open`. */
  access?: TeamspaceAccessMode;
  /** Default `project_builder`. */
  defaultRole?: TeamspaceJoinRole;
}

export interface UpdateTeamspaceRequest {
  name?: string;
  icon?: string | null;
  access?: TeamspaceAccessMode;
  defaultRole?: TeamspaceJoinRole;
  position?: string;
}

export interface TeamspaceResponse {
  teamspace: PublicTeamspace;
}

export interface ListTeamspacesResponse {
  teamspaces: PublicTeamspace[];
  /** KT-5: whether the caller may make one: their role, and the workspace's setting. */
  canCreate?: boolean;
}

// ── Workspace settings (keeper-teams KT-5) ───────────────────

export const TEAMSPACE_CREATION = ["members", "admins"] as const;
export type TeamspaceCreationSetting = (typeof TEAMSPACE_CREATION)[number];

/** What a workspace lets its people do. Each holds for everyone in it, owners and admins too. */
export interface PublicWorkspaceSettings {
  /** False: a page cannot be shared with someone new outside the workspace. */
  guestsAllowed: boolean;
  /** False: no new public link to a page or a form. Those made before keep working. */
  publishAllowed: boolean;
  /** False: pages cannot be exported, by people, agents or API keys. */
  exportAllowed: boolean;
  /** `admins`: only owners and admins make teamspaces. */
  teamspaceCreation: TeamspaceCreationSetting;
}

/** `GET …/workspace-settings`, and what a change answers. Owners and admins only; 404 to others. */
export interface WorkspaceSettingsResponse {
  settings: PublicWorkspaceSettings;
  /** Public links that work now. */
  published: { pages: number; forms: number };
}

/** `PATCH …/workspace-settings`: the settings named change, the rest stay. */
export type UpdateWorkspaceSettingsRequest = Partial<PublicWorkspaceSettings>;

/** `POST …/workspace-settings/unpublish-all`: how many public links were removed. */
export interface UnpublishAllResponse {
  removed: { pages: number; forms: number };
}

export interface TrashPageResponse {
  page: PublicPage;
  /** How many pages went to the trash: the page and its live descendants. */
  trashedCount: number;
}

export interface RestorePageResponse {
  page: PublicPage;
  restoredCount: number;
}

export interface PurgePageResponse {
  /** The purged page's id. */
  id: string;
  purgedCount: number;
}

export interface ListTrashResponse {
  /** Trashed roots only — the pages a person actually moved to the trash. */
  pages: PublicPage[];
}

// ── The document ─────────────────────────────────────────────

export interface GetPageDocResponse {
  /** The whole Yjs document as one base64 state update. */
  state: string;
  /**
   * Bumps by one on every merge that changes the document. A new page is
   * seeded with one empty paragraph, so it starts at 1; 0 means the page has
   * no stored document (and `state` is then an empty Yjs document).
   */
  seq: number;
  /**
   * The highest editor schema version (`BLOCKS_SCHEMA_VERSION` of
   * `@saas/blocks`) that wrote the document (KB-1). An app whose version is
   * lower opens the page read-only: its saves are refused with
   * `schema_too_new`.
   */
  schemaVersion: number;
}

export interface MergePageDocRequest {
  /** A Yjs update (v1 encoding), base64. */
  update: string;
  /**
   * The caller's Yjs state vector (base64) AFTER applying its own changes.
   * When present, the response's `update` holds only what the caller lacks;
   * when absent it holds the whole document.
   */
  stateVector?: string;
  /**
   * The sending app's editor schema version (`BLOCKS_SCHEMA_VERSION`, KB-1).
   * A save whose version is lower than the document's is refused with 409
   * `schema_too_new`; one without it is taken as version 1 (an app from
   * before the field). The document's version rises to it.
   */
  schemaVersion?: number;
  /** KC-13: the person asked to save (Cmd-S): the merge writes a checkpoint of its own. */
  checkpoint?: boolean;
}

export interface MergePageDocResponse {
  seq: number;
  /** What the caller lacks, as a base64 Yjs update. Applying it is idempotent. */
  update: string;
}

// ── The live room (keeper-collab KC-2) ───────────────────────

/** `GET …/pages/{id}/access`: pages-worker's answer to sync-worker. 404 when the actor may not read the page. */
export interface PageAccessResponse {
  read: true;
  /** page.update, and the page not in the trash. */
  write: boolean;
}

/** `POST …/pages/{id}/room-ticket`. */
export interface CreateRoomTicketRequest {
  /** The app's editor schema version (`BLOCKS_SCHEMA_VERSION`); 1 when absent. */
  schemaVersion?: number;
}

export interface RoomTicketResponse {
  /** Single use, dead at `expiresAt` (60 s). Sent as `?ticket=` on the socket. */
  ticket: string;
  /** The socket's path on the API origin: `/v1/organizations/{org}/pages/{id}/room`. */
  url: string;
  expiresAt: string;
  /** Whether the room will take this person's edits; a read-only socket is told once if it sends any. */
  write: boolean;
}

/** Close codes a room socket may close with (beside the standard ones). */
export const ROOM_CLOSE_CODES = {
  /** The person can no longer open the page. */
  FORBIDDEN: 4403,
  /** The page was written by a newer editor: reload. */
  SCHEMA_TOO_NEW: 4409,
  /** The person's edits were refused for good (too large, unreadable). */
  REFUSED: 4422,
  /** A frame the room could not read. */
  BAD_FRAME: 4400,
} as const;

// ── History (keeper-collab KC-4) ─────────────────────────────

/** One saved state of a page. */
export interface PublicPageVersion {
  /** `ver_<32 hex>`. */
  id: string;
  /** Who wrote it: `usr_…`, or an agent connection `agc_…`. */
  actor: string;
  actorType: "user" | "agent" | "service";
  /**
   * `autosave` (a person's edits, at most one per ten minutes), `agent` (an
   * agent's write, or the state kept before one), `restore`, or `manual`.
   */
  reason: "autosave" | "agent" | "restore" | "manual";
  /** What a write came through (`meetings-worker` for Enhance, `keeper-chat` for a change proposed in the chat), or null. */
  via: string | null;
  createdAt: string;
}

/** `GET …/pages/{id}/versions?cursor=&limit=`: newest first, 50 a page by default. */
export interface ListPageVersionsResponse {
  versions: PublicPageVersion[];
  nextCursor: string | null;
}

/** `GET …/pages/{id}/versions/{ver}`. */
export interface GetPageVersionResponse {
  version: PublicPageVersion;
  /** The version's whole Yjs document, base64: open it read-only to preview. */
  state: string;
}

/** `POST …/pages/{id}/versions/{ver}/restore[?expectedSeq=]`: with it (KH-4), only while the page's document is at that version, else 409 `page_changed`. */
export interface RestorePageVersionResponse {
  seq: number;
  /** The restore's own version, or null when the page already held that content. */
  versionId: string | null;
}

// ── Comments (keeper-collab KC-6) ────────────────────────────

/** Comment bodies are at most this many characters. */
export const COMMENT_MAX_CHARS = 4000;

export interface PublicComment {
  /** `cmt_<32 hex>`. */
  id: string;
  /** The thread's first comment; equal to `id` for that one. */
  threadId: string;
  blockId: string;
  /** `usr_…` or `agc_…`. */
  author: string;
  authorType: "user" | "agent";
  /** Mentions as `@[usr_…]` and `@[pg_…]`. Empty when deleted. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
}

export interface PublicCommentThread {
  /** The first comment's id. */
  id: string;
  blockId: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  /** How many comments the thread holds; `comments` lists at most the first 100. */
  commentCount: number;
  comments: PublicComment[];
}

/** `GET …/pages/{id}/comments?state=open|resolved|all` (default open). */
export interface ListCommentsResponse {
  /** At most 200 threads, oldest first. */
  threads: PublicCommentThread[];
  /** How many threads are in that state in all. */
  threadCount: number;
  /** More threads exist than were listed. */
  truncated: boolean;
}

/** `POST …/pages/{id}/comments`: a new thread on `blockId`, or a reply in `threadId`. */
export interface CreateCommentRequest {
  blockId: string;
  body: string;
  threadId?: string;
}

export interface CommentResponse {
  comment: PublicComment;
}

/** `PATCH …/pages/{id}/comments/{cmt}`: `body` (the author only), or `resolved` (on a thread's first comment). */
export type UpdateCommentRequest = { body: string } | { resolved: boolean };

export interface UpdateCommentResponse {
  comment: PublicComment;
  /** Present when the request resolved or reopened the thread. */
  thread?: { id: string; resolvedAt: string | null; resolvedBy: string | null };
}

// ── The inbox (keeper-collab KC-9) ───────────────────────────

export interface PublicInboxItem {
  /** `inb_<32 hex>`. */
  id: string;
  /**
   * `mention` in a page, `comment` (a mention in a comment), `reply` in a
   * thread you wrote in, `reminder` (KB-7: one you set on a date, now due),
   * `automation` (KU-4: `snippet` is what the automation says; no block), or
   * `notes` (KG-34: a meeting you recorded has its notes; no block).
   */
  kind: "mention" | "comment" | "reply" | "reminder" | "automation" | "notes";
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
  blockId: string;
  commentId: string | null;
  /** Who did it: `usr_…` or `agc_…`. */
  actor: string;
  actorType: "user" | "agent";
  /** The comment's words or the block's text, at most 140 characters; empty when gone. */
  snippet: string;
  createdAt: string;
  readAt: string | null;
  archivedAt: string | null;
}

/** `GET /v1/organizations/{org}/inbox?filter=unread|all|archived&cursor=` (default unread). */
export interface ListInboxResponse {
  items: PublicInboxItem[];
  unreadCount: number;
  nextCursor: string | null;
}

/** `PATCH /v1/organizations/{org}/inbox/{inb}`. */
export interface UpdateInboxItemRequest {
  read?: boolean;
  archived?: boolean;
}

export interface UpdateInboxItemResponse {
  item: PublicInboxItem;
  unreadCount: number | null;
}

// ── The block projection ─────────────────────────────────────

export interface PublicBlock {
  /** The block's id inside the document (BlockNote's block id). */
  id: string;
  /** The enclosing block, or null at the top level. */
  parentId: string | null;
  /** Document order across the whole page, depth-first, from 0. */
  position: number;
  /** 0 at the top level. */
  depth: number;
  type: string;
  props: Record<string, unknown>;
  /** Plain text of the block's own inline content (table cells included). */
  text: string;
}

export interface ListPageBlocksResponse {
  blocks: PublicBlock[];
  /** The document `seq` this projection was built from. */
  seq: number;
}

/**
 * A BlockNote block as a caller supplies it (a `PartialBlock`): only `type`
 * is required, ids are generated when missing.
 */
export interface PageBlockInput {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: PageBlockInput[];
}

// ── Favorites and recents (per member) ───────────────────────

export interface PublicFavorite {
  page: PublicPage;
  /** Fractional index among the member's favorites. */
  position: string;
  createdAt: string;
}

export interface PutFavoriteResponse {
  favorite: PublicFavorite;
}

export interface DeleteFavoriteResponse {
  pageId: string;
  /** False when the page was not a favorite; removing is idempotent. */
  removed: boolean;
}

export interface ListFavoritesResponse {
  favorites: PublicFavorite[];
}

export interface PublicRecent {
  page: PublicPage;
  visitedAt: string;
}

export interface ListRecentsResponse {
  recents: PublicRecent[];
}

// ── Uploaded files & seed guard ──────────────────────────────

export interface PublicFile {
  /** `file_<32 hex>` */
  id: string;
  /** `org_<32 hex>` */
  orgId: string;
  /** `pg_<32 hex>` */
  pageId: string;
  name: string;
  mime: string;
  size: number;
  kind: FileKind;
  /** Stable in-document URI: `keeper://file/file_<32 hex>`. */
  url: string;
  createdBy: string;
  createdAt: string;
}

export interface UploadFileResponse {
  file: PublicFile;
}

/** KY-1: files deleted for meetings-worker, over its binding alone; the edge has no such route. */
export const INTERNAL_FILES_DELETE_PATH = "/v1/internal/pages/files/delete";

/** At most 100. One that is gone already is no error. */
export interface DeleteFilesRequest {
  /** `org_…` */
  orgId: string;
  fileIds: readonly string[];
  /** KY-2: take them out of their page as well, as this person (`usr_…`), who deleted or kept them. */
  by?: string;
}

export interface DeleteFilesResponse {
  deleted: number;
  /** KY-2: they are out of their page too. Absent from a pages-worker that does not know `by`. */
  outOfPage?: true;
}

export interface GetFileResponse {
  file: PublicFile;
  downloadUrl: string;
  expiresAt: string;
}

export interface SeedPageDocResponse {
  seq: number;
}

export interface LinkPreviewRequest {
  url: string;
}

export interface LinkPreview {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
}

export interface LinkPreviewResponse {
  preview: LinkPreview;
}

// ── Agent connections (KM-1) ─────────────────────────────────

export const AGENT_CONNECTION_ACTIONS = [
  "agent_connection.read",
  "agent_connection.create",
  "agent_connection.revoke",
  "agent_connection.manage",
] as const;
export type AgentConnectionAction = (typeof AGENT_CONNECTION_ACTIONS)[number];

export const AGENT_CONNECTION_ACCESS = ["read", "write"] as const;
export type AgentConnectionAccess = (typeof AGENT_CONNECTION_ACCESS)[number];

export const AGENT_CONNECTION_VIA = ["token", "oauth"] as const;
export type AgentConnectionVia = (typeof AGENT_CONNECTION_VIA)[number];

export const AGENT_CONNECTION_NAME_MAX_LENGTH = 80;

export interface PublicAgentConnection {
  /** `agc_<32 hex>` */
  id: string;
  /** `org_<32 hex>` */
  orgId: string;
  /** `usr_…` — the member whose permissions cap this connection. */
  userId: string;
  name: string;
  access: AgentConnectionAccess;
  /** `pg_<32 hex>` or null for the whole workspace. */
  rootPageId: string | null;
  via: AgentConnectionVia;
  /** `kpa_<first 6 hex>` for token connections; null for OAuth. */
  tokenPrefix: string | null;
  oauthClientId: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreateAgentConnectionRequest {
  name: string;
  access: AgentConnectionAccess;
  rootPageId?: string | null;
  /** Only accepted on internal OAuth approval calls from `mcp-worker`. */
  via?: AgentConnectionVia;
  oauthClientId?: string;
}

export interface CreateAgentConnectionResponse {
  connection: PublicAgentConnection;
  /** Shown once on creation for `via: "token"` connections; absent for OAuth. */
  token?: string;
}

export interface ListAgentConnectionsResponse {
  connections: PublicAgentConnection[];
}

export interface RevokeAgentConnectionResponse {
  id: string;
  revoked: boolean;
}

export interface ResolveAgentTokenRequest {
  token?: string;
  /** Used by `mcp-worker` to verify an OAuth grant's connection is still active. */
  connectionId?: string;
}

export interface ResolveAgentTokenResponse {
  connection: PublicAgentConnection;
}

// ── OAuth consent (KM-8) ─────────────────────────────────────

export interface AgentConnectRequestPreview {
  requestId: string;
  clientName: string;
  redirectHost: string;
  scope: string[];
}

export interface ApproveAgentConnectRequest {
  orgId: string;
  access: AgentConnectionAccess;
  rootPageId?: string | null;
}

export interface AgentConnectDecisionResponse {
  redirectTo: string;
}

// ── Block-level reads and writes (KM-3) ──────────────────────

export interface GetPageContentResponse {
  blocks: unknown[];
  seq: number;
}

/** Between Workers only (KG-17), not at the edge: `POST …/readable-pages` `{ pageIds, content? }`. */
export const READABLE_PAGES_MAX = 3000;
export const READABLE_CONTENTS_MAX = 10;
/** The pages the caller may read, in the order asked. */
export interface ReadablePagesResponse {
  pageIds: string[];
}
/** With `content: true`: those pages' blocks; `failed` counts the ones that could not be loaded. */
export interface ReadablePageContentsResponse {
  pages: {
    pageId: string;
    blocks: unknown[];
    /** KH-2: what it is, for a reader that shows or cites it. */
    title: string;
    kind: PageKind;
    /** The database a row belongs to. */
    databaseId: string | null;
    /** The document's version, for a write that must not overwrite a newer one. */
    seq: number;
    trashed: boolean;
    /** KH-4, with `forWrite`: whether the caller may edit it, and who else reads it. */
    mayEdit?: boolean;
    openTo?: PageOutsiders;
  }[];
  failed: number;
}

/**
 * Between Workers only (KH-2), not at the edge: `POST …/readable-databases`
 * `{ query?, teamspaceId? }`, the databases the caller may read whose title or
 * properties have one of the query's words, the last edited first.
 */
export const READABLE_DATABASES_MAX = 30;
export interface ReadableDatabasesResponse {
  databases: {
    /** `pg_…` */
    id: string;
    title: string;
    properties: { name: string; type: string; options?: string[] }[];
  }[];
  /** There are more than were returned. */
  more: boolean;
}

/** The largest Markdown one content write takes, in bytes of UTF-8 (KU-1). */
export const PAGE_MARKDOWN_MAX_BYTES = 262_144;

/** `GET …/pages/{id}/content?format=markdown` (KU-1). */
export interface GetPageMarkdownResponse {
  /** The page's content. Its title is not in it. */
  markdown: string;
  seq: number;
}

/** `POST …/pages/{id}/content` (KU-1): append Markdown, at the end or right after a block. */
export interface AppendMarkdownRequest {
  markdown: string;
  /** The id of the block to write after; the end of the page when absent. */
  after?: string;
}

export interface AppendMarkdownResponse {
  seq: number;
  /** The new top-level blocks' ids, in order. */
  blockIds: string[];
}

export interface AppendBlocksRequest {
  blocks: PageBlockInput[];
  afterBlockId?: string;
  /**
   * KG-4: blocks this write replaces. The new blocks go where the first of
   * them still on the page is, and those still there are removed, in one
   * merge (one version). Ids no longer on the page are skipped; when none is
   * left this is a plain append. At most 200.
   */
  replaceBlockIds?: string[];
  /** KH-4: write only while the page's document is at this version; else 409 `page_changed`. */
  expectedSeq?: number;
}

export interface AppendBlocksResponse {
  seq: number;
  blockIds: string[];
  /**
   * The version this write made (`ver_…`), when it always makes one: a write
   * through an agent connection or an internal caller such as meetings-worker.
   * Null (or absent, from older workers) otherwise.
   */
  versionId?: string | null;
  /** With `versionId`: the version kept of the page as it was just before, to go back to. Null for a page that had no document. */
  beforeVersionId?: string | null;
}

/** Internal callers pages-worker attributes on page versions (`x-internal-caller`; KG-4). */
export const PAGE_ATTRIBUTED_INTERNAL_CALLERS = ["meetings-worker", "keeper-chat"] as const;

export interface UpdateBlockRequest {
  block: PageBlockInput;
}

export interface UpdateBlockResponse {
  seq: number;
}

export interface DeleteBlockResponse {
  seq: number;
}

/** KG-30: days a page stays in the trash before it is deleted for good. */
export const TRASH_RETENTION_DAYS = 30;

// ── KH-4: rows changed together, for the chat ────────────────

/**
 * Between Workers only, not at the edge: `POST …/row-changes`. Up to
 * ROW_CHANGES_MAX rows of one database, added, updated or removed, as the
 * member. One of the three. Values are by property id (`prop_…`); a relation
 * is not written here.
 *
 * An update is written whole, in one batch, and only while every value it
 * replaces is still the one given in `was`: otherwise nothing is, and the answer is
 * `changed` with the values as they are now. When every row holds the new values
 * already, whoever wrote them, nothing is written and the answer is `already`.
 */
export const ROW_CHANGES_MAX = 10;
export interface RowChangesRequest {
  databaseId: string;
  /** Who from outside the member was shown can open it, for `add` and `update`: when more can by now, the answer is `changed`. */
  openTo?: PageOutsiders;
  /** This `update` puts back what was there before: nothing new to show anyone, so who can open it does not matter. */
  undo?: boolean;
  /** Checks access and values, and answers the rows as they are. Writes nothing. */
  check?: boolean;
  /** `id`: a page id made from a v4 UUID, so that the same request adds a row once. */
  add?: { id: string; title: string; values: Record<string, unknown> }[];
  update?: { id: string; was: Record<string, unknown>; to: Record<string, unknown> }[];
  /** To the trash, all of them or none: only while each is as it was added, with this title and these values, and nobody has written on it, commented, linked to it, shared it or put a page under it. */
  remove?: { id: string; title: string; values: Record<string, unknown> }[];
}
export interface RowChangesResponse {
  outcome: "checked" | "done" | "already" | "changed";
  /** The database's title. */
  title: string;
  /** For an update, `was` holds the values as they are of the properties it writes; null for none. */
  rows: { id: string; title: string; was: Record<string, unknown> }[];
  /** Who from outside the workspace can open the database. */
  openTo: PageOutsiders;
}

/** KH-4: whether a page can be opened from outside the workspace: by a public link on it or above it, or by a guest. */
export interface PageOutsiders {
  public: boolean;
  guests: boolean;
}

// ── KS-2: full-text search and backlinks ─────────────────────────────────

/** The characters around a match in a search snippet: private-use, never HTML. */
export const SEARCH_MARK_START = "\uE000";
export const SEARCH_MARK_END = "\uE001";

export interface PublicSearchResult {
  page: PublicPage;
  /** Text around the match, the matched words between SEARCH_MARK_START and SEARCH_MARK_END; empty for a title-only match. */
  snippet: string;
  /** The first block whose text holds the first word, to open the page at; null when only the title matched. */
  blockId: string | null;
}

/**
 * `GET …/search?q=&cursor=` — 20 at a time. With `only=meetings` (KG-32) only
 * pages that hold a meeting: the best 20, `nextCursor` always null, and a
 * `cursor` is refused. With `can=edit` (KG-33) only pages
 * the caller may change, no databases or rows: again the best 20 and no more.
 */
export interface SearchPagesResponse {
  results: PublicSearchResult[];
  nextCursor: string | null;
}

/** `GET …/pages/{id}/backlinks` — live pages that link to this one. */
export interface BacklinksResponse {
  pages: PublicPage[];
}

// ── Synced blocks (keeper-blocks KB-4) ───────────────────────

/** `POST …/synced-blocks`: make a synced block on a page (edit access to it needed). */
export interface CreateSyncedBlockRequest {
  /** The page it is made on (`pg_…`); its access is where the block's starts. */
  originPageId: string;
  /** Its first content; one empty paragraph when absent. At most 200 blocks. */
  blocks?: PageBlockInput[];
}

export interface PublicSyncedBlock {
  /** `syn_<32 hex>`: the `syncedId` prop of every `syncedBlock` that shows it. */
  id: string;
  originPageId: string;
  createdAt: string;
}

export interface CreateSyncedBlockResponse {
  syncedBlock: PublicSyncedBlock;
}

/**
 * `GET …/synced-blocks/{id}`: the block and the live pages showing it that
 * the caller may open (no others are named). 404 when they may open none.
 */
export interface GetSyncedBlockResponse {
  syncedBlock: PublicSyncedBlock;
  pages: Array<{ id: string; title: string; icon: string | null }>;
  /** Whether the caller may edit its content (edit access to one of those pages). */
  canEdit: boolean;
}

/** `GET …/synced-blocks/{id}/doc` answers as a page's document does. */
export type GetSyncedDocResponse = GetPageDocResponse;
/** `POST …/synced-blocks/{id}/doc` takes and answers what a page's document save does (no `checkpoint`). */
export type MergeSyncedDocRequest = Omit<MergePageDocRequest, "checkpoint">;
export type MergeSyncedDocResponse = MergePageDocResponse;

// ── Embeds (keeper-blocks KB-5) ──────────────────────────────

/** `GET …/embeds/resolve?url=`: what a link embeds as. 422 `not_embeddable` off the allow-list. */
export interface ResolveEmbedResponse {
  provider: string;
  providerName: string;
  /** The URL the frame loads; the app derives it again from the link and frames only that. */
  embedUrl: string;
  /** The provider's title for the link, "" when it has none or did not answer. */
  title: string;
  /** A frame height in px for the page's width. */
  height: number;
}

// ── Reminders (keeper-blocks KB-7) ───────────────────────────

export interface PublicReminder {
  /** `rem_<32 hex>`. */
  id: string;
  pageId: string;
  blockId: string;
  /** ISO, UTC. */
  dueAt: string;
}

/** `GET …/reminders?mine=1`: the caller's scheduled reminders, soonest first (at most 100). */
export interface ListRemindersResponse {
  reminders: PublicReminder[];
}

// ── KS-7: sharing, restriction and guests ────────────────────────────────

export const ACCESS_ROLES = ["view", "comment", "edit", "full"] as const;
export type AccessRole = (typeof ACCESS_ROLES)[number];
export type AccessLevel = "none" | AccessRole;

/**
 * Who a grant is for. `serviceId` is an API key's service principal, `sp_…`
 * (KU-2): it takes `view`, `comment` or `edit`, never `full`, and gives the
 * key no more than its workspace role does. `groupId` is a group, `grp_…`
 * (KT-4): the grant is each of its members', while they are in it.
 */
export type GrantPrincipal = { userId: string } | { email: string } | { workspace: true } | { serviceId: string } | { groupId: string };

/** One line of a page's access list (design §4): a grant on it or inherited from above. */
export interface PublicAccessEntry {
  /** `grt_…`; changed or removed on the page it is from. */
  grantId: string;
  principal: GrantPrincipal;
  role: AccessRole;
  /** The page the grant sits on, `pg_…`. */
  from: string;
  fromTitle: string;
  /** True when it sits on an ancestor. */
  inherited: boolean;
}

/** `GET …/pages/{id}/access`. `read` and `write` as since KC-2 (the room uses them). */
export interface GetPageAccessResponse {
  read: true;
  write: boolean;
  /** The caller's level on the page. */
  level: AccessLevel;
  /** True when the caller may change who has access (full). */
  canShare: boolean;
  /** The nearest restricted page at or above, or null when everyone in the workspace inherits. */
  restricted: { pageId: string; title: string; inherited: boolean } | null;
  entries: PublicAccessEntry[];
  /** KG-33: anyone on the web can read it: it is published, or a page above it is. Missing when that could not be read, for an agent, and from older servers. */
  published?: boolean;
  /** KG-33: where the page is, as `PublicPage` has it, at the moment of this answer. Missing for an agent and from older servers. */
  place?: { parentId: string | null; teamspaceId: string | null };
  /** KT-5: what the workspace's settings allow here; missing when they could not be read. */
  allowed?: { guests: boolean; publish: boolean; export: boolean };
}

/** `PUT …/pages/{id}/grants`. */
export interface PutGrantRequest {
  principal: GrantPrincipal;
  role: AccessRole;
  /** KX-4: leave someone who has this role or a higher one on the page as they are. */
  onlyRaise?: boolean;
}

export interface PutGrantResponse {
  grant: PublicAccessEntry;
  /** With DEBUG_DELIVERY on (stage), the link the guest's email would carry. */
  inviteLink?: string;
}

/** `GET …/shared` — pages granted to the caller whose parent they cannot open. */
export interface SharedPagesResponse {
  pages: PublicPage[];
}

export interface PublicGuest {
  email: string;
  pages: number;
}

/** `GET …/guests` — owners and admins. */
export interface GuestsResponse {
  guests: PublicGuest[];
}

/** `GET …/restricted-pages` — owners: restricted pages with no full holder left in the workspace. */
export interface RestrictedPagesResponse {
  pages: Array<{ id: string; title: string }>;
}

/** `GET /v1/shared-with-me` — per workspace where the caller holds email grants. */
export interface SharedWithMeResponse {
  workspaces: Array<{
    orgId: string;
    name: string;
    slug: string;
    pages: Array<{ id: string; title: string; icon: string | null; role: AccessRole }>;
  }>;
}

/** `DELETE …/pages/{id}/grants/{grantId}`. */
export interface DeleteGrantResponse {
  grantId: string;
  /** False when no such grant was left to remove. */
  removed: boolean;
}

/** `PUT` and `DELETE …/pages/{id}/restriction`. */
export interface PageRestrictionResponse {
  pageId: string;
  restricted: boolean;
}

/** `POST …/pages/{id}/access/reclaim` — an owner takes full on an orphaned restricted page. */
export interface ReclaimPageResponse {
  pageId: string;
  reclaimed: true;
}

/** `DELETE …/guests/{email}` — every grant the guest held in the workspace. */
export interface RemoveGuestResponse {
  email: string;
  removedGrants: number;
}

// ── KS-9: publish to web ─────────────────────────────────────────────────

/** `PUT …/pages/{id}/public-link`. */
export interface PutPublicLinkRequest {
  /** Allow search engines (default false: every public page says noindex). */
  indexable?: boolean;
}

/** `GET`/`PUT …/pages/{id}/public-link`: the page's link, or null when it is not published. */
export interface PublicLinkResponse {
  publicLink: { slug: string; indexable: boolean; createdAt: string } | null;
}

/** `DELETE …/pages/{id}/public-link`. */
export interface DeletePublicLinkResponse {
  removed: boolean;
}

/** A page of a published tree, as a visitor sees it. */
export interface PublicTreePage {
  id: string;
  title: string;
  icon: string | null;
}

/**
 * `GET /v1/public/pages/{slug}` and `…/{slug}/{pageId}`: no session. Only
 * what a visitor may see: never an org id, an actor, a member's name, a
 * comment or a page outside the published tree.
 */
export interface PublicPageResponse {
  slug: string;
  page: PublicTreePage & { cover: string | null };
  /** Escaped HTML from `blocksToHtml`. */
  html: string;
  /** Live, unrestricted sub-pages. */
  children: PublicTreePage[];
  /** From the published page down to this page's parent. */
  breadcrumb: PublicTreePage[];
  indexable: boolean;
}
