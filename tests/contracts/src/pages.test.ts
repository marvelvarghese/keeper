import * as contracts from "@saas/contracts";
import {
  CLIENT_PAGE_ID_PATTERN,
  PAGE_ACTIONS,
  PAGE_DOC_FRAGMENT,
  PAGE_DOC_MAX_BYTES,
  PAGE_ERROR_CODES,
  PAGE_JSON_BODY_MAX_BYTES,
  PAGE_KINDS,
  PAGE_VERSION_PAUSE_MS,
  PAGE_VERSION_REASONS,
  PAGE_VERSION_RETENTION,
  isClientPageId,
} from "@saas/contracts/pages";
import type {
  CreatePageRequest,
  GetPageDocResponse,
  GetPageResponse,
  ListFavoritesResponse,
  ListPageBlocksResponse,
  ListPagesResponse,
  ListRecentsResponse,
  ListTrashResponse,
  MergePageDocRequest,
  MergePageDocResponse,
  PageBlockInput,
  PublicBlock,
  PublicPage,
  PurgePageResponse,
  RestorePageResponse,
  TrashPageResponse,
  UpdatePageRequest,
} from "@saas/contracts/pages";
import { ERROR_CODES } from "@saas/contracts/errors";

const page: PublicPage = {
  id: "pg_00000000000000000000000000000001",
  orgId: "org_00000000000000000000000000000001",
  parentId: null,
  kind: "page",
  databaseId: null,
  title: "Roadmap",
  icon: null,
  cover: null,
  position: "a0",
  createdBy: "usr_00000000000000000000000000000001",
  updatedBy: "usr_00000000000000000000000000000001",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  trashedAt: null,
  trashedRoot: null,
  hasChildren: false,
};

describe("contracts: pages constants", () => {
  it("names the Yjs fragment the server and the browser editor both bind to", () => {
    expect(PAGE_DOC_FRAGMENT).toBe("document");
  });

  it("caps a document at 1 MB and starts a new checkpoint after thirty seconds without a save", () => {
    expect(PAGE_DOC_MAX_BYTES).toBe(1024 * 1024);
    expect(PAGE_VERSION_PAUSE_MS).toBe(30_000);
  });

  it("lists the kinds and version reasons the migration's CHECK constraints allow", () => {
    expect([...PAGE_KINDS]).toEqual(["page", "database", "row"]);
    expect([...PAGE_VERSION_REASONS]).toEqual(["autosave", "agent", "restore", "manual"]);
  });

  it("keeps a page's newest 100 versions and reads at most 16 KB of JSON outside the merge", () => {
    expect(PAGE_VERSION_RETENTION).toBe(100);
    expect(PAGE_JSON_BODY_MAX_BYTES).toBe(16 * 1024);
  });

  it("adds page and file error codes without touching the baseline's", () => {
    expect(PAGE_ERROR_CODES).toEqual({
      PAGE_IN_TRASH: "page_in_trash",
      PAGE_CYCLE: "page_cycle",
      DOC_TOO_LARGE: "doc_too_large",
      FILE_TOO_LARGE: "file_too_large",
      UNSUPPORTED_MEDIA: "unsupported_media",
      BLOCK_NOT_FOUND: "block_not_found",
      SCHEMA_TOO_NEW: "schema_too_new",
      VERSION_NOT_FOUND: "version_not_found",
      COMMENT_NOT_FOUND: "comment_not_found",
      NOT_EMBEDDABLE: "not_embeddable",
      TURNED_OFF: "turned_off_by_workspace",
      PAGE_CHANGED: "page_changed",
    });
    const baseline = Object.values(ERROR_CODES) as string[];
    for (const code of Object.values(PAGE_ERROR_CODES)) expect(baseline).not.toContain(code);
  });

  it("has no code of its own for a missing page: that is the baseline's not_found", () => {
    // A page that is not there and a page the caller may not see answer alike.
    expect(Object.values(PAGE_ERROR_CODES)).not.toContain("page_not_found");
    expect(ERROR_CODES.NOT_FOUND).toBe("not_found");
  });

  it("lists the six page policy actions", () => {
    expect([...PAGE_ACTIONS]).toEqual(["page.read", "page.create", "page.update", "page.delete", "page.purge", "page.comment"]);
  });

  it("is re-exported from the package root", () => {
    expect(contracts.PAGE_DOC_FRAGMENT).toBe(PAGE_DOC_FRAGMENT);
    expect(contracts.PAGE_ERROR_CODES).toBe(PAGE_ERROR_CODES);
    expect(contracts.isClientPageId).toBe(isClientPageId);
    expect(contracts.CLIENT_PAGE_ID_PATTERN).toBe(CLIENT_PAGE_ID_PATTERN);
  });
});

