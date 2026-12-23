/**
 * KU-3 review: dispatch, retry and replay against the real schema. The other
 * delivery tests use a mock repository, which is how three statements that
 * SQLite refuses went unseen.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqlExecutor, type D1Binding, type SqlExecutor } from "@saas/db/d1";
import { createEventsRepository, type EventsRepository } from "@saas/db/events";
import { asUuid } from "@saas/db/ids";
import { isPageHidden } from "@saas/db/pages";
import { D1ApiAdapter } from "@saas/db/runner";
import { createWebhookRepository, type WebhookRepository } from "@saas/db/webhooks";
import { dispatchNewEvents, replayDeliveryAttempt, retryFailedDeliveries, type DeliveryContext } from "@webhooks-worker/delivery";
import { createEncryptionAdapter } from "@webhooks-worker/encryption";
import type { Env } from "@webhooks-worker/env";
import { route } from "@webhooks-worker/router";

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");
const ORG = asUuid("11111111-1111-4111-8111-111111111111");
const ORG2 = asUuid("22222222-2222-4222-8222-222222222222");
const PAGE = "33333333-3333-4333-8333-333333333333";

function binding(db: DatabaseSync): D1Binding {
  const prepare = (query: string) => {
    let bound: unknown[] = [];
    const s = {
      bind: (...v: unknown[]) => ((bound = v.map((x) => (typeof x === "boolean" ? Number(x) : x))), s),
      run: () => ({ results: db.prepare(query).all(...(bound as never[])), success: true, meta: { changes: Number((db.prepare("SELECT changes() AS n").get() as { n: number }).n) } }),
      all: async () => s.run(),
    };
    return s;
  };
  return {
    prepare,
    batch: async (statements: Array<{ run(): unknown }>) => {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => s.run());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Binding;
}

let db: DatabaseSync;
let executor: SqlExecutor;
let repo: WebhookRepository;
let events: EventsRepository;
let ctx: DeliveryContext;
let sent: Array<{ url: string; type: string; data: Record<string, unknown> }>;
let answer: (url: string) => Response | Promise<Response>;
const realFetch = globalThis.fetch;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).sort()) {
    const file = join(MIGRATIONS, dir, "up.sql");
    if (existsSync(file)) for (const s of D1ApiAdapter.splitStatements(readFileSync(file, "utf8"))) db.exec(s);
  }
  executor = createSqlExecutor(binding(db));
  repo = createWebhookRepository(executor);
  events = createEventsRepository(executor);
  ctx = { webhookRepo: repo, eventsRepo: events, encryption: null, isPageHidden: (o, p) => isPageHidden(executor, o, p) };
  sent = [];
  answer = () => new Response(null, { status: 200 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { type: string; data: Record<string, unknown> };
    sent.push({ url, type: body.type, data: body.data });
    return answer(url);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  db.close();
});

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** An endpoint that has been on for an hour, with its subscriptions. */
async function endpoint(types: string[], org = ORG, url = "https://hooks.example.com/a"): Promise<string> {
  const id = crypto.randomUUID();
  expect((await repo.createEndpoint({ id, orgId: org, url })).ok).toBe(true);
  for (const eventType of types) expect((await repo.createSubscription({ id: crypto.randomUUID(), orgId: org, endpointId: id, eventType })).ok).toBe(true);
  db.prepare("UPDATE webhooks_webhook_endpoints SET active_from = ? WHERE id = ?").run(ago(3600), id);
  db.prepare("UPDATE webhooks_webhook_subscriptions SET active_from = ? WHERE endpoint_id = ?").run(ago(3600), id);
  return id;
}

async function event(type: string, at = ago(30), org = ORG, payload: Record<string, unknown> = { title: "Plan" }): Promise<string> {
  const id = crypto.randomUUID();
  const res = await events.appendEvent({
    id, type, version: 1, source: "test", occurredAt: new Date(at), actorType: "user", actorId: "usr_1", orgId: org,
    subjectKind: "page", subjectId: PAGE, requestId: "req_1", payload,
  });
  expect(res.ok).toBe(true);
  return id;
}

