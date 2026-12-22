import { localDate } from "@saas/contracts/actions";
import { createSqlExecutor } from "@saas/db/d1";
import { createAutomationsRepository, FAILURES_TO_DISABLE } from "@saas/db/databases";
import { becomes } from "@pages-worker/automations/match";
import { route } from "@pages-worker/router";
import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { metered } from "@pages-worker/automations/meter";
import { compileQuery } from "@pages-worker/databases/query";
import { runDueAutomations } from "@pages-worker/automations/run";
import { WorkspaceScheduler, wakeOverdue, type SchedulerState } from "@pages-worker/scheduler";
import { BUILDER, ORG_A, OWNER, OWNER_KEY, READ_KEY, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness";

// keeper-automation KU-4: automations on the real schema. A change to a row
// queues their runs in its own batch; the scheduler runs them as the author.

let world: World;
let sent: Array<{ templateKey: string; to: string; key: string; data: Record<string, unknown> }>;
let failSends: boolean;
/** People whose membership is gone, and whether membership answers at all. */
let gone: Set<string>;
let membershipDown: boolean;

let db: string;
let status: string;
let done: string;
let who: string;

type Body = Record<string, unknown>;
const NAMES: Record<string, string> = { [OWNER.subjectId]: "Ada", [BUILDER.subjectId]: "Bo", [VIEWER.subjectId]: "Vi" };

const sql = <T = Record<string, unknown>>(text: string, ...params: unknown[]): T[] => world.database.db.prepare(text).all(...(params as never[])) as T[];
const count = (table: string) => Number(sql<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);
const runs = () => sql<{ id: string; status: string; error: string | null; attempts: number; next_attempt_at: string; row_id: string; done_actions: number }>(`SELECT * FROM kp_automation_runs ORDER BY created_at, id`);
/** The alarms that follow one another at once: one makes only so many calls (meter.ts). */
const drain = async (now = new Date()) => {
  let ran = 0;
  for (let i = 0; ; i += 1) {
    const one = await runDueAutomations(world.env, ORG_A, now);
    ran += one.ran;
    if (one.next === null || one.next > now.toISOString() || i === 40) return { ...one, ran };
  }
};

async function property(name: string, type: string, extra: Body = {}, database = db): Promise<{ id: string; config: { options?: Array<{ id: string; name: string }> } }> {
  const res = await world.call("POST", `/databases/${database}/properties`, { body: { name, type, ...extra } });
  expect(res.status).toBe(201);
  return res.body.data.property;
}

async function row(title: string, values: Body = {}, actor: Actor = OWNER, database = db): Promise<string> {
  const res = await world.call("POST", `/databases/${database}/rows`, { actor, body: { title, values } });
  expect(res.status).toBe(201);
  return res.body.data.page.id;
}

async function automation(body: Body, actor: Actor = OWNER): Promise<string> {
  const res = await world.call("POST", `/databases/${db}/automations`, { actor, body: { name: "Auto", triggers: [{ type: "row.created" }], ...body } });
  expect([res.status, res.body.error?.details]).toEqual([201, undefined]);
  return res.body.data.automation.id;
}

const EVENT = { type: "emit_event", label: "fired" };
const finish = async (rowId: string, actor: Actor = OWNER) => expect((await world.call("PATCH", `/pages/${rowId}/values`, { actor, body: { [status]: done } })).status).toBe(200);
const valuesOf = async (database: string) => (await world.call("POST", `/databases/${database}/query`, { body: {} })).body.data.rows as Array<{ id: string; title: string; values: Record<string, unknown> }>;

beforeEach(async () => {
  world = createWorld();
  sent = [];
  failSends = false;
  gone = new Set();
  membershipDown = false;
  const env = world.env as unknown as Record<string, unknown>;
  env.APP_ORIGIN = "https://app.example";
  env.NOTIFICATIONS_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      if (failSends) return Response.json({ error: { code: "unavailable" } }, { status: 503 });
      const b = JSON.parse(String(init.body)) as { templateKey: string; recipient: { address: string }; idempotencyKey: string; templateData: Record<string, unknown> };
      sent.push({ templateKey: b.templateKey, to: b.recipient.address, key: b.idempotencyKey, data: b.templateData });
      return Response.json({ data: { notification: { id: "ntf_1" } } }, { status: 202 });
    },
  };
  env.IDENTITY_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      const { userIds } = JSON.parse(String(init.body)) as { userIds: string[] };
      return Response.json({ data: { users: userIds.filter((id) => NAMES[id]).map((id) => ({ id, email: `${NAMES[id]!.toLowerCase()}@example.com`, displayName: NAMES[id] })) } });
    },
  };
  const members = world.env.MEMBERSHIP_WORKER!;
  env.MEMBERSHIP_WORKER = {
    fetch: async (url: string, init: RequestInit) => {
      if (membershipDown) return Response.json({ error: { code: "unavailable" } }, { status: 503 });
      const body = init?.body ? (JSON.parse(String(init.body)) as { subject?: { id: string } }) : {};
      if (body.subject && gone.has(body.subject.id)) return Response.json({ data: { memberships: [] }, meta: { requestId: "r", cursor: null } });
      return members.fetch(url, init);
    },
  };
  db = (await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks" } })).body.data.page.id;
  const shape = (await world.call("GET", `/databases/${db}`)).body.data.database;
  const s = shape.properties.find((p: { name: string }) => p.name === "Status");
  status = s.id;
  done = s.config.options.find((o: { group: string }) => o.group === "Complete").id;
  who = (await property("Who", "person")).id;
});
afterEach(() => world.close());

