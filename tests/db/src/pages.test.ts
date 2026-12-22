import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { asUuid } from "@saas/db";
import { createPagesRepository, type BlockRow, type PagesRepository } from "@saas/db/pages";
import { D1ApiAdapter } from "@saas/db/runner";

// The pages repository against a REAL SQLite engine (D1 is SQLite). Its
// guarantees live in SQL a stubbed executor cannot judge: a constraint failure
// that aborts a batch, recursive subtree statements, an insert fed by
// json_each. `tests/pages-worker` drives the same repository through the
// worker's routes; this suite pins the storage contract on its own.

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

const ORG = asUuid("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const OTHER_ORG = asUuid("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
const AT = new Date("2026-01-01T00:00:00.000Z");

let counter = 0;
function uuid() {
  counter += 1;
  return asUuid(`00000000-0000-4000-8000-${counter.toString(16).padStart(12, "0")}`);
}

interface Harness {
  db: DatabaseSync;
  repo: PagesRepository;
  batches: number[];
  count(table: string, where?: string): number;
}

function harness(): Harness {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS_ROOT).filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql"))).sort()) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
  }
  const batches: number[] = [];
  interface Statement {
    bind(...values: unknown[]): Statement;
    all(): Promise<{ results: unknown[]; success: boolean }>;
    runSync(): { results: unknown[]; success: boolean };
  }
  const binding = {
    prepare(query: string): Statement {
      let bound: unknown[] = [];
      const statement: Statement = {
        bind(...values: unknown[]) {
          bound = values;
          return statement;
        },
        runSync() {
          return { results: db.prepare(query).all(...(bound as never[])), success: true };
        },
        all() {
          try {
            return Promise.resolve(statement.runSync());
          } catch (err) {
            return Promise.reject(err);
          }
        },
      };
      return statement;
    },
    // One implicit transaction, like D1's batch: all of it or none of it.
    batch(statements: Statement[]) {
      batches.push(statements.length);
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.runSync());
        db.exec("COMMIT");
        return Promise.resolve(results);
      } catch (err) {
        db.exec("ROLLBACK");
        return Promise.reject(err);
      }
    },
  } as unknown as D1Binding;

  return {
    db,
    repo: createPagesRepository(createSqlExecutor(binding)),
    batches,
    count(table, where) {
      return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`).get() as { n: number }).n;
    },
  };
}

async function page(
  h: Harness,
  title: string,
  parentId: ReturnType<typeof uuid> | null = null,
  position = "a0",
  orgId = ORG,
) {
  const created = await h.repo.createPage({
    id: uuid(),
    orgId,
    parentId,
    kind: "page",
    title,
    icon: null,
    position,
    actor: "usr_creator",
    createdAt: AT,
  });
  if (!created.ok) throw new Error(`createPage failed: ${JSON.stringify(created.error)}`);
  return asUuid(created.value.id);
}

function block(n: number, text = `block ${n}`): BlockRow {
  return { id: `b${n}`, parentId: null, position: n, depth: 0, type: "paragraph", props: { n }, text };
}

describe("migration 200_pages_core", () => {
  it("creates the six pages tables and their indexes", () => {
    const h = harness();
    const names = (
      h.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'kp_%' ORDER BY name").all() as { name: string }[]
    ).map((row) => row.name);
    for (const table of ["kp_pages", "kp_page_docs", "kp_blocks", "kp_page_versions", "kp_favorites", "kp_recents"]) {
      expect(names).toContain(table);
    }
    for (const index of [
      "kp_pages_org_parent_position_idx",
      "kp_pages_org_space_parent_position_uidx",
      "kp_pages_org_trashed_idx",
      "kp_blocks_page_position_idx",
      "kp_page_versions_page_created_idx",
      "kp_favorites_org_user_position_uidx",
    ]) {
      expect(names).toContain(index);
    }
    // No query filters blocks by organization alone; the index was dead weight.
    expect(names).not.toContain("kp_blocks_org_idx");
    const unique = (h.db.prepare("SELECT name FROM pragma_index_list('kp_pages') WHERE \"unique\" = 1").all() as {
      name: string;
    }[]).map((row) => row.name);
    // KT-2: sibling positions are unique per section, and no longer across sections.
    expect(unique).toContain("kp_pages_org_space_parent_position_uidx");
    expect(unique).not.toContain("kp_pages_org_parent_position_uidx");
    const keys = (table: string) =>
      (h.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; pk: number }[])
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name);
    expect(keys("kp_blocks")).toEqual(["page_id", "id"]);
    expect(keys("kp_favorites")).toEqual(["user_id", "page_id"]);
    expect(keys("kp_recents")).toEqual(["user_id", "page_id"]);
    expect(keys("kp_page_docs")).toEqual(["page_id"]);
    h.db.close();
  });

  it("orders fractional positions by bytes, the way JavaScript compares them", () => {
    const h = harness();
    const positions = ["a0", "Zz", "a0V", "a1", "b00", "A0"];
    positions.forEach((position, n) => {
      h.db
        .prepare(
          "INSERT INTO kp_pages (id, org_id, position, created_by, updated_by) VALUES (?, 'o', ?, 'u', 'u')",
        )
        .run(`p${n}`, position);
    });
    const ordered = (h.db.prepare("SELECT position FROM kp_pages ORDER BY position").all() as { position: string }[]).map(
      (row) => row.position,
    );
    expect(ordered).toEqual([...positions].sort());
    expect(ordered).toEqual(["A0", "Zz", "a0", "a0V", "a1", "b00"]);
    h.db.close();
  });
});

describe("pages repository: the tree", () => {
  it("creates only under a live parent of the same organization", async () => {
    const h = harness();
    const parent = await page(h, "Parent");
    const child = await h.repo.createPage({
      id: uuid(), orgId: ORG, parentId: parent, kind: "page", title: "Child", icon: "📄",
      position: "a0", actor: "usr_x", createdAt: AT,
    });
    expect(child.ok).toBe(true);
    if (child.ok) {
      expect(child.value).toMatchObject({ parentId: parent, icon: "📄", createdBy: "usr_x", updatedBy: "usr_x", hasChildren: false });
      expect(child.value.createdAt.toISOString()).toBe(AT.toISOString());
    }

    const foreign = await h.repo.createPage({
      id: uuid(), orgId: OTHER_ORG, parentId: parent, kind: "page", title: "Foreign", icon: null,
      position: "a0", actor: "usr_x", createdAt: AT,
    });
    expect(foreign).toEqual({ ok: false, error: { kind: "conflict", entity: "parent" } });

    await h.repo.trashPage(ORG, parent, AT);
    const underTrash = await h.repo.createPage({
      id: uuid(), orgId: ORG, parentId: parent, kind: "page", title: "Late", icon: null,
      position: "a1", actor: "usr_x", createdAt: AT,
    });
    expect(underTrash.ok).toBe(false);
    expect(h.count("kp_pages")).toBe(2);
    h.db.close();
  });

  it("refuses, in the moving statement itself, a move that would close a loop", async () => {
    const h = harness();
    const a = await page(h, "A");
    const b = await page(h, "B", a);
    const c = await page(h, "C", b);

    expect(await h.repo.isSelfOrDescendant(ORG, a, c)).toEqual({ ok: true, value: true });
    expect(await h.repo.isSelfOrDescendant(ORG, a, a)).toEqual({ ok: true, value: true });
    expect(await h.repo.isSelfOrDescendant(ORG, c, a)).toEqual({ ok: true, value: false });

    // Even a caller that skipped the check cannot tie the tree in a knot.
    const loop = await h.repo.updatePage(ORG, a, { parentId: c, position: "a0", actor: "usr_x", updatedAt: AT });
    expect(loop).toEqual({ ok: false, error: { kind: "conflict", entity: "page" } });
    const self = await h.repo.updatePage(ORG, a, { parentId: a, actor: "usr_x", updatedAt: AT });
    expect(self.ok).toBe(false);

    const fine = await h.repo.updatePage(ORG, c, { parentId: a, position: "a5", actor: "usr_mover", updatedAt: AT });
    expect(fine.ok).toBe(true);
    // A move is not an edit: updated_by stays with the creator.
    if (fine.ok) expect(fine.value).toMatchObject({ parentId: a, position: "a5", updatedBy: "usr_creator" });
    const editedAt = new Date("2026-03-03T03:03:03.000Z");
    const renamed = await h.repo.updatePage(ORG, c, { title: "C2", actor: "usr_editor", updatedAt: editedAt });
    expect(renamed.ok && renamed.value).toMatchObject({ title: "C2", updatedBy: "usr_editor", updatedAt: editedAt });
    const nothing = await h.repo.updatePage(ORG, c, { actor: "usr_nobody", updatedAt: new Date() });
    expect(nothing.ok && nothing.value.updatedBy).toBe("usr_editor");

    const ancestors = await h.repo.getAncestors(ORG, b);
    expect(ancestors.ok && ancestors.value.map((crumb) => crumb.title)).toEqual(["A"]);
    h.db.close();
  });

  it("finds neighbouring positions strictly on either side", async () => {
    const h = harness();
    const parent = await page(h, "Parent");
    for (const position of ["a0", "a1", "a3"]) await page(h, position, parent, position);
    expect(await h.repo.lastChildPosition(ORG, parent)).toEqual({ ok: true, value: "a3" });
    expect(await h.repo.lastChildPosition(ORG, null)).toEqual({ ok: true, value: "a0" });
    expect(await h.repo.nextSiblingPosition(ORG, parent, "a1")).toEqual({ ok: true, value: "a3" });
    expect(await h.repo.previousSiblingPosition(ORG, parent, "a1")).toEqual({ ok: true, value: "a0" });
    expect(await h.repo.nextSiblingPosition(ORG, parent, "a3")).toEqual({ ok: true, value: null });
    expect(await h.repo.previousSiblingPosition(ORG, parent, "a0")).toEqual({ ok: true, value: null });
    h.db.close();
  });

  it("refuses a position a sibling already holds, on create, move and reorder", async () => {
    const h = harness();
    const taken = { ok: false, error: { kind: "conflict", entity: "position" } };
    const make = (parentId: ReturnType<typeof uuid> | null, position: string, orgId = ORG) =>
      h.repo.createPage({
        id: uuid(), orgId, parentId, kind: "page", title: position, icon: null, position, actor: "usr_x", createdAt: AT,
      });

    // At the top level, where parent_id is NULL (and NULLs are distinct to a
    // plain unique index), and under a parent.
    const top = await page(h, "Top", null, "a0");
    expect(await make(null, "a0")).toEqual(taken);
    const first = await page(h, "First", top, "a0");
    expect(await make(top, "a0")).toEqual(taken);
    expect(h.count("kp_pages")).toBe(2);

    // The same position is free under another parent and in another organization.
    expect((await make(first, "a0")).ok).toBe(true);
    expect((await make(null, "a0", OTHER_ORG)).ok).toBe(true);

    // A trashed sibling still holds its position: it comes back to it on restore.
    const gone = await page(h, "Gone", top, "a1");
    await h.repo.trashPage(ORG, gone, AT);
    expect(await make(top, "a1")).toEqual(taken);

    // Reorder onto a sibling, and move onto a position taken under the new parent.
    const second = await page(h, "Second", top, "a2");
    const update = { actor: "usr_x", updatedAt: AT };
    expect(await h.repo.updatePage(ORG, second, { ...update, position: "a0" })).toEqual(taken);
    const elsewhere = await page(h, "Elsewhere", null, "a5");
    expect(await h.repo.updatePage(ORG, elsewhere, { ...update, parentId: top, position: "a2" })).toEqual(taken);
    expect(await h.repo.updatePage(ORG, elsewhere, { ...update, parentId: null, position: "a0" })).toEqual(taken);
    const still = await h.repo.getPage(ORG, elsewhere);
    expect(still.ok && [still.value.parentId, still.value.position]).toEqual([null, "a5"]);

    // A free position is taken as before.
    const moved = await h.repo.updatePage(ORG, elsewhere, { ...update, parentId: top, position: "a3" });
    expect(moved.ok && [moved.value.parentId, moved.value.position]).toEqual([top, "a3"]);
    h.db.close();
  });

  it("refuses an id already taken, in this organization or another, as a page conflict (KN-1)", async () => {
    const h = harness();
    const taken = { ok: false, error: { kind: "conflict", entity: "page" } };
    const id = uuid();
    const make = (orgId: typeof ORG, position: string) =>
      h.repo.createPage({
        id, orgId, parentId: null, kind: "page", title: "Mine", icon: null, position, actor: "usr_x", createdAt: AT,
      });
    expect((await make(ORG, "a0")).ok).toBe(true);
    // The same id at a free position: the id, not the position, is what clashes.
    expect(await make(ORG, "a1")).toEqual(taken);
    // In another organization too, and it says nothing about where.
    expect(await make(OTHER_ORG, "a0")).toEqual(taken);
    expect(h.count("kp_pages")).toBe(1);
    const kept = await h.repo.getPage(ORG, id);
    expect(kept.ok && [kept.value.orgId, kept.value.position]).toEqual([ORG, "a0"]);
    h.db.close();
  });

  it("restores in place only while the parent is live, and to the top only while it is not", async () => {
    const h = harness();
    const lost = { ok: false, error: { kind: "conflict", entity: "page" } };
    const p = await page(h, "P");
    const x = await page(h, "X", p);
    const y = await page(h, "Y", x);
    const state = (id: ReturnType<typeof uuid>) =>
      h.db.prepare("SELECT parent_id, position, trashed_at IS NULL AS live FROM kp_pages WHERE id = ?").get(id);

    // X is live: a restore restores nothing, and must not move it either.
    expect(await h.repo.restorePage(ORG, x, { position: "zz" })).toEqual(lost);
    expect(await h.repo.restorePage(ORG, x, null)).toEqual(lost);
    expect(state(x)).toEqual({ parent_id: p, position: "a0", live: 1 });

    // X in the trash under a live P: in place works, to the top does not.
    await h.repo.trashPage(ORG, x, AT);
    expect(await h.repo.restorePage(ORG, x, { position: "zz" })).toEqual(lost);
    expect(state(x)).toEqual({ parent_id: p, position: "a0", live: 0 });

    // P trashed after X: in place is refused, and nothing comes back live under it.
    await h.repo.trashPage(ORG, p, AT);
    expect(await h.repo.restorePage(ORG, x, null)).toEqual(lost);
    expect(h.count("kp_pages", "trashed_at IS NULL")).toBe(0);

    // To the top level: X moves, Y stays under X, both live, in one statement.
    h.batches.length = 0;
    expect(await h.repo.restorePage(ORG, x, { position: "a7" })).toEqual({ ok: true, value: 2 });
    expect(h.batches).toEqual([]);
    expect(state(x)).toEqual({ parent_id: null, position: "a7", live: 1 });
    expect(state(y)).toEqual({ parent_id: x, position: "a0", live: 1 });
    expect(state(p)).toMatchObject({ live: 0 });

    // A top-level position that is taken is a position conflict, with nothing restored.
    const q = await page(h, "Q", null, "b0");
    const z = await page(h, "Z", q);
    await h.repo.trashPage(ORG, z, AT);
    await h.repo.trashPage(ORG, q, AT);
    expect(await h.repo.restorePage(ORG, z, { position: "a7" })).toEqual({
      ok: false,
      error: { kind: "conflict", entity: "position" },
    });
    expect(state(z)).toEqual({ parent_id: q, position: "a0", live: 0 });

    // A trashed root with no parent, and one whose parent was purged.
    expect(await h.repo.restorePage(ORG, p, null)).toEqual({ ok: true, value: 1 });
    expect(await h.repo.purgePage(ORG, q)).toEqual({ ok: true, value: 2 });
    h.db.close();
  });

  it("never purges a live page, even one sitting under a trashed parent", async () => {
    const h = harness();
    const parent = await page(h, "Parent");
    const live = await page(h, "Live child", parent);
    const liveGrandchild = await page(h, "Live grandchild", live);
    const dead = await page(h, "Trashed child", parent, "a1");
    await h.repo.saveDoc({
      orgId: ORG, pageId: live, expectedSeq: 0, stateB64: "bGl2ZQ==", blocks: [block(0)],
      actor: "usr_x", actorType: "user", now: AT, version: { id: uuid(), reason: "agent", keep: 10 },
    });
    // The state no code path should produce, made by hand: the parent in the
    // trash with a live page still under it.
    await h.repo.trashPage(ORG, dead, AT);
    h.db.prepare("UPDATE kp_pages SET trashed_at = ?, trashed_root = id WHERE id = ?").run(AT.toISOString(), parent);

    // The parent and its trashed child go; the live child, the page under it
    // and everything hanging off them stay.
    expect(await h.repo.purgePage(ORG, parent)).toEqual({ ok: true, value: 2 });
    expect(h.count("kp_pages", `id IN ('${parent}', '${dead}')`)).toBe(0);
    expect(h.count("kp_pages", `id IN ('${live}', '${liveGrandchild}')`)).toBe(2);
    expect(h.count("kp_page_docs")).toBe(1);
    expect(h.count("kp_blocks")).toBe(1);
    expect(h.count("kp_page_versions")).toBe(1);
    h.db.close();
  });

  it("purges nothing unless the page is in the trash", async () => {
    const h = harness();
    const a = await page(h, "A");
    await page(h, "B", a);
    expect(await h.repo.purgePage(ORG, a)).toEqual({ ok: false, error: { kind: "conflict", entity: "page" } });
    expect(h.count("kp_pages")).toBe(2);
    await h.repo.trashPage(ORG, a, AT);
    // The wrong organization cannot purge it either.
    expect((await h.repo.purgePage(OTHER_ORG, a)).ok).toBe(false);
    expect(await h.repo.purgePage(ORG, a)).toEqual({ ok: true, value: 2 });
    expect(h.count("kp_pages")).toBe(0);
    h.db.close();
  });
});

describe("pages repository: saveDoc", () => {
  const input = (pageId: ReturnType<typeof uuid>, expectedSeq: number, blocks: BlockRow[], state = "c3RhdGU=") => ({
    orgId: ORG,
    pageId,
    expectedSeq,
    stateB64: state,
    blocks,
    actor: "usr_writer",
    actorType: "user",
    now: new Date("2026-02-02T02:02:02.000Z"),
    version: null,
  });

  it("writes the first document at seq 1 and bumps by one from there", async () => {
    const h = harness();
    const id = await page(h, "Doc");
    expect(await h.repo.getPageDoc(ORG, id)).toEqual({
      ok: true,
      value: { page: { id, trashedAt: null, updatedBy: "usr_creator" }, stateB64: null, seq: 0, schemaVersion: 1 },
    });

    expect(await h.repo.saveDoc(input(id, 0, [block(0), block(1)]))).toMatchObject({ ok: true, value: { seq: 1 } });
    expect(await h.repo.saveDoc(input(id, 1, [block(0)], "bmV3"))).toMatchObject({ ok: true, value: { seq: 2 } });

    const stored = await h.repo.getPageDoc(ORG, id);
    expect(stored.ok && stored.value).toMatchObject({ stateB64: "bmV3", seq: 2 });
    const listed = await h.repo.listBlocks(ORG, id);
    expect(listed).toEqual({ ok: true, value: { seq: 2, blocks: [block(0)] } });

    const row = h.db.prepare("SELECT updated_by, updated_at FROM kp_pages WHERE id = ?").get(id) as Record<string, string>;
    expect(row).toEqual({ updated_by: "usr_writer", updated_at: "2026-02-02T02:02:02.000Z" });
    h.db.close();
  });

  it("answers conflict and writes NOTHING when the expected seq is stale", async () => {
    const h = harness();
    const id = await page(h, "Doc");
    await h.repo.saveDoc(input(id, 0, [block(0)], "Zmlyc3Q="));

    for (const stale of [0, 2, 7]) {
      const lost = await h.repo.saveDoc({
        ...input(id, stale, [block(5), block(6)], "bG9zZXI="),
        version: { id: uuid(), reason: "agent", keep: 10 },
      });
      expect(lost).toEqual({ ok: false, error: { kind: "conflict", entity: "page_doc" } });
    }
    // The winner's document, projection and page row are exactly as they were:
    // the losing batch rolled back whole, version included.
    const stored = await h.repo.getPageDoc(ORG, id);
    expect(stored.ok && stored.value).toMatchObject({ stateB64: "Zmlyc3Q=", seq: 1 });
    const listed = await h.repo.listBlocks(ORG, id);
    expect(listed.ok && listed.value.blocks).toEqual([block(0)]);
    expect(h.count("kp_page_versions")).toBe(0);
    h.db.close();
  });

  it("answers conflict for a page that is in the trash, gone, or in another organization", async () => {
    const h = harness();
    const trashed = await page(h, "Trashed");
    await h.repo.saveDoc(input(trashed, 0, [block(0)]));
    await h.repo.trashPage(ORG, trashed, AT);
    expect((await h.repo.saveDoc(input(trashed, 1, [block(9)]))).ok).toBe(false);
    expect(h.count("kp_blocks", "id = 'b9'")).toBe(0);

    const fresh = await page(h, "Fresh", null, "a1");
    await h.repo.trashPage(ORG, fresh, AT);
    expect((await h.repo.saveDoc(input(fresh, 0, [block(0)]))).ok).toBe(false);

    expect((await h.repo.saveDoc(input(uuid(), 0, [block(0)]))).ok).toBe(false);

    const live = await page(h, "Live", null, "a2");
    expect((await h.repo.saveDoc({ ...input(live, 0, [block(0)]), orgId: OTHER_ORG })).ok).toBe(false);
    expect(h.count("kp_page_docs")).toBe(1);
    h.db.close();
  });

  it("writes a version always, or only when none is recent", async () => {
    const h = harness();
    const id = await page(h, "Doc");
    const cutoff = new Date("2026-02-02T01:52:02.000Z");

    const first = await h.repo.saveDoc({
      ...input(id, 0, []),
      version: { id: uuid(), reason: "autosave", unlessNewerThan: cutoff, keep: 10 },
    });
    expect(first.ok).toBe(true);
    expect(h.count("kp_page_versions")).toBe(1);

    // The version just written is newer than the cutoff: no second one.
    await h.repo.saveDoc({
      ...input(id, 1, []),
      version: { id: uuid(), reason: "autosave", unlessNewerThan: cutoff, keep: 10 },
    });
    expect(h.count("kp_page_versions")).toBe(1);

    // Unconditional.
    await h.repo.saveDoc({ ...input(id, 2, []), version: { id: uuid(), reason: "agent", keep: 10 } });
    const rows = h.db.prepare("SELECT reason, actor, actor_type, org_id FROM kp_page_versions ORDER BY rowid").all();
    expect(rows).toEqual([
      { reason: "autosave", actor: "usr_writer", actor_type: "user", org_id: ORG },
      { reason: "agent", actor: "usr_writer", actor_type: "user", org_id: ORG },
    ]);
    h.db.close();
  });

  it("round-trips block rows exactly: unicode, quotes, nesting, empty text", async () => {
    const h = harness();
    const id = await page(h, "Doc");
    const blocks: BlockRow[] = [
      { id: "root", parentId: null, position: 0, depth: 0, type: "heading", props: { level: 2, note: 'say "hi"' }, text: "Ünïcödé 🎉 — 'quoted' $1 \\ \n\ttabbed" },
      { id: "kid", parentId: "root", position: 1, depth: 1, type: "paragraph", props: {}, text: "" },
      { id: "deep", parentId: "kid", position: 2, depth: 2, type: "codeBlock", props: { language: "sql" }, text: "SELECT ';' -- $2" },
    ];
    expect((await h.repo.saveDoc(input(id, 0, blocks))).ok).toBe(true);
    const listed = await h.repo.listBlocks(ORG, id);
    expect(listed).toEqual({ ok: true, value: { seq: 1, blocks } });
    expect(h.count("kp_blocks", `org_id = '${ORG}'`)).toBe(3);
    h.db.close();
  });

  it("keeps only the newest versions of a page, trimmed in the batch that adds one", async () => {
    const h = harness();
    const id = await page(h, "Doc");
    const other = await page(h, "Other", null, "a1");
    const at = (n: number) => new Date(Date.UTC(2026, 1, 2, 0, n));
    const ids: string[] = [];
    await h.repo.saveDoc({ ...input(other, 0, []), version: { id: uuid(), reason: "agent", keep: 2 } });

    for (let n = 0; n < 5; n++) {
      const versionId = uuid();
      ids.push(versionId);
      h.batches.length = 0;
      const saved = await h.repo.saveDoc({
        ...input(id, n, [block(0)]),
        now: at(n),
        version: { id: versionId, reason: "agent", keep: 2 },
      });
      expect(saved).toMatchObject({ ok: true, value: { seq: n + 1 } });
      // doc + page + version + retention + delete blocks + one insert + delete mentions (KC-8): one batch.
      // + the search row (3) and the links (2), KS-1.
      expect(h.batches).toEqual([7 + 5]);
      expect(h.count("kp_page_versions", `page_id = '${id}'`)).toBe(Math.min(n + 1, 2));
    }
    const kept = h.db.prepare("SELECT id FROM kp_page_versions WHERE page_id = ? ORDER BY created_at").all(id);
    expect(kept).toEqual([{ id: ids[3] }, { id: ids[4] }]);
    // Another page's versions are not counted, and not touched.
    expect(h.count("kp_page_versions", `page_id = '${other}'`)).toBe(1);

    // An autosave that writes no version (one is recent) trims nothing extra,
    // and a nonsensical keep still keeps the newest one.
    await h.repo.saveDoc({
      ...input(id, 5, []),
      now: at(5),
      version: { id: uuid(), reason: "autosave", unlessNewerThan: at(0), keep: 2 },
    });
    expect(h.count("kp_page_versions", `page_id = '${id}'`)).toBe(2);
    await h.repo.saveDoc({ ...input(id, 6, []), now: at(6), version: { id: uuid(), reason: "agent", keep: 0 } });
    expect(h.count("kp_page_versions", `page_id = '${id}'`)).toBe(1);
    h.db.close();
  });

  it("finds the versions to drop by walking the page-and-time index, without a sort", () => {
    const h = harness();
    const plan = (
      h.db
        .prepare(
          `EXPLAIN QUERY PLAN
           DELETE FROM kp_page_versions
           WHERE org_id = ? AND id IN (
             SELECT id FROM kp_page_versions WHERE page_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT -1 OFFSET ?
           )`,
        )
        .all("o", "p", 100) as { detail: string }[]
    ).map((row) => row.detail);
    expect(plan.some((detail) => /USING COVERING INDEX kp_page_versions_page_created_idx \(page_id=\?\)/.test(detail))).toBe(true);
    expect(plan.some((detail) => /TEMP B-TREE/.test(detail))).toBe(false);
    expect(plan.some((detail) => /SCAN kp_page_versions(?! USING)/.test(detail))).toBe(false);
    h.db.close();
  });

  it("refuses a projection that would not fit the one batch, writing nothing", async () => {
    const h = harness();
    const id = await page(h, "Huge");
    await h.repo.saveDoc(input(id, 0, [block(0)], "c21hbGw="));
    // 500 rows per statement, 24 block statements per batch: 12,000 rows fit
    // exactly; 12,001 need a 25th statement.
    const rows = (n: number) => Array.from({ length: n }, (_, i) => block(i, `t${i}`));
    h.batches.length = 0;
    const refused = await h.repo.saveDoc({
      ...input(id, 1, rows(12_001), "aHVnZQ=="),
      version: { id: uuid(), reason: "agent", keep: 10 },
    });
    expect(refused).toEqual({ ok: false, error: { kind: "too_large" } });
    // Not a statement ran: the document, its seq, the projection and the
    // versions are what they were.
    expect(h.batches).toEqual([]);
    const stored = await h.repo.getPageDoc(ORG, id);
    expect(stored.ok && stored.value).toMatchObject({ stateB64: "c21hbGw=", seq: 1 });
    expect(h.count("kp_blocks")).toBe(1);
    expect(h.count("kp_page_versions")).toBe(0);

    // The largest projection that fits is written whole, in the one batch.
    const saved = await h.repo.saveDoc({
      ...input(id, 1, rows(12_000)),
      version: { id: uuid(), reason: "agent", keep: 10 },
    });
    expect(saved).toMatchObject({ ok: true, value: { seq: 2 } });
    // doc + page + version + retention + delete + 24 inserts + delete mentions (KC-8).
    // + the search row (3) and the links (2), KS-1.
    expect(h.batches).toEqual([30 + 5]);
    expect(h.count("kp_blocks")).toBe(12_000);
    h.batches.length = 0;
    const listed = await h.repo.listBlocks(ORG, id);
    expect(listed.ok && listed.value.seq).toBe(2);
    expect(listed.ok && listed.value.blocks[11_999]).toEqual(block(11_999, "t11999"));
    // The rows and the seq are read in one batch: one snapshot.
    expect(h.batches).toEqual([2]);
    h.db.close();
  });

  it("keeps the highest schema version that wrote the document (KB-1, migration 270)", async () => {
    const h = harness();
    const id = await page(h, "Versioned");
    const version = async () => {
      const stored = await h.repo.getPageDoc(ORG, id);
      return stored.ok ? stored.value.schemaVersion : null;
    };
    // A writer that names none: a new document starts at 1.
    expect((await h.repo.saveDoc(input(id, 0, []))).ok).toBe(true);
    expect(await version()).toBe(1);
    expect((await h.repo.saveDoc({ ...input(id, 1, []), schemaVersion: 3 })).ok).toBe(true);
    expect(await version()).toBe(3);
    // Lower, or none: it does not go down.
    expect((await h.repo.saveDoc({ ...input(id, 2, []), schemaVersion: 2 })).ok).toBe(true);
    expect((await h.repo.saveDoc(input(id, 3, []))).ok).toBe(true);
    expect(await version()).toBe(3);
    // A lost race writes no version either.
    expect((await h.repo.saveDoc({ ...input(id, 1, []), schemaVersion: 9 })).ok).toBe(false);
    expect(await version()).toBe(3);
    // A first save may start above 1.
    const other = await page(h, "Born new", null, "a1");
    expect((await h.repo.saveDoc({ ...input(other, 0, []), schemaVersion: 2 })).ok).toBe(true);
    const stored = await h.repo.getPageDoc(ORG, other);
    expect(stored.ok && stored.value.schemaVersion).toBe(2);
    h.db.close();
  });

  it("splits statements by size as well as by row count", async () => {
    const h = harness();
    const id = await page(h, "Wide");
    const wide = "w".repeat(150_000);
    h.batches.length = 0;
    // Five 150 KB rows: at most two fit under the 400,000-character cap.
    expect((await h.repo.saveDoc(input(id, 0, [0, 1, 2, 3, 4].map((n) => block(n, wide))))).ok).toBe(true);
    // + delete mentions (KC-8), + the search row (3) and the links (2, KS-1).
    expect(h.batches).toEqual([3 + 3 + 1 + 5]);
    expect(h.count("kp_blocks", "length(text) = 150000")).toBe(5);
    h.db.close();
  });
});

describe("pages repository: favorites and recents", () => {
  it("keeps one row per member and page, scoped to the organization", async () => {
    const h = harness();
    const a = await page(h, "A");
    const b = await page(h, "B", null, "a1");

    const first = await h.repo.putFavorite({ orgId: ORG, userId: "usr_1", pageId: a, position: "a0", createdAt: AT });
    const again = await h.repo.putFavorite({ orgId: ORG, userId: "usr_1", pageId: a, position: "zz", createdAt: new Date() });
    expect(first.ok && again.ok && again.value).toEqual({ position: "a0", createdAt: AT });
    await h.repo.putFavorite({ orgId: ORG, userId: "usr_1", pageId: b, position: "a1", createdAt: AT });
    await h.repo.putFavorite({ orgId: ORG, userId: "usr_2", pageId: b, position: "a0", createdAt: AT });

    // A position one of the member's favorites holds is refused for another
    // page of theirs; another member may hold the same one.
    const c = await page(h, "C", null, "a2");
    expect(
      await h.repo.putFavorite({ orgId: ORG, userId: "usr_1", pageId: c, position: "a1", createdAt: AT }),
    ).toEqual({ ok: false, error: { kind: "conflict", entity: "position" } });
    expect(h.count("kp_favorites")).toBe(3);

    expect(await h.repo.lastFavoritePosition(ORG, "usr_1")).toEqual({ ok: true, value: "a1" });
    const mine = await h.repo.listFavorites(ORG, "usr_1");
    expect(mine.ok && mine.value.map((favorite) => favorite.page.title)).toEqual(["A", "B"]);
    expect((await h.repo.listFavorites(OTHER_ORG, "usr_1")).ok && h.count("kp_favorites")).toBe(3);
    const elsewhere = await h.repo.listFavorites(OTHER_ORG, "usr_1");
    expect(elsewhere.ok && elsewhere.value).toEqual([]);

    expect(await h.repo.deleteFavorite(ORG, "usr_1", a)).toEqual({ ok: true, value: true });
    expect(await h.repo.deleteFavorite(ORG, "usr_1", a)).toEqual({ ok: true, value: false });

    await h.repo.touchRecent(ORG, "usr_1", a, new Date("2026-01-01T00:00:01.000Z"));
    await h.repo.touchRecent(ORG, "usr_1", b, new Date("2026-01-01T00:00:02.000Z"));
    await h.repo.touchRecent(ORG, "usr_1", a, new Date("2026-01-01T00:00:03.000Z"));
    const recents = await h.repo.listRecents(ORG, "usr_1", 10);
    expect(recents.ok && recents.value.map((recent) => [recent.page.title, recent.visitedAt.toISOString()])).toEqual([
      ["A", "2026-01-01T00:00:03.000Z"],
      ["B", "2026-01-01T00:00:02.000Z"],
    ]);
    expect(h.count("kp_recents")).toBe(2);
    h.db.close();
  });
});

describe("pages repository: the library (KG-23)", () => {
  async function tree() {
    const h = harness();
    const a = await page(h, "Alpha");
    const a1 = await page(h, "alpha notes", a);
    const a1a = await page(h, "Deep", a1);
    const b = await page(h, "Beta", null, "a1");
    const b1 = await page(h, "Gone", b);
    const b1x = await page(h, "Under gone", b1);
    const other = await page(h, "Elsewhere", null, "a0", OTHER_ORG);
    const trashed = await h.repo.trashPage(ORG, b1, AT);
    if (!trashed.ok) throw new Error("trash failed");
    h.db.prepare("UPDATE kp_pages SET kind = 'row' WHERE id = ?").run(a1a);
    const stamp = (id: string, at: string, by = "usr_creator") =>
      h.db.prepare("UPDATE kp_pages SET updated_at = ?, created_by = ? WHERE id = ?").run(at, by, id);
    stamp(a, "2026-01-03T00:00:00.000Z");
    stamp(a1, "2026-01-05T00:00:00.000Z", "usr_other");
    stamp(b, "2026-01-04T00:00:00.000Z");
    return { h, a, a1, a1a, b, b1, b1x, other };
  }

  it("lists live pages and databases with their top-level page, newest edit first", async () => {
    const { h, a } = await tree();
    const listed = await h.repo.listLibrary(ORG, { sort: "edited", limit: 10 });
    expect(listed.ok && listed.value.map((p) => [p.title, p.rootTitle])).toEqual([
      ["alpha notes", "Alpha"],
      ["Beta", "Beta"],
      ["Alpha", "Alpha"],
    ]);
    expect(listed.ok && listed.value[0]?.rootId).toBe(a);
    h.db.close();
  });

  it("sorts by title without case and continues after a cursor", async () => {
    const { h } = await tree();
    const first = await h.repo.listLibrary(ORG, { sort: "title", limit: 2 });
    expect(first.ok && first.value.map((p) => p.title)).toEqual(["Alpha", "alpha notes"]);
    const last = first.ok ? first.value[1]! : null;
    const rest = await h.repo.listLibrary(ORG, { sort: "title", limit: 2, after: { key: last!.sortKey, id: last!.id } });
    expect(rest.ok && rest.value.map((p) => p.title)).toEqual(["Beta"]);
    const edited = await h.repo.listLibrary(ORG, { sort: "edited", limit: 1 });
    const top = edited.ok ? edited.value[0]! : null;
    const next = await h.repo.listLibrary(ORG, { sort: "edited", limit: 5, after: { key: top!.sortKey, id: top!.id } });
    expect(next.ok && next.value.map((p) => p.title)).toEqual(["Beta", "Alpha"]);
    h.db.close();
  });

  it("filters by creator, by top-level page and to an agent's subtree", async () => {
    const { h, a, a1 } = await tree();
    const mine = await h.repo.listLibrary(ORG, { sort: "title", limit: 10, createdBy: "usr_other" });
    expect(mine.ok && mine.value.map((p) => p.title)).toEqual(["alpha notes"]);
    const underA = await h.repo.listLibrary(ORG, { sort: "title", limit: 10, rootId: a });
    expect(underA.ok && underA.value.map((p) => p.title)).toEqual(["Alpha", "alpha notes"]);
    const confined = await h.repo.listLibrary(ORG, { sort: "title", limit: 10, confinedTo: a1 });
    expect(confined.ok && confined.value.map((p) => p.title)).toEqual(["alpha notes"]);
    const elsewhere = await h.repo.listLibrary(OTHER_ORG, { sort: "title", limit: 10 });
    expect(elsewhere.ok && elsewhere.value.map((p) => p.title)).toEqual(["Elsewhere"]);
    h.db.close();
  });
});
