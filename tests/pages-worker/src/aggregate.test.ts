// KA-4: POST /databases/{id}/aggregate — rows grouped by a property and
// counted or summed in SQL; filters as the query's; related rows the caller
// cannot read grouped as "Without access", never named.

import { createWorld, OWNER, pageUuid, VIEWER, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Prop {
  id: string;
  name: string;
  type: string;
  config: { options?: Array<{ id: string; name: string }> };
}

async function createDatabase(title: string): Promise<{ id: string; properties: Prop[] }> {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title } });
  return (await world.call("GET", `/databases/${res.body.data.page.id}`)).body.data.database;
}
async function prop(db: string, body: Record<string, unknown>): Promise<Prop> {
  return (await world.call("POST", `/databases/${db}/properties`, { body })).body.data.property;
}
async function addRow(db: string, title: string, values?: Record<string, unknown>): Promise<string> {
  return (await world.call("POST", `/databases/${db}/rows`, { body: { title, ...(values ? { values } : {}) } })).body.data.page.id;
}
async function aggregate(db: string, body: Record<string, unknown>, actor = OWNER) {
  return world.call("POST", `/databases/${db}/aggregate`, { body, actor });
}

test("counts per status, sums a number per month, and the totals", async () => {
  const tasks = await createDatabase("Tasks");
  const status = tasks.properties[0]!;
  const opt = (n: string) => status.config.options!.find((o) => o.name === n)!.id;
  const points = await prop(tasks.id, { name: "Points", type: "number" });
  const due = await prop(tasks.id, { name: "Due", type: "date" });
  await addRow(tasks.id, "A", { [status.id]: opt("Done"), [points.id]: 3, [due.id]: { start: "2026-11-03" } });
  await addRow(tasks.id, "B", { [status.id]: opt("Done"), [points.id]: 4, [due.id]: { start: "2026-12-05" } });
  await addRow(tasks.id, "C", { [status.id]: opt("In progress"), [points.id]: 5, [due.id]: { start: "2026-12-20" } });
  await addRow(tasks.id, "D");

  const byStatus = await aggregate(tasks.id, { groupByPropertyId: status.id, aggregate: { fn: "count" } });
  expect(byStatus.status).toBe(200);
  expect(byStatus.body.data).toEqual({
    groups: [
      { key: opt("Done"), label: "Done", value: 2, count: 2 },
      { key: null, label: "", value: 1, count: 1 },
      { key: opt("In progress"), label: "In progress", value: 1, count: 1 },
    ],
    total: 4,
    rowCount: 4,
    truncated: false,
  });

  const byMonth = await aggregate(tasks.id, { groupByPropertyId: due.id, dateUnit: "month", aggregate: { fn: "sum", propertyId: points.id } });
  expect(byMonth.body.data.groups.map((g: { key: string; value: number }) => [g.key, g.value])).toEqual([
    ["2026-12", 9],
    [null, null],
    ["2026-11", 3],
  ]);
  expect(byMonth.body.data.total).toBe(12);

  const filtered = await aggregate(tasks.id, { filter: { and: [{ property: points.id, op: ">", value: 3 }] }, aggregate: { fn: "average", propertyId: points.id } });
  expect(filtered.body.data).toMatchObject({ groups: [], total: 4.5, rowCount: 2 });
  expect((await aggregate(tasks.id, { aggregate: { fn: "sum", propertyId: status.id } })).status).toBe(422);
  expect((await aggregate(tasks.id, { aggregate: { fn: "count" }, dateUnit: "toString" })).status).toBe(422);
  expect((await aggregate(tasks.id, { aggregate: { fn: "count" }, limitGroups: 51 })).status).toBe(422);
});

test("groups by a relation, hiding rows the caller cannot read; a viewer may read it", async () => {
  const projects = await createDatabase("Projects");
  const tasks = await createDatabase("Tasks");
  const fwd = (await world.call("POST", `/databases/${tasks.id}/properties`, { body: { name: "Project", type: "relation", config: { targetDatabaseId: projects.id } } })).body.data.property as Prop;
  const open = await addRow(projects.id, "Open");
  const secret = await addRow(projects.id, "Secret");
  await addRow(tasks.id, "T1", { [fwd.id]: [open] });
  await addRow(tasks.id, "T2", { [fwd.id]: [secret] });
  await addRow(tasks.id, "T3", { [fwd.id]: [secret] });
  const id = pageUuid(secret);
  const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(id) as { org_id: string }).org_id;
  world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(id, org, OWNER.subjectId);
  const res = await aggregate(tasks.id, { groupByPropertyId: fwd.id, aggregate: { fn: "count" } }, VIEWER);
  expect(res.status).toBe(200);
  expect(res.body.data.groups).toEqual([
    { key: null, label: "Without access", value: 2, count: 2 },
    { key: open, label: "Open", value: 1, count: 1 },
  ]);
  expect(JSON.stringify(res.body)).not.toContain("Secret");
  expect(JSON.stringify(res.body)).not.toContain(secret);
});

