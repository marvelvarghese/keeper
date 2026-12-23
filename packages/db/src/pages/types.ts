import type { SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";

export type PagesRepositoryError =
  | { kind: "not_found" }
  /**
   * A guarded write lost a race. `entity` says which guard: `position` — the
   * sibling slot the caller computed was taken meanwhile (pick again); anything
   * else — the row it was aimed at changed underneath it (read again).
   */
  | { kind: "conflict"; entity: string }
  /** The block projection would not fit the one atomic batch of a merge. */
  | { kind: "too_large" }
  | { kind: "internal"; message: string };

export type PagesResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: PagesRepositoryError };

export interface Page {
  id: string;
  orgId: string;
  parentId: string | null;
  kind: string;
  databaseId: string | null;
  title: string;
  icon: string | null;
  cover: string | null;
  /** Fractional index among siblings; byte-ordered text. */
  position: string;
  /** Public subject ids (`usr_…`), not UUIDs. */
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
  trashedAt: Date | null;
  trashedRoot: string | null;
  /** True when at least one child is not in the trash. */
  hasChildren: boolean;
  /** KT-2: the teamspace it is in; null for the workspace section. */
  teamspaceId: string | null;
  /** KG-33: it holds a meeting. Only where it was asked for (`filedMeetings`). */
  holdsMeeting?: boolean;
}

export interface PageCrumb {
  id: string;
  title: string;
  icon: string | null;
}

/** A page in the library (KG-23): the page and the top-level page it sits under. */
export interface LibraryPage extends Page {
  /** The top-level ancestor (the page itself when it is top level). */
  rootId: string;
  rootTitle: string;
  /** The value the list is ordered by, for the next cursor. */
  sortKey: string;
}

/** Where the library continues after: the sort key and id of the last row read. */
export interface LibraryCursor {
  key: string;
  id: string;
}

export interface ListLibraryOptions {
  /** `edited`: newest edit first; `title`: A to Z, case-insensitive. */
  sort: "edited" | "title";
  limit: number;
  after?: LibraryCursor;
  /** Only pages this subject (`usr_...`) created. */
  createdBy?: string;
  /** Only pages under (or being) this top-level page. */
  rootId?: Uuid;
  /** An agent confined to a subtree sees only that subtree. */
  confinedTo?: Uuid;
}

export interface CreatePageInput {
  id: Uuid;
  orgId: Uuid;
  parentId: Uuid | null;
  kind: string;
  title: string;
  icon: string | null;
  position: string;
  /** Public subject id of the creating actor. */
  actor: string;
  createdAt: Date;
  /** KD-2: the database a `row` belongs to (its parent). */
  databaseId?: Uuid | null;
  /** KU-4: written in the same batch, so the page is made with them or not at all. */
  with?: SqlStatement[];
  /** KT-2: the teamspace of a top-level page; under a parent it is always the parent's. */
  teamspaceId?: Uuid | null;
}

/** `undefined` leaves a column alone; `null` clears a nullable one. */
export interface UpdatePageInput {
  /** What these held when the write was decided: if one was changed since, nothing is written, and it is a conflict. */
  was?: { title?: string; icon?: string | null; cover?: string | null };
  title?: string;
  icon?: string | null;
  cover?: string | null;
  /** Present (even as null = top level) only when the page moves. */
  parentId?: Uuid | null;
  /**
   * KT-2: with `parentId`, the section the page leaves and the one it lands
   * in (null = the workspace section), as the caller read and allowed them.
   * The move is refused (`conflict`) when either is no longer so.
   */
  section?: { from: Uuid | null; to: Uuid | null };
  position?: string;
  /** Public subject id of the acting actor. */
  actor: string;
  updatedAt: Date;
}

export interface PositionCursor {
  position: string;
  id: string;
}

export interface TimeCursor {
  /** ISO-8601 instant. */
  at: string;
  id: string;
}

export interface PagedResult<T, C> {
  items: T[];
  nextCursor: C | null;
}

export interface Favorite {
  page: Page;
  position: string;
  createdAt: Date;
}

export interface Recent {
  page: Page;
  visitedAt: Date;
}

// ── Uploaded files ───────────────────────────────────────────

export type PageFileKind = "image" | "video" | "audio" | "file";

export interface PageFile {
  id: string;
  orgId: string;
  pageId: string;
  r2Key: string;
  name: string;
  mime: string;
  size: number;
  kind: PageFileKind;
  createdBy: string;
  createdAt: Date;
  deletedAt: Date | null;
}