describe("matching", () => {
  test("a run is queued in the row change's own batch: both land, or neither", async () => {
    await automation({ actions: [EVENT] });
    await automation({ name: "On done", triggers: [{ type: "property.changed", propertyId: status, to: done }], actions: [EVENT] });
    const id = await row("One");
    expect(runs().map((r) => [r.status, r.row_id])).toEqual([["queued", pageUuid(id)]]);
    await finish(id);
    expect(runs()).toHaveLength(2);
    // Said again, nothing changed.
    await finish(id);
    expect(runs()).toHaveLength(2);

    // With the run's insert failing, the row and its values are not there either.
    world.database.db.exec(`ALTER TABLE kp_automation_runs RENAME TO kp_runs_away`);
    const pages = count("kp_pages");
    const failed = await world.call("POST", `/databases/${db}/rows`, { body: { title: "Two", values: { [status]: done } } });
    expect(failed.status).toBe(503);
    expect(count("kp_pages")).toBe(pages);
    const other = await world.call("PATCH", `/pages/${id}/values`, { body: { [status]: null } });
    expect(other.status).toBe(200);
    expect((await world.call("PATCH", `/pages/${id}/values`, { body: { [status]: done } })).status).toBe(503);
    world.database.db.exec(`ALTER TABLE kp_runs_away RENAME TO kp_automation_runs`);
    expect((await valuesOf(db)).find((r) => r.id === id)!.values[status] ?? null).toBeNull();
  });

  test("conditions are checked on the row as the change leaves it", async () => {
    const points = (await property("Points", "number")).id;
    await automation({
      triggers: [{ type: "property.changed", propertyId: status, to: done }],
      conditions: { and: [{ property: points, op: ">", value: 3 }] },
      actions: [EVENT],
    });
    const small = await row("Small", { [points]: 1 });
    await finish(small);
    expect(runs()).toHaveLength(0);
    const both = await row("Both at once");
    expect((await world.call("PATCH", `/pages/${both}/values`, { body: { [points]: 5, [status]: done } })).status).toBe(200);
    expect(runs()).toHaveLength(1);
  });

  test("a relation's links, and one that is off", async () => {
    const other = (await world.call("POST", "/pages", { body: { kind: "database", title: "Projects" } })).body.data.page.id as string;
    const rel = (await property("Project", "relation", { config: { targetDatabaseId: other } })).id;
    const id = await automation({ triggers: [{ type: "property.changed", propertyId: rel }], actions: [EVENT] });
    const a = await row("A");
    const p = await row("P", {}, OWNER, other);
    expect((await world.call("POST", `/pages/${a}/relations/${rel}`, { body: { add: [p] } })).status).toBe(200);
    expect(runs()).toHaveLength(1);
    expect((await world.call("PATCH", `/databases/${db}/automations/${id}`, { body: { enabled: false } })).status).toBe(200);
    expect(runs()[0]!.status).toBe("skipped");
    expect((await world.call("POST", `/pages/${a}/relations/${rel}`, { body: { remove: [p] } })).status).toBe(200);
    expect(runs()).toHaveLength(1);
  });

  test("a form's answers set it off, as the form", async () => {
    const view = (await world.call("POST", `/databases/${db}/views`, { body: { name: "Ask", type: "form", config: { form: { questions: [{ propertyId: "title", required: true }] } } } })).body.data.view.id;
    await automation({ actions: [EVENT] });
    const res = await world.call("POST", `/databases/${db}/views/${view}/submissions`, { body: { answers: { title: "From a form" } } });
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    expect(runs()).toHaveLength(1);
  });
});

