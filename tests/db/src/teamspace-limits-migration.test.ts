// KT-1: migration 470 — plan-derived project limits become unlimited; what an
// operator set, and what a plan switched off, stay as they were.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { D1ApiAdapter } from "@saas/db/runner";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");
const TARGET = "470_billing_teamspaces";

function apply(db: DatabaseSync, dir: string) {
  for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(ROOT, dir, "up.sql"), "utf8"))) db.exec(statement);
}

describe("migration 470_billing_teamspaces", () => {
  it("raises plan rows of limit.projects only, and runs again without change", () => {
    const db = new DatabaseSync(":memory:");
    for (const dir of readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, "up.sql"))).sort().filter((d) => d < TARGET)) apply(db, dir);
    const insert = db.prepare(
      `INSERT INTO billing_entitlements (id, org_id, entitlement_key, value_type, enabled, limit_value, source) VALUES (?, ?, ?, 'quantity', ?, ?, ?)`,
    );
    insert.run("free", "org-1", "limit.projects", 1, 3, "plan");
    insert.run("pro", "org-2", "limit.projects", 1, 25, "plan");
    insert.run("override", "org-3", "limit.projects", 1, 5, "override");
    insert.run("off", "org-4", "limit.projects", 0, 3, "plan");
    insert.run("seats", "org-1", "limit.members", 1, 50, "plan");
    const read = () => db.prepare(`SELECT id, limit_value, updated_at FROM billing_entitlements ORDER BY id`).all().map((r) => ({ ...r }));
    apply(db, TARGET);
    const once = read();
    expect(once.map((r) => [r.id, r.limit_value])).toEqual([["free", null], ["off", 3], ["override", 5], ["pro", null], ["seats", 50]]);
    apply(db, TARGET);
    expect(read()).toEqual(once);
    db.close();
  });
});