test("rows linked to several hidden rows count once in Without access (review of KA-4)", async () => {
  const projects = await createDatabase("Projects");
  const tasks = await createDatabase("Tasks");
  const points = await prop(tasks.id, { name: "Points", type: "number" });
  const fwd = (await world.call("POST", `/databases/${tasks.id}/properties`, { body: { name: "Project", type: "relation", config: { targetDatabaseId: projects.id } } })).body.data.property as Prop;
  const s1 = await addRow(projects.id, "S1");
  const s2 = await addRow(projects.id, "S2");
  await addRow(tasks.id, "T", { [fwd.id]: [s1, s2], [points.id]: 5 });
  for (const s of [s1, s2]) {
    const id = pageUuid(s);
    const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(id) as { org_id: string }).org_id;
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(id, org, OWNER.subjectId);
  }
  const res = await aggregate(tasks.id, { groupByPropertyId: fwd.id, aggregate: { fn: "sum", propertyId: points.id } }, VIEWER);
  expect(res.body.data.groups).toEqual([{ key: null, label: "Without access", value: 5, count: 1 }]);
});

test("KA-6: a chart view keeps its config, checked; 5,000 rows group by status in one statement", async () => {
  const tasks = await createDatabase("Tasks");
  const status = tasks.properties[0]!;
  const points = await prop(tasks.id, { name: "Points", type: "number" });
  const made = await world.call("POST", `/databases/${tasks.id}/views`, {
    body: { name: "Chart", type: "chart", config: { chartType: "bar", groupByPropertyId: status.id, aggregate: { fn: "sum", propertyId: points.id }, orientation: "horizontal", sortGroups: "label", dateUnit: "week" } },
  });
  expect(made.status).toBe(201);
  expect(made.body.data.view.config).toEqual({ chartType: "bar", groupByPropertyId: status.id, aggregate: { fn: "sum", propertyId: points.id }, orientation: "horizontal", sortGroups: "label", dateUnit: "week" });
  for (const config of [{ chartType: "pie" }, { aggregate: { fn: "median" } }, { groupByPropertyId: "prop_x" }, { aggregate: { fn: "sum", propertyId: "prop_x" } }]) {
    expect((await world.call("POST", `/databases/${tasks.id}/views`, { body: { name: "X", type: "chart", config } })).status).toBe(422);
  }

  // 5,000 rows straight into the tables (the route is what is timed).
  const db = world.database.db;
  const dbId = pageUuid(tasks.id);
  const org = (db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(dbId) as { org_id: string }).org_id;
  const statusId = pageUuid(status.id.replace("prop_", "pg_"));
  const opts = status.config.options!.map((o) => o.id);
  const insertPage = db.prepare(
    `INSERT INTO kp_pages (id, org_id, parent_id, database_id, kind, title, position, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'row', ?, ?, 'usr_1', 'usr_1', '2026-12-22T00:00:00Z', '2026-12-22T00:00:00Z')`,
  );
  const insertValue = db.prepare(`INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num) VALUES (?, ?, ?, ?, ?, NULL, ?)`);
  db.exec("BEGIN");
  for (let i = 0; i < 5000; i++) {
    const id = crypto.randomUUID();
    insertPage.run(id, org, dbId, dbId, `Task ${i}`, `a${String(i).padStart(5, "0")}`);
    insertValue.run(org, dbId, id, statusId, JSON.stringify(opts[i % 3]), i % 3);
  }
  db.exec("COMMIT");
  const statements: string[] = [];
  world.database.intercept = (q) => {
    if (q.includes("GROUP BY k")) statements.push(q);
  };
  const t0 = performance.now();
  const res = await aggregate(tasks.id, { groupByPropertyId: status.id, aggregate: { fn: "count" } });
  const ms = performance.now() - t0;
  world.database.intercept = null;
  expect(res.body.data.rowCount).toBe(5000);
  expect(res.body.data.groups.map((g: { count: number }) => g.count).sort()).toEqual([1667, 1667, 1666].sort());
  expect(statements).toHaveLength(1);
  expect(ms).toBeLessThan(1000);
});
