// KD-1: databases in D1 — migration 360 and the repository, on a real SQLite
// engine with every migration applied: properties, views, and a value of
// each of the fifteen types written with its typed copies.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROPERTY_TYPES, type PropertyConfig, type PropertyType } from "@saas/contracts/databases";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { asUuid } from "@saas/db";
import { checkValue, createDatabasesRepository, typedColumns, type DatabasesRepository } from "@saas/db/databases";
import { D1ApiAdapter } from "@saas/db/runner";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

const ORG = asUuid("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const OTHER_ORG = asUuid("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
const DB = asUuid("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const ROW = asUuid("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
const AT = new Date("2026-01-01T00:00:00.000Z");

const hex = (n: number) => n.toString(16).padStart(32, "0");
const opt = (n: number) => `opt_${hex(n)}`;
const usr = (n: number) => `usr_${hex(n)}`;
const prop = (n: number) => `prop-${n}`;

interface Harness {
  db: DatabaseSync;
  repo: DatabasesRepository;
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
    repo: createDatabasesRepository(createSqlExecutor(binding)),
    batches,
    count(table, where) {
      return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`).get() as { n: number }).n;
    },
  };
}


const OPTIONS: PropertyConfig = {
  options: [
    { id: opt(1), name: "Not started", color: "gray", group: "To-do" },
    { id: opt(2), name: "In progress", color: "blue", group: "In progress" },
    { id: opt(3), name: "Done", color: "green", group: "Complete" },
  ],
};

/** A valid value of each writable type, and what its typed copies must be. */
const CASES: Array<{ type: PropertyType; value: unknown; sortText: string | null; sortNum: number | null }> = [
  { type: "text", value: "Hello", sortText: "Hello", sortNum: null },
  { type: "number", value: 12.5, sortText: null, sortNum: 12.5 },
  { type: "select", value: opt(2), sortText: "In progress", sortNum: 1 },
  { type: "multi_select", value: [opt(3), opt(1)], sortText: "Done", sortNum: 2 },
  { type: "status", value: opt(3), sortText: "Done", sortNum: 2 * 1000 + 2 },
  { type: "date", value: { start: "2026-03-04" }, sortText: "2026-03-04", sortNum: Date.parse("2026-03-04") },
  { type: "person", value: [usr(1), usr(2)], sortText: usr(1), sortNum: 2 },
  { type: "checkbox", value: true, sortText: null, sortNum: 1 },
  { type: "url", value: "https://example.com/a", sortText: "https://example.com/a", sortNum: null },
  { type: "email", value: "a@example.com", sortText: "a@example.com", sortNum: null },
  { type: "phone", value: "+1 555 0100", sortText: "+1 555 0100", sortNum: null },
  { type: "files", value: [`file_${hex(9)}`], sortText: `file_${hex(9)}`, sortNum: 1 },
];

/** A wrong value for each writable type. */
const WRONG: Partial<Record<PropertyType, unknown>> = {
  text: 5,
  number: "5",
  select: opt(99),
  multi_select: [opt(1), "nope"],
  status: "Done",
  date: { start: "March" },
  person: ["ada@example.com"],
  checkbox: "yes",
  url: "javascript:alert(1)",
  email: "not an email",
  phone: "call me",
  files: ["a.pdf"],
};

async function seed(h: Harness) {
  const created = await h.repo.createDatabase(ORG, DB, {
    inline: false,
    now: AT,
    properties: CASES.map((c, i) => ({ id: prop(i), name: c.type, type: c.type, config: OPTIONS, position: `a${String(i).padStart(2, "0")}` })),
    views: [{ id: "view-1", name: "Table", type: "table", config: {}, position: "a0" }],
  });
  expect(created.ok).toBe(true);
}

describe("migration 360", () => {
  test("creates the tables and the rows index, and runs twice", () => {
    const h = harness();
    for (const t of ["kp_databases", "kp_db_properties", "kp_row_values", "kp_row_people", "kp_db_views"]) {
      expect(h.count(t)).toBe(0);
    }
    const index = h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'kp_pages_database_rows_idx'").get();
    expect(index).toEqual({ name: "kp_pages_database_rows_idx" });
    const sql = readFileSync(join(MIGRATIONS_ROOT, "360_pages_databases", "up.sql"), "utf8");
    for (const statement of D1ApiAdapter.splitStatements(sql)) h.db.exec(statement);
  });

  test("takes a property type the next epic adds: there is no CHECK on type", () => {
    const h = harness();
    expect(() =>
      h.db.prepare(
        "INSERT INTO kp_db_properties (id, org_id, database_id, name, type, config, position, created_at, updated_at) VALUES ('p', 'o', 'd', 'n', 'formula', '{}', 'a0', 'x', 'x')",
      ).run(),
    ).not.toThrow();
  });
});

describe("the fifteen types", () => {
  test("the contract lists KD's fifteen and KA's three, and every writable one is tested here", () => {
    expect(PROPERTY_TYPES).toHaveLength(18);
    expect(PROPERTY_TYPES.slice(15)).toEqual(["relation", "rollup", "formula"]);
    expect(CASES.map((c) => c.type).sort()).toEqual(
      PROPERTY_TYPES.filter((t) => !["created_time", "created_by", "last_edited_time", "relation", "rollup", "formula"].includes(t)).sort(),
    );
    // KA: relations go through their own route; rollups and formulas are computed.
    for (const t of ["relation", "rollup", "formula"] as const) expect(checkValue(t, OPTIONS, []).ok).toBe(false);
  });

  test.each(CASES)("$type: a valid value is written with its typed copies", async ({ type, value, sortText, sortNum }) => {
    const h = harness();
    await seed(h);
    const i = CASES.findIndex((c) => c.type === type);
    const checked = checkValue(type, OPTIONS, value);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const written = await h.repo.writeValues(ORG, DB, ROW, [{ property: { id: prop(i), type, config: OPTIONS }, value: checked.value }]);
    expect(written.ok).toBe(true);
    const row = h.db.prepare("SELECT value, sort_text, sort_num FROM kp_row_values WHERE page_id = ? AND property_id = ?").get(ROW, prop(i)) as {
      value: string;
      sort_text: string | null;
      sort_num: number | null;
    };
    expect(JSON.parse(row.value)).toEqual(checked.value);
    expect(row.sort_text).toBe(sortText);
    expect(row.sort_num).toBe(sortNum);
  });

  test.each(Object.entries(WRONG))("%s: a wrong value is refused", (type, value) => {
    expect(checkValue(type as PropertyType, OPTIONS, value).ok).toBe(false);
  });

  test.each(["created_time", "created_by", "last_edited_time"] as const)("%s is computed and takes no value", (type) => {
    expect(checkValue(type, OPTIONS, "anything").ok).toBe(false);
  });

  test("a date range must end on or after its start; a date-time needs a zone", () => {
    expect(checkValue("date", {}, { start: "2026-03-04", end: "2026-03-01" }).ok).toBe(false);
    expect(checkValue("date", {}, { start: "2026-03-04T10:00", time: true }).ok).toBe(false);
    expect(checkValue("date", {}, { start: "2026-03-04T10:00:00Z", end: "2026-03-04T11:00:00Z", time: true }).ok).toBe(true);
  });

  test("lists drop duplicates and stop at 100", () => {
    const d = checkValue("person", {}, [usr(1), usr(1), usr(2)]);
    expect(d.ok && d.value).toEqual([usr(1), usr(2)]);
    expect(checkValue("person", {}, Array.from({ length: 101 }, (_, n) => usr(n))).ok).toBe(false);
  });
});

describe("values", () => {
  test("a person property names its people in kp_row_people; clearing removes them and the value", async () => {
    const h = harness();
    await seed(h);
    const person = { id: prop(6), type: "person" as const, config: {} };
    await h.repo.writeValues(ORG, DB, ROW, [{ property: person, value: [usr(1), usr(2)] }]);
    expect(h.count("kp_row_people", `page_id = '${ROW}'`)).toBe(2);
    await h.repo.writeValues(ORG, DB, ROW, [{ property: person, value: [usr(2)] }]);
    expect(h.db.prepare("SELECT user_id FROM kp_row_people").all()).toEqual([{ user_id: usr(2) }]);
    await h.repo.writeValues(ORG, DB, ROW, [{ property: person, value: null }]);
    expect(h.count("kp_row_people")).toBe(0);
    expect(h.count("kp_row_values")).toBe(0);
  });

  test("readValues answers only the organization's rows", async () => {
    const h = harness();
    await seed(h);
    await h.repo.writeValues(ORG, DB, ROW, [{ property: { id: prop(0), type: "text", config: {} }, value: "mine" }]);
    expect((await h.repo.readValues(ORG, [ROW])).ok && (await h.repo.readValues(ORG, [ROW]))).toMatchObject({ ok: true });
    const mine = await h.repo.readValues(ORG, [ROW]);
    expect(mine.ok && mine.value.get(ROW)?.get(prop(0))).toBe("mine");
    const theirs = await h.repo.readValues(OTHER_ORG, [ROW]);
    expect(theirs.ok && theirs.value.size).toBe(0);
  });

  test("typedColumns names a file by its name when known", () => {
    const id = `file_${hex(9)}`;
    expect(typedColumns("files", {}, [id], new Map([[id, "Plan.pdf"]])).sortText).toBe("Plan.pdf");
  });
});

describe("properties and views", () => {
  test("a database starts with what it is given; names are unique whatever their case", async () => {
    const h = harness();
    await seed(h);
    const props = await h.repo.listProperties(ORG, DB);
    expect(props.ok && props.value.map((p) => p.name)).toEqual(CASES.map((c) => c.type));
    const clash = await h.repo.insertProperty(ORG, DB, { id: "p-x", name: "TEXT", type: "text", config: {}, position: "b0" }, AT);
    expect(clash).toEqual({ ok: false, error: { kind: "conflict", entity: "name" } });
    const renamed = await h.repo.updateProperty(ORG, DB, prop(0), { name: "Notes" }, AT);
    expect(renamed.ok && renamed.value.name).toBe("Notes");
    expect((await h.repo.listProperties(OTHER_ORG, DB)).ok && (await h.repo.listProperties(OTHER_ORG, DB))).toMatchObject({ value: [] });
  });

  test("deleting a property deletes its values and people in one batch", async () => {
    const h = harness();
    await seed(h);
    await h.repo.writeValues(ORG, DB, ROW, [{ property: { id: prop(6), type: "person", config: {} }, value: [usr(1)] }]);
    h.batches.length = 0;
    expect((await h.repo.deleteProperty(ORG, DB, prop(6))).ok).toBe(true);
    // The property, its values, its people and its pull requests (KU-7).
    expect(h.batches).toEqual([4]);
    expect(h.count("kp_row_values")).toBe(0);
    expect(h.count("kp_row_people")).toBe(0);
    expect(await h.repo.deleteProperty(ORG, DB, prop(6))).toEqual({ ok: false, error: { kind: "not_found" } });
  });

  test("views are listed in order, updated and deleted, only in their organization", async () => {
    const h = harness();
    await seed(h);
    await h.repo.insertView(ORG, DB, { id: "view-2", name: "Board", type: "board", config: { groupBy: prop(4) }, position: "a1" }, AT);
    const views = await h.repo.listViews(ORG, DB);
    expect(views.ok && views.value.map((v) => [v.name, v.type])).toEqual([
      ["Table", "table"],
      ["Board", "board"],
    ]);
    const updated = await h.repo.updateView(ORG, DB, "view-2", { config: { groupBy: prop(2) } }, AT);
    expect(updated.ok && updated.value.config).toEqual({ groupBy: prop(2) });
    expect(await h.repo.deleteView(OTHER_ORG, DB, "view-2")).toEqual({ ok: false, error: { kind: "not_found" } });
    expect((await h.repo.deleteView(ORG, DB, "view-2")).ok).toBe(true);
  });
});
