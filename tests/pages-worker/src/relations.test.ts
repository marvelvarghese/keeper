// KA-2: relation properties — one-way and two-way, links written from either
// side and read back from both, rows the caller cannot read counted as hidden
// and never named, relation filters as indexed SQL, and purge taking links
// both ways while trash keeps them.

import { BUILDER, createWorld, OWNER, pageUuid, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Prop {
  id: string;
  name: string;
  type: string;
  databaseId: string;
  config: Record<string, unknown>;
}

async function createDatabase(title: string): Promise<{ id: string; properties: Prop[] }> {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title } });
  expect(res.status).toBe(201);
  return (await world.call("GET", `/databases/${res.body.data.page.id}`)).body.data.database;
}

async function addRow(db: string, title: string, values?: Record<string, unknown>, actor: Actor = OWNER): Promise<string> {
  const res = await world.call("POST", `/databases/${db}/rows`, { body: { title, ...(values ? { values } : {}) }, actor });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function relate(db: string, target: string, extra: Record<string, unknown> = {}, name = "Tasks") {
  return world.call("POST", `/databases/${db}/properties`, { body: { name, type: "relation", config: { targetDatabaseId: target, ...extra } } });
}

async function links(row: string, prop: string, actor: Actor = OWNER) {
  const res = await world.call("GET", `/pages/${row}/relations/${prop}`, { actor });
  return res;
}

function titles(res: { body: { data?: { rows: Array<{ title: string }> } } }) {
  return res.body.data!.rows.map((r) => r.title);
}

async function query(db: string, body: Record<string, unknown> = {}, actor: Actor = OWNER) {
  const res = await world.call("POST", `/databases/${db}/query`, { body, actor });
  expect(res.status).toBe(200);
  return res.body.data as {
    rows: Array<{ id: string; title: string; values: Record<string, unknown>; relations?: Record<string, { total: number; hidden: number }> }>;
    related?: Record<string, { title: string }>;
  };
}

function restrictToOwner(pageId: string) {
  const id = pageUuid(pageId);
  const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(id) as { org_id: string }).org_id;
  world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(id, org, OWNER.subjectId);
  world.database.db
    .prepare(
      `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'full', ?, '2026-12-22', '2026-12-22')`,
    )
    .run(crypto.randomUUID(), org, id, OWNER.subjectId, OWNER.subjectId);
}

describe("making a relation", () => {
  test("two-way makes a property on each database, each naming the other", async () => {
    const projects = await createDatabase("Projects");
    const tasks = await createDatabase("Tasks");
    const res = await relate(projects.id, tasks.id, { twoWay: true });
    expect(res.status).toBe(201);
    const { property, reverseProperty } = res.body.data as { property: Prop; reverseProperty: Prop };
    expect(property.config).toEqual({ targetDatabaseId: tasks.id, reversePropertyId: reverseProperty.id, side: "forward", limit: "many" });
    expect(reverseProperty).toMatchObject({ name: "Projects", databaseId: tasks.id, type: "relation" });
    expect(reverseProperty.config).toEqual({ targetDatabaseId: projects.id, reversePropertyId: property.id, side: "reverse", limit: "many" });
    const onTasks = (await world.call("GET", `/databases/${tasks.id}`)).body.data.database.properties as Prop[];
    expect(onTasks.map((p) => p.name)).toEqual(["Status", "Projects"]);
  });

  test("one-way makes one property; a self-relation is one-way only; the target must be a database", async () => {
    const a = await createDatabase("A");
    const b = await createDatabase("B");
    const one = await relate(a.id, b.id);
    expect(one.status).toBe(201);
    expect(one.body.data.reverseProperty).toBeNull();
    expect((await relate(a.id, a.id, { twoWay: true }, "Parent")).status).toBe(422);
    expect((await relate(a.id, a.id, {}, "Parent")).status).toBe(201);
    const page = (await world.call("POST", "/pages", { body: { title: "Plain" } })).body.data.page.id as string;
    expect((await relate(a.id, page, {}, "Bad")).status).toBe(422);
    expect((await relate(a.id, "pg_nope", {}, "Bad")).status).toBe(422);
  });

  test("a viewer cannot make one, and rollup and formula wait for KA-3", async () => {
    const a = await createDatabase("A");
    const b = await createDatabase("B");
    const res = await world.call("POST", `/databases/${a.id}/properties`, { body: { name: "R", type: "relation", config: { targetDatabaseId: b.id } }, actor: VIEWER });
    expect(res.status).toBe(404);
    expect((await world.call("POST", `/databases/${a.id}/properties`, { body: { name: "F", type: "formula" } })).status).toBe(422);
  });
});