export interface CreateFileInput {
  id: Uuid;
  orgId: Uuid;
  pageId: Uuid;
  r2Key: string;
  name: string;
  mime: string;
  size: number;
  kind: PageFileKind;
  /** Public subject id of the uploading actor. */
  actor: string;
  createdAt: Date;
}

// ── The document ─────────────────────────────────────────────

export interface StoredPageDoc {
  /** The page the document belongs to — read in the same query as the doc. */
  page: { id: string; trashedAt: Date | null; updatedBy: string };
  /** Null until the first merge. */
  stateB64: string | null;
  /** 0 until the first merge. */
  seq: number;
  /**
   * The highest editor schema version (`BLOCKS_SCHEMA_VERSION`) that wrote
   * the document; 1 for a page with no document yet (KB-1).
   */
  schemaVersion: number;
}

export interface BlockRow {
  /** The block's id inside the document. */
  id: string;
  parentId: string | null;
  position: number;
  depth: number;
  type: string;
  props: Record<string, unknown>;
  text: string;
}

export interface SaveDocBeforeVersionInput {
  id: Uuid;
  actor: string;
  actorType: string;
  stateB64: string;
  createdAt: Date;
}

export interface SaveDocVersionInput {
  id: Uuid;
  reason: "autosave" | "agent" | "restore" | "manual";
  /**
   * When set, the version is written only if the page has no version at or
   * after this instant; when absent it is always written.
   */
  unlessNewerThan?: Date;
  /**
   * KC-13, the autosave checkpoint: when the page's newest version is this
   * actor's own autosave from at or after this instant (they are still
   * typing), that version takes this state and time instead of a new one being
   * written; otherwise a new autosave version starts. One checkpoint per
   * stretch of typing, a new one after each pause.
   */
  continueWithin?: Date;
  /** KC-13: a saved checkpoint (Cmd-S): written unless the newest version already holds this state. */
  unlessSameAsNewest?: boolean;
  /**
   * Optional before-state snapshot written in the same atomic batch (reason
   * `autosave`) unless the newest version of this page already holds
   * `beforeVersion.stateB64`.
   */
  beforeVersion?: SaveDocBeforeVersionInput;
  /**
   * The internal caller the write came through (`meetings-worker` for
   * Enhance), written to `kp_page_versions.via`. Absent for every other
   * write, which then does not name the column at all.
   */
  via?: string;
  /**
   * Retention: after this write the page keeps only its newest `keep`
   * versions (at least 1); older ones are deleted in the same batch.
   */
  keep: number;
}

/** A `kp_page_versions` row without its document. */
export interface PageVersionSummary {
  id: string;
  /** Public subject id (`usr_…`), or `agc_…` for an agent connection. */
  actor: string;
  actorType: string;
  reason: string;
  /** The internal caller the write came through, or null. */
  via: string | null;
  createdAt: Date;
}

export interface SaveDocInput {
  orgId: Uuid;
  pageId: Uuid;
  /** The `seq` the caller read; 0 when it read no document. */
  expectedSeq: number;
  stateB64: string;
  blocks: BlockRow[];
  /** Public subject id and type of the acting actor. */
  actor: string;
  actorType: string;
  now: Date;
  version: SaveDocVersionInput | null;
  /**
   * The editor schema version of the writer. The stored version becomes the
   * larger of the two; it never goes down. Absent, a new document starts at 1
   * and an existing one keeps its version.
   */
  schemaVersion?: number;
  /**
   * KC-9: inbox items for people this merge mentions, each `{ id, userId,
   * blockId }`, already checked to be able to read the page and not to be
   * the actor. Written in the batch only where the (block, person) pair is
   * new against the stored kp_mentions, and the person has no mention item
   * on this page from the last 24 hours (KC-9 review: per page, not per
   * block, so pasting many mentions makes one item); `actor` is the item's
   * actor. At most one entry per person.
   */
  mentionInbox?: Array<{ id: string; userId: string; blockId: string }>;
  /**
   * KB-4: the synced blocks this page now shows, `{ syncedId, blockId }`,
   * already checked to be ones the actor may reference. When set, the page's
   * kp_synced_refs are rebuilt from it in the batch.
   */
  syncedRefs?: Array<{ syncedId: Uuid; blockId: string }>;
  /**
   * KB-7: every reminder in the document (`{ id, userId, dueAt, blockId }`).
   * When set, the page's kp_reminders are brought in line in the batch: the
   * actor's upserted, those gone from the document cancelled.
   */
  reminders?: Array<{ id: string; userId: string; dueAt: string; blockId: string }>;
}