function page(restricted: boolean): void {
  db.prepare(`INSERT INTO kp_pages (id, org_id, parent_id, title, position, created_by, updated_by) VALUES (?, ?, NULL, 'Plan', 'V', 'usr_1', 'usr_1')`).run(PAGE, ORG);
  if (restricted) db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, 'usr_1', '2026-01-01')`).run(PAGE, ORG);
}

const attempts = () =>
  db.prepare("SELECT id, status, attempt_number AS n, http_status_code AS code, failure_reason AS reason FROM webhooks_webhook_delivery_attempts ORDER BY created_at, rowid").all() as Array<{ id: string; status: string; n: number; code: number | null; reason: string | null }>;
const due = () => db.exec("UPDATE webhooks_webhook_delivery_attempts SET next_retry_at = '2026-01-01T00:00:00.000Z' WHERE status = 'retrying'");

it("records what the endpoint answered, retries a failure, and records that", async () => {
  await endpoint(["page.*"]);
  await event("page.created");
  answer = () => new Response(null, { status: 500 });
  expect(await dispatchNewEvents(ctx)).toEqual({ dispatched: 1, errors: 0 });
  expect(attempts()).toMatchObject([{ status: "retrying", n: 2, code: 500 }]);
  answer = () => new Response(null, { status: 200 });
  due();
  expect((await retryFailedDeliveries(ctx)).retried).toBe(1);
  expect(attempts()).toMatchObject([{ status: "success", n: 2, code: 200 }]);
  expect(sent).toHaveLength(2);
});

it("changes an endpoint and a subscription", async () => {
  const id = await endpoint(["page.*"]);
  expect((await repo.updateEndpoint(ORG, id, { name: "Build" })).ok).toBe(true);
  const sub = (db.prepare("SELECT id FROM webhooks_webhook_subscriptions").get() as { id: string }).id;
  expect(await repo.updateSubscription(ORG, sub, { enabled: false })).toMatchObject({ ok: true, value: { enabled: false } });
});

it("replays a delivery that worked the first time, and dispatches an event once", async () => {
  await endpoint(["page.*"]);
  const id = await event("page.created");
  await dispatchNewEvents(ctx);
  const first = await repo.getDeliveryAttempt(ORG, attempts()[0]!.id);
  if (!first.ok) throw new Error("no attempt");
  const stored = await events.getEventById(ORG, id);
  const again = await replayDeliveryAttempt(ctx, first.value, stored.ok ? stored.value : null);
  expect(again).toMatchObject({ ok: true, value: { status: "success" } });
  expect(sent).toHaveLength(2);
  db.exec("DELETE FROM webhooks_webhook_dispatch_cursor");
  await dispatchNewEvents(ctx);
  expect(sent).toHaveLength(2);
});

it("sends nothing from before an endpoint was made, or from while it was off", async () => {
  await event("page.created", ago(86_400));
  const id = await endpoint(["*"]);
  await event("page.moved", ago(60));
  await dispatchNewEvents(ctx);
  expect(sent.map((s) => s.type)).toEqual(["page.moved"]);
  await repo.disableEndpoint(ORG, id, {});
  await event("page.trashed", ago(50));
  await repo.enableEndpoint(ORG, id);
  await dispatchNewEvents(ctx);
  expect(sent).toHaveLength(1);
});

it("leaves the title out when the page was restricted after its event", async () => {
  page(false);
  await endpoint(["page.*"]);
  await event("page.created");
  await dispatchNewEvents(ctx);
  expect(sent[0]!.data.title).toBe("Plan");
  db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, 'usr_1', '2026-01-01')`).run(PAGE, ORG);
  const first = await repo.getDeliveryAttempt(ORG, attempts()[0]!.id);
  if (first.ok) await replayDeliveryAttempt(ctx, first.value, null);
  expect(sent[1]!.data.title).toBeNull();
});

it("leaves the title out when the page moved to a teamspace not everyone is in (KT-2)", async () => {
  page(false);
  db.exec(`UPDATE kp_pages SET teamspace_id = 'space'`);
  const space = db.prepare(`INSERT INTO kp_teamspaces (project_id, org_id, name, access, position, created_by, created_at, updated_at) VALUES ('space', ?, 'S', 'open', 'V', 'usr_1', '2026', '2026')`);
  space.run(ORG);
  await endpoint(["page.*"]);
  await event("page.created");
  await dispatchNewEvents(ctx);
  expect(sent[0]!.data.title).toBe("Plan");
  db.exec(`UPDATE kp_teamspaces SET access = 'closed'`);
  const first = await repo.getDeliveryAttempt(ORG, attempts()[0]!.id);
  if (first.ok) await replayDeliveryAttempt(ctx, first.value, null);
  expect(sent[1]!.data.title).toBeNull();
});

it("sends one delivery to an endpoint whose subscriptions overlap", async () => {
  await endpoint(["page.*", "page.created", "*"]);
  await event("page.created");
  await dispatchNewEvents(ctx);
  expect(sent).toHaveLength(1);
});

it("is not held up by events nobody asked for", async () => {
  await endpoint(["page.created"]);
  for (let i = 0; i < 120; i++) await event("database.row.updated", ago(100 - i / 10));
  await event("page.created", ago(20));
  await dispatchNewEvents(ctx);
  expect(sent.map((s) => s.type)).toEqual(["page.created"]);
});

