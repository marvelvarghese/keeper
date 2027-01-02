// KD-2: databases through pages-worker's routes — made from POST /pages with
// a Status property and a Table view; properties, views, rows and values;
// rows out of the page tree; trash and restore taking rows along; and the
// one access check: a viewer reads, never writes.

import { BUILDER, createWorld, OUTSIDER, OWNER, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Db {
  id: string;
  properties: Array<{ id: string; name: string; type: string; config: { options?: Array<{ id: string; name: string; group?: string }> } }>;
  views: Array<{ id: string; name: string; type: string; config: Record<string, unknown> }>;
}

async function createDatabase(parentId?: string): Promise<Db> {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks", ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  expect(res.body.data.page.kind).toBe("database");
  const got = await world.call("GET", `/databases/${res.body.data.page.id}`);
  expect(got.status).toBe(200);
  return got.body.data.database as Db;
}

async function addProperty(db: Db, body: Record<string, unknown>, actor: Actor = OWNER) {
  return world.call("POST", `/databases/${db.id}/properties`, { body, actor });
}

async function addRow(db: Db, body: Record<string, unknown> = {}, actor: Actor = OWNER) {
  return world.call("POST", `/databases/${db.id}/rows`, { body, actor });
}

describe("making a database", () => {
  test("POST /pages with kind database makes a Status property and a Table view", async () => {
    const db = await createDatabase();
    expect(db.properties.map((p) => [p.name, p.type])).toEqual([["Status", "status"]]);
    expect(db.properties[0]!.config.options!.map((o) => [o.name, o.group])).toEqual([
      ["Not started", "To-do"],
      ["In progress", "In progress"],
      ["Done", "Complete"],
    ]);
    expect(db.views.map((v) => [v.name, v.type])).toEqual([["Table", "table"]]);
    expect(db.views[0]!.config.visible).toEqual(["title", db.properties[0]!.id]);
  });

  test("a plain page is not a database, and a row kind is refused", async () => {
    const page = (await world.call("POST", "/pages", { body: { title: "Plain" } })).body.data.page.id as string;
    expect((await world.call("GET", `/databases/${page}`)).status).toBe(404);
    expect((await world.call("POST", "/pages", { body: { kind: "row" } })).status).toBe(422);
  });
});

describe("rows and the tree", () => {
  test("rows are pages under the database, never listed by the tree; the database shows no children", async () => {
    const parent = (await world.call("POST", "/pages", { body: { title: "Home" } })).body.data.page.id as string;
    const db = await createDatabase(parent);
    const r1 = await addRow(db, { title: "Write spec" });
    expect(r1.status).toBe(201);
    expect(r1.body.data.page).toMatchObject({ kind: "row", parentId: db.id, databaseId: db.id, title: "Write spec" });
    await addRow(db, { title: "Ship it" });
    const children = await world.call("GET", `/pages?parent=${db.id}`);
    expect(children.body.data.pages).toEqual([]);
    const siblings = await world.call("GET", `/pages?parent=${parent}`);
    expect(siblings.body.data.pages.map((p: { id: string; hasChildren: boolean }) => [p.id, p.hasChildren])).toEqual([[db.id, false]]);
  });

  test("trashing a database trashes its rows, and restore brings them back", async () => {
    const db = await createDatabase();
    const row = (await addRow(db, { title: "A" })).body.data.page.id as string;
    await world.call("DELETE", `/pages/${db.id}`);
    expect((await world.call("GET", `/pages/${row}`)).body.data.page.trashedAt).not.toBeNull();
    await world.call("POST", `/pages/${db.id}/restore`);
    expect((await world.call("GET", `/pages/${row}`)).body.data.page.trashedAt).toBeNull();
  });
});

describe("values", () => {
  test("a row is made with values, edited and cleared; a wrong value is 422 property_type_mismatch", async () => {
    const db = await createDatabase();
    const status = db.properties[0]!;
    const done = status.config.options!.find((o) => o.name === "Done")!.id;
    const due = (await addProperty(db, { name: "Due", type: "date" })).body.data.property;
    const points = (await addProperty(db, { name: "Points", type: "number" })).body.data.property;

    const made = await addRow(db, { title: "Task", values: { [status.id]: done, [due.id]: { start: "2026-12-31" } } });
    expect(made.status).toBe(201);
    expect(made.body.data.values).toEqual({ [status.id]: done, [due.id]: { start: "2026-12-31" } });
    const rowId = made.body.data.page.id as string;

    const edited = await world.call("PATCH", `/pages/${rowId}/values`, { body: { [points.id]: 3, [due.id]: null } });
    expect(edited.status).toBe(200);
    expect(edited.body.data.values).toEqual({ [status.id]: done, [points.id]: 3 });

    const wrong = await world.call("PATCH", `/pages/${rowId}/values`, { body: { [points.id]: "three" } });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error).toMatchObject({ code: "property_type_mismatch", details: { property: points.id, type: "number" } });
    const badOption = await world.call("PATCH", `/pages/${rowId}/values`, { body: { [status.id]: `opt_${"0".repeat(32)}` } });
    expect(badOption.body.error?.code).toBe("property_type_mismatch");
    expect((await world.call("PATCH", `/pages/${rowId}/values`, { body: { prop_nope: 1 } })).status).toBe(422);
  });

  test("values are only for rows: a plain page's values route is 404", async () => {
    const page = (await world.call("POST", "/pages", { body: { title: "Plain" } })).body.data.page.id as string;
    expect((await world.call("PATCH", `/pages/${page}/values`, { body: { x: 1 } })).status).toBe(404);
  });
});