export interface PagesRepository {
  /**
   * `conflict` on `parent` when the parent is not a live page of the
   * organization; `conflict` on `position` when a sibling holds the position;
   * `conflict` on `page` when the id is already taken — in this organization
   * or any other (KN-1: a client may choose the id). Says nothing about which.
   */
  createPage(input: CreatePageInput): Promise<PagesResult<Page>>;
  getPage(orgId: Uuid, pageId: Uuid): Promise<PagesResult<Page>>;
  listChildren(
    orgId: Uuid,
    parentId: Uuid | null,
    /** `teamspaceId` (KT-2) keeps one section of the top level: a teamspace, or null for the workspace section. */
    params: {
      limit: number;
      cursor: PositionCursor | null;
      teamspaceId?: Uuid | null;
      /** KG-33: say which pages hold a meeting, and leave those at the top of the workspace section out. */
      filedMeetings?: boolean;
    },
  ): Promise<PagesResult<PagedResult<Page, PositionCursor>>>;
  /** Ancestors of a page, outermost first. */
  getAncestors(orgId: Uuid, pageId: Uuid): Promise<PagesResult<PageCrumb[]>>;
  /** True when `candidateId` is `pageId` itself or lies anywhere beneath it. */
  isSelfOrDescendant(orgId: Uuid, pageId: Uuid, candidateId: Uuid): Promise<PagesResult<boolean>>;

  /**
   * The greatest sibling position under a parent (trashed siblings included),
   * or null. At the top level the siblings are those of one section:
   * `teamspaceId`, or the workspace section without it (KT-2).
   */
  lastChildPosition(orgId: Uuid, parentId: Uuid | null, teamspaceId?: Uuid | null): Promise<PagesResult<string | null>>;
  /** The smallest sibling position strictly greater than `position`, or null. */
  nextSiblingPosition(orgId: Uuid, parentId: Uuid | null, position: string, teamspaceId?: Uuid | null): Promise<PagesResult<string | null>>;
  /** The greatest sibling position strictly smaller than `position`, or null. */
  previousSiblingPosition(orgId: Uuid, parentId: Uuid | null, position: string, teamspaceId?: Uuid | null): Promise<PagesResult<string | null>>;

  /**
   * Rename, re-decorate, move or reorder a live page in one guarded statement:
   * a trashed page, or a move that would create a cycle, changes nothing and
   * answers `conflict` on `page`; a position another sibling already holds
   * answers `conflict` on `position`. `updated_at` / `updated_by` change only
   * with the title, icon or cover, not with a move or a reorder.
   */
  updatePage(orgId: Uuid, pageId: Uuid, input: UpdatePageInput): Promise<PagesResult<Page>>;

  /** Move a live page and its live descendants to the trash. Value = rows trashed. */
  trashPage(orgId: Uuid, pageId: Uuid, at: Date): Promise<PagesResult<number>>;
  /**
   * Bring back everything one trashing took, in one statement that also checks
   * where it comes back. With `moveToTop` null the root returns in place, and
   * only if it has no parent or its parent is live; with `moveToTop` it is
   * re-homed at the top level, and only if its parent is gone or in the trash.
   * `conflict` on `page` when nothing was restored (not in the trash, or the
   * parent is not as the caller decided — read again); `conflict` on
   * `position` when the top-level slot was taken.
   */
  restorePage(
    orgId: Uuid,
    rootId: Uuid,
    moveToTop: { position: string } | null,
  ): Promise<PagesResult<number>>;
  /** Delete a trashed page, its subtree and everything hanging off them. Value = pages deleted. */
  purgePage(orgId: Uuid, pageId: Uuid): Promise<PagesResult<number>>;
  /** Delete these files (KY-1). Answers the stored objects no file shows any more, also of those deleted before. */
  deleteFiles(orgId: Uuid, fileIds: readonly string[], at: Date): Promise<PagesResult<string[]>>;
  /**
   * Same atomic batch as `purgePage`, also returning the `kp_files` rows that
   * were actually soft-deleted by the batch (`RETURNING *`) so the caller only
   * deletes objects for rows this batch deleted (no TOCTOU race with restore).
   */
  purgePageWithFiles(
    orgId: Uuid,
    pageId: Uuid,
    /** KG-30: only if the root was put in the trash before this time. */
    trashedBefore?: Date,
  ): Promise<PagesResult<{ purgedCount: number; deletedFiles: PageFile[] }>>;
  /**
   * KG-30: pages put in the trash before `cutoff` (trashed roots only), in
   * every organization, oldest first: the ones the daily purge deletes.
   */
  listExpiredTrash(
    cutoff: Date,
    limit: number,
    after?: { trashedAt: Date; id: string } | null,
  ): Promise<PagesResult<Page[]>>;
  /** Trashed roots, most recently trashed first. */
  listTrash(
    orgId: Uuid,
    params: { limit: number; cursor: TimeCursor | null; rootPageId?: Uuid },
  ): Promise<PagesResult<PagedResult<Page, TimeCursor>>>;