it("drains more than one batch in a run", async () => {
  await endpoint(["page.created"]);
  for (let i = 0; i < 70; i++) await event("page.created", ago(200 - i));
  expect((await dispatchNewEvents(ctx)).dispatched).toBe(70);
});

it("waits for an event stamped earlier but written later", async () => {
  await endpoint(["page.*"]);
  await event("page.moved", ago(1));
  await dispatchNewEvents(ctx);
  expect(sent).toHaveLength(0);
});

it("takes an event again when its subscriptions could not be read", async () => {
  await endpoint(["page.*"]);
  await event("page.created", ago(60));
  await event("page.moved", ago(50));
  let fail = true;
  const flaky: DeliveryContext = {
    ...ctx,
    webhookRepo: { ...repo, findMatchingSubscriptions: async (...a) => (fail ? ((fail = false), { ok: false, error: { kind: "internal", message: "x" } }) : repo.findMatchingSubscriptions(...a)) },
  };
  await dispatchNewEvents(flaky);
  await dispatchNewEvents(flaky);
  expect(sent.map((s) => s.type)).toEqual(["page.created", "page.moved"]);
});

it("does not wait again for an endpoint that did not answer", async () => {
  await endpoint(["page.*"], ORG, "https://slow.example.com/x");
  await endpoint(["page.*"], ORG, "https://hooks.example.com/ok");
  answer = (url) => (url.includes("slow") ? Promise.reject(new Error("This operation was aborted")) : new Response(null, { status: 200 }));
  for (let i = 0; i < 3; i++) await event("page.created", ago(60 - i));
  await dispatchNewEvents(ctx);
  expect(sent.filter((s) => s.url.includes("slow"))).toHaveLength(1);
  expect(sent.filter((s) => s.url.includes("ok"))).toHaveLength(3);
  expect(attempts().filter((a) => a.status === "retrying")).toHaveLength(3);
});

it("sends a retry once when two runs overlap", async () => {
  await endpoint(["page.*"]);
  await event("page.created");
  answer = () => new Response(null, { status: 500 });
  await dispatchNewEvents(ctx);
  due();
  await Promise.all([retryFailedDeliveries(ctx), retryFailedDeliveries(ctx)]);
  expect(sent).toHaveLength(2);
});

it("deletes an endpoint with its subscriptions and deliveries, and no one else's", async () => {
  const id = await endpoint(["page.*"]);
  await endpoint(["page.*"], ORG2);
  await event("page.created");
  await dispatchNewEvents(ctx);
  expect((await repo.deleteEndpoint(ORG, id)).ok).toBe(true);
  expect(db.prepare("SELECT org_id FROM webhooks_webhook_subscriptions").all()).toEqual([{ org_id: ORG2 }]);
  expect(attempts()).toHaveLength(0);
});

it("counts failures from when the endpoint was last turned on", async () => {
  const id = await endpoint(["page.*"]);
  await event("page.created");
  answer = () => new Response(null, { status: 500 });
  await dispatchNewEvents(ctx);
  db.prepare("UPDATE webhooks_webhook_delivery_attempts SET status = 'failed', completed_at = ?, created_at = ?").run(ago(20), ago(20));
  expect(await repo.countConsecutiveEndpointFailures(ORG, id)).toEqual({ ok: true, value: 1 });
  await repo.disableEndpoint(ORG, id, {});
  await repo.enableEndpoint(ORG, id);
  expect(await repo.countConsecutiveEndpointFailures(ORG, id)).toEqual({ ok: true, value: 0 });
});

it("sends nothing unsigned to an endpoint that has a secret, and makes a new one while it is off", async () => {
  const id = await endpoint(["page.*"]);
  const encryption = (await createEncryptionAdapter("0123456789abcdef".repeat(4)))!;
  const secretCiphertext = JSON.stringify(await encryption.encrypt("a"));
  await repo.disableEndpoint(ORG, id, {});
  expect((await repo.rotateEndpointSecret(ORG, id, { secretCiphertext, gracePeriodSeconds: 60 })).ok).toBe(true);
  db.prepare("UPDATE webhooks_webhook_endpoints SET status = 'active'").run();
  await event("page.created");
  await dispatchNewEvents(ctx);
  expect(sent).toHaveLength(0);
  expect(attempts()).toMatchObject([{ status: "retrying", reason: "signing_unavailable" }]);
});

it("answers that a subscription was deleted, and that there is none the second time", async () => {
  await endpoint(["page.*"]);
  const { id } = db.prepare("SELECT id FROM webhooks_webhook_subscriptions").get() as { id: string };
  expect((await repo.deleteSubscription(ORG, id)).ok).toBe(true);
  expect(await repo.deleteSubscription(ORG, id)).toMatchObject({ ok: false, error: { kind: "not_found" } });
});