describe("running", () => {
  test("add_row, set_values, notify and emit_event, in order", async () => {
    const log = (await world.call("POST", "/pages", { body: { kind: "database", title: "Log" } })).body.data.page.id as string;
    const on = (await property("On", "date", {}, log)).id;
    const by = (await property("By", "person", {}, log)).id;
    const note = (await property("Note", "text")).id;
    await automation({
      triggers: [{ type: "property.changed", propertyId: status, to: done }],
      actions: [
        { type: "add_row", databaseId: log, values: { title: "Done", [on]: "@today", [by]: "@trigger.actor" } },
        { type: "set_values", values: { [note]: "logged", title: "Renamed" } },
        { type: "notify", to: { personPropertyId: who }, message: "{{actor.name}} moved {{row.title}} to {{trigger.new}}: {{prop:Note}}" },
        { type: "emit_event", label: "shipped" },
      ],
    });
    const id = await row("Ship it", { [who]: [VIEWER.subjectId] });
    await finish(id, BUILDER);
    expect((await drain()).ran).toBe(1);
    expect(runs().map((r) => [r.status, r.error, r.done_actions])).toEqual([["succeeded", null, 4]]);

    const [logged] = await valuesOf(log);
    expect(logged!.title).toBe("Done");
    expect(logged!.values[by]).toEqual([BUILDER.subjectId]);
    expect(logged!.values[on]).toEqual({ start: localDate(new Date()) });
    const [mine] = await valuesOf(db);
    expect([mine!.title, mine!.values[note]]).toEqual(["Renamed", "logged"]);

    const inbox = (await world.call("GET", "/inbox", { actor: VIEWER })).body.data.items;
    const word = sql<{ config: string }>(`SELECT config FROM kp_db_properties WHERE name = 'Status' AND database_id = ?`, pageUuid(db))[0]!.config;
    const name = (JSON.parse(word) as { options: Array<{ id: string; name: string }> }).options.find((o) => o.id === done)!.name;
    expect(inbox).toEqual([expect.objectContaining({ kind: "automation", pageId: id, blockId: "", snippet: `Bo moved Renamed to ${name}: logged` })]);
    expect(sent.map((s) => [s.templateKey, s.to])).toEqual([["automation.notify", "vi@example.com"]]);

    const fired = sql<{ payload: string; actor_id: string }>(`SELECT * FROM events_event_log WHERE type = 'automation.fired'`);
    expect(fired).toHaveLength(1);
    expect(fired[0]!.actor_id).toBe(OWNER.subjectId);
  });

  test("what an automation writes sets off no automation, not even itself", async () => {
    const note = (await property("Note", "text")).id;
    const points = (await property("Points", "number")).id;
    await automation({ name: "Row adds a row", actions: [{ type: "add_row", databaseId: db, values: { title: "Child", [note]: "x" } }] });
    await automation({ name: "Note sets points", triggers: [{ type: "property.changed", propertyId: note }], actions: [{ type: "set_values", values: { [points]: 1, [note]: "again" } }] });
    await row("Parent");
    expect((await drain()).ran).toBe(1);
    expect(runs()).toHaveLength(1);
    expect((await drain()).ran).toBe(0);
    expect((await valuesOf(db)).map((r) => r.title).sort()).toEqual(["Child", "Parent"]);
  });

  test("set_values through a relation leaves rows the author can't edit, and trashed ones", async () => {
    const other = (await world.call("POST", "/pages", { body: { kind: "database", title: "Projects" } })).body.data.page.id as string;
    const flag = (await property("Flag", "checkbox", {}, other)).id;
    const rel = (await property("Project", "relation", { config: { targetDatabaseId: other } })).id;
    const [p1, p2] = [await row("P1", {}, OWNER, other), await row("P2", {}, OWNER, other)];
    await automation({ triggers: [{ type: "property.changed", propertyId: status, to: done }], actions: [{ type: "set_values", through: rel, values: { [flag]: true } }] });
    const a = await row("A", { [rel]: [p1, p2] });
    expect((await world.call("DELETE", `/pages/${p2}`)).status).toBe(200);
    await finish(a);
    await drain();
    expect(runs().map((r) => [r.status, r.error])).toEqual([["succeeded", null]]);
    expect((await valuesOf(other)).map((r) => [r.title, r.values[flag]])).toEqual([["P1", true]]);
  });

  test("a run is claimed once, however many alarms there are", async () => {
    await automation({ actions: [EVENT] });
    await row("One");
    const [a, b] = await Promise.all([drain(), drain()]);
    expect(a.ran + b.ran).toBe(1);
    expect(sql(`SELECT id FROM events_event_log WHERE type = 'automation.fired'`)).toHaveLength(1);
  });

  test("a failure is tried again after 1, 5 and 30 minutes from the action that failed, then fails; Retry starts it again", async () => {
    const id = await automation({ actions: [{ type: "add_row", databaseId: db, values: { title: "Child" } }, { type: "notify", to: { userIds: [VIEWER.subjectId] }, message: "Hi" }] });
    await row("Parent");
    failSends = true;
    let now = new Date();
    for (const minutes of [1, 5, 30]) {
      expect((await drain(now)).ran).toBe(1);
      const [r] = runs();
      expect([r!.status, r!.done_actions]).toEqual(["queued", 1]);
      expect(Date.parse(r!.next_attempt_at)).toBe(now.getTime() + minutes * 60_000);
      expect((await drain(new Date(now.getTime() + minutes * 60_000 - 1))).ran).toBe(0);
      now = new Date(now.getTime() + minutes * 60_000);
    }
    await drain(now);
    expect([runs()[0]!.status, runs()[0]!.attempts]).toEqual(["failed", 4]);
    // One row and one inbox item, for all four tries.
    expect(await valuesOf(db)).toHaveLength(2);
    expect(count("kp_inbox_items")).toBe(1);

    failSends = false;
    const run = runs()[0]!.id;
    const retried = await world.call("POST", `/databases/${db}/automations/${id}/runs/${run}/retry`);
    expect([retried.status, retried.body.data.run.status]).toEqual([202, "queued"]);
    await drain();
    expect(runs()[0]!.status).toBe("succeeded");
    expect(sent).toHaveLength(1);
    expect(await valuesOf(db)).toHaveLength(2);
    expect((await world.call("POST", `/databases/${db}/automations/${id}/runs/${run}/retry`)).status).toBe(409);
  });

  test("an author who lost access: skipped, and turned off with the reason; a membership outage is not that", async () => {
    const id = await automation({ actions: [EVENT] }, BUILDER);
    await row("One");
    membershipDown = true;
    await drain();
    expect([runs()[0]!.status, runs()[0]!.error]).toEqual(["queued", "Keeper could not check access"]);
    membershipDown = false;
    gone.add(BUILDER.subjectId);
    await drain(new Date(Date.now() + 60_000));
    expect([runs()[0]!.status, runs()[0]!.error]).toEqual(["skipped", "Its author can no longer edit this database"]);
    const [a] = (await world.call("GET", `/databases/${db}/automations`)).body.data.automations;
    expect([a.enabled, a.disabledReason]).toEqual([false, "author_lost_access"]);
    expect(sql(`SELECT id FROM events_event_log WHERE type = 'automation.disabled'`)).toHaveLength(1);
    await row("Two");
    expect(runs()).toHaveLength(1);

    // Turned on by someone else, it runs as them.
    const on = await world.call("PATCH", `/databases/${db}/automations/${id}`, { body: { enabled: true } });
    expect(on.body.data.automation).toMatchObject({ enabled: true, disabledReason: null, author: OWNER.subjectId });
  });

  test("an action does no more than its author may", async () => {
    const secret = (await world.call("POST", "/pages", { body: { kind: "database", title: "Secret" } })).body.data.page.id as string;
    await automation({ actions: [{ type: "add_row", databaseId: secret, values: { title: "x" } }] }, BUILDER);
    expect((await world.call("PUT", `/pages/${secret}/restriction`)).status).toBe(200);
    await row("One");
    await drain();
    expect(runs()[0]).toMatchObject({ status: "queued", error: "Add a row: the author can't edit it, or it is gone" });
    expect(await valuesOf(secret)).toHaveLength(0);
  });

  test("nobody is told about a row they can't open", async () => {
    await automation({ actions: [{ type: "notify", to: { userIds: [VIEWER.subjectId] }, message: "Hi" }] });
    expect((await world.call("PUT", `/pages/${db}/restriction`)).status).toBe(200);
    await row("Hidden");
    await drain();
    expect(runs()[0]!.status).toBe("succeeded");
    expect([count("kp_inbox_items"), sent.length]).toEqual([0, 0]);
  });

  test("twenty failures in a row turn it off", async () => {
    await automation({ actions: [{ type: "notify", to: { userIds: [VIEWER.subjectId] }, message: "Hi" }] });
    failSends = true;
    for (let i = 0; i < FAILURES_TO_DISABLE; i += 1) await row(`Row ${i}`);
    world.database.db.exec(`UPDATE kp_automation_runs SET attempts = 3`);
    await drain();
    const [a] = (await world.call("GET", `/databases/${db}/automations`)).body.data.automations;
    expect([a.enabled, a.disabledReason, a.lastRunStatus]).toEqual([false, "repeated_failures", "failed"]);
  });

  test("the scheduler wakes for a run, and reminders failing do not hold it up", async () => {
    await automation({ actions: [EVENT] });
    const store = new Map<string, unknown>();
    let alarm: number | null = null;
    const state: SchedulerState = {
      storage: {
        get: async <T>(k: string) => store.get(k) as T | undefined,
        put: async (k, v) => void store.set(k, v),
        setAlarm: async (when) => void (alarm = Number(when)),
        deleteAlarm: async () => void (alarm = null),
      },
    };
    const scheduler = new WorkspaceScheduler(state, world.env);
    (world.env as unknown as Record<string, unknown>).SCHEDULER = { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, i: RequestInit) => scheduler.fetch(new Request(u, i)) }) };
    await row("One");
    await new Promise((r) => setTimeout(r, 20));
    expect(alarm).not.toBeNull();
    world.database.db.exec(`ALTER TABLE kp_reminders RENAME TO kp_reminders_away`);
    await scheduler.alarm().catch(() => undefined);
    world.database.db.exec(`ALTER TABLE kp_reminders_away RENAME TO kp_reminders`);
    expect(runs()[0]!.status).toBe("succeeded");
  });
});