  /** A repeat keeps the first position. `conflict` on `position` when the slot was taken. */
  putFavorite(input: {
    orgId: Uuid;
    userId: string;
    pageId: Uuid;
    position: string;
    createdAt: Date;
  }): Promise<PagesResult<{ position: string; createdAt: Date }>>;
  deleteFavorite(orgId: Uuid, userId: string, pageId: Uuid): Promise<PagesResult<boolean>>;
  lastFavoritePosition(orgId: Uuid, userId: string): Promise<PagesResult<string | null>>;
  /** The member's favorites whose page is not in the trash, in favorite order. */
  listFavorites(orgId: Uuid, userId: string, rootPageId?: Uuid): Promise<PagesResult<Favorite[]>>;

  touchRecent(orgId: Uuid, userId: string, pageId: Uuid, at: Date): Promise<PagesResult<true>>;
  /** The member's recently visited live pages, newest first. */
  listRecents(orgId: Uuid, userId: string, limit: number, rootPageId?: Uuid): Promise<PagesResult<Recent[]>>;

  /** True if `targetPageId` is `rootPageId` or a descendant of it within `orgId`. */
  isPageInSubtree(orgId: Uuid, rootPageId: Uuid, targetPageId: Uuid): Promise<PagesResult<boolean>>;

  /**
   * Every live page and database of the organization (not database rows, not
   * pages under a trashed page), with its top-level ancestor, in one sorted
   * page of the library (KG-23).
   */
  listLibrary(orgId: Uuid, opts: ListLibraryOptions): Promise<PagesResult<LibraryPage[]>>;

  /** Case-insensitive title substring search on live pages, newest first. */
  searchPagesByTitle(
    orgId: Uuid,
    query: string,
    opts: { limit: number; rootPageId?: Uuid },
  ): Promise<PagesResult<Page[]>>;

  /** The page and its stored document in one read; `not_found` when the page is not in the org. */
  getPageDoc(orgId: Uuid, pageId: Uuid): Promise<PagesResult<StoredPageDoc>>;
  /**
   * The one atomic write of a merge: the document with `seq + 1`, the page's
   * `updated_*`, a version when asked (and the retention that goes with it),
   * and the block projection. Answers `conflict` — with nothing written — when
   * `expectedSeq` is stale or the page was trashed or removed since it was
   * read, and `too_large` — with nothing written — when the projection would
   * not fit that one batch.
   */
  saveDoc(
    input: SaveDocInput,
  ): Promise<PagesResult<{ seq: number; mentionItems?: Array<{ id: string; userId: string; blockId: string }>; /** With `beforeVersion`: the version that holds that state, this one's or the one there was. */ beforeVersionId?: string | null }>>;
  /**
   * KS-2: live pages of the organization whose full-text row matches `match`
   * (an FTS5 expression the caller built), best first (bm25, title 5:1 over
   * body), with a snippet whose matches sit between U+E000 and U+E001.
   */
  searchPages(
    orgId: Uuid,
    match: string,
    limit: number,
    offset: number,
    /** KH-2: only pages of this teamspace. */
    teamspaceId?: Uuid | null,
    only?: {
      /** KG-32: only pages that hold a meeting. */
      onlyMeetings?: boolean;
      /** KG-33: no databases and no rows. */
      onlyPlainPages?: boolean;
    },
  ): Promise<PagesResult<Array<{ page: Page; snippet: string }>>>;
  /** KS-2: the first block of the page whose text holds `word` (any case), or null. */
  firstBlockContaining(orgId: Uuid, pageId: Uuid, word: string): Promise<PagesResult<string | null>>;
  /** KS-2: live pages of the organization that link to `pageId`, last edited first. */
  listBacklinks(orgId: Uuid, pageId: Uuid, limit: number): Promise<PagesResult<Page[]>>;
  /** A page's versions, newest first, without their documents. */
  /**
   * Versions newest first. KC-4: `before` pages the list: only versions older
   * than that (created at, id) pair.
   */
  listPageVersions(
    orgId: Uuid,
    pageId: Uuid,
    limit: number,
    before?: { createdAt: string; id: string },
  ): Promise<PagesResult<PageVersionSummary[]>>;
  /** KC-9: the people each block of a page mentions now, as stored in kp_mentions. */
  listUserMentions(orgId: Uuid, pageId: Uuid): Promise<PagesResult<Array<{ blockId: string; userId: string }>>>;
  /** KC-4: one version with its stored state; not_found when it is not this page's. */
  getPageVersion(
    orgId: Uuid,
    pageId: Uuid,
    versionId: Uuid,
  ): Promise<PagesResult<PageVersionSummary & { stateB64: string }>>;
  /** The block projection in document order, with the `seq` it was built from. */
  listBlocks(orgId: Uuid, pageId: Uuid): Promise<PagesResult<{ blocks: BlockRow[]; seq: number }>>;