describe("the routes", () => {
  const call = (path: string, body: unknown, env: Record<string, unknown> = {}) => {
    const answers = (data: unknown) => ({ fetch: async () => Response.json({ data }) });
    return route(
      new Request(`https://webhooks-worker/v1/organizations/org_${ORG.replace(/-/g, "")}/webhooks/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-subject-id": "usr_1", "x-actor-subject-type": "user" },
        body: JSON.stringify(body),
      }),
      {
        PLATFORM_DB: binding(db),
        MEMBERSHIP_WORKER: answers({ memberships: [{ kind: "role_assignment", role: "admin", scope: { kind: "organization", orgId: ORG } }] }),
        POLICY_WORKER: answers({ allow: true, reason: "org_admin", policyVersion: 1, derivedScope: { orgId: ORG } }),
        ENVIRONMENT: "test",
        ...env,
      } as unknown as Env,
    );
  };
  const publicId = (id: string) => `whe_${id.replace(/-/g, "")}`;

  it("subscribe only an endpoint of this workspace, and a project's events only to the project's own", async () => {
    const mine = await endpoint([]);
    const theirs = await endpoint([], ORG2);
    expect((await call("subscriptions", { endpointId: publicId(mine), eventType: "page.*" })).status).toBe(201);
    expect((await call("subscriptions", { endpointId: publicId(theirs), eventType: "page.*" })).status).toBe(422);
    expect((await call("subscriptions", { endpointId: publicId(mine), eventType: "project.*", projectId: `prj_${"2".repeat(32)}` })).status).toBe(422);
  });

  it("make no endpoint whose deliveries could not be signed", async () => {
    expect((await call("endpoints", { url: "https://hooks.example.com/a" })).status).toBe(503);
    const made = await call("endpoints", { url: "https://hooks.example.com/a" }, { SECRET_ENCRYPTION_KEY: "0123456789abcdef".repeat(4) });
    expect(made.status).toBe(201);
    expect(((await made.json()) as { data: { secret: string } }).data.secret).toMatch(/^whsec_/);
    expect((await call("endpoints", { url: "https://localhost../a" }, { SECRET_ENCRYPTION_KEY: "0123456789abcdef".repeat(4) })).status).toBe(422);
  });
});

it("a meeting's event goes to who asked for meetings, and loses its title when its page is restricted before it is sent (KX-1)", async () => {
  page(false);
  await endpoint(["meeting.notes_ready"]);
  await endpoint(["comment.*"], ORG, "https://hooks.example.com/b");
  const data = { meetingId: "mtg_1", pageId: `pg_${PAGE.replace(/-/g, "")}`, title: "Plan", runId: "enh_1" };
  await event("meeting.notes_ready", ago(60), ORG, data);
  expect(await dispatchNewEvents(ctx)).toEqual({ dispatched: 1, errors: 0 });
  db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, 'usr_1', '2026-01-01')`).run(PAGE, ORG);
  await event("meeting.notes_ready", ago(30), ORG, data);
  await dispatchNewEvents(ctx);
  expect(sent).toEqual([
    { url: "https://hooks.example.com/a", type: "meeting.notes_ready", data },
    { url: "https://hooks.example.com/a", type: "meeting.notes_ready", data: { ...data, title: null } },
  ]);
});

it.each([
  ["file.uploaded", "file", { pageId: true, name: "Plan.pdf" }, "name"],
  ["automation.updated", "automation", { databaseId: true, name: "Plan" }, "name"],
  ["import.finished", "import", { parentId: true, fileName: "plan.zip" }, "fileName"],
])("knows the page of %s by Keeper's page ids, when it is sent, tried again and replayed", async (type, subjectKind, fields, told) => {
  page(false);
  await endpoint(["*"]);
  const payload = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v === true ? `pg_${PAGE.replace(/-/g, "")}` : v]));
  const id = crypto.randomUUID();
  await events.appendEvent({ id, type, version: 1, source: "test", occurredAt: new Date(ago(30)), actorType: "user", actorId: "usr_1", orgId: ORG, subjectKind, subjectId: "subject_1", requestId: "req_1", payload });
  answer = () => new Response(null, { status: 500 });
  await dispatchNewEvents(ctx);
  db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, 'usr_1', '2026-01-01')`).run(PAGE, ORG);
  answer = () => new Response(null, { status: 200 });
  due();
  await retryFailedDeliveries(ctx);
  const first = await repo.getDeliveryAttempt(ORG, asUuid(attempts()[0]!.id));
  const stored = await events.getEventById(ORG, id);
  if (!first.ok || !stored.ok) throw new Error("not stored");
  await replayDeliveryAttempt(ctx, first.value, stored.value);
  expect(sent.map((s) => s.data[told])).toEqual([payload[told], null, null]);
});
