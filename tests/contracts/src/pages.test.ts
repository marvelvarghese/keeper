import * as contracts from "@saas/contracts";
import {
  PAGE_ACTIONS,
  PAGE_DOC_FRAGMENT,
  PAGE_DOC_MAX_BYTES,
  PAGE_ERROR_CODES,
  PAGE_JSON_BODY_MAX_BYTES,
  PAGE_KINDS,
  PAGE_VERSION_AUTOSAVE_INTERVAL_MS,
  PAGE_VERSION_REASONS,
  PAGE_VERSION_RETENTION,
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

  it("caps a document at 1 MB and snapshots a person's edits every ten minutes", () => {
    expect(PAGE_DOC_MAX_BYTES).toBe(1024 * 1024);
    expect(PAGE_VERSION_AUTOSAVE_INTERVAL_MS).toBe(600_000);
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
    });
    const baseline = Object.values(ERROR_CODES) as string[];
    for (const code of Object.values(PAGE_ERROR_CODES)) expect(baseline).not.toContain(code);
  });

  it("has no code of its own for a missing page: that is the baseline's not_found", () => {
    // A page that is not there and a page the caller may not see answer alike.
    expect(Object.values(PAGE_ERROR_CODES)).not.toContain("page_not_found");
    expect(ERROR_CODES.NOT_FOUND).toBe("not_found");
  });

  it("lists the five page policy actions", () => {
    expect([...PAGE_ACTIONS]).toEqual(["page.read", "page.create", "page.update", "page.delete", "page.purge"]);
  });

  it("is re-exported from the package root", () => {
    expect(contracts.PAGE_DOC_FRAGMENT).toBe(PAGE_DOC_FRAGMENT);
    expect(contracts.PAGE_ERROR_CODES).toBe(PAGE_ERROR_CODES);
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