describe("properties", () => {
  test("add, rename, reorder and delete; deleting removes its values", async () => {
    const db = await createDatabase();
    const notes = (await addProperty(db, { name: "Notes", type: "text" })).body.data.property;
    expect(notes).toMatchObject({ name: "Notes", type: "text" });
    expect((await addProperty(db, { name: "notes", type: "number" })).status).toBe(409);
    expect((await addProperty(db, { name: "X", type: "formula" })).status).toBe(422);
    const row = (await addRow(db, { values: { [notes.id]: "hello" } })).body.data.page.id as string;

    const renamed = await world.call("PATCH", `/databases/${db.id}/properties/${notes.id}`, { body: { name: "Details" } });
    expect(renamed.body.data.property.name).toBe("Details");
    expect((await world.call("PATCH", `/databases/${db.id}/properties/${notes.id}`, { body: { type: "number" } })).status).toBe(422);

    expect((await world.call("DELETE", `/databases/${db.id}/properties/${notes.id}`)).status).toBe(200);
    const values = world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_row_values").get() as { n: number };
    expect(values.n).toBe(0);
    expect((await world.call("GET", `/databases/${db.id}/properties`)).body.data.properties.map((p: { name: string }) => p.name)).toEqual(["Status"]);
    void row;
  });

  test("a number says which money it is, or what it counts (KQ-1)", async () => {
    const db = await createDatabase();
    const config = async (id: string, body: Record<string, unknown>) => world.call("PATCH", `/databases/${db.id}/properties/${id}`, { body: { config: body } });
    const price = (await addProperty(db, { name: "Price", type: "number", config: { numberFormat: "currency", currency: "INR" } })).body.data.property as Db["properties"][number];
    expect(price.config).toEqual({ numberFormat: "currency", currency: "INR" });
    // What is not named stays.
    expect((await config(price.id, { numberFormat: "currency" })).body.data.property.config).toEqual({ numberFormat: "currency", currency: "INR" });
    expect((await config(price.id, { currency: "rupees" })).status).toBe(422);

    const far = (await addProperty(db, { name: "Far", type: "number", config: { unit: " km " } })).body.data.property as Db["properties"][number];
    expect(far.config).toEqual({ unit: "km" });
    expect((await config(far.id, { unit: "thirteen long" })).status).toBe(422);
    expect((await config(far.id, { unit: "" })).body.data.property.config).toEqual({});
  });

  test("renaming an option rewrites the typed copies; removing one clears it from rows", async () => {
    const db = await createDatabase();
    const tags = (await addProperty(db, { name: "Tags", type: "multi_select", config: { options: [{ name: "Red" }, { name: "Blue" }] } })).body.data
      .property as Db["properties"][number];
    const [red, blue] = tags.config.options!;
    const status = db.properties[0]!;
    const done = status.config.options!.find((o) => o.name === "Done")!;
    const r1 = (await addRow(db, { values: { [tags.id]: [red!.id, blue!.id], [status.id]: done.id } })).body.data.page.id as string;

    await world.call("PATCH", `/databases/${db.id}/properties/${tags.id}`, {
      body: { config: { options: [{ id: blue!.id, name: "Navy" }] } },
    });
    const tagRow = world.database.db.prepare("SELECT value, sort_text, sort_num FROM kp_row_values WHERE value LIKE '[%'").all();
    void r1;
    expect(tagRow).toEqual([{ value: JSON.stringify([blue!.id]), sort_text: "Navy", sort_num: 1 }]);

    const others = status.config.options!.filter((o) => o.id !== done.id);
    await world.call("PATCH", `/databases/${db.id}/properties/${status.id}`, { body: { config: { options: others } } });
    const statusRows = world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_row_values WHERE value = ?").get(JSON.stringify(done.id)) as { n: number };
    expect(statusRows.n).toBe(0);
  });
});

