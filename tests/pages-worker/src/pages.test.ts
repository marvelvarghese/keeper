import {
  AGENT,
  BILLING,
  BUILDER,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  VIEWER,
  createWorld,
  type World,
} from "./harness";

// pages store the actor's PUBLIC subject id in created_by / updated_by (they
// are TEXT columns, not UUID ones), which is what these assert on.
const OWNER_ID = OWNER.subjectId;
const BUILDER_ID = BUILDER.subjectId;

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(body: Record<string, unknown> = {}, actor = OWNER): Promise<string> {
  const res = await world.call("POST", "/pages", { body, actor });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function childTitles(parent = "root"): Promise<string[]> {
  const res = await world.call("GET", `/pages?parent=${parent}`);
  expect(res.status).toBe(200);
  return (res.body.data.pages as Array<{ title: string }>).map((p) => p.title);
}

function auditTypes(): string[] {
  return (
    world.database.db.prepare("SELECT type FROM events_event_log ORDER BY occurred_at, rowid").all() as Array<{
      type: string;
    }>
  ).map((row) => row.type);
}

describe("health", () => {
  it("answers in the envelope and reports its bindings", async () => {
    const { route } = await import("@pages-worker/router");
    const res = await route(new Request("https://pages.internal/health"), world.env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { service: string; checks: Record<string, { configured: boolean }> } };
    expect(body.data.service).toBe("pages-worker");
    expect(body.data.checks.database?.configured).toBe(true);
    expect(body.data.checks.membership?.configured).toBe(true);
    expect(body.data.checks.policy?.configured).toBe(true);
  });
});

describe("how the edge reaches it", () => {
  it("answers 401 without the actor headers", async () => {
    const res = await world.call("GET", "/pages", { actor: null });
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe("unauthenticated");
  });

  it("answers 404, never 400, for an organization id it cannot parse", async () => {
    const res = await world.call("GET", "/pages", { org: "not-an-org" });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe("not_found");
  });

  it("answers 404 for a path it does not serve and 405 for a method it does not", async () => {
    expect((await world.call("GET", "/pages/pg_x/unknown")).status).toBe(404);
    expect((await world.call("GET", "/nothing")).status).toBe(404);
    const res = await world.call("PUT", "/pages");
    expect(res.status).toBe(405);
    expect(res.body.error?.code).toBe("unsupported");
  });

  it("answers 503 when a binding is missing", async () => {
    delete (world.env as { PLATFORM_DB?: unknown }).PLATFORM_DB;
    const res = await world.call("GET", "/pages");
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe("internal_error");
  });

  it("echoes the request id in the envelope", async () => {
    const res = await world.call("GET", "/pages");
    expect(res.body.meta).toEqual({ requestId: "req_test", cursor: null });
  });
});

describe("POST /pages", () => {
  it("creates a top-level page with public ids and the actor recorded", async () => {
    const res = await world.call("POST", "/pages", { body: { title: "Roadmap", icon: "🗺️" } });
    expect(res.status).toBe(201);
    const page = res.body.data.page;
    expect(page.id).toMatch(/^pg_[0-9a-f]{32}$/);
    expect(page).toMatchObject({
      orgId: ORG_A_PUBLIC,
      parentId: null,
      kind: "page",
      databaseId: null,
      title: "Roadmap",
      icon: "🗺️",
      cover: null,
      createdBy: OWNER_ID,
      updatedBy: OWNER_ID,
      trashedAt: null,
      trashedRoot: null,
      hasChildren: false,
    });
    expect(page.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(typeof page.position).toBe("string");
  });

  it("seeds the new page's document with one empty paragraph, and no version", async () => {
    const res = await world.call("POST", "/pages", { body: { title: "Seeded" }, actor: BUILDER });
    const id = res.body.data.page.id as string;

    const doc = await world.call("GET", `/pages/${id}/doc`);
    expect(doc.body.data.seq).toBe(1);
    const blocks = await world.call("GET", `/pages/${id}/blocks`);
    expect(blocks.body.data.seq).toBe(1);
    expect(blocks.body.data.blocks).toEqual([
      expect.objectContaining({ type: "paragraph", text: "", position: 0, depth: 0, parentId: null }),
    ]);
    expect(world.database.count("kp_page_versions")).toBe(0);
  });

  it("defaults to an untitled page at the end of the list", async () => {
    await createPage({ title: "First" });
    await createPage({});
    await createPage({ title: "Third" });
    expect(await childTitles()).toEqual(["First", "", "Third"]);
  });

  it("nests under a parent and places after a sibling", async () => {
    const parent = await createPage({ title: "Parent" });
    const a = await createPage({ title: "A", parentId: parent });
    await createPage({ title: "C", parentId: parent });
    await createPage({ title: "B", parentId: parent, afterId: a });
    expect(await childTitles(parent)).toEqual(["A", "B", "C"]);

    const top = await world.call("GET", "/pages?parent=root");
    expect(top.body.data.pages).toHaveLength(1);
    expect(top.body.data.pages[0].hasChildren).toBe(true);
  });

  it("refuses a parent that does not exist, and one in the trash", async () => {
    const missing = await world.call("POST", "/pages", {
      body: { parentId: "pg_00000000000000000000000000000000" },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error?.code).toBe("page_not_found");

    const parent = await createPage({ title: "Parent" });
    await world.call("DELETE", `/pages/${parent}`);
    const trashed = await world.call("POST", "/pages", { body: { parentId: parent } });
    expect(trashed.status).toBe(409);
    expect(trashed.body.error?.code).toBe("page_in_trash");
  });

  it("validates the body", async () => {
    const bad = await world.call("POST", "/pages", {
      body: { title: 7, parentId: "prj_123", afterId: 4, kind: "database" },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error?.code).toBe("validation_failed");
    expect(Object.keys((bad.body.error?.details as { fields: object }).fields).sort()).toEqual([
      "afterId",
      "kind",
      "parentId",
      "title",
    ]);

    const notJson = await world.call("POST", "/pages", { rawBody: "{" });
    expect(notJson.status).toBe(422);

    const parent = await createPage({ title: "Parent" });
    const elsewhere = await createPage({ title: "Elsewhere" });
    const wrongSibling = await world.call("POST", "/pages", { body: { parentId: parent, afterId: elsewhere } });
    expect(wrongSibling.status).toBe(422);
  });

  it("records page.created in the audit log", async () => {
    await createPage({ title: "Audited" });
    expect(auditTypes()).toEqual(["page.created"]);
    const audit = world.database.db
      .prepare("SELECT category, description, actor_id, subject_kind FROM events_audit_entries")
      .get() as Record<string, string>;
    expect(audit).toMatchObject({
      category: "pages",
      description: 'Created "Audited"',
      actor_id: OWNER.subjectId,
      subject_kind: "page",
    });
  });
});

describe("GET /pages", () => {
  it("lists children in position order with a cursor", async () => {
    for (const title of ["one", "two", "three", "four", "five"]) await createPage({ title });

    const first = await world.call("GET", "/pages?limit=2");
    expect(first.body.data.pages.map((p: { title: string }) => p.title)).toEqual(["one", "two"]);
    expect(first.body.meta?.cursor).toEqual(expect.any(String));

    const second = await world.call("GET", `/pages?limit=2&cursor=${encodeURIComponent(first.body.meta!.cursor!)}`);
    expect(second.body.data.pages.map((p: { title: string }) => p.title)).toEqual(["three", "four"]);

    const third = await world.call("GET", `/pages?limit=2&cursor=${encodeURIComponent(second.body.meta!.cursor!)}`);
    expect(third.body.data.pages.map((p: { title: string }) => p.title)).toEqual(["five"]);
    expect(third.body.meta?.cursor).toBeNull();
  });

  it("rejects a bad limit or cursor, and an unknown parent", async () => {
    expect((await world.call("GET", "/pages?limit=0")).status).toBe(422);
    expect((await world.call("GET", "/pages?cursor=nope")).status).toBe(422);
    const unknown = await world.call("GET", "/pages?parent=pg_00000000000000000000000000000000");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe("page_not_found");
  });
});

describe("GET /pages/{id}", () => {
  it("returns the page with its breadcrumb, outermost first", async () => {
    const a = await createPage({ title: "A", icon: "🅰️" });
    const b = await createPage({ title: "B", parentId: a });
    const c = await createPage({ title: "C", parentId: b });

    const res = await world.call("GET", `/pages/${c}`);
    expect(res.status).toBe(200);
    expect(res.body.data.page.title).toBe("C");
    expect(res.body.data.page.parentId).toBe(b);
    expect(res.body.data.breadcrumb).toEqual([
      { id: a, title: "A", icon: "🅰️" },
      { id: b, title: "B", icon: null },
    ]);

    const top = await world.call("GET", `/pages/${a}`);
    expect(top.body.data.breadcrumb).toEqual([]);
    expect(top.body.data.page.hasChildren).toBe(true);
  });

  it("answers page_not_found for an unknown or malformed id", async () => {
    const unknown = await world.call("GET", "/pages/pg_00000000000000000000000000000000");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe("page_not_found");
    const malformed = await world.call("GET", "/pages/banana");
    expect(malformed.status).toBe(404);
    expect(malformed.body.error?.code).toBe("page_not_found");
  });
});

describe("PATCH /pages/{id}", () => {
  it("renames and re-decorates, and clears with null", async () => {
    const id = await createPage({ title: "Draft", icon: "📝" });
    const res = await world.call("PATCH", `/pages/${id}`, {
      body: { title: "Final", icon: null, cover: "file_abc" },
      actor: BUILDER,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.page).toMatchObject({
      title: "Final",
      icon: null,
      cover: "file_abc",
      updatedBy: BUILDER_ID,
      createdBy: OWNER_ID,
    });
    // A rename is not an audited move.
    expect(auditTypes()).toEqual(["page.created"]);
  });

  it("reorders among siblings with afterId and beforeId", async () => {
    const a = await createPage({ title: "A" });
    const b = await createPage({ title: "B" });
    const c = await createPage({ title: "C" });

    expect((await world.call("PATCH", `/pages/${c}`, { body: { beforeId: a } })).status).toBe(200);
    expect(await childTitles()).toEqual(["C", "A", "B"]);

    expect((await world.call("PATCH", `/pages/${c}`, { body: { afterId: b } })).status).toBe(200);
    expect(await childTitles()).toEqual(["A", "B", "C"]);

    expect((await world.call("PATCH", `/pages/${a}`, { body: { afterId: b } })).status).toBe(200);
    expect(await childTitles()).toEqual(["B", "A", "C"]);

    // Reordering is not an audited move either.
    expect(auditTypes().filter((type) => type === "page.moved")).toEqual([]);

    // Nor is it an edit: "last edited" stays with whoever last changed the page.
    const before = (await world.call("GET", `/pages/${b}`)).body.data.page;
    const dragged = await world.call("PATCH", `/pages/${b}`, { body: { afterId: c }, actor: BUILDER });
    expect(dragged.body.data.page.position).not.toBe(before.position);
    expect(dragged.body.data.page.updatedBy).toBe(OWNER_ID);
    expect(dragged.body.data.page.updatedAt).toBe(before.updatedAt);
  });

  it("keeps the order after many moves into the same gap", async () => {
    const a = await createPage({ title: "A" });
    await createPage({ title: "Z" });
    const made: string[] = [];
    for (let i = 0; i < 40; i++) made.push(await createPage({ title: `n${i}` }));
    // Drop every page right after A, one by one: each lands in a shrinking gap.
    for (const id of made) {
      expect((await world.call("PATCH", `/pages/${id}`, { body: { afterId: a } })).status).toBe(200);
    }
    const titles = await childTitles();
    expect(titles[0]).toBe("A");
    expect(titles[titles.length - 1]).toBe("Z");
    expect(titles.slice(1, -1)).toEqual(made.map((_, i) => `n${i}`).reverse());
  });

  it("moves under another page, to the end by default, and back to the top", async () => {
    const folder = await createPage({ title: "Folder" });
    await createPage({ title: "Existing", parentId: folder });
    const page = await createPage({ title: "Page" });

    const moved = await world.call("PATCH", `/pages/${page}`, { body: { parentId: folder } });
    expect(moved.status).toBe(200);
    expect(moved.body.data.page.parentId).toBe(folder);
    expect(await childTitles(folder)).toEqual(["Existing", "Page"]);
    expect(await childTitles()).toEqual(["Folder"]);

    const back = await world.call("PATCH", `/pages/${page}`, { body: { parentId: null } });
    expect(back.body.data.page.parentId).toBeNull();
    expect(await childTitles()).toEqual(["Folder", "Page"]);

    expect(auditTypes().filter((type) => type === "page.moved")).toHaveLength(2);
    const payload = JSON.parse(
      (
        world.database.db
          .prepare("SELECT payload FROM events_event_log WHERE type = 'page.moved' ORDER BY rowid LIMIT 1")
          .get() as { payload: string }
      ).payload,
    );
    expect(payload).toMatchObject({ pageId: page, fromParentId: null, toParentId: folder });
  });

  it("moves and positions in one request", async () => {
    const folder = await createPage({ title: "Folder" });
    const first = await createPage({ title: "First", parentId: folder });
    await createPage({ title: "Last", parentId: folder });
    const page = await createPage({ title: "Middle" });
    const res = await world.call("PATCH", `/pages/${page}`, { body: { parentId: folder, afterId: first } });
    expect(res.status).toBe(200);
    expect(await childTitles(folder)).toEqual(["First", "Middle", "Last"]);
  });

  it("refuses to move a page under itself or its own descendant", async () => {
    const a = await createPage({ title: "A" });
    const b = await createPage({ title: "B", parentId: a });
    const c = await createPage({ title: "C", parentId: b });

    const self = await world.call("PATCH", `/pages/${a}`, { body: { parentId: a } });
    expect(self.status).toBe(409);
    expect(self.body.error?.code).toBe("page_cycle");

    const child = await world.call("PATCH", `/pages/${a}`, { body: { parentId: b } });
    expect(child.status).toBe(409);
    expect(child.body.error?.code).toBe("page_cycle");

    const grandchild = await world.call("PATCH", `/pages/${a}`, { body: { parentId: c } });
    expect(grandchild.status).toBe(409);
    expect(grandchild.body.error?.code).toBe("page_cycle");

    // The tree is untouched, and the opposite move is still fine.
    expect(await childTitles()).toEqual(["A"]);
    expect((await world.call("PATCH", `/pages/${c}`, { body: { parentId: a } })).status).toBe(200);
    expect(await childTitles(a)).toEqual(["B", "C"]);
  });

  it("refuses a missing or trashed target parent and a foreign anchor", async () => {
    const page = await createPage({ title: "Page" });
    const other = await createPage({ title: "Other" });
    const nested = await createPage({ title: "Nested", parentId: other });

    const missing = await world.call("PATCH", `/pages/${page}`, {
      body: { parentId: "pg_00000000000000000000000000000000" },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error?.code).toBe("page_not_found");

    const wrongAnchor = await world.call("PATCH", `/pages/${page}`, { body: { afterId: nested } });
    expect(wrongAnchor.status).toBe(422);
    const selfAnchor = await world.call("PATCH", `/pages/${page}`, { body: { afterId: page } });
    expect(selfAnchor.status).toBe(422);
    const both = await world.call("PATCH", `/pages/${page}`, { body: { afterId: other, beforeId: other } });
    expect(both.status).toBe(422);
    const nothing = await world.call("PATCH", `/pages/${page}`, { body: {} });
    expect(nothing.status).toBe(422);

    await world.call("DELETE", `/pages/${other}`);
    const trashedParent = await world.call("PATCH", `/pages/${page}`, { body: { parentId: other } });
    expect(trashedParent.status).toBe(409);
    expect(trashedParent.body.error?.code).toBe("page_in_trash");
  });

  it("refuses to write to a page in the trash", async () => {
    const page = await createPage({ title: "Page" });
    await world.call("DELETE", `/pages/${page}`);
    const res = await world.call("PATCH", `/pages/${page}`, { body: { title: "New" } });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("page_in_trash");
  });
});

describe("trash, restore and delete for good", () => {
  async function tree() {
    const root = await createPage({ title: "Root" });
    const child = await createPage({ title: "Child", parentId: root });
    const grandchild = await createPage({ title: "Grandchild", parentId: child });
    const sibling = await createPage({ title: "Sibling" });
    return { root, child, grandchild, sibling };
  }

  it("moves a page to the trash with its whole subtree", async () => {
    const { root, child, grandchild } = await tree();
    const res = await world.call("DELETE", `/pages/${root}`, { actor: BUILDER });
    expect(res.status).toBe(200);
    expect(res.body.data.trashedCount).toBe(3);
    expect(res.body.data.page.trashedAt).toEqual(expect.any(String));
    expect(res.body.data.page.trashedRoot).toBe(root);

    expect(await childTitles()).toEqual(["Sibling"]);
    expect(await childTitles(root)).toEqual([]);
    for (const id of [child, grandchild]) {
      const page = await world.call("GET", `/pages/${id}`);
      expect(page.body.data.page.trashedAt).toEqual(expect.any(String));
      expect(page.body.data.page.trashedRoot).toBe(root);
    }

    const again = await world.call("DELETE", `/pages/${root}`);
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe("page_in_trash");
  });

  it("lists only the trashed roots, newest first", async () => {
    const { root, sibling } = await tree();
    await world.call("DELETE", `/pages/${root}`);
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    await world.call("DELETE", `/pages/${sibling}`);

    const trash = await world.call("GET", "/trash");
    expect(trash.status).toBe(200);
    expect(trash.body.data.pages.map((p: { title: string }) => p.title)).toEqual(["Sibling", "Root"]);

    const paged = await world.call("GET", "/trash?limit=1");
    expect(paged.body.data.pages).toHaveLength(1);
    const next = await world.call("GET", `/trash?limit=1&cursor=${encodeURIComponent(paged.body.meta!.cursor!)}`);
    expect(next.body.data.pages.map((p: { title: string }) => p.title)).toEqual(["Root"]);
    expect(next.body.meta?.cursor).toBeNull();
  });

  it("restores exactly the subtree one trashing took", async () => {
    const { root, child, grandchild } = await tree();
    // The grandchild goes first, on its own; then the root takes the child.
    await world.call("DELETE", `/pages/${grandchild}`);
    const second = await world.call("DELETE", `/pages/${root}`);
    expect(second.body.data.trashedCount).toBe(2);

    const restored = await world.call("POST", `/pages/${root}/restore`, { actor: BUILDER });
    expect(restored.status).toBe(200);
    expect(restored.body.data.restoredCount).toBe(2);
    expect(restored.body.data.page).toMatchObject({ trashedAt: null, trashedRoot: null, hasChildren: true });
    expect(await childTitles()).toEqual(["Root", "Sibling"]);
    expect(await childTitles(root)).toEqual(["Child"]);

    // The page trashed earlier is still in the trash, as its own root.
    expect(await childTitles(child)).toEqual([]);
    const trash = await world.call("GET", "/trash");
    expect(trash.body.data.pages.map((p: { id: string }) => p.id)).toEqual([grandchild]);

    expect((await world.call("POST", `/pages/${grandchild}/restore`)).status).toBe(200);
    expect(await childTitles(child)).toEqual(["Grandchild"]);
  });

  it("refuses to restore a live page, and points a nested page at its trashed root", async () => {
    const { root, child } = await tree();
    const live = await world.call("POST", `/pages/${root}/restore`);
    expect(live.status).toBe(409);
    expect(live.body.error?.code).toBe("conflict");

    await world.call("DELETE", `/pages/${root}`);
    const nested = await world.call("POST", `/pages/${child}/restore`);
    expect(nested.status).toBe(409);
    expect(nested.body.error?.code).toBe("page_in_trash");
    expect(nested.body.error?.details).toEqual({ trashedRoot: root });
  });

  it("brings a page back to the top level when its parent is still in the trash", async () => {
    const { root, child } = await tree();
    await world.call("DELETE", `/pages/${child}`);
    await world.call("DELETE", `/pages/${root}`);

    const restored = await world.call("POST", `/pages/${child}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.data.page.parentId).toBeNull();
    expect(await childTitles()).toEqual(["Sibling", "Child"]);
    expect(await childTitles(child)).toEqual(["Grandchild"]);
  });

  it("deletes for good only from the trash, and takes everything with it", async () => {
    const { root, child, grandchild, sibling } = await tree();
    // Every page has its seeded document; give the subtree an edit (and so a
    // version), a favorite and a recent visit as well.
    const { Tab, toBase64 } = await import("./harness");
    const tab = new Tab();
    tab.receive((await world.call("GET", `/pages/${child}/doc`)).body.data.state);
    await tab.append({ type: "paragraph", content: "doomed" });
    const saved = await world.call("POST", `/pages/${child}/doc`, { body: { update: toBase64(tab.takeUpdate()) } });
    expect(saved.status).toBe(200);
    await world.call("PUT", `/favorites/${grandchild}`);
    await world.call("GET", `/pages/${grandchild}`);
    expect(world.database.count("kp_page_docs")).toBe(4);
    expect(world.database.count("kp_blocks")).toBe(5);
    expect(world.database.count("kp_page_versions")).toBe(1);
    expect(world.database.count("kp_favorites")).toBe(1);
    expect(world.database.count("kp_recents")).toBe(1);

    const live = await world.call("DELETE", `/pages/${root}?permanent=1`);
    expect(live.status).toBe(409);
    expect(live.body.error?.code).toBe("conflict");
    expect(world.database.count("kp_pages")).toBe(4);

    await world.call("DELETE", `/pages/${root}`);
    const purged = await world.call("DELETE", `/pages/${root}?permanent=1`);
    expect(purged.status).toBe(200);
    expect(purged.body.data).toEqual({ id: root, purgedCount: 3 });

    // Only the sibling is left, with its own document and its one block.
    expect(world.database.count("kp_pages")).toBe(1);
    expect(world.database.count("kp_page_docs")).toBe(1);
    expect(world.database.count("kp_blocks")).toBe(1);
    for (const table of ["kp_page_versions", "kp_favorites", "kp_recents"]) {
      expect(world.database.count(table)).toBe(0);
    }
    expect((await world.call("GET", `/pages/${root}`)).status).toBe(404);
    expect((await world.call("GET", `/pages/${sibling}`)).status).toBe(200);
    expect((await world.call("GET", "/trash")).body.data.pages).toEqual([]);
  });

  it("audits trash, restore and purge", async () => {
    const { root } = await tree();
    await world.call("DELETE", `/pages/${root}`);
    await world.call("POST", `/pages/${root}/restore`);
    await world.call("DELETE", `/pages/${root}`);
    await world.call("DELETE", `/pages/${root}?permanent=1`);
    expect(auditTypes().filter((type) => type !== "page.created")).toEqual([
      "page.trashed",
      "page.restored",
      "page.trashed",
      "page.purged",
    ]);
    expect(world.database.count("events_audit_entries")).toBe(world.database.count("events_event_log"));
  });
});

describe("organization isolation", () => {
  it("hides a page of another organization behind 404, for every route", async () => {
    const page = await createPage({ title: "Secret" });

    // An outsider asking about organization A is not a member of it.
    const asOutsider = await world.call("GET", `/pages/${page}`, { actor: OUTSIDER });
    expect(asOutsider.status).toBe(404);
    expect(asOutsider.body.error?.code).toBe("not_found");
    expect((await world.call("GET", "/pages", { actor: OUTSIDER })).status).toBe(404);

    // The outsider in their own organization, naming A's page id.
    const routes: Array<[string, string, unknown?]> = [
      ["GET", `/pages/${page}`],
      ["PATCH", `/pages/${page}`, { title: "Mine now" }],
      ["DELETE", `/pages/${page}`],
      ["DELETE", `/pages/${page}?permanent=1`],
      ["POST", `/pages/${page}/restore`],
      ["GET", `/pages/${page}/doc`],
      ["POST", `/pages/${page}/doc`, { update: "AAA=" }],
      ["GET", `/pages/${page}/blocks`],
      ["PUT", `/favorites/${page}`],
      ["GET", `/pages?parent=${page}`],
      ["POST", "/pages", { parentId: page }],
    ];
    for (const [method, path, body] of routes) {
      const res = await world.call(method, path, { actor: OUTSIDER, org: ORG_B_PUBLIC, body });
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 });
      expect(res.body.error?.code).toBe("page_not_found");
    }

    // And nothing of A shows up in B's lists.
    for (const path of ["/pages", "/trash", "/favorites", "/recents"]) {
      const res = await world.call("GET", path, { actor: OUTSIDER, org: ORG_B_PUBLIC });
      expect(res.status).toBe(200);
      expect(Object.values(res.body.data as Record<string, unknown[]>)[0]).toEqual([]);
    }

    // A's page is untouched.
    const still = await world.call("GET", `/pages/${page}`);
    expect(still.body.data.page).toMatchObject({ title: "Secret", trashedAt: null });
  });

  it("does not let a move cross organizations", async () => {
    const inA = await createPage({ title: "A's" });
    const inB = await world.call("POST", "/pages", { actor: OUTSIDER, org: ORG_B_PUBLIC, body: { title: "B's" } });
    expect(inB.status).toBe(201);
    const res = await world.call("PATCH", `/pages/${inB.body.data.page.id}`, {
      actor: OUTSIDER,
      org: ORG_B_PUBLIC,
      body: { parentId: inA },
    });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe("page_not_found");
  });
});

describe("authorization by role", () => {
  it("lets a viewer read and nothing else", async () => {
    const page = await createPage({ title: "Readable" });

    for (const path of [`/pages/${page}`, "/pages", `/pages/${page}/doc`, `/pages/${page}/blocks`, "/trash", "/recents"]) {
      expect((await world.call("GET", path, { actor: VIEWER })).status).toBe(200);
    }

    const writes: Array<[string, string, unknown?]> = [
      ["POST", "/pages", { title: "Nope" }],
      ["PATCH", `/pages/${page}`, { title: "Nope" }],
      ["POST", `/pages/${page}/doc`, { update: "AAA=" }],
      ["DELETE", `/pages/${page}`],
      ["POST", `/pages/${page}/restore`],
      ["DELETE", `/pages/${page}?permanent=1`],
    ];
    for (const [method, path, body] of writes) {
      const res = await world.call(method, path, { actor: VIEWER, body });
      // The baseline hides what an actor may not do behind 404, not 403.
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 });
      expect(res.body.error?.code).toBe("not_found");
    }

    const still = await world.call("GET", `/pages/${page}`);
    expect(still.body.data.page).toMatchObject({ title: "Readable", trashedAt: null });
    expect(world.database.count("kp_pages")).toBe(1);
  });

  it("gives a billing admin the same read-only view", async () => {
    const page = await createPage({ title: "Readable" });
    expect((await world.call("GET", `/pages/${page}`, { actor: BILLING })).status).toBe(200);
    expect((await world.call("PATCH", `/pages/${page}`, { actor: BILLING, body: { title: "x" } })).status).toBe(404);
  });

  it("lets a builder write and trash but not delete for good", async () => {
    const page = await createPage({ title: "Built" }, BUILDER);
    expect((await world.call("PATCH", `/pages/${page}`, { actor: BUILDER, body: { title: "Rebuilt" } })).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${page}`, { actor: BUILDER })).status).toBe(200);

    const purge = await world.call("DELETE", `/pages/${page}?permanent=1`, { actor: BUILDER });
    expect(purge.status).toBe(404);
    expect(world.database.count("kp_pages")).toBe(1);

    expect((await world.call("DELETE", `/pages/${page}?permanent=1`, { actor: OWNER })).status).toBe(200);
    expect(world.database.count("kp_pages")).toBe(0);
  });

  it("asks policy-worker for the action each route needs", async () => {
    const page = await createPage({ title: "P" });
    world.policy.calls.length = 0;
    await world.call("GET", `/pages/${page}`);
    await world.call("PATCH", `/pages/${page}`, { body: { title: "Q" } });
    await world.call("DELETE", `/pages/${page}`);
    await world.call("POST", `/pages/${page}/restore`);
    await world.call("DELETE", `/pages/${page}`);
    await world.call("DELETE", `/pages/${page}?permanent=1`);
    const asked = (world.policy.calls as Array<{ action: string; resource: { kind: string; orgId: string } }>).map(
      (call) => call.action,
    );
    expect(asked).toEqual(["page.read", "page.update", "page.delete", "page.delete", "page.delete", "page.purge"]);
    const first = world.policy.calls[0] as { resource: { kind: string }; subject: { type: string; id: string } };
    expect(first.resource.kind).toBe("page");
    expect(first.subject).toEqual({ type: "user", id: OWNER.subjectId });
  });
});

describe("favorites and recents", () => {
  it("keeps a member's favorites in the order they were added, idempotently", async () => {
    const a = await createPage({ title: "A" });
    const b = await createPage({ title: "B" });

    const put = await world.call("PUT", `/favorites/${b}`);
    expect(put.status).toBe(200);
    expect(put.body.data.favorite.page.id).toBe(b);
    await world.call("PUT", `/favorites/${a}`);
    const repeat = await world.call("PUT", `/favorites/${b}`);
    expect(repeat.body.data.favorite.position).toBe(put.body.data.favorite.position);

    const list = await world.call("GET", "/favorites");
    expect(list.body.data.favorites.map((f: { page: { title: string } }) => f.page.title)).toEqual(["B", "A"]);

    // Favorites are per member.
    expect((await world.call("GET", "/favorites", { actor: BUILDER })).body.data.favorites).toEqual([]);
    // A viewer may keep favorites: it is their own list, not a change to the page.
    expect((await world.call("PUT", `/favorites/${a}`, { actor: VIEWER })).status).toBe(200);

    const removed = await world.call("DELETE", `/favorites/${b}`);
    expect(removed.body.data).toEqual({ pageId: b, removed: true });
    const removedAgain = await world.call("DELETE", `/favorites/${b}`);
    expect(removedAgain.body.data).toEqual({ pageId: b, removed: false });
    const after = await world.call("GET", "/favorites");
    expect(after.body.data.favorites.map((f: { page: { title: string } }) => f.page.title)).toEqual(["A"]);
  });

  it("hides a favorite while its page is in the trash and refuses to add one", async () => {
    const a = await createPage({ title: "A" });
    await world.call("PUT", `/favorites/${a}`);
    await world.call("DELETE", `/pages/${a}`);
    expect((await world.call("GET", "/favorites")).body.data.favorites).toEqual([]);
    const put = await world.call("PUT", `/favorites/${a}`);
    expect(put.status).toBe(409);
    expect(put.body.error?.code).toBe("page_in_trash");
    await world.call("POST", `/pages/${a}/restore`);
    expect((await world.call("GET", "/favorites")).body.data.favorites).toHaveLength(1);

    const missing = await world.call("PUT", "/favorites/pg_00000000000000000000000000000000");
    expect(missing.status).toBe(404);
    expect(missing.body.error?.code).toBe("page_not_found");
  });

  it("records a visit when a person opens a page, newest first, once per page", async () => {
    const a = await createPage({ title: "A" });
    const b = await createPage({ title: "B" });
    expect((await world.call("GET", "/recents")).body.data.recents).toEqual([]);

    await world.call("GET", `/pages/${a}`);
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    await world.call("GET", `/pages/${b}`);
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    await world.call("GET", `/pages/${a}`);

    const recents = await world.call("GET", "/recents");
    expect(recents.body.data.recents.map((r: { page: { title: string } }) => r.page.title)).toEqual(["A", "B"]);
    expect(recents.body.data.recents[0].visitedAt).toEqual(expect.any(String));
    expect(world.database.count("kp_recents")).toBe(2);

    expect((await world.call("GET", "/recents?limit=1")).body.data.recents).toHaveLength(1);
    // Per member, and listing children is not a visit.
    expect((await world.call("GET", "/recents", { actor: BUILDER })).body.data.recents).toEqual([]);
  });

  it("does not record a visit for a non-human actor", async () => {
    const a = await createPage({ title: "A" });
    expect((await world.call("GET", `/pages/${a}`, { actor: AGENT })).status).toBe(200);
    expect(world.database.count("kp_recents")).toBe(0);
  });
});