  /**
   * Insert a file row guarded on the owning page existing and not being in the
   * trash. Answers `conflict` on `page` if the page was trashed or removed.
   */
  createFile(input: CreateFileInput): Promise<PagesResult<PageFile>>;
  /** Live (`deleted_at IS NULL`) file row scoped to org; `not_found` otherwise. */
  getFile(orgId: Uuid, fileId: Uuid): Promise<PagesResult<PageFile>>;
  /** Live (`deleted_at IS NULL`) file row by id (for signed content route); `not_found` otherwise. */
  getFileById(fileId: Uuid): Promise<PagesResult<PageFile>>;
  /** Non-deleted files belonging to any page in a trashed subtree. */
  listActiveFilesForTrashedSubtree(orgId: Uuid, pageId: Uuid): Promise<PagesResult<PageFile[]>>;

  /**
   * Insert a new agent connection. When `rootPageId` is provided, guards on
   * that page existing in `orgId` and not being trashed (answers `conflict` on
   * `page` otherwise).
   */
  createAgentConnection(input: CreateAgentConnectionInput): Promise<PagesResult<AgentConnection>>;
  /** Load an active (`revoked_at IS NULL`) connection scoped to org; `not_found` otherwise. */
  getAgentConnection(orgId: Uuid, connectionId: Uuid): Promise<PagesResult<AgentConnection>>;
  /** Load a connection by id (for token resolution / actor lookup); `not_found` if absent. */
  getAgentConnectionById(connectionId: Uuid): Promise<PagesResult<AgentConnection>>;
  /** List active (`revoked_at IS NULL`) connections in an org: one member's with `userId`, or everyone's, the revoked ones too with `revoked`. */
  listAgentConnections(
    orgId: Uuid,
    opts?: { userId?: string; revoked?: boolean },
  ): Promise<PagesResult<AgentConnection[]>>;
  /** Mark a live connection revoked; `not_found` if missing or already revoked. */
  revokeAgentConnection(
    orgId: Uuid,
    connectionId: Uuid,
    revokedBy: string,
    at: Date,
  ): Promise<PagesResult<AgentConnection>>;
  /** Update `last_used_at` if null or older than 60s before `at`. */
  touchAgentConnectionLastUsed(connectionId: Uuid, at: Date): Promise<PagesResult<true>>;
}

export type AgentConnectionAccess = "read" | "write";
export type AgentConnectionVia = "token" | "oauth";

export interface AgentConnection {
  id: string;
  orgId: string;
  userId: string;
  name: string;
  access: AgentConnectionAccess;
  rootPageId: string | null;
  via: AgentConnectionVia;
  tokenHash: string | null;
  tokenPrefix: string | null;
  oauthClientId: string | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  revokedBy: string | null;
  createdAt: Date;
}

export interface CreateAgentConnectionInput {
  id: Uuid;
  orgId: Uuid;
  userId: string;
  name: string;
  access: AgentConnectionAccess;
  rootPageId: Uuid | null;
  via: AgentConnectionVia;
  tokenHash: string | null;
  tokenPrefix: string | null;
  oauthClientId: string | null;
  createdAt: Date;
}