describe("contracts: client-chosen page ids (KN-1)", () => {
  it("accepts pg_ and a v4 UUID's hex, as randomUUID() makes one", () => {
    expect(isClientPageId("pg_0123456789ab4def8123456789abcdef")).toBe(true);
    for (const variant of ["8", "9", "a", "b"]) {
      expect(isClientPageId(`pg_0123456789ab4def${variant}123456789abcdef`)).toBe(true);
    }
    // Random v4 UUIDs.
    for (const uuid of [
      "fbe0aecb-0f8f-4033-a7bf-6072e9f73072",
      "f9947ca2-9378-41d8-b2d0-a94566e57694",
      "208fb473-90e9-4af5-95be-d2818773c0d1",
      "a2dddddb-4681-40f2-8339-71e6392ee7bd",
    ]) {
      expect(isClientPageId(`pg_${uuid.replace(/-/g, "")}`)).toBe(true);
    }
  });

  it("refuses everything else", () => {
    for (const value of [
      "pg_0123456789ab1def8123456789abcdef", // version 1
      "pg_0123456789ab4def7123456789abcdef", // variant 0
      "pg_0123456789ab4defc123456789abcdef", // variant 110
      "pg_0123456789AB4DEF8123456789ABCDEF", // upper case
      "pg_0123456789ab4def8123456789abcde", // short
      "pg_0123456789ab4def8123456789abcdef0", // long
      "0123456789ab4def8123456789abcdef", // no prefix
      "file_0123456789ab4def8123456789abcdef",
      "pg_01234567-89ab-4def-8123-456789abcdef",
      "",
      null,
      42,
    ]) {
      expect(isClientPageId(value)).toBe(false);
    }
  });

  it("CreatePageRequest carries the optional id", () => {
    const withId: CreatePageRequest = { id: "pg_0123456789ab4def8123456789abcdef", title: "Offline note" };
    expect(withId.id).toBe("pg_0123456789ab4def8123456789abcdef");
  });
});

describe("contracts: page types", () => {
  it("PublicPage carries the tree, the trash and the actor fields", () => {
    expect(page.parentId).toBeNull();
    expect(page.trashedRoot).toBeNull();
    expect(page.hasChildren).toBe(false);
    const trashed: PublicPage = { ...page, trashedAt: page.updatedAt, trashedRoot: page.id };
    expect(trashed.trashedRoot).toBe(page.id);
  });

  it("CreatePageRequest and UpdatePageRequest are all-optional, with null meaning top level or cleared", () => {
    const empty: CreatePageRequest = {};
    expect(empty.parentId).toBeUndefined();
    const nested: CreatePageRequest = { parentId: page.id, title: "Child", icon: "📄", afterId: page.id, kind: "page" };
    expect(nested.kind).toBe("page");
    const toTop: UpdatePageRequest = { parentId: null, icon: null, cover: null };
    expect(toTop.parentId).toBeNull();
    const reorder: UpdatePageRequest = { beforeId: page.id };
    expect(reorder.afterId).toBeUndefined();
  });

  it("responses describe the data payload", () => {
    const got: GetPageResponse = { page, breadcrumb: [{ id: page.id, title: "Parent", icon: null }] };
    const listed: ListPagesResponse = { pages: [page] };
    const trash: ListTrashResponse = { pages: [] };
    const trashed: TrashPageResponse = { page, trashedCount: 3 };
    const restored: RestorePageResponse = { page, restoredCount: 3 };
    const purged: PurgePageResponse = { id: page.id, purgedCount: 3 };
    expect(got.breadcrumb).toHaveLength(1);
    expect(listed.pages).toHaveLength(1);
    expect(trash.pages).toEqual([]);
    expect(trashed.trashedCount + restored.restoredCount + purged.purgedCount).toBe(9);
  });

  it("the document crosses the wire as base64 with a seq", () => {
    const doc: GetPageDocResponse = { state: "AAA=", seq: 0, schemaVersion: 1 };
    const request: MergePageDocRequest = { update: "AAA=" };
    const withVector: MergePageDocRequest = { update: "AAA=", stateVector: "AA==" };
    const response: MergePageDocResponse = { seq: 1, update: "AAA=" };
    expect(doc.seq).toBe(0);
    expect(request.stateVector).toBeUndefined();
    expect(withVector.stateVector).toBe("AA==");
    expect(response.seq).toBe(1);
  });

  it("a block of the projection is flat; a block input is a tree", () => {
    const block: PublicBlock = {
      id: "b1",
      parentId: null,
      position: 0,
      depth: 0,
      type: "paragraph",
      props: { textAlignment: "left" },
      text: "Hello",
    };
    const blocks: ListPageBlocksResponse = { blocks: [block], seq: 4 };
    const input: PageBlockInput = {
      type: "bulletListItem",
      content: "parent",
      children: [{ type: "bulletListItem", content: "child" }],
    };
    expect(blocks.blocks[0]!.depth).toBe(0);
    expect(input.children).toHaveLength(1);
    expect(input.id).toBeUndefined();
  });

  it("favorites and recents wrap a page", () => {
    const favorites: ListFavoritesResponse = { favorites: [{ page, position: "a0", createdAt: page.createdAt }] };
    const recents: ListRecentsResponse = { recents: [{ page, visitedAt: page.createdAt }] };
    expect(favorites.favorites[0]!.page.id).toBe(page.id);
    expect(recents.recents[0]!.visitedAt).toBe(page.createdAt);
  });
});
