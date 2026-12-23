import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSignInHistoryRepository, SIGN_IN_HISTORY_TABLES } from "@saas/db/identity";
import { D1ApiAdapter } from "@saas/db/runner";

// keeper-release KR-11: what is deleted is tested in tests/identity-worker.
// Here: the daily deletion finds the oldest rows by migration 760's indexes
// and does not read the whole table.

const MIGRATIONS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");
const SIGN_IN_HISTORY = "760_identity_sign_in_history";

function apply(db: DatabaseSync, dir: string) {
  for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8"))) db.exec(statement);
}

describe("migration 760_identity_sign_in_history", () => {
  it("serves each table's deletion, and applies twice", async () => {
    const db = new DatabaseSync(":memory:");
    for (const dir of readdirSync(MIGRATIONS_ROOT).filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql"))).sort()) apply(db, dir);
    apply(db, SIGN_IN_HISTORY);

    const plans: string[] = [];
    const repo = createSignInHistoryRepository({
      async execute(text, params = []) {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${text.replace(/\$\d/g, "?")}`).all(...(params as never[])) as Array<{ detail: string }>;
        plans.push(plan.map((step) => step.detail).join("\n"));
        return { rows: [], rowCount: 0 };
      },
    });
    for (const table of SIGN_IN_HISTORY_TABLES) expect(await repo.deleteBatch(table, { before: new Date(), now: new Date(), limit: 1000 })).toEqual({ ok: true, value: 0 });

    expect(plans).toHaveLength(3);
    const indexes = ["security_events_occurred_idx (occurred_at<?)", "sessions_created_idx (created_at<?)", "login_challenges_created_idx (created_at<?)"];
    plans.forEach((plan, i) => {
      expect(plan).toContain(indexes[i]);
      expect(plan).not.toMatch(/SCAN identity_|TEMP B-TREE/);
    });
    db.close();
  });
});
