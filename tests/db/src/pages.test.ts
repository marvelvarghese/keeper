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
      "kp_pages_org_trashed_idx",
      "kp_blocks_org_idx",
      "kp_blocks_page_position_idx",
    ]) {
      expect(names).toContain(index);
    }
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
    for (const position of ["a0", "a1", "a1", "a3"]) await page(h, position, parent, position);
    expect(await h.repo.lastChildPosition(ORG, parent)).toEqual({ ok: true, value: "a3" });
    expect(await h.repo.lastChildPosition(ORG, null)).toEqual({ ok: true, value: "a0" });
    // Two siblings share "a1": the neighbour of "a1" is never "a1" itself.
    expect(await h.repo.nextSiblingPosition(ORG, parent, "a1")).toEqual({ ok: true, value: "a3" });
    expect(await h.repo.previousSiblingPosition(ORG, parent, "a1")).toEqual({ ok: true, value: "a0" });
    expect(await h.repo.nextSiblingPosition(ORG, parent, "a3")).toEqual({ ok: true, value: null });
    expect(await h.repo.previousSiblingPosition(ORG, parent, "a0")).toEqual({ ok: true, value: null });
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
      value: { page: { id, trashedAt: null }, stateB64: null, seq: 0 },
    });

    expect(await h.repo.saveDoc(input(id, 0, [block(0), block(1)]))).toEqual({ ok: true, value: { seq: 1 } });
    expect(await h.repo.saveDoc(input(id, 1, [block(0)], "bmV3"))).toEqual({ ok: true, value: { seq: 2 } });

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
        version: { id: uuid(), reason: "agent" },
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
      version: { id: uuid(), reason: "autosave", unlessNewerThan: cutoff },
    });
    expect(first.ok).toBe(true);
    expect(h.count("kp_page_versions")).toBe(1);

    // The version just written is newer than the cutoff: no second one.
    await h.repo.saveDoc({
      ...input(id, 1, []),
      version: { id: uuid(), reason: "autosave", unlessNewerThan: cutoff },
    });
    expect(h.count("kp_page_versions")).toBe(1);

    // Unconditional.
    await h.repo.saveDoc({ ...input(id, 2, []), version: { id: uuid(), reason: "agent" } });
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

  it("keeps the document, seq and version in the first batch when the projection overflows it", async () => {
    const h = harness();
    const id = await page(h, "Huge");
    // 500 rows per statement, 24 block statements per batch: 12,100 rows is
    // 25 statements, one more than the first batch carries.
    const blocks = Array.from({ length: 12_100 }, (_, n) => block(n, `t${n}`));
    h.batches.length = 0;
    const saved = await h.repo.saveDoc({ ...input(id, 0, blocks), version: { id: uuid(), reason: "agent" } });
    expect(saved).toEqual({ ok: true, value: { seq: 1 } });
    // doc + page + version + delete + 24 inserts, then the 25th insert alone.
    expect(h.batches).toEqual([28, 1]);
    expect(h.count("kp_blocks")).toBe(12_100);
    const listed = await h.repo.listBlocks(ORG, id);
    expect(listed.ok && listed.value.blocks[12_099]).toEqual(block(12_099, "t12099"));
    h.db.close();
  });

  it("splits statements by size as well as by row count", async () => {
    const h = harness();
    const id = await page(h, "Wide");
    const wide = "w".repeat(150_000);
    h.batches.length = 0;
    // Five 150 KB rows: at most two fit under the 400,000-character cap.
    expect((await h.repo.saveDoc(input(id, 0, [0, 1, 2, 3, 4].map((n) => block(n, wide))))).ok).toBe(true);
    expect(h.batches).toEqual([3 + 3]);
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