describe("links", () => {
  async function setup() {
    const projects = await createDatabase("Projects");
    const tasks = await createDatabase("Tasks");
    const made = (await relate(projects.id, tasks.id, { twoWay: true })).body.data as { property: Prop; reverseProperty: Prop };
    const p1 = await addRow(projects.id, "Launch");
    const t1 = await addRow(tasks.id, "Write spec");
    const t2 = await addRow(tasks.id, "Ship it");
    const t3 = await addRow(tasks.id, "Celebrate");
    return { projects, tasks, fwd: made.property, rev: made.reverseProperty, p1, t1, t2, t3 };
  }

  test("a link added from either side reads back from both", async () => {
    const s = await setup();
    const put = await world.call("PUT", `/pages/${s.p1}/relations/${s.fwd.id}`, { body: { targetRowIds: [s.t2, s.t1] } });
    expect(put.status).toBe(200);
    expect(titles(put)).toEqual(["Ship it", "Write spec"]);
    expect(titles(await links(s.t1, s.rev.id))).toEqual(["Launch"]);

    // From the reverse side: Celebrate joins Launch.
    const added = await world.call("POST", `/pages/${s.t3}/relations/${s.rev.id}`, { body: { add: [s.p1] } });
    expect(added.status).toBe(200);
    expect(titles(await links(s.p1, s.fwd.id))).toEqual(["Ship it", "Write spec", "Celebrate"]);

    // The query shows both sides, with titles and counts.
    const q = await query(s.projects.id);
    expect(q.rows[0]!.values[s.fwd.id]).toEqual([s.t2, s.t1, s.t3]);
    expect(q.rows[0]!.relations![s.fwd.id]).toEqual({ total: 3, hidden: 0 });
    expect(q.related![s.t2]!.title).toBe("Ship it");
    const tq = await query(s.tasks.id);
    expect(tq.rows.map((r) => [r.title, r.values[s.rev.id] ?? null])).toEqual([
      ["Write spec", [s.p1]],
      ["Ship it", [s.p1]],
      ["Celebrate", [s.p1]],
    ]);

    // Removing from the reverse side unlinks on the forward side.
    await world.call("POST", `/pages/${s.t1}/relations/${s.rev.id}`, { body: { remove: [s.p1] } });
    expect(titles(await links(s.p1, s.fwd.id))).toEqual(["Ship it", "Celebrate"]);
    expect((await query(s.tasks.id)).rows[0]!.values[s.rev.id]).toBeUndefined();
  });

  test("values and new rows take a relation as a list of row ids", async () => {
    const s = await setup();
    const patched = await world.call("PATCH", `/pages/${s.p1}/values`, { body: { [s.fwd.id]: [s.t1] } });
    expect(patched.status).toBe(200);
    expect(patched.body.data.values[s.fwd.id]).toEqual([s.t1]);
    const p2 = await addRow(s.projects.id, "Second", { [s.fwd.id]: [s.t1, s.t2] });
    expect(titles(await links(p2, s.fwd.id))).toEqual(["Write spec", "Ship it"]);
    // Both may be linked in the same millisecond, which leaves their order open.
    expect(titles(await links(s.t1, s.rev.id)).sort()).toEqual(["Launch", "Second"]);
    await world.call("PATCH", `/pages/${s.p1}/values`, { body: { [s.fwd.id]: null } });
    expect(titles(await links(s.p1, s.fwd.id))).toEqual([]);
  });

  test("a row of another database is relation_target_mismatch; limit one holds one", async () => {
    const s = await setup();
    const res = await world.call("PUT", `/pages/${s.p1}/relations/${s.fwd.id}`, { body: { targetRowIds: [s.t1, s.p1] } });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: "relation_target_mismatch", details: { ids: [s.p1] } });
    expect((await world.call("PATCH", `/databases/${s.projects.id}/properties/${s.fwd.id}`, { body: { config: { limit: "one" } } })).status).toBe(200);
    const two = await world.call("PUT", `/pages/${s.p1}/relations/${s.fwd.id}`, { body: { targetRowIds: [s.t1, s.t2] } });
    expect(two.status).toBe(422);
    expect((await world.call("PUT", `/pages/${s.p1}/relations/${s.fwd.id}`, { body: { targetRowIds: [s.t1] } })).status).toBe(200);
  });

  test("a viewer reads links but cannot change them", async () => {
    const s = await setup();
    await world.call("PUT", `/pages/${s.p1}/relations/${s.fwd.id}`, { body: { targetRowIds: [s.t1] } });
    expect(titles(await links(s.p1, s.fwd.id, VIEWER))).toEqual(["Write spec"]);
    expect((await world.call("PUT", `/pages/${s.p1}/relations/${s.fwd.id}`, { body: { targetRowIds: [] }, actor: VIEWER })).status).toBe(404);
  });
});