describe("routes", () => {
  test("edit on the database, by a member or a key; not a viewer, a read key or an agent", async () => {
    const id = await automation({ actions: [EVENT] });
    const connection = await world.call("POST", "/agent-connections", { body: { name: "Claude", access: "write" } });
    expect(connection.status).toBe(201);
    const headers = { "x-agent-connection-id": connection.body.data.connection.id as string };
    expect((await world.call("GET", `/databases/${db}`, { headers })).status).toBe(200);
    expect((await world.call("GET", `/databases/${db}/automations`, { headers })).status).toBe(404);
    expect((await world.call("PATCH", `/databases/${db}/automations/${id}`, { headers, body: { name: "x" } })).status).toBe(404);
    expect((await world.call("GET", `/databases/${db}/automations`, { actor: OWNER_KEY })).status).toBe(200);
    for (const actor of [VIEWER, READ_KEY]) {
      expect((await world.call("GET", `/databases/${db}/automations`, { actor })).status).toBe(404);
      expect((await world.call("DELETE", `/databases/${db}/automations/${id}`, { actor })).status).toBe(404);
    }
    // Anyone who can open the database sees that they are there, not what they do.
    const seen = (await world.call("GET", `/databases/${db}`, { actor: VIEWER })).body.data.database.automations;
    expect(seen).toEqual([{ id, name: "Auto", enabled: true, triggers: [{ type: "row.created" }] }]);
  });

  test("changing what it does makes the caller its author; its name and turning it off do not", async () => {
    const id = await automation({ actions: [EVENT] });
    const patch = async (body: Body) => (await world.call("PATCH", `/databases/${db}/automations/${id}`, { actor: BUILDER, body })).body.data.automation.author;
    expect(await patch({ name: "New name" })).toBe(OWNER.subjectId);
    expect(await patch({ enabled: false })).toBe(OWNER.subjectId);
    expect(await patch({ actions: [{ ...EVENT, label: "other" }] })).toBe(BUILDER.subjectId);
  });

  test("a change is checked whole with the caller's access, so nobody borrows the author's", async () => {
    const secret = (await world.call("POST", "/pages", { body: { kind: "database", title: "Secret" } })).body.data.page.id as string;
    expect((await world.call("PUT", `/pages/${secret}/restriction`)).status).toBe(200);
    const add = { type: "add_row", databaseId: secret, values: { title: "x" } };
    const id = await automation({ actions: [add] });
    expect((await world.call("POST", `/databases/${db}/automations`, { actor: BUILDER, body: { name: "x", triggers: [{ type: "row.created" }], actions: [add] } })).status).toBe(422);
    expect((await world.call("PATCH", `/databases/${db}/automations/${id}`, { actor: BUILDER, body: { triggers: [{ type: "property.changed", propertyId: status }] } })).status).toBe(422);
  });

  test("what doesn't fit the database is refused when it is saved", async () => {
    const points = (await property("Points", "number")).id;
    const nope = `prop_${"0".repeat(32)}`;
    const created = [{ type: "row.created" }];
    const bad: Array<[string, Body]> = [
      ["triggers", { triggers: [], actions: [EVENT] }],
      ["triggers", { triggers: [{ type: "property.changed", propertyId: nope }], actions: [EVENT] }],
      ["triggers", { triggers: [{ type: "property.changed", propertyId: points, to: "words" }], actions: [EVENT] }],
      ["conditions", { triggers: created, conditions: { and: [{ property: nope, op: "eq", value: 1 }] }, actions: [EVENT] }],
      ["actions", { triggers: created, actions: [] }],
      ["values", { triggers: created, actions: [{ type: "set_values", values: { [nope]: 1 } }] }],
      ["actions", { triggers: created, actions: [{ type: "set_values", through: points, values: { [points]: 1 } }] }],
      ["actions", { triggers: created, actions: [{ type: "notify", to: { personPropertyId: points }, message: "x" }] }],
    ];
    for (const [field, body] of bad) {
      const res = await world.call("POST", `/databases/${db}/automations`, { body: { name: "x", ...body } });
      expect([field, res.status, Object.keys((res.body.error?.details.fields as object) ?? {})]).toEqual([field, 422, [field]]);
    }
    const wrong = await world.call("POST", `/databases/${db}/automations`, { body: { name: "x", triggers: created, actions: [{ type: "set_values", values: { [points]: "words" } }] } });
    expect([wrong.status, wrong.body.error?.code]).toEqual([422, "property_type_mismatch"]);
  });

  test("20 on at most", async () => {
    for (let i = 0; i < 20; i += 1) await automation({ name: `A${i}`, actions: [EVENT] });
    const body = { name: "One more", triggers: [{ type: "row.created" }], actions: [EVENT] };
    expect((await world.call("POST", `/databases/${db}/automations`, { body })).status).toBe(409);
    const off = await world.call("POST", `/databases/${db}/automations`, { body: { ...body, enabled: false } });
    expect(off.status).toBe(201);
    expect((await world.call("PATCH", `/databases/${db}/automations/${off.body.data.automation.id}`, { body: { enabled: true } })).status).toBe(409);
  });

  test("the run log pages, and hides a row the caller can't open", async () => {
    const id = await automation({ actions: [EVENT] });
    const hidden = await row("Hidden");
    await row("Seen");
    // No route restricts a row; the log asks the access function all the same.
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(pageUuid(hidden), ORG_A, OWNER.subjectId);
    const first = (await world.call("GET", `/databases/${db}/automations/${id}/runs?limit=1`, { actor: BUILDER })).body.data;
    const second = (await world.call("GET", `/databases/${db}/automations/${id}/runs?limit=1&cursor=${first.nextCursor}`, { actor: BUILDER })).body.data;
    expect(second.nextCursor).toBeNull();
    expect([...first.runs, ...second.runs].map((r) => r.row?.title ?? null).sort()).toEqual(["Seen", null].sort());
  });

  test("deleting a property it uses turns it off", async () => {
    const points = (await property("Points", "number")).id;
    await automation({ actions: [{ type: "set_values", values: { [points]: 1 } }] });
    await row("One");
    expect((await world.call("DELETE", `/databases/${db}/properties/${points}`)).status).toBe(200);
    const [a] = (await world.call("GET", `/databases/${db}/automations`)).body.data.automations;
    expect([a.enabled, a.disabledReason]).toEqual([false, "property_changed"]);
    expect(runs()[0]!.status).toBe("skipped");
  });

  test("another database's automation is not found here", async () => {
    const id = await automation({ actions: [EVENT] });
    const other = (await world.call("POST", "/pages", { body: { kind: "database", title: "Other" } })).body.data.page.id as string;
    expect((await world.call("DELETE", `/databases/${other}/automations/${id}`)).status).toBe(404);
    expect((await world.call("GET", `/databases/${other}/automations/${id}/runs`)).status).toBe(404);
  });
});

