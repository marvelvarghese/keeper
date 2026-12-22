// KD-11: GET /my-tasks — rows naming the caller in a person property, from
// every database, not Complete (status) or checked (checkbox, no status),
// ordered by the first date property; trashed rows and databases left out.

import { AGENT, BUILDER, OUTSIDER, OWNER, createWorld, type Actor, type World } from "./harness.js";
import { MY_TASKS_SQL } from "@pages-worker/handlers/my-tasks";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Db {
  id: string;
  properties: Array<{ id: string; name: string; type: string; config: { options?: Array<{ id: string; name: string; group?: string }> } }>;
}

async function createDatabase(title: string): Promise<Db> {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title } });
  expect(res.status).toBe(201);
  return (await world.call("GET", `/databases/${res.body.data.page.id}`)).body.data.database as Db;
}

async function addProperty(db: Db, name: string, type: string): Promise<string> {
  const res = await world.call("POST", `/databases/${db.id}/properties`, { body: { name, type } });
  expect(res.status).toBe(201);
  return res.body.data.property.id as string;
}

async function addRow(db: Db, title: string, values: Record<string, unknown>): Promise<string> {
  const res = await world.call("POST", `/databases/${db.id}/rows`, { body: { title, values } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function myTasks(actor: Actor = OWNER) {
  return world.call("GET", "/my-tasks", { actor });
}

function option(db: Db, name: string): string {
  return db.properties.find((p) => p.type === "status")!.config.options!.find((o) => o.name === name)!.id;
}

describe("GET /my-tasks", () => {
  test("lists open rows naming the caller, by due date, with the database and status", async () => {
    const db = await createDatabase("Tasks");
    const owner = await addProperty(db, "Owner", "person");
    const due = await addProperty(db, "Due", "date");
    const status = db.properties[0]!.id;
    await addRow(db, "Later", { [owner]: [OWNER.subjectId], [due]: { start: "2027-02-01" }, [status]: option(db, "In progress") });
    await addRow(db, "Sooner", { [owner]: [OWNER.subjectId, BUILDER.subjectId], [due]: { start: "2027-01-05" } });
    await addRow(db, "No date", { [owner]: [OWNER.subjectId] });
    await addRow(db, "Done", { [owner]: [OWNER.subjectId], [status]: option(db, "Done") });
    await addRow(db, "Someone else's", { [owner]: [BUILDER.subjectId] });

    const res = await myTasks();
    expect(res.status).toBe(200);
    const tasks = res.body.data.tasks as Array<Record<string, unknown>>;
    expect(tasks.map((t) => t.title)).toEqual(["Sooner", "Later", "No date"]);
    expect(tasks[1]).toMatchObject({
      databaseId: db.id,
      databaseTitle: "Tasks",
      due: { start: "2027-02-01" },
      status: { name: "In progress", group: "In progress" },
    });
    expect(tasks[0]!.status).toBeNull();
    expect(tasks[2]!.due).toBeNull();
    expect((await myTasks(BUILDER)).body.data.tasks.map((t: { title: string }) => t.title)).toEqual(["Sooner", "Someone else's"]);
  });

  test("a row moved to Complete leaves the list", async () => {
    const db = await createDatabase("Tasks");
    const owner = await addProperty(db, "Owner", "person");
    const row = await addRow(db, "Ship", { [owner]: [OWNER.subjectId] });
    expect((await myTasks()).body.data.tasks).toHaveLength(1);
    const done = await world.call("PATCH", `/pages/${row}/values`, { body: { [db.properties[0]!.id]: option(db, "Done") } });
    expect(done.status).toBe(200);
    expect((await myTasks()).body.data.tasks).toEqual([]);
  });

  test("without a status, a checked checkbox is done; with neither, every row is open", async () => {
    const db = await createDatabase("Chores");
    await world.call("DELETE", `/databases/${db.id}/properties/${db.properties[0]!.id}`);
    const who = await addProperty(db, "Who", "person");
    const doneBox = await addProperty(db, "Done", "checkbox");
    await addRow(db, "Open", { [who]: [OWNER.subjectId] });
    await addRow(db, "Checked", { [who]: [OWNER.subjectId], [doneBox]: true });
    expect((await myTasks()).body.data.tasks.map((t: { title: string }) => t.title)).toEqual(["Open"]);
  });

  test("reads across databases and leaves trashed rows and databases out", async () => {
    const a = await createDatabase("A");
    const b = await createDatabase("B");
    const pa = await addProperty(a, "Owner", "person");
    const pb = await addProperty(b, "Owner", "person");
    const trashed = await addRow(a, "Trashed row", { [pa]: [OWNER.subjectId] });
    await addRow(a, "In A", { [pa]: [OWNER.subjectId] });
    await addRow(b, "In B", { [pb]: [OWNER.subjectId] });
    expect((await world.call("DELETE", `/pages/${trashed}`)).status).toBe(200);
    const titles = () => myTasks().then((r) => (r.body.data.tasks as Array<{ title: string }>).map((t) => t.title).sort());
    expect(await titles()).toEqual(["In A", "In B"]);
    expect((await world.call("DELETE", `/pages/${b.id}`)).status).toBe(200);
    expect(await titles()).toEqual(["In A"]);
  });

  test("an outsider and an agent get 404; only GET", async () => {
    expect((await myTasks(OUTSIDER)).status).toBe(404);
    expect((await myTasks(AGENT)).status).toBe(404);
    expect((await world.call("POST", "/my-tasks", { body: {} })).status).toBe(405);
    expect((await world.call("GET", "/my-tasks/x")).status).toBe(404);
  });

  test("is one statement over the people index", () => {
    expect(MY_TASKS_SQL).toContain("FROM kp_row_people WHERE org_id = $1 AND user_id = $2");
    expect(MY_TASKS_SQL.trim().split(";").filter((s) => s.trim()).length).toBe(1);
  });
});