describe("rows the caller cannot read", () => {
  test("are counted as hidden, never named, and kept by a replace", async () => {
    const projects = await createDatabase("Projects");
    const tasks = await createDatabase("Tasks");
    const { property: fwd } = (await relate(projects.id, tasks.id, { twoWay: true })).body.data as { property: Prop };
    const p1 = await addRow(projects.id, "Launch");
    const open = await addRow(tasks.id, "Open task");
    const secret = await addRow(tasks.id, "Secret task");
    await world.call("PUT", `/pages/${p1}/relations/${fwd.id}`, { body: { targetRowIds: [open, secret] } });
    restrictToOwner(secret);

    const seen = await links(p1, fwd.id, VIEWER);
    expect(titles(seen)).toEqual(["Open task"]);
    expect(seen.body.data.hidden).toBe(1);
    expect(JSON.stringify(seen.body)).not.toContain("Secret");

    const q = await query(projects.id, {}, VIEWER);
    expect(q.rows[0]!.values[fwd.id]).toEqual([open]);
    expect(q.rows[0]!.relations![fwd.id]).toEqual({ total: 2, hidden: 1 });
    expect(JSON.stringify(q)).not.toContain("Secret");
    expect(JSON.stringify(q)).not.toContain(secret);

    // The owner sees both.
    expect(titles(await links(p1, fwd.id))).toEqual(["Open task", "Secret task"]);

    // A member who can edit the project but not read the secret row cannot
    // link it, and replacing the links keeps it.
    const builder = BUILDER;
    const refused = await world.call("POST", `/pages/${p1}/relations/${fwd.id}`, { body: { add: [secret] }, actor: builder });
    expect(refused.status).toBe(422);
    const replaced = await world.call("PUT", `/pages/${p1}/relations/${fwd.id}`, { body: { targetRowIds: [] }, actor: builder });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data).toMatchObject({ rows: [], hidden: 1 });
    expect(titles(await links(p1, fwd.id))).toEqual(["Secret task"]);
  });
});

