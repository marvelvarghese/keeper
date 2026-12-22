// KD-3: the database query. Rows are seeded straight into SQLite (5,000 for
// the size test) with the repository's own typed copies; every operator's
// answer through the route is checked against a brute-force filter over the
// same data, the largest filter's parameter count is pinned, and the plan of
// the 5,000-row query is read for its indexes.

import { typedColumns } from "@saas/db/databases";
import type { PropertyType } from "@saas/contracts/databases";
import { compileQuery, MAX_CONDITIONS, type QueryProperty } from "@pages-worker/databases/query";
import { createWorld, OWNER, pageUuid, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Prop {
  id: string;
  name: string;
  type: PropertyType;
  config: { options?: Array<{ id: string; name: string; group?: string }> };
}

interface Seeded {
  db: string;
  props: Record<string, Prop>;
  rows: Array<{ id: string; title: string; position: string; values: Record<string, unknown> }>;
}

const DAY = 86_400_000;
const BASE = Date.parse("2026-01-01");

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** A database with one property of each filterable type, and `n` rows of varied values. */
async function seed(n: number): Promise<Seeded> {
  const made = await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks" } });
  const db = made.body.data.page.id as string;
  const add = async (name: string, type: string, config?: unknown) =>
    (await world.call("POST", `/databases/${db}/properties`, { body: { name, type, ...(config ? { config } : {}) } })).body.data.property as Prop;
  const props: Record<string, Prop> = {
    status: (await world.call("GET", `/databases/${db}`)).body.data.database.properties[0],
    points: await add("Points", "number"),
    kind: await add("Kind", "select", { options: [{ name: "Bug" }, { name: "Feature" }, { name: "Chore" }] }),
    tags: await add("Tags", "multi_select", { options: [{ name: "a" }, { name: "b" }, { name: "c" }] }),
    due: await add("Due", "date"),
    done: await add("Done", "checkbox"),
    notes: await add("Notes", "text"),
    owner: await add("Owner", "person"),
  };
  const dbUuid = pageUuid(db);
  const org = (world.database.db.prepare("SELECT org_id FROM kp_pages WHERE id = ?").get(dbUuid) as { org_id: string }).org_id;
  const insertPage = world.database.db.prepare(
    `INSERT INTO kp_pages (id, org_id, parent_id, kind, title, icon, position, created_by, updated_by, created_at, updated_at, database_id)
     VALUES (?, ?, ?, 'row', ?, NULL, ?, ?, ?, ?, ?, ?)`,
  );
  const insertValue = world.database.db.prepare(
    `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const rows: Seeded["rows"] = [];
  const statusOpts = props.status!.config.options!;
  const kindOpts = props.kind!.config.options!;
  const tagOpts = props.tags!.config.options!;
  world.database.db.exec("BEGIN");
  for (let i = 0; i < n; i++) {
    const id = crypto.randomUUID();
    const title = `Task ${i}${i % 7 === 0 ? " urgent" : ""}`;
    const position = `r${String(i).padStart(6, "0")}`;
    insertPage.run(id, org, dbUuid, title, position, OWNER.subjectId, OWNER.subjectId, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", dbUuid);
    const values: Record<string, unknown> = {};
    if (i % 5 !== 0) values.status = statusOpts[i % 3]!.id;
    if (i % 4 !== 0) values.points = (i * 7) % 13;
    if (i % 3 !== 0) values.kind = kindOpts[i % 3]!.id;
    if (i % 2 === 0) values.tags = tagOpts.filter((_, k) => (i >> k) & 1).map((o) => o.id);
    if (i % 6 !== 0) values.due = { start: iso(BASE + (i % 60) * DAY) };
    if (i % 3 === 1) values.done = true;
    if (i % 2 === 1) values.notes = i % 4 === 1 ? `Notes about item ${i}` : "Other words";
    if (i % 5 === 2) values.owner = [OWNER.subjectId];
    for (const [key, value] of Object.entries(values)) {
      if (Array.isArray(value) && value.length === 0) {
        delete values[key];
        continue;
      }
      const p = props[key]!;
      const typed = typedColumns(p.type, p.config as never, value as never);
      insertValue.run(org, dbUuid, id, pageUuid(p.id.replace("prop_", "pg_")), typed.value, typed.sortText, typed.sortNum);
    }
    rows.push({ id: `pg_${id.replace(/-/g, "")}`, title, position, values });
  }
  world.database.db.exec("COMMIT");
  return { db, props, rows };
}

async function query(db: string, body: Record<string, unknown>): Promise<{ status: number; ids: string[]; body: any }> {
  const res = await world.call("POST", `/databases/${db}/query`, { body });
  return { status: res.status, ids: (res.body.data?.rows ?? []).map((r: { id: string }) => r.id), body: res.body };
}

/** Every matching row, paging through the route. */
async function all(db: string, filter: unknown, sorts?: unknown): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await query(db, { filter, ...(sorts ? { sorts } : {}), ...(cursor ? { cursor } : {}) });
    expect(page.status).toBe(200);
    ids.push(...page.ids);
    cursor = page.body.data.nextCursor ?? undefined;
  } while (cursor);
  return ids;
}

type Row = Seeded["rows"][number];

describe("every operator matches a brute-force filter", () => {
  let s: Seeded;
  beforeEach(async () => {
    s = await seed(240);
  });

  const cases: Array<[string, (s: Seeded) => { cond: Record<string, unknown>; match: (r: Row) => boolean }]> = [
    ["title contains", () => ({ cond: { property: "title", op: "contains", value: "urgent" }, match: (r) => r.title.includes("urgent") })],
    ["title starts_with", () => ({ cond: { property: "title", op: "starts_with", value: "Task 1" }, match: (r) => r.title.startsWith("Task 1") })],
    ["title equals (any case)", () => ({ cond: { property: "title", op: "equals", value: "task 3" }, match: (r) => r.title === "Task 3" })],
    ["number >", (s) => ({ cond: { property: s.props.points!.id, op: ">", value: 8 }, match: (r) => typeof r.values.points === "number" && r.values.points > 8 })],
    ["number ≤", (s) => ({ cond: { property: s.props.points!.id, op: "≤", value: 3 }, match: (r) => typeof r.values.points === "number" && r.values.points <= 3 })],
    ["number =", (s) => ({ cond: { property: s.props.points!.id, op: "=", value: 5 }, match: (r) => r.values.points === 5 })],
    ["number ≠", (s) => ({ cond: { property: s.props.points!.id, op: "≠", value: 5 }, match: (r) => typeof r.values.points === "number" && r.values.points !== 5 })],
    ["number is_empty", (s) => ({ cond: { property: s.props.points!.id, op: "is_empty" }, match: (r) => r.values.points === undefined })],
    ["select is", (s) => ({ cond: { property: s.props.kind!.id, op: "is", value: s.props.kind!.config.options![1]!.id }, match: (r) => r.values.kind === s.props.kind!.config.options![1]!.id })],
    ["select is_not", (s) => ({ cond: { property: s.props.kind!.id, op: "is_not", value: s.props.kind!.config.options![1]!.id }, match: (r) => r.values.kind !== s.props.kind!.config.options![1]!.id })],
    ["select is_any_of", (s) => {
      const ids = s.props.kind!.config.options!.slice(0, 2).map((o) => o.id);
      return { cond: { property: s.props.kind!.id, op: "is_any_of", value: ids }, match: (r) => ids.includes(r.values.kind as string) };
    }],
    ["status group_is", (s) => {
      const complete = new Set(s.props.status!.config.options!.filter((o) => o.group === "Complete").map((o) => o.id));
      return { cond: { property: s.props.status!.id, op: "group_is", value: "Complete" }, match: (r) => complete.has(r.values.status as string) };
    }],
    ["multi_select contains", (s) => {
      const id = s.props.tags!.config.options![1]!.id;
      return { cond: { property: s.props.tags!.id, op: "contains", value: id }, match: (r) => Array.isArray(r.values.tags) && (r.values.tags as string[]).includes(id) };
    }],
    ["multi_select contains_any", (s) => {
      const ids = [s.props.tags!.config.options![0]!.id, s.props.tags!.config.options![2]!.id];
      return { cond: { property: s.props.tags!.id, op: "contains_any", value: ids }, match: (r) => Array.isArray(r.values.tags) && (r.values.tags as string[]).some((t) => ids.includes(t)) };
    }],
    ["person contains", (s) => ({ cond: { property: s.props.owner!.id, op: "contains", value: OWNER.subjectId }, match: (r) => Array.isArray(r.values.owner) }) ],
    ["date before", (s) => ({ cond: { property: s.props.due!.id, op: "before", value: iso(BASE + 10 * DAY) }, match: (r) => !!r.values.due && Date.parse((r.values.due as { start: string }).start) < BASE + 10 * DAY })],
    ["date after", (s) => ({ cond: { property: s.props.due!.id, op: "after", value: iso(BASE + 50 * DAY) }, match: (r) => !!r.values.due && Date.parse((r.values.due as { start: string }).start) > BASE + 50 * DAY })],
    ["date on", (s) => ({ cond: { property: s.props.due!.id, op: "on", value: iso(BASE + 7 * DAY) }, match: (r) => (r.values.due as { start: string } | undefined)?.start === iso(BASE + 7 * DAY) })],
    ["date within", (s) => ({
      cond: { property: s.props.due!.id, op: "within", value: { start: iso(BASE + 20 * DAY), end: iso(BASE + 29 * DAY) } },
      match: (r) => {
        const d = (r.values.due as { start: string } | undefined)?.start;
        return !!d && Date.parse(d) >= BASE + 20 * DAY && Date.parse(d) <= BASE + 29 * DAY;
      },
    })],
    ["date is_empty", (s) => ({ cond: { property: s.props.due!.id, op: "is_empty" }, match: (r) => r.values.due === undefined })],
    ["checkbox is true", (s) => ({ cond: { property: s.props.done!.id, op: "is", value: true }, match: (r) => r.values.done === true })],
    ["checkbox is false", (s) => ({ cond: { property: s.props.done!.id, op: "is", value: false }, match: (r) => r.values.done !== true })],
    ["text contains", (s) => ({ cond: { property: s.props.notes!.id, op: "contains", value: "about" }, match: (r) => typeof r.values.notes === "string" && (r.values.notes as string).includes("about") })],
    ["text is_empty", (s) => ({ cond: { property: s.props.notes!.id, op: "is_empty" }, match: (r) => r.values.notes === undefined })],
  ];

  test.each(cases)("%s", async (_name, make) => {
    const { cond, match } = make(s);
    const got = await all(s.db, { and: [cond] });
    const expected = s.rows.filter(match).map((r) => r.id);
    expect(got).toEqual(expected);
  });

  test("and / or groups, two levels", async () => {
    const big = { property: s.props.points!.id, op: ">", value: 8 };
    const bug = { property: s.props.kind!.id, op: "is", value: s.props.kind!.config.options![0]!.id };
    const urgent = { property: "title", op: "contains", value: "urgent" };
    const got = await all(s.db, { or: [{ and: [big, bug] }, urgent] });
    const expected = s.rows
      .filter((r) => (typeof r.values.points === "number" && r.values.points > 8 && r.values.kind === s.props.kind!.config.options![0]!.id) || r.title.includes("urgent"))
      .map((r) => r.id);
    expect(got).toEqual(expected);
  });

  test("sorts put empty values last both ways, then keep the rows' order", async () => {
    const asc = await all(s.db, null, [{ property: s.props.points!.id, direction: "asc" }]);
    const key = (r: Row) => (typeof r.values.points === "number" ? (r.values.points as number) : null);
    const expectedAsc = [...s.rows].sort((a, b) => {
      const x = key(a), y = key(b);
      if (x === null || y === null) return x === y ? a.position.localeCompare(b.position) : x === null ? 1 : -1;
      return x - y || a.position.localeCompare(b.position);
    });
    expect(asc).toEqual(expectedAsc.map((r) => r.id));
    const desc = await all(s.db, null, [{ property: s.props.points!.id, direction: "desc" }]);
    expect(desc.slice(-5).every((id) => key(s.rows.find((r) => r.id === id)!) === null)).toBe(true);
  });

  test("a view's saved filter and sorts are used by viewId; count when asked", async () => {
    const views = (await world.call("GET", `/databases/${s.db}`)).body.data.database.views;
    await world.call("PATCH", `/databases/${s.db}/views/${views[0].id}`, {
      body: { config: { filter: { and: [{ property: s.props.done!.id, op: "is", value: true }] }, sorts: [{ property: "title", direction: "desc" }] } },
    });
    const res = await query(s.db, { viewId: views[0].id, limit: 5, count: true });
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(s.rows.filter((r) => r.values.done === true).length);
    expect(res.ids).toHaveLength(5);
  });
});

describe("refusals", () => {
  test("an invalid filter answers 422 invalid_filter with the path of the bad condition", async () => {
    const s = await seed(3);
    const bad = await query(s.db, { filter: { and: [{ property: "title", op: "contains", value: "x" }, { property: s.props.points!.id, op: "contains", value: "x" }] } });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatchObject({ code: "invalid_filter", details: { path: "filter.and[1].value" } });
    const unknown = await query(s.db, { filter: { and: [{ property: "prop_nope", op: "is", value: 1 }] } });
    expect(unknown.body.error.details.path).toBe("filter.and[0].property");
    const deep = await query(s.db, { filter: { and: [{ or: [{ and: [{ property: "title", op: "contains", value: "x" }] }] }] } });
    expect(deep.status).toBe(422);
    expect((await query(s.db, { limit: 101 })).status).toBe(422);
    expect((await query(s.db, { cursor: "nonsense" })).status).toBe(422);
  });

  test("the largest allowed filter binds fewer than 100 parameters", () => {
    const props: QueryProperty[] = [
      { id: "p-num", publicId: "prop_num", type: "number" },
      { id: "p-sel", publicId: "prop_sel", type: "select" },
      { id: "p-date", publicId: "prop_date", type: "date" },
    ];
    const options = Array.from({ length: 200 }, (_, i) => `opt_${i.toString(16).padStart(32, "0")}`);
    const conditions = Array.from({ length: MAX_CONDITIONS }, (_, i) =>
      i % 3 === 0
        ? { property: "prop_sel", op: "is_any_of", value: options }
        : i % 3 === 1
          ? { property: "prop_date", op: "within", value: { start: "2026-01-01", end: "2026-02-01" } }
          : { property: "prop_num", op: ">", value: i },
    );
    const sorts = [
      { property: "prop_num", direction: "asc" },
      { property: "prop_date", direction: "desc" },
      { property: "prop_sel", direction: "asc" },
    ];
    const compiled = compileQuery({ and: conditions }, sorts, props, 2);
    // organization, database, the filter's and sorts', then LIMIT and OFFSET.
    expect(2 + compiled.params.length + 2).toBeLessThan(100);
    expect(() => compileQuery({ and: [...conditions, conditions[0]] }, null, props, 2)).toThrow(/at most 20/);
  });
});

describe("5,000 rows", () => {
  test("a two-condition filter with a sort returns the right first page, on the indexes", async () => {
    const s = await seed(5000);
    const filter = {
      and: [
        { property: s.props.points!.id, op: "≥", value: 6 },
        { property: s.props.kind!.id, op: "is_any_of", value: s.props.kind!.config.options!.slice(1).map((o) => o.id) },
      ],
    };
    const sorts = [{ property: s.props.due!.id, direction: "desc" }];
    const started = performance.now();
    const page = await query(s.db, { filter, sorts, limit: 50 });
    const took = performance.now() - started;
    expect(page.status).toBe(200);

    const kinds = new Set(s.props.kind!.config.options!.slice(1).map((o) => o.id));
    const due = (r: Row) => (r.values.due ? Date.parse((r.values.due as { start: string }).start) : null);
    const expected = s.rows
      .filter((r) => typeof r.values.points === "number" && (r.values.points as number) >= 6 && kinds.has(r.values.kind as string))
      .sort((a, b) => {
        const x = due(a), y = due(b);
        if (x === null || y === null) return x === y ? a.position.localeCompare(b.position) : x === null ? 1 : -1;
        return y - x || a.position.localeCompare(b.position);
      })
      .slice(0, 50)
      .map((r) => r.id);
    expect(page.ids).toEqual(expected);
    expect(page.body.data.nextCursor).not.toBeNull();
    // Node's SQLite, in a test process: a generous bound that still catches a scan of everything per row.
    expect(took).toBeLessThan(1500);

    // The plan: rows from the database's rows index, each value by its key.
    const props = Object.values(s.props).map((p) => ({ id: pageUuid(p.id.replace("prop_", "pg_")), publicId: p.id, type: p.type }));
    const compiled = compileQuery(filter, sorts, props, 2);
    const org = (world.database.db.prepare("SELECT org_id FROM kp_pages WHERE id = ?").get(pageUuid(s.db)) as { org_id: string }).org_id;
    const sql = `EXPLAIN QUERY PLAN SELECT r.id FROM kp_pages r INDEXED BY kp_pages_database_rows_idx${compiled.joins}
      WHERE r.org_id = ? AND r.database_id = ? AND r.kind = 'row' AND r.trashed_at IS NULL${compiled.where}
      ORDER BY ${compiled.orderBy} LIMIT 51`.replace(/\$\d+/g, "?");
    const plan = (world.database.db.prepare(sql).all(org, pageUuid(s.db), ...(compiled.params as never[])) as unknown as Array<{ detail: string }>).map((p) => p.detail);
    expect(plan.some((d) => /kp_pages_database_rows_idx/.test(d))).toBe(true);
    expect(plan.some((d) => /SEARCH v (EXISTS )?USING (PRIMARY KEY|INDEX)/.test(d))).toBe(true);
    expect(plan.some((d) => /^SCAN r\b/.test(d))).toBe(false);
  }, 60_000);
});
