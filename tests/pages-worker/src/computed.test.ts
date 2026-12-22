// KA-3: rollup and formula properties, computed by the server when their
// inputs change and stored, so views sort and filter on them without
// evaluating anything; cycles refused; volatile formulas never stored; the
// fan-out capped with the rest marked stale and cleared by the next query.

import { evaluationCount } from "@pages-worker/databases/compute";
import { createWorld, OWNER, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Prop {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown> & { options?: Array<{ id: string; name: string }> };
}

async function createDatabase(title: string): Promise<{ id: string; properties: Prop[] }> {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title } });
  return (await world.call("GET", `/databases/${res.body.data.page.id}`)).body.data.database;
}

async function addProperty(db: string, body: Record<string, unknown>) {
  return world.call("POST", `/databases/${db}/properties`, { body });
}

async function prop(db: string, body: Record<string, unknown>): Promise<Prop> {
  const res = await addProperty(db, body);
  expect(res.status).toBe(201);
  return res.body.data.property as Prop;
}

async function addRow(db: string, title: string, values?: Record<string, unknown>): Promise<string> {
  const res = await world.call("POST", `/databases/${db}/rows`, { body: { title, ...(values ? { values } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

type Row = { id: string; title: string; values: Record<string, unknown>; errors?: Record<string, string>; stale?: string[] };

async function query(db: string, body: Record<string, unknown> = {}): Promise<Row[]> {
  const res = await world.call("POST", `/databases/${db}/query`, { body });
  expect(res.status).toBe(200);
  return res.body.data.rows as Row[];
}

async function setup() {
  const projects = await createDatabase("Projects");
  const tasks = await createDatabase("Tasks");
  const status = tasks.properties[0]!;
  const opt = (name: string) => status.config.options!.find((o) => o.name === name)!.id;
  const rel = (await addProperty(projects.id, { name: "Tasks", type: "relation", config: { targetDatabaseId: tasks.id, twoWay: true } })).body.data as {
    property: Prop;
    reverseProperty: Prop;
  };
  return { projects, tasks, status, opt, fwd: rel.property, rev: rel.reverseProperty };
}

describe("formulas", () => {
  test("a formula is computed on write, sorts and filters in SQL, and the query evaluates nothing", async () => {
    const { tasks } = await setup();
    const due = await prop(tasks.id, { name: "Due", type: "date" });
    const points = await prop(tasks.id, { name: "Points", type: "number" });
    const soon = await prop(tasks.id, { name: "Due soon", type: "formula", config: { source: 'dateBetween(prop("Due"), parseDate("2026-12-22"), "days") <= 3' } });
    expect(soon.config).toMatchObject({ resultType: "boolean", volatile: false, dependsOn: [due.id] });
    const double = await prop(tasks.id, { name: "Double", type: "formula", config: { source: 'prop("Points") * 2' } });

    const a = await addRow(tasks.id, "A", { [due.id]: { start: "2026-12-24" }, [points.id]: 5 });
    const b = await addRow(tasks.id, "B", { [due.id]: { start: "2027-02-01" }, [points.id]: 1 });
    await addRow(tasks.id, "C", { [points.id]: 3 });

    let rows = await query(tasks.id);
    expect(rows.map((r) => [r.title, r.values[soon.id] ?? null, r.values[double.id] ?? null])).toEqual([
      ["A", true, 10],
      ["B", false, 2],
      ["C", false, 6], // an empty date compares false
    ]);

    // A value write recomputes in the same request.
    await world.call("PATCH", `/pages/${b}/values`, { body: { [due.id]: { start: "2026-12-23" }, [points.id]: 7 } });

    const before = evaluationCount();
    const filtered = await query(tasks.id, {
      filter: { and: [{ property: soon.id, op: "is", value: true }] },
      sorts: [{ property: double.id, direction: "desc" }],
    });
    expect(filtered.map((r) => r.title)).toEqual(["B", "A"]);
    const ranged = await query(tasks.id, { filter: { and: [{ property: double.id, op: ">", value: 9 }] } });
    expect(ranged.map((r) => r.title)).toEqual(["A", "B"]);
    expect(evaluationCount()).toBe(before);
    rows = await query(tasks.id);
    expect(rows.find((r) => r.id === a)!.values[double.id]).toBe(10);
  });

  test("a bad formula is 422 formula_invalid with its column; check answers without saving", async () => {
    const { tasks } = await setup();
    const bad = await addProperty(tasks.id, { name: "F", type: "formula", config: { source: '1 + prop("Nope")' } });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatchObject({ code: "formula_invalid", details: { at: 4, reason: "unknown_property" } });
    const self = await addProperty(tasks.id, { name: "Me", type: "formula", config: { source: 'prop("Me")' } });
    expect(self.status).toBe(422);
    const check = await world.call("POST", "/formulas/check", { body: { databaseId: tasks.id, source: 'upper(prop("Name"))' } });
    expect(check.status).toBe(200);
    expect(check.body.data).toEqual({ resultType: "text", volatile: false, dependsOn: ["title"], error: null });
    const broken = await world.call("POST", "/formulas/check", { body: { databaseId: tasks.id, source: "map(1)" } });
    expect(broken.body.data.error).toMatchObject({ code: "unsupported" });
  });

  test("a volatile formula is never stored, and the query refuses it in sort and filter", async () => {
    const { tasks } = await setup();
    const due = await prop(tasks.id, { name: "Due", type: "date" });
    const late = await prop(tasks.id, { name: "Late", type: "formula", config: { source: 'prop("Due") < now()' } });
    expect(late.config.volatile).toBe(true);
    await addRow(tasks.id, "A", { [due.id]: { start: "2020-01-01" } });
    expect(world.database.count("kp_row_values", `computed = 1`)).toBe(0);
    const res = await world.call("POST", `/databases/${tasks.id}/query`, { body: { sorts: [{ property: late.id, direction: "asc" }] } });
    expect(res.status).toBe(422);
    expect(res.body.error!.code).toBe("invalid_filter");
    const f = await world.call("POST", `/databases/${tasks.id}/query`, { body: { filter: { and: [{ property: late.id, op: "is", value: true }] } } });
    expect(f.status).toBe(422);
  });

  test("the title is Name; a rename follows into formula sources; a deleted input leaves an error", async () => {
    const { tasks } = await setup();
    const points = await prop(tasks.id, { name: "Points", type: "number" });
    const f = await prop(tasks.id, { name: "Label", type: "formula", config: { source: 'prop("Name") + ": " + format(prop("Points"))' } });
    await addRow(tasks.id, "Write", { [points.id]: 2 });
    expect((await query(tasks.id))[0]!.values[f.id]).toBe("Write: 2");
    expect((await world.call("PATCH", `/databases/${tasks.id}/properties/${points.id}`, { body: { name: "Score" } })).status).toBe(200);
    const after = ((await world.call("GET", `/databases/${tasks.id}`)).body.data.database.properties as Prop[]).find((p) => p.id === f.id)!;
    expect(after.config.source).toBe('prop("Name") + ": " + format(prop("Score"))');
    await world.call("DELETE", `/databases/${tasks.id}/properties/${points.id}`);
    const row = (await query(tasks.id))[0]!;
    expect(row.values[f.id]).toBeUndefined();
    expect(row.errors![f.id]).toBe("unknown_property");
  });
});

describe("rollups", () => {
  test("a project's open-task count follows a task's status in the same request", async () => {
    const { projects, tasks, status, opt, fwd } = await setup();
    const open = await prop(tasks.id, { name: "Open", type: "formula", config: { source: `prop("${status.name}") != "Done"` } });
    const openCount = await prop(projects.id, { name: "Open tasks", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: open.id, fn: "checked" } });
    expect(openCount.config).toMatchObject({ resultType: "number", fn: "checked" });
    const total = await prop(projects.id, { name: "Tasks count", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: "title", fn: "count" } });

    const t1 = await addRow(tasks.id, "T1", { [status.id]: opt("Not started") });
    const t2 = await addRow(tasks.id, "T2", { [status.id]: opt("In progress") });
    const p = await addRow(projects.id, "Launch", { [fwd.id]: [t1, t2] });
    let row = (await query(projects.id)).find((r) => r.id === p)!;
    expect([row.values[openCount.id], row.values[total.id]]).toEqual([2, 2]);

    // One task done: its formula, then the project's rollup, in the PATCH itself.
    await world.call("PATCH", `/pages/${t1}/values`, { body: { [status.id]: opt("Done") } });
    expect(world.database.count("kp_row_values", "stale = 1")).toBe(0);
    row = (await query(projects.id)).find((r) => r.id === p)!;
    expect([row.values[openCount.id], row.values[total.id]]).toEqual([1, 2]);

    // Unlinking from the task's side updates the project.
    await world.call("POST", `/pages/${t2}/relations/${(await world.call("GET", `/databases/${tasks.id}`)).body.data.database.properties.find((x: Prop) => x.type === "relation").id}`, {
      body: { remove: [p] },
    });
    row = (await query(projects.id)).find((r) => r.id === p)!;
    expect([row.values[openCount.id] ?? null, row.values[total.id]]).toEqual([0, 1]);

    // Trashing the last task leaves it out; restoring brings it back.
    await world.call("DELETE", `/pages/${t1}`);
    row = (await query(projects.id)).find((r) => r.id === p)!;
    expect(row.values[total.id]).toBe(0);
    await world.call("POST", `/pages/${t1}/restore`);
    row = (await query(projects.id)).find((r) => r.id === p)!;
    expect(row.values[total.id]).toBe(1);
  });

  test("sum, earliest, show_unique and the like; a function that does not fit is 422", async () => {
    const { projects, tasks, fwd } = await setup();
    const points = await prop(tasks.id, { name: "Points", type: "number" });
    const due = await prop(tasks.id, { name: "Due", type: "date" });
    const sum = await prop(projects.id, { name: "Sum", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: points.id, fn: "sum" } });
    const first = await prop(projects.id, { name: "First due", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: due.id, fn: "earliest" } });
    const names = await prop(projects.id, { name: "Names", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: "title", fn: "show_unique" } });
    expect((await addProperty(projects.id, { name: "X", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: points.id, fn: "earliest" } })).status).toBe(422);
    expect((await addProperty(projects.id, { name: "Y", type: "rollup", config: { relationPropertyId: points.id, targetPropertyId: points.id, fn: "sum" } })).status).toBe(422);
    const a = await addRow(tasks.id, "A", { [points.id]: 3, [due.id]: { start: "2027-01-05" } });
    const b = await addRow(tasks.id, "B", { [points.id]: 4, [due.id]: { start: "2026-12-30" } });
    await addRow(projects.id, "P", { [fwd.id]: [a, b] });
    const row = (await query(projects.id))[0]!;
    expect(row.values[sum.id]).toBe(7);
    expect(row.values[first.id]).toEqual({ start: "2026-12-30" });
    expect(row.values[names.id]).toEqual(["A", "B"]);
    const sorted = await query(projects.id, { filter: { and: [{ property: sum.id, op: ">=", value: 7 }] } });
    expect(sorted).toHaveLength(1);
  });

  test("a dependency cycle across databases is refused, naming it", async () => {
    const { projects, tasks, fwd, rev } = await setup();
    const points = await prop(tasks.id, { name: "Points", type: "number" });
    const r1 = await prop(projects.id, { name: "Total", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: points.id, fn: "sum" } });
    const r2 = await prop(tasks.id, { name: "Project total", type: "rollup", config: { relationPropertyId: rev.id, targetPropertyId: r1.id, fn: "sum" } });
    const res = await world.call("PATCH", `/databases/${projects.id}/properties/${r1.id}`, {
      body: { config: { relationPropertyId: fwd.id, targetPropertyId: r2.id, fn: "sum" } },
    });
    expect(res.status).toBe(422);
    expect((res.body.error!.details as { fields: { config: string[] } }).fields.config[0]).toBe("This would depend on itself: Total → Project total → Total");
    const f = await prop(tasks.id, { name: "F", type: "formula", config: { source: 'prop("Project total") + 1' } });
    const loop = await world.call("PATCH", `/databases/${projects.id}/properties/${r1.id}`, {
      body: { config: { relationPropertyId: fwd.id, targetPropertyId: f.id, fn: "sum" } },
    });
    expect(loop.status).toBe(422);
    expect((loop.body.error!.details as { fields: { config: string[] } }).fields.config[0]).toContain("Total → F → Project total → Total");
  });

  test("a change read by more than 200 rows recomputes 200 and marks the rest stale; the next query clears them", async () => {
    const { projects, tasks, fwd, rev } = await setup();
    const budget = await prop(projects.id, { name: "Budget", type: "number" });
    const pb = await prop(tasks.id, { name: "Project budget", type: "rollup", config: { relationPropertyId: rev.id, targetPropertyId: budget.id, fn: "sum" } });
    const p = await addRow(projects.id, "Big", { [budget.id]: 10 });
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) ids.push(await addRow(tasks.id, `T${i}`));
    for (let i = 0; i < ids.length; i += 100) {
      expect((await world.call("POST", `/pages/${p}/relations/${fwd.id}`, { body: { add: ids.slice(i, i + 100) } })).status).toBe(200);
    }
    await world.call("PATCH", `/pages/${p}/values`, { body: { [budget.id]: 20 } });
    expect(world.database.count("kp_row_values", `stale = 1`)).toBe(51);
    const rows = await query(tasks.id, { limit: 100 });
    expect(world.database.count("kp_row_values", `stale = 1`)).toBe(0);
    expect(rows.every((r) => r.values[pb.id] === 20)).toBe(true);
  });

  test("a new formula marks the database stale, and the first query computes it", async () => {
    const { tasks } = await setup();
    await addRow(tasks.id, "One");
    await addRow(tasks.id, "Two");
    const len = await prop(tasks.id, { name: "Len", type: "formula", config: { source: 'length(prop("Name"))' } });
    expect(world.database.count("kp_row_values", `stale = 1`)).toBe(2);
    const rows = await query(tasks.id);
    expect(rows.map((r) => r.values[len.id])).toEqual([3, 3]);
    expect(world.database.count("kp_row_values", `stale = 1`)).toBe(0);
    expect(OWNER).toBeTruthy();
  });
});

