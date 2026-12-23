// KU-3: the event catalogue is what the webhook picker offers and what
// docs/api/events.md says, so it must list every type this worker appends.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as catalogue from "@saas/contracts/keeper-events";
import { renderEventsDoc } from "../../../packages/contracts/scripts/render-events-doc.js";
import { createWorld, pageUuid, OWNER, type World } from "./harness.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const { KEEPER_EVENTS, KEEPER_EVENT_AREAS, subscriptionMatches } = catalogue;
const listed = new Set<string>(KEEPER_EVENTS.map((e) => e.type));

/** Dotted names in the worker that look like events and are not. */
const NOT_EVENTS = new Set([
  // policy actions
  "page.read", "page.create", "page.update", "page.delete", "page.comment", "page.purge",
  "meeting.read", "meeting.write", "meeting.enhance", "meeting.template.manage",
  // inbox email templates
  "page.mentioned", "page.reminder", "automation.notify",
  // the uploaded file's fallback name
  "import.zip",
]);

test("every event type in the workers' source is in the catalogue, and the other way round", () => {
  const found = new Set<string>();
  const areas = Object.keys(KEEPER_EVENT_AREAS).join("|");
  // A meeting's events are written with its rows, in the repository (KX-1).
  for (const src of ["apps/pages-worker/src", "apps/meetings-worker/src", "packages/db/src/meetings"]) {
    for (const file of readdirSync(resolve(root, src), { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts")) continue;
      for (const m of readFileSync(resolve(root, src, file), "utf8").matchAll(new RegExp(`"((?:${areas})\\.[a-z_.]+)"`, "g"))) found.add(m[1]!);
    }
  }
  expect([...found].filter((t) => !listed.has(t) && !NOT_EVENTS.has(t))).toEqual([]);
  // Until KX-4 lets notes be shared with who was there, nothing sends it.
  expect([...listed].filter((t) => !found.has(t))).toEqual(["meeting.shared"]);
});

test("docs/api/events.md is what the catalogue renders", () => {
  expect(readFileSync(resolve(root, "docs/api/events.md"), "utf8")).toBe(renderEventsDoc(catalogue));
});

test("a subscription takes one type, an area or everything", () => {
  expect(subscriptionMatches("page.*", "page.access.reclaimed")).toBe(true);
  expect(subscriptionMatches("page.*", "pages.x")).toBe(false);
  expect(subscriptionMatches("*", "comment.created")).toBe(true);
  expect(subscriptionMatches("page.created", "page.moved")).toBe(false);
});

describe("events as webhooks see them", () => {
  let world: World;
  beforeEach(() => (world = createWorld()));
  afterEach(() => world.close());
  const payloads = (type: string) =>
    (world.database.db.prepare("SELECT payload FROM events_event_log WHERE type = ? ORDER BY rowid").all(type) as Array<{ payload: string }>).map(
      (r) => JSON.parse(r.payload) as Record<string, unknown>,
    );

  async function database() {
    const page = (await world.call("POST", "/pages", { body: { title: "Tasks", kind: "database" } })).body.data.page.id as string;
    const add = async (name: string, type: string) =>
      (await world.call("POST", `/databases/${page}/properties`, { body: { name, type } })).body.data.property.id as string;
    const notes = await add("Notes", "text");
    const done = await add("Done", "checkbox");
    const row = (await world.call("POST", `/databases/${page}/rows`, { body: { title: "Buy milk" } })).body.data.page.id as string;
    const set = (body: Record<string, unknown>) => world.call("PATCH", `/pages/${row}/values`, { body });
    return { page, notes, done, row, set };
  }

  test("database.row.updated names what changed, with values for choices and never text", async () => {
    const { page, notes, done, row, set } = await database();
    expect((await set({ [notes]: "private words", [done]: true })).status).toBe(200);
    await set({ [notes]: "private words", [done]: true });
    const sent = payloads("database.row.updated");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ rowId: row, databaseId: page, title: "Buy milk", changes: { [done]: { from: null, to: true } } });
    expect(sent[0]!.changedPropertyIds).toEqual([notes, done]);
    expect(JSON.stringify(sent)).not.toContain("private words");
  });

  test("links changed on the relations route are a row update too", async () => {
    const { page, row } = await database();
    const people = (await world.call("POST", "/pages", { body: { title: "People", kind: "database" } })).body.data.page.id as string;
    const ada = (await world.call("POST", `/databases/${people}/rows`, { body: { title: "Ada" } })).body.data.page.id as string;
    const rel = (await world.call("POST", `/databases/${page}/properties`, { body: { name: "Who", type: "relation", config: { targetDatabaseId: people } } })).body.data.property.id as string;
    expect((await world.call("POST", `/pages/${row}/relations/${rel}`, { body: { add: [ada] } })).status).toBe(200);
    expect(payloads("database.row.updated").at(-1)).toMatchObject({ rowId: row, changedPropertyIds: [rel], changes: {} });
    const before = payloads("database.row.updated").length;
    await world.call("PUT", `/pages/${row}/relations/${rel}`, { body: { targetRowIds: [ada] } });
    expect(payloads("database.row.updated")).toHaveLength(before);
  });

  test("when the values before could not be read, no value is said to have changed", async () => {
    const { done, set } = await database();
    world.database.intercept = (query) => {
      if (/SELECT[^;]*FROM kp_row_values/i.test(query) && /json_each|IN \(/i.test(query)) throw new Error("D1 is away");
    };
    await set({ [done]: true });
    world.database.intercept = null;
    expect(JSON.stringify(payloads("database.row.updated"))).not.toContain('"from":null');
  });

  test("under a restricted page an event names no title and no value", async () => {
    const { page, done, set } = await database();
    expect((await world.call("PUT", `/pages/${page}/restriction`, { actor: OWNER })).status).toBe(200);
    await set({ [done]: true });
    expect(payloads("database.row.updated")[0]).toMatchObject({ title: null, changes: null, changedPropertyIds: [done] });
    await world.call("POST", "/pages", { body: { title: "Layoffs", parentId: page } });
    await world.call("POST", `/databases/${page}/rows`, { body: { title: "Secret row" } });
    expect(payloads("page.created").at(-1)).toMatchObject({ title: null });
    expect(payloads("page.restricted")[0]).toMatchObject({ title: null });
  });

  test("nor in a closed teamspace, for whoever reads the workspace's events (KT-2)", async () => {
    const { done, set, row } = await database();
    // The caller's own teamspace: they edit there, the rest of the workspace need not be in it.
    const space = (await world.call("POST", "/teamspaces", { body: { name: "S", access: "open" } })).body.data.teamspace.id as string;
    world.database.db.prepare(`UPDATE kp_pages SET teamspace_id = ?`).run(pageUuid(space));
    expect((await set({ [done]: true })).status).toBe(200);
    expect(payloads("database.row.updated")[0]).toMatchObject({ title: "Buy milk", rowId: row });
    world.database.db.exec(`UPDATE kp_teamspaces SET access = 'closed'`);
    expect((await set({ [done]: false })).status).toBe(200);
    expect(payloads("database.row.updated")[1]).toMatchObject({ title: null, changes: null });
    const names = world.database.db.prepare(`SELECT subject_name FROM events_event_log WHERE type = 'database.row.updated' ORDER BY rowid`).all() as Array<{ subject_name: string }>;
    expect(names.map((n) => n.subject_name)).toEqual(["Buy milk", "In a teamspace"]);
  });
});