describe("relation filters", () => {
  test("contains, does not contain and is empty, on the links' indexes; sort by count", async () => {
    const projects = await createDatabase("Projects");
    const tasks = await createDatabase("Tasks");
    const { property: fwd, reverseProperty: rev } = (await relate(projects.id, tasks.id, { twoWay: true })).body.data as { property: Prop; reverseProperty: Prop };
    const t1 = await addRow(tasks.id, "T1");
    const t2 = await addRow(tasks.id, "T2");
    await addRow(projects.id, "None");
    const a = await addRow(projects.id, "A", { [fwd.id]: [t1] });
    const b = await addRow(projects.id, "B", { [fwd.id]: [t1, t2] });

    const statements: string[] = [];
    world.database.intercept = (q) => {
      if (q.includes("kp_row_relations rr")) statements.push(q);
    };
    const has = await query(projects.id, { filter: { and: [{ property: fwd.id, op: "contains", value: t2 }] } });
    expect(has.rows.map((r) => r.title)).toEqual(["B"]);
    world.database.intercept = null;
    const not = await query(projects.id, { filter: { and: [{ property: fwd.id, op: "does_not_contain", value: t2 }] } });
    expect(not.rows.map((r) => r.title)).toEqual(["None", "A"]);
    const empty = await query(projects.id, { filter: { and: [{ property: fwd.id, op: "is_empty" }] } });
    expect(empty.rows.map((r) => r.title)).toEqual(["None"]);
    const any = await query(projects.id, { filter: { or: [{ property: fwd.id, op: "contains_any", value: [t2, t1] }] } });
    expect(any.rows.map((r) => r.title)).toEqual(["A", "B"]);
    const sorted = await query(projects.id, { sorts: [{ property: fwd.id, direction: "desc" }] });
    expect(sorted.rows.map((r) => r.title)).toEqual(["B", "A", "None"]);
    // From the reverse side: tasks of project A.
    const ofA = await query(tasks.id, { filter: { and: [{ property: rev.id, op: "contains", value: a }] } });
    expect(ofA.rows.map((r) => r.title)).toEqual(["T1"]);
    expect(b).toBeTruthy();
    expect((await world.call("POST", `/databases/${projects.id}/query`, { body: { filter: { and: [{ property: fwd.id, op: "contains", value: "x" }] } } })).status).toBe(422);

    // The link condition reads kp_row_relations by its key, never a scan.
    expect(statements.length).toBeGreaterThan(0);
    const plan = world.database.db.prepare(`EXPLAIN QUERY PLAN ${statements[0]!}`).all() as Array<{ detail: string }>;
    const details = plan.map((p) => p.detail).join("\n");
    expect(details).toMatch(/SEARCH rr\b.*USING (COVERING )?INDEX (sqlite_autoindex_kp_row_relations_1|kp_row_relations_target_idx) \(property_id=\? AND row_id=\?/);
    expect(details).not.toMatch(/SCAN rr/);
  });
});

describe("deleting, trashing and purging", () => {
  test("deleting the forward property takes the reverse and the links; deleting the reverse leaves it one-way", async () => {
    const a = await createDatabase("A");
    const b = await createDatabase("B");
    const one = (await relate(a.id, b.id, { twoWay: true })).body.data as { property: Prop; reverseProperty: Prop };
    const ra = await addRow(a.id, "ra");
    const rb = await addRow(b.id, "rb");
    await world.call("PUT", `/pages/${ra}/relations/${one.property.id}`, { body: { targetRowIds: [rb] } });
    expect((await world.call("DELETE", `/databases/${b.id}/properties/${one.reverseProperty.id}`)).status).toBe(200);
    const fwd = ((await world.call("GET", `/databases/${a.id}`)).body.data.database.properties as Prop[]).find((p) => p.id === one.property.id)!;
    expect(fwd.config.reversePropertyId).toBeNull();
    expect(titles(await links(ra, fwd.id))).toEqual(["rb"]);

    const two = (await relate(a.id, b.id, { twoWay: true }, "Second")).body.data as { property: Prop; reverseProperty: Prop };
    await world.call("PUT", `/pages/${ra}/relations/${two.property.id}`, { body: { targetRowIds: [rb] } });
    expect((await world.call("DELETE", `/databases/${a.id}/properties/${two.property.id}`)).status).toBe(200);
    const bProps = (await world.call("GET", `/databases/${b.id}`)).body.data.database.properties as Prop[];
    expect(bProps.some((p) => p.id === two.reverseProperty.id)).toBe(false);
    expect(world.database.count("kp_row_relations")).toBe(1); // the first relation's link only
  });

  test("trash keeps links (shown again on restore); purge deletes them both ways", async () => {
    const a = await createDatabase("A");
    const b = await createDatabase("B");
    const { property: fwd, reverseProperty: rev } = (await relate(a.id, b.id, { twoWay: true })).body.data as { property: Prop; reverseProperty: Prop };
    const ra = await addRow(a.id, "ra");
    const rb = await addRow(b.id, "rb");
    const rb2 = await addRow(b.id, "rb2");
    await world.call("PUT", `/pages/${ra}/relations/${fwd.id}`, { body: { targetRowIds: [rb, rb2] } });
    expect(world.database.count("kp_row_relations")).toBe(2);

    await world.call("DELETE", `/pages/${rb}`);
    expect(titles(await links(ra, fwd.id))).toEqual(["rb2"]);
    expect(world.database.count("kp_row_relations")).toBe(2);
    await world.call("POST", `/pages/${rb}/restore`);
    expect(titles(await links(ra, fwd.id))).toEqual(["rb", "rb2"]);

    await world.call("DELETE", `/pages/${rb}`);
    expect((await world.call("DELETE", `/pages/${rb}?permanent=1`)).status).toBe(200);
    expect(world.database.count("kp_row_relations")).toBe(1);
    // And the source side: purging ra takes its remaining link.
    await world.call("DELETE", `/pages/${ra}`);
    await world.call("DELETE", `/pages/${ra}?permanent=1`);
    expect(world.database.count("kp_row_relations")).toBe(0);
    expect(titles(await links(rb2, rev.id))).toEqual([]);
  });
});

// Regressions from the independent review of KA-2 (PR #144).
describe("review fixes", () => {
  async function pair(limit?: "one") {
    const tasks = await createDatabase("Tasks");
    const projects = await createDatabase("Projects");
    const made = (await relate(tasks.id, projects.id, { twoWay: true, ...(limit ? { limit } : {}) }, "Project")).body.data as { property: Prop; reverseProperty: Prop };
    return { tasks, projects, fwd: made.property, rev: made.reverseProperty };
  }

  test("limit one holds when linking from the reverse side", async () => {
    const s = await pair("one");
    const t = await addRow(s.tasks.id, "T");
    const a = await addRow(s.projects.id, "A");
    const b = await addRow(s.projects.id, "B");
    expect((await world.call("POST", `/pages/${a}/relations/${s.rev.id}`, { body: { add: [t] } })).status).toBe(200);
    expect((await world.call("POST", `/pages/${b}/relations/${s.rev.id}`, { body: { add: [t] } })).status).toBe(422);
    expect(titles(await links(t, s.fwd.id))).toEqual(["A"]);
  });

  test("a replace keeps links to trashed rows", async () => {
    const s = await pair();
    const t = await addRow(s.tasks.id, "T");
    const a = await addRow(s.projects.id, "A");
    const b = await addRow(s.projects.id, "B");
    await world.call("PUT", `/pages/${t}/relations/${s.fwd.id}`, { body: { targetRowIds: [a, b] } });
    await world.call("DELETE", `/pages/${b}`);
    await world.call("PATCH", `/pages/${t}/values`, { body: { [s.fwd.id]: [a] } });
    await world.call("POST", `/pages/${b}/restore`);
    // B kept its link; A was replaced, so it now comes after B.
    expect(titles(await links(t, s.fwd.id))).toEqual(["B", "A"]);
  });

  test("a purge lowers the counts of the rows that survive it, on both sides", async () => {
    const s = await pair();
    const t1 = await addRow(s.tasks.id, "T1");
    const t2 = await addRow(s.tasks.id, "T2");
    const a = await addRow(s.projects.id, "A");
    await world.call("PUT", `/pages/${a}/relations/${s.rev.id}`, { body: { targetRowIds: [t1, t2] } });
    await world.call("DELETE", `/pages/${t1}`);
    await world.call("DELETE", `/pages/${t1}?permanent=1`);
    const q = await query(s.projects.id);
    expect(q.rows[0]!.relations![s.rev.id]).toEqual({ total: 1, hidden: 0 });
    await world.call("DELETE", `/pages/${t2}`);
    await world.call("DELETE", `/pages/${t2}?permanent=1`);
    const empty = await query(s.projects.id, { filter: { and: [{ property: s.rev.id, op: "is_empty" }] } });
    expect(empty.rows.map((r) => r.title)).toEqual(["A"]);
    // The other side: purge the project; a surviving task's count goes too.
    const t3 = await addRow(s.tasks.id, "T3", { [s.fwd.id]: [a] });
    await world.call("DELETE", `/pages/${a}`);
    await world.call("DELETE", `/pages/${a}?permanent=1`);
    const tq = await query(s.tasks.id, { filter: { and: [{ property: s.fwd.id, op: "is_empty" }] } });
    expect(tq.rows.map((r) => r.id)).toEqual([t3]);
    // A count of another property is never touched.
    expect(world.database.count("kp_row_values", "sort_num < 0")).toBe(0);
  });

  test("deleting a two-way relation needs edit on the other database too", async () => {
    const s = await pair();
    restrictToOwner(s.projects.id);
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
                SELECT ?, org_id, id, ?, 'view', ?, '2026-12-22', '2026-12-22' FROM kp_pages WHERE id = ?`)
      .run(crypto.randomUUID(), BUILDER.subjectId, OWNER.subjectId, pageUuid(s.projects.id));
    const res = await world.call("DELETE", `/databases/${s.tasks.id}/properties/${s.fwd.id}`, { actor: BUILDER });
    expect(res.status).toBe(409);
    expect((await world.call("DELETE", `/databases/${s.tasks.id}/properties/${s.fwd.id}`)).status).toBe(200);
  });

  test("a new row with a refused link is not made", async () => {
    const s = await pair();
    const other = await addRow(s.tasks.id, "Not a project");
    const before = world.database.count("kp_pages", "kind = 'row'");
    const res = await world.call("POST", `/databases/${s.tasks.id}/rows`, { body: { title: "X", values: { [s.fwd.id]: [other] } } });
    expect(res.status).toBe(422);
    expect(world.database.count("kp_pages", "kind = 'row'")).toBe(before);
  });

  test("links added from the reverse side keep valid positions after the source row's last", async () => {
    const s = await pair();
    const t = await addRow(s.tasks.id, "T");
    const a = await addRow(s.projects.id, "A");
    const b = await addRow(s.projects.id, "B");
    await world.call("PUT", `/pages/${t}/relations/${s.fwd.id}`, { body: { targetRowIds: [a] } });
    await world.call("POST", `/pages/${b}/relations/${s.rev.id}`, { body: { add: [t] } });
    expect(titles(await links(t, s.fwd.id))).toEqual(["A", "B"]);
    const positions = world.database.db.prepare(`SELECT position FROM kp_row_relations ORDER BY position`).all() as Array<{ position: string }>;
    expect(positions.every((p) => p.position.startsWith("a"))).toBe(true);
  });
});