describe("views", () => {
  test("add, configure and delete views; the last one stays", async () => {
    const db = await createDatabase();
    const status = db.properties[0]!.id;
    const board = await world.call("POST", `/databases/${db.id}/views`, { body: { name: "Board", type: "board", config: { groupBy: status } } });
    expect(board.status).toBe(201);
    expect((await world.call("POST", `/databases/${db.id}/views`, { body: { name: "X", type: "gantt" } })).status).toBe(422);
    expect((await world.call("POST", `/databases/${db.id}/views`, { body: { name: "X", type: "table", config: { groupBy: "prop_nope" } } })).status).toBe(422);
    const sorted = await world.call("PATCH", `/databases/${db.id}/views/${board.body.data.view.id}`, {
      body: { config: { groupBy: status, sorts: [{ property: "title", direction: "asc" }] } },
    });
    expect(sorted.body.data.view.config.sorts).toEqual([{ property: "title", direction: "asc" }]);
    expect((await world.call("DELETE", `/databases/${db.id}/views/${board.body.data.view.id}`)).status).toBe(200);
    expect((await world.call("DELETE", `/databases/${db.id}/views/${db.views[0]!.id}`)).status).toBe(409);
  });
});

describe("requireDatabaseAccess", () => {
  test("a viewer reads but writes nothing; an outsider gets 404; a read agent cannot write", async () => {
    const db = await createDatabase();
    expect((await world.call("GET", `/databases/${db.id}`, { actor: VIEWER })).status).toBe(200);
    expect((await addProperty(db, { name: "N", type: "text" }, VIEWER)).status).toBe(404);
    expect((await addRow(db, {}, VIEWER)).status).toBe(404);
    expect((await world.call("POST", `/databases/${db.id}/views`, { actor: VIEWER, body: { name: "V", type: "list" } })).status).toBe(404);
    const row = (await addRow(db, {}, BUILDER)).body.data.page.id as string;
    expect((await world.call("PATCH", `/pages/${row}/values`, { actor: VIEWER, body: {} })).status).toBe(404);
    expect((await world.call("GET", `/databases/${db.id}`, { actor: OUTSIDER })).status).toBe(404);

    const reader = (await world.call("POST", "/agent-connections", { body: { name: "R", access: "read" } })).body.data.connection.id;
    const headers = { "x-agent-connection-id": reader };
    expect((await world.call("GET", `/databases/${db.id}`, { headers })).status).toBe(200);
    expect((await world.call("POST", `/databases/${db.id}/rows`, { headers, body: {} })).status).toBe(404);
  });

  test("a database in the trash can be read but not written", async () => {
    const db = await createDatabase();
    await world.call("DELETE", `/pages/${db.id}`);
    expect((await world.call("GET", `/databases/${db.id}`)).status).toBe(200);
    expect((await addRow(db)).status).toBe(409);
  });
});