// Regressions from the independent review of KA-3 (PR #146).
describe("review fixes", () => {
  test("a formula cannot read a relation", async () => {
    const { tasks, rev } = await setup();
    const res = await addProperty(tasks.id, { name: "F", type: "formula", config: { source: `prop("${rev.name}")` } });
    expect(res.status).toBe(422);
    expect(res.body.error!.code).toBe("formula_invalid");
  });

  test("a list rollup leaves out rows restricted on their own page", async () => {
    const { projects, tasks, fwd } = await setup();
    const names = await prop(projects.id, { name: "Names", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: "title", fn: "show_original" } });
    const open = await addRow(tasks.id, "Open");
    const secret = await addRow(tasks.id, "Secret");
    const p = await addRow(projects.id, "P", { [fwd.id]: [open, secret] });
    expect((await query(projects.id))[0]!.values[names.id]).toEqual(["Open", "Secret"]);
    const id = (world.database.db.prepare(`SELECT id, org_id FROM kp_pages WHERE title = 'Secret'`).get() as { id: string; org_id: string });
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(id.id, id.org_id, OWNER.subjectId);
    await world.call("PATCH", `/pages/${p}`, { body: { title: "P2" } });
    const row = (await query(projects.id))[0]!;
    expect(row.values[names.id]).toEqual(["Open"]);
  });

  test("a diamond is computed with the new values on both paths", async () => {
    // Z (projects) sums X (task points) directly and through Y (a task formula).
    const { projects, tasks, fwd } = await setup();
    const points = await prop(tasks.id, { name: "Points", type: "number" });
    const y = await prop(tasks.id, { name: "Y", type: "formula", config: { source: 'prop("Points") * 10' } });
    const direct = await prop(projects.id, { name: "Direct", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: points.id, fn: "sum" } });
    const through = await prop(projects.id, { name: "Through", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: y.id, fn: "sum" } });
    const t = await addRow(tasks.id, "T", { [points.id]: 1 });
    await addRow(projects.id, "P", { [fwd.id]: [t] });
    await query(tasks.id);
    await world.call("PATCH", `/pages/${t}/values`, { body: { [points.id]: 2 } });
    expect(world.database.count("kp_row_values", "stale = 1")).toBe(0);
    const row = (await query(projects.id))[0]!;
    expect([row.values[direct.id], row.values[through.id]]).toEqual([2, 20]);
  });

  test("a rollup reading a value that waits stays waiting, and a changed input type is an error, not a wrong value", async () => {
    const { projects, tasks, fwd } = await setup();
    const points = await prop(tasks.id, { name: "Points", type: "number" });
    const t = await addRow(tasks.id, "T", { [points.id]: 1 });
    await addRow(projects.id, "P", { [fwd.id]: [t] });
    // A new task formula is stale everywhere; a rollup over it must not store a fresh 0.
    const y = await prop(tasks.id, { name: "Y", type: "formula", config: { source: 'prop("Points") + 1' } });
    const sum = await prop(projects.id, { name: "S", type: "rollup", config: { relationPropertyId: fwd.id, targetPropertyId: y.id, fn: "sum" } });
    const first = (await query(projects.id))[0]!;
    expect(first.stale ?? []).toContain(sum.id);
    await query(tasks.id);
    await world.call("PATCH", `/pages/${t}/values`, { body: { [points.id]: 4 } });
    expect((await query(projects.id))[0]!.values[sum.id]).toBe(5);
    // Y becomes text: a formula reading it as a number now answers an error.
    const z = await prop(tasks.id, { name: "Z", type: "formula", config: { source: 'prop("Y") * 2' } });
    await world.call("PATCH", `/databases/${tasks.id}/properties/${y.id}`, { body: { config: { source: 'format(prop("Points"))' } } });
    const row = (await query(tasks.id))[0]!;
    expect(row.values[z.id]).toBeUndefined();
    expect(row.errors![z.id]).toBe("type_mismatch");
  });

  test("a purged row leaves no values behind, stale or not", async () => {
    const { tasks } = await setup();
    const t = await addRow(tasks.id, "T");
    await prop(tasks.id, { name: "L", type: "formula", config: { source: 'length(prop("Name"))' } });
    await world.call("DELETE", `/pages/${t}`);
    await world.call("DELETE", `/pages/${t}?permanent=1`);
    expect(world.database.count("kp_row_values")).toBe(0);
  });
});
