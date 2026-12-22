// KS-1: migration 370 — the search tables, and a backfill of every page's
// title and block text that can run again without doubling a row.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { D1ApiAdapter } from "@saas/db/runner";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");
const SEARCH = "370_pages_search";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAGE = "11111111-1111-4111-8111-111111111111";
const EMPTY = "22222222-2222-4222-8222-222222222222";

function apply(db: DatabaseSync, dir: string) {
  const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
  for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
}

describe("migration 370_pages_search", () => {
  it("backfills titles and bodies, in block order, and runs again without change", () => {
    const db = new DatabaseSync(":memory:");
    const dirs = readdirSync(MIGRATIONS_ROOT).filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql"))).sort();
    for (const dir of dirs.filter((d) => d < SEARCH)) apply(db, dir);
    const insertPage = db.prepare(
      `INSERT INTO kp_pages (id, org_id, parent_id, title, icon, position, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, NULL, ?, NULL, ?, 'usr_x', 'usr_x', '2026-01-01', '2026-01-01')`,
    );
    insertPage.run(PAGE, ORG, "Quarterly plan", "a0");
    insertPage.run(EMPTY, ORG, "Blank", "a1");
    const block = db.prepare(`INSERT INTO kp_blocks (page_id, id, org_id, parent_id, position, depth, type, props, text) VALUES (?, ?, ?, NULL, ?, 0, 'paragraph', '{}', ?)`);
    block.run(PAGE, "b2", ORG, 1, "second capybara");
    block.run(PAGE, "b1", ORG, 0, "first line");
    block.run(PAGE, "b3", ORG, 2, "");

    apply(db, SEARCH);
    apply(db, SEARCH);

    expect((db.prepare(`SELECT COUNT(*) AS n FROM kp_search_docs`).get() as { n: number }).n).toBe(2);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM kp_search_fts`).get() as { n: number }).n).toBe(2);
    const row = db
      .prepare(`SELECT f.org, f.title, f.body FROM kp_search_fts f JOIN kp_search_docs d ON d.rid = f.rowid WHERE d.page_id = ?`)
      .get(PAGE) as { org: string; title: string; body: string };
    expect(row).toEqual({ org: `o${ORG.replace(/-/g, "")}`, title: "Quarterly plan", body: "first line\nsecond capybara" });
    const hits = db
      .prepare(`SELECT d.page_id FROM kp_search_fts f JOIN kp_search_docs d ON d.rid = f.rowid WHERE kp_search_fts MATCH ?`)
      .all(`org:o${ORG.replace(/-/g, "")} AND capybara`) as Array<{ page_id: string }>;
    expect(hits.map((h) => h.page_id)).toEqual([PAGE]);
    expect((db.prepare(`SELECT links_seq FROM kp_search_docs WHERE page_id = ?`).get(PAGE) as { links_seq: number }).links_seq).toBe(0);
    db.close();
  });
});