describe("after the review", () => {
  test("a public form's answers set it off too, and say it was the form", async () => {
    const view = (await world.call("POST", `/databases/${db}/views`, { body: { name: "Ask", type: "form", config: { form: { access: "public", questions: [{ propertyId: "title", required: true }] } } } })).body.data.view.id;
    const { slug } = (await world.call("PUT", `/databases/${db}/views/${view}/form-link`)).body.data as { slug: string };
    const by = (await property("By", "person")).id;
    await automation({ actions: [{ type: "set_values", values: { [by]: "@trigger.actor" } }] });
    const res = await route(
      new Request(`https://pages.internal/v1/internal/pages/forms/${slug}/submissions`, { method: "POST", headers: { "x-request-id": "r", "x-internal-caller": "api-edge", "content-type": "application/json" }, body: JSON.stringify({ answers: { title: "Hi" } }) }),
      world.env,
    );
    expect(res.status).toBe(201);
    expect(JSON.parse(String(sql(`SELECT trigger_snapshot AS s FROM kp_automation_runs`)[0]!.s))).toMatchObject({ actor: view });
    await drain();
    // A form is no person: the property is left empty rather than given an id that names nobody.
    expect(runs()[0]!.status).toBe("succeeded");
    expect((await valuesOf(db))[0]!.values[by] ?? null).toBeNull();
  });

  test("purging a database takes its automations and their runs", async () => {
    await automation({ actions: [EVENT] });
    await row("One");
    expect((await world.call("DELETE", `/pages/${db}`)).status).toBeLessThan(300);
    world.database.db.exec(`UPDATE kp_pages SET trashed_at = '2020-01-01T00:00:00.000Z' WHERE trashed_at IS NOT NULL`);
    expect(await purgeExpiredTrash(world.env)).toEqual({ purged: 1, failed: 0 });
    expect([count("kp_automations"), count("kp_automation_runs")]).toEqual([0, 0]);
  });

  const changed = (to?: unknown, propertyId = status) => [{ type: "property.changed", propertyId, ...(to === undefined ? {} : { to }) }];
  const database = async (title: string) => (await world.call("POST", "/pages", { body: { kind: "database", title } })).body.data.page.id as string;
  const list = async () => (await world.call("GET", `/databases/${db}/automations`)).body.data.automations as Array<{ id: string; enabled: boolean; disabledReason: string | null; author: string }>;

  test("a long text condition is no LIKE pattern, which D1 refuses over 50 bytes, failing everyone's edits", async () => {
    const long = "A sentence of more than fifty bytes, with 100% of its_odd \\ characters.";
    for (const op of ["contains", "does_not_contain", "starts_with"]) {
      for (const p of [{ id: "p", publicId: "p", type: "text" as const }, undefined]) {
        expect(compileQuery({ and: [{ property: p ? "p" : "title", op, value: long }] }, undefined, p ? [p] : [], 0).where).not.toMatch(/LIKE/);
      }
    }
    const note = (await property("Note", "text")).id;
    await automation({ name: "has", conditions: { and: [{ property: note, op: "contains", value: long.slice(3).toUpperCase() }] }, actions: [EVENT] });
    await automation({ name: "starts", conditions: { and: [{ property: "title", op: "starts_with", value: long.toLowerCase() }] }, actions: [EVENT] });
    await automation({ name: "has not", conditions: { and: [{ property: note, op: "does_not_contain", value: long }] }, actions: [EVENT] });
    await row(`${long} And more.`, { [note]: `So: ${long}` });
    expect(runs()).toHaveLength(2);
    await row("Other", { [note]: "short" });
    expect(runs()).toHaveLength(3);
  });

  test("a check or a lookup that fails is a failure, not a success that told nobody", async () => {
    await automation({ actions: [{ type: "notify", to: { userIds: [VIEWER.subjectId] }, message: "Hi" }] });
    await row("One");
    const env = world.env as unknown as Record<string, { fetch: (u: string, i: RequestInit) => Promise<Response> }>;
    const members = env.MEMBERSHIP_WORKER!;
    env.MEMBERSHIP_WORKER = { fetch: async (u, i) => (String(i?.body ?? "").includes(VIEWER.subjectId) ? new Response("{}", { status: 503 }) : members.fetch(u, i)) };
    await drain();
    expect(runs()[0]).toMatchObject({ status: "queued", error: "Keeper could not check access" });
    env.MEMBERSHIP_WORKER = members;
    const identity = env.IDENTITY_WORKER!;
    let asked = 0;
    // The first question is who the author is; the second, whom to write to.
    env.IDENTITY_WORKER = { fetch: async (u, i) => ((asked += 1) > 1 ? new Response("{}", { status: 503 }) : identity.fetch(u, i)) };
    await drain(new Date(Date.now() + 60_000));
    expect(runs()[0]).toMatchObject({ status: "queued", error: "The people it names could not be looked up" });
    expect([count("kp_inbox_items"), sent.length]).toEqual([0, 0]);
    env.IDENTITY_WORKER = identity;
    await drain(new Date(Date.now() + 3_600_000));
    expect([runs()[0]!.status, count("kp_inbox_items"), sent.length]).toEqual(["succeeded", 1, 1]);
  });

  test("related rows the author can no longer write to are a failure", async () => {
    const other = await database("Projects");
    const flag = (await property("Flag", "checkbox", {}, other)).id;
    const rel = (await property("Project", "relation", { config: { targetDatabaseId: other } })).id;
    await automation({ triggers: changed(done), actions: [{ type: "set_values", through: rel, values: { [flag]: true } }] }, BUILDER);
    const a = await row("A", { [rel]: [await row("P1", {}, OWNER, other)] });
    expect((await world.call("PUT", `/pages/${other}/restriction`)).status).toBe(200);
    await finish(a);
    await drain();
    expect(runs()[0]).toMatchObject({ status: "queued", error: "Set values: the author can't edit the related database, or it is gone" });
  });

  test("a key's automation stops when the key expires", async () => {
    const sp = OWNER_KEY.subjectId.slice(3).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    world.database.db.exec(`PRAGMA foreign_keys = OFF`);
    world.database.db
      .prepare(`INSERT INTO identity_api_keys (id, service_principal_id, org_id, key_prefix, key_hash, expires_at, created_by) VALUES ('k1', ?, ?, 'sk_x', 'h', ?, 'u')`)
      .run(sp, ORG_A, new Date(Date.now() + 86_400_000).toISOString());
    // It isn't a person, and may still name whoever sets it off.
    const by = (await property("By", "person")).id;
    await automation({ actions: [{ type: "set_values", values: { [by]: "@trigger.actor" } }] }, OWNER_KEY);
    const one = await row("One");
    await drain();
    expect(runs()[0]!.status).toBe("succeeded");
    expect((await valuesOf(db)).find((r) => r.id === one)!.values[by]).toEqual([OWNER.subjectId]);
    world.database.db.prepare(`UPDATE identity_api_keys SET expires_at = ?`).run(new Date(Date.now() - 1000).toISOString());
    await row("Two");
    await drain();
    expect(runs().map((r) => r.status).sort()).toEqual(["skipped", "succeeded"]);
    expect((await list())[0]).toMatchObject({ enabled: false, disabledReason: "author_lost_access" });
  });

  test("an alarm stops at its calls, between rows, and the next goes on: no attempt used, no row set twice", async () => {
    const other = await database("Projects");
    const flag = (await property("Flag", "checkbox", {}, other)).id;
    const rel = (await property("Project", "relation", { config: { targetDatabaseId: other } })).id;
    const rows = [];
    for (let i = 0; i < 6; i += 1) rows.push(await row(`P${i}`, {}, OWNER, other));
    await automation({ triggers: changed(done), actions: [{ type: "set_values", through: rel, values: { [flag]: true } }, EVENT] });
    await finish(await row("A", { [rel]: rows }));
    const updates = () => sql(`SELECT id FROM events_event_log WHERE type = 'database.row.updated' AND subject_id IN (SELECT id FROM kp_pages WHERE database_id = ?)`, pageUuid(other)).length;
    const before = updates();
    let alarms = 0;
    const calls: number[] = [];
    while (runs()[0]!.status !== "succeeded" && alarms < 20) {
      const meter = metered(world.env, 90);
      const { next } = await runDueAutomations(world.env, ORG_A, new Date(), meter);
      calls.push(meter.used());
      alarms += 1;
      if (runs()[0]!.status !== "succeeded") expect(Date.parse(next!)).toBeLessThanOrEqual(Date.now());
    }
    expect(alarms).toBeGreaterThan(1);
    expect(Math.max(...calls)).toBeLessThan(150);
    expect(runs()[0]).toMatchObject({ status: "succeeded", attempts: 1, done_actions: 2 });
    expect((await valuesOf(other)).every((r) => r.values[flag] === true)).toBe(true);
    expect(updates() - before).toBe(6);
    expect(sql(`SELECT id FROM events_event_log WHERE type = 'automation.fired'`)).toHaveLength(1);
  });

  test("an alarm calls other Workers fewer than 32 times, and everyone is still told, once", async () => {
    let calls = 0;
    const env = world.env as unknown as Record<string, { fetch: (...a: unknown[]) => Promise<Response> }>;
    for (const name of ["MEMBERSHIP_WORKER", "POLICY_WORKER", "IDENTITY_WORKER", "NOTIFICATIONS_WORKER"]) {
      const inner = env[name]!;
      env[name] = { fetch: (...a) => ((calls += 1), inner.fetch(...a)) };
    }
    const crowd = Array.from({ length: 20 }, (_, i) => `usr_${"c".repeat(30)}${String(i + 10)}`);
    // All of them viewers.
    const membership = env.MEMBERSHIP_WORKER!;
    env.MEMBERSHIP_WORKER = { fetch: (url, init) => membership.fetch(url, { ...(init as RequestInit), body: String((init as RequestInit).body).replace(/usr_c{30}\d\d/, VIEWER.subjectId) }) };
    await automation({ actions: [{ type: "notify", to: { userIds: crowd }, message: "Hi" }] });
    await row("One");
    const most: number[] = [];
    for (let i = 0; i < 30 && runs()[0]!.status !== "succeeded"; i += 1) {
      calls = 0;
      await runDueAutomations(world.env, ORG_A, new Date());
      most.push(calls);
    }
    expect(runs()[0]).toMatchObject({ status: "succeeded", attempts: 1 });
    expect(Math.max(...most)).toBeLessThan(32);
    expect(sql(`SELECT user_id FROM kp_inbox_items WHERE kind = 'automation'`).map((r) => r.user_id).sort()).toEqual(crowd);
  });

  test("actions changed while a run is under way stop it; it never skips into the new ones", async () => {
    const note = (await property("Note", "text")).id;
    const id = await automation({ actions: [EVENT, { type: "notify", to: { userIds: [VIEWER.subjectId] }, message: "Hi" }] });
    await row("One");
    const env = world.env as unknown as Record<string, { fetch: (u: string, i: RequestInit) => Promise<Response> }>;
    env.NOTIFICATIONS_WORKER = {
      fetch: async () => {
        expect((await world.call("PATCH", `/databases/${db}/automations/${id}`, { body: { actions: [{ type: "set_values", values: { [note]: "new" } }] } })).status).toBe(200);
        return new Response("{}", { status: 503 });
      },
    };
    await drain();
    expect(runs()[0]).toMatchObject({ status: "skipped", error: "The automation was changed", done_actions: 0 });
    expect((await world.call("POST", `/databases/${db}/automations/${id}/runs/${runs()[0]!.id}/retry`)).status).toBe(202);
    await drain();
    expect(runs()[0]!.status).toBe("succeeded");
    expect((await valuesOf(db))[0]!.values[note]).toBe("new");
  });

  test("an author whose access is a share to their email keeps it when it runs", async () => {
    expect((await world.call("PUT", `/pages/${db}/grants`, { body: { principal: { email: "vi@example.com" }, role: "edit" } })).status).toBeLessThan(300);
    const made = await world.call("POST", `/databases/${db}/automations`, { actor: VIEWER, headers: { "x-actor-email": "vi@example.com" }, body: { name: "x", triggers: [{ type: "row.created" }], actions: [EVENT] } });
    expect(made.status).toBe(201);
    await row("One");
    await drain();
    expect(runs().map((r) => [r.status, r.error])).toEqual([["succeeded", null]]);
  });

  test("a two-way relation changes at both ends", async () => {
    const other = await database("Projects");
    const made = await world.call("POST", `/databases/${db}/properties`, { body: { name: "Project", type: "relation", config: { targetDatabaseId: other, twoWay: true, reverseName: "Tasks" } } });
    const [mine, theirs] = [made.body.data.property.id, made.body.data.reverseProperty.id] as [string, string];
    await automation({ triggers: changed(undefined, mine), actions: [EVENT] });
    const [a, b] = [await row("A"), await row("B")];
    const p = await row("P", {}, OWNER, other);
    expect((await world.call("POST", `/pages/${p}/relations/${theirs}`, { body: { add: [a, b] } })).status).toBe(200);
    expect(runs().map((r) => r.row_id).sort()).toEqual([pageUuid(a), pageUuid(b)].sort());
    // Written again with one more: only that one changed.
    const c = await row("C");
    expect((await world.call("PATCH", `/pages/${p}/values`, { body: { [theirs]: [a, b, c] } })).status).toBe(200);
    expect(runs().filter((r) => r.row_id === pageUuid(c))).toHaveLength(1);
    expect(runs()).toHaveLength(3);
    await row("P2", { [theirs]: [a] }, OWNER, other);
    expect(runs()).toHaveLength(4);
  });

  test("losing access turns off only what still runs as that author", async () => {
    const id = await automation({ actions: [EVENT] });
    const repo = createAutomationsRepository(createSqlExecutor(world.env.PLATFORM_DB!));
    await row("One");
    expect(await repo.disable(ORG_A, id, "author_lost_access", new Date().toISOString(), BUILDER.subjectId)).toBe(false);
    expect([(await list())[0]!.enabled, runs()[0]!.status]).toEqual([true, "queued"]);
    expect(await repo.disable(ORG_A, id, "author_lost_access", new Date().toISOString(), OWNER.subjectId)).toBe(true);
    expect(runs()[0]!.status).toBe("skipped");
  });

  test("runs that only ever kill their worker count too", async () => {
    await automation({ actions: [EVENT] });
    for (let i = 0; i < FAILURES_TO_DISABLE; i += 1) await row(`Row ${i}`);
    world.database.db.exec(`UPDATE kp_automation_runs SET status = 'running', attempts = 4, started_at = '2020-01-01T00:00:00.000Z'`);
    await drain();
    expect((await list())[0]).toMatchObject({ enabled: false, disabledReason: "repeated_failures" });
  });

  test("old runs are found by their age, not by reading every finished one", () => {
    const plan = sql<{ detail: string }>(
      `EXPLAIN QUERY PLAN DELETE FROM kp_automation_runs WHERE org_id = 'x' AND created_at < 'y' AND +status IN ('succeeded', 'failed', 'skipped')`,
    );
    expect(plan.map((p) => p.detail).join(" ")).toMatch(/kp_automation_runs_age_idx \(org_id=\? AND created_at<\?\)/);
  });

  test("becoming a value means not having had it", async () => {
    expect(becomes(null, false, false)).toBe(false);
    expect(becomes(true, null, false)).toBe(true);
    expect(becomes({ start: "2026-12-01" }, { start: "2026-12-01", end: "2026-12-05" }, { start: "2026-12-01" })).toBe(false);
    expect(becomes({ start: "2026-11-01" }, { start: "2026-12-01" }, { start: "2026-12-01" })).toBe(true);
    const mail = (await property("Mail", "email")).id;
    await automation({ triggers: changed(" a@b.co ", mail), actions: [EVENT] });
    await row("One", { [mail]: "a@b.co" });
    expect(runs()).toHaveLength(1);
  });

  test("an automation turned off by a deleted property says so in the events", async () => {
    const points = (await property("Points", "number")).id;
    await automation({ actions: [{ type: "set_values", values: { [points]: 1 } }] });
    expect((await world.call("DELETE", `/databases/${db}/properties/${points}`)).status).toBe(200);
    const events = sql<{ payload: string }>(`SELECT payload FROM events_event_log WHERE type = 'automation.disabled'`);
    expect(events.map((e) => (JSON.parse(e.payload) as { reason: string }).reason)).toEqual(["property_changed"]);
  });

  test("conditions are read here as they are compiled, and the whole keeps to its size", async () => {
    const sum = (await property("Sum", "formula", { config: { source: "1 + 1" } })).id;
    const make = (conditions: unknown) => world.call("POST", `/databases/${db}/automations`, { body: { name: "x", triggers: [{ type: "row.created" }], conditions, actions: [EVENT] } });
    expect((await make({ and: [{ property: "title", and: [{ property: sum, op: ">", value: 1 }] }] })).status).toBe(422);
    expect((await make({ and: [{ property: "title", op: "is_empty" }], or: 5 })).status).toBeLessThan(500);

    const note = (await property("Note", "text")).id;
    const words = "w".repeat(900);
    const id = await automation({ actions: Array.from({ length: 10 }, () => ({ type: "notify", to: { userIds: [VIEWER.subjectId] }, message: words })) });
    const conditions = { and: Array.from({ length: 18 }, () => ({ property: note, op: "contains", value: "x".repeat(480) })) };
    expect((await world.call("PATCH", `/databases/${db}/automations/${id}`, { body: { conditions } })).status).toBe(422);
  });

  test("a lost wake is made up for: at once in a minute, and daily", async () => {
    const store = new Map<string, unknown>();
    const alarms: number[] = [];
    const state: SchedulerState = {
      storage: { get: async <T>(k: string) => store.get(k) as T | undefined, put: async (k, v) => void store.set(k, v), setAlarm: async (when) => void alarms.push(Number(when)), deleteAlarm: async () => undefined },
    };
    const scheduler = new WorkspaceScheduler(state, world.env);
    world.database.db.exec(`ALTER TABLE kp_reminders RENAME TO kp_reminders_away`);
    const res = await scheduler.fetch(new Request("https://scheduler.internal/schedule", { method: "POST", body: JSON.stringify({ orgId: ORG_A }) }));
    world.database.db.exec(`ALTER TABLE kp_reminders_away RENAME TO kp_reminders`);
    expect(res.status).toBe(204);
    expect(alarms[0]! - Date.now()).toBeGreaterThan(50_000);

    await automation({ actions: [EVENT] });
    await row("One");
    const woken: string[] = [];
    (world.env as unknown as Record<string, unknown>).SCHEDULER = { idFromName: (n: string) => n, get: (n: string) => ({ fetch: async () => (woken.push(n), new Response(null, { status: 204 })) }) };
    expect(await wakeOverdue(world.env, new Date())).toBe(0);
    expect(await wakeOverdue(world.env, new Date(Date.now() + 2 * 3_600_000))).toBe(1);
    expect(woken).toEqual([ORG_A]);
  });
});
