// keeper-automation KU-7: pull requests in rows, on a real schema, against a
// stand-in for integrations-worker.

import { GITHUB_PULL_REQUEST_PATH, GITHUB_PULL_REQUESTS_CHANGED_PATH, githubPullRequest, type GithubPullRequestFacts } from "@saas/contracts/github";
import { checkDueLinks } from "@pages-worker/github/links";
import { runDueAutomations } from "@pages-worker/automations/run";
import { route } from "@pages-worker/router";
import { WorkspaceScheduler, wakeGithub, type SchedulerState } from "@pages-worker/scheduler";
import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { BUILDER, createWorld, ORG_A, ORG_B, OUTSIDER, OWNER, type Actor, type World } from "./harness";

let world: World;
let asked: Array<{ orgId: string; repo: string; number: number }>;
/** What GitHub says of each: null is not there or not seen, "down" is no answer. */
let github: Map<string, Partial<GithubPullRequestFacts> | null | "down">;

const sql = <T = Record<string, unknown>>(text: string, ...params: unknown[]): T[] => world.database.db.prepare(text).all(...(params as never[])) as T[];
const env = () => world.env as unknown as Record<string, unknown>;
const links = () => sql<{ row_id: string; state: string | null; next_check_at: string | null; attempts: number; quiet: number; title: string | null }>(`SELECT * FROM kp_github_links ORDER BY rowid`);
const runs = () => sql<{ status: string; trigger_snapshot: string; error: string | null }>(`SELECT * FROM kp_automation_runs ORDER BY created_at, id`);
const check = (later = 0) => checkDueLinks(world.env, ORG_A, new Date(Date.now() + later));
const PR = "https://github.com/Acme/Store/pull/7";
const MINUTE = 60_000;

beforeEach(() => {
  world = createWorld();
  asked = [];
  github = new Map([["acme/store#7", { title: "Add a cart", state: "open", checks: "pending", headSha: "a".repeat(40) }]]);
  env().INTEGRATIONS_WORKER = {
    fetch: async (url: string, init: RequestInit) => {
      expect(url).toBe(`https://integrations.internal${GITHUB_PULL_REQUEST_PATH}`);
      expect(new Headers(init.headers).get("x-internal-caller")).toBe("pages-worker");
      const body = JSON.parse(String(init.body)) as { orgId: string; repo: string; number: number };
      asked.push(body);
      const facts = github.get(`${body.repo}#${body.number}`);
      if (facts === "down") return new Response("{}", { status: 503 });
      return Response.json({ data: { pullRequest: facts ? { ...body, checks: null, headSha: "b".repeat(40), title: "x", state: "open", ...facts } : null } });
    },
  };
  env().IDENTITY_WORKER = { fetch: async () => Response.json({ data: { users: [] } }) };
});
afterEach(() => world.close());

async function database(actor: Actor = OWNER): Promise<{ db: string; url: string; status: string; done: string }> {
  const db = (await world.call("POST", "/pages", { actor, body: { kind: "database", title: "Tasks" } })).body.data.page.id as string;
  const url = (await world.call("POST", `/databases/${db}/properties`, { actor, body: { name: "PR", type: "url" } })).body.data.property.id as string;
  const { properties } = (await world.call("GET", `/databases/${db}`, { actor })).body.data.database as { properties: Array<{ id: string; type: string; config: { options?: Array<{ id: string; group?: string }> } }> };
  const status = properties.find((p) => p.type === "status")!;
  return { db, url, status: status.id, done: status.config.options!.find((o) => o.group === "Complete")!.id };
}
async function add(d: { db: string; url: string }, url: string, actor: Actor = OWNER): Promise<string> {
  const res = await world.call("POST", `/databases/${d.db}/rows`, { actor, body: { title: "Cart", values: { [d.url]: url } } });
  expect(res.status).toBe(201);
  return res.body.data.page.id;
}
const rowsOf = async (db: string) => (await world.call("POST", `/databases/${db}/query`, { body: {} })).body.data.rows as Array<{ id: string; values: Record<string, unknown>; github?: Record<string, unknown> }>;
const set = (row: string, values: Record<string, unknown>, opts: { actor?: Actor; headers?: Record<string, string> } = {}) => world.call("PATCH", `/pages/${row}/values`, { ...opts, body: values });
const tell = (body: unknown, caller = "integrations-worker", host = "pages.internal") =>
  route(new Request(`https://${host}${GITHUB_PULL_REQUESTS_CHANGED_PATH}`, { method: "POST", headers: { "content-type": "application/json", "x-internal-caller": caller }, body: JSON.stringify(body) }), world.env);
const automate = (d: { db: string; status: string; done: string }, to?: string) =>
  world.call("POST", `/databases/${d.db}/automations`, {
    body: { name: "Merged", triggers: [{ type: "property.changed", propertyId: "github.state", ...(to ? { to } : {}) }], actions: [{ type: "set_values", values: { [d.status]: d.done } }] },
  });

test("which URLs are pull requests", () => {
  expect(githubPullRequest(PR)).toEqual({ repo: "acme/store", number: 7 });
  for (const url of [`${PR}/files`, `${PR}?w=1`, `${PR}#issuecomment-1`, "https://www.github.com/acme/store/pull/7"]) expect(githubPullRequest(url)).toEqual({ repo: "acme/store", number: 7 });
  for (const url of [
    "http://github.com/a/b/pull/7", "https://github.com.evil.example/a/b/pull/7", "https://evil.example/github.com/a/b/pull/7", "https://github.com/a/../pull/7",
    "https://github.com/a/b/pull/0", "https://github.com/a/b/pull/7x", "https://github.com/a/b/issues/7", "https://github.com/a/b%2Fc/pull/7", "https://github.com@evil.example/a/b/pull/7", null, 7,
  ]) expect(githubPullRequest(url)).toBeNull();
});

describe("a pull request's URL in a row", () => {
  test("is looked up, and the row says what it is like", async () => {
    const d = await database();
    await add(d, PR);
    expect((await rowsOf(d.db))[0]!.github).toBeUndefined();
    await check();
    expect(asked).toEqual([{ orgId: ORG_A, repo: "acme/store", number: 7 }]);
    expect((await rowsOf(d.db))[0]!.github).toEqual({ [d.url]: { number: 7, title: "Add a cart", state: "open", checks: "pending" } });
    // Answered: not asked again until something changes.
    await check(60 * MINUTE);
    expect(asked).toHaveLength(1);
  });

  test("one the GitHub App can't see stays a plain link", async () => {
    github.set("acme/store#7", null);
    const d = await database();
    await automate(d);
    await add(d, PR);
    await check();
    const row = (await rowsOf(d.db))[0]!;
    expect(row.github).toBeUndefined();
    expect(row.values[d.url]).toBe(PR);
    expect(links()[0]).toMatchObject({ state: null, next_check_at: null });
    expect(runs()).toHaveLength(0);
  });

  test("another URL, or none, forgets it; the same one written again does not", async () => {
    const d = await database();
    const row = await add(d, PR);
    await check();
    await set(row, { [d.url]: `${PR}/files` });
    expect(links()[0]).toMatchObject({ state: "open", next_check_at: null });
    await set(row, { [d.url]: "https://github.com/acme/store/pull/8" });
    expect(links()[0]).toMatchObject({ state: null, title: null });
    await set(row, { [d.url]: "https://example.com" });
    expect(links()).toHaveLength(0);
    await set(row, { [d.url]: PR });
    await world.call("DELETE", `/databases/${d.db}/properties/${d.url}`);
    expect(links()).toHaveLength(0);
  });

  test("GitHub not answering is tried again after 1, 5 and 30 minutes, then left to the daily look", async () => {
    github.set("acme/store#7", "down");
    const d = await database();
    await add(d, PR);
    for (const wait of [0, 2, 8, 40, 100]) await check(wait * MINUTE);
    expect(asked).toHaveLength(4);
    expect(links()[0]).toMatchObject({ next_check_at: null, attempts: 4 });
    expect(await wakeGithub(world.env, new Date())).toBe(1);
    github.set("acme/store#7", { title: "Back" });
    await check(MINUTE);
    expect(links()[0]).toMatchObject({ title: "Back", attempts: 0 });
  });

  test("the daily look asks about open ones only", async () => {
    const d = await database();
    github.set("acme/store#8", { state: "merged" });
    await add(d, PR);
    await add(d, "https://github.com/acme/store/pull/8");
    await check();
    expect(await wakeGithub(world.env, new Date())).toBe(0);
    asked = [];
    const tomorrow = 24 * 60 * MINUTE;
    expect(await wakeGithub(world.env, new Date(Date.now() + tomorrow))).toBe(1);
    await check(tomorrow);
    expect(asked.map((a) => a.number)).toEqual([7]);
  });

  test("only for people of the workspace: a guest's URL and a public form's are plain links", async () => {
    const d = await database();
    const row = await add(d, "https://example.com");
    expect((await world.call("PUT", `/pages/${d.db}/grants`, { body: { principal: { email: "guest@example.com" }, role: "edit" } })).status).toBe(200);
    const guest = { actor: OUTSIDER, headers: { "x-actor-email": "guest@example.com" } };
    expect((await set(row, { [d.url]: PR }, guest)).status).toBe(200);
    expect(links()).toHaveLength(0);

    const form = { title: "F", access: "public", closedAt: null, confirmation: "", description: "", questions: [{ propertyId: "title", label: "T", help: "", required: true }, { propertyId: d.url, label: "PR", help: "", required: false }] };
    const view = (await world.call("POST", `/databases/${d.db}/views`, { body: { name: "Form", type: "form", config: { form } } })).body.data.view.id as string;
    const { slug } = (await world.call("PUT", `/databases/${d.db}/views/${view}/form-link`)).body.data as { slug: string };
    const sent = await route(new Request(`https://pages.internal/v1/internal/pages/forms/${slug}/submissions`, { method: "POST", headers: { "content-type": "application/json", "x-internal-caller": "api-edge" }, body: JSON.stringify({ answers: { title: "x", [d.url]: PR } }) }), world.env);
    expect(sent.status).toBe(201);
    expect(links()).toHaveLength(0);

    // A member's stays when a guest saves the row with the same URL.
    await set(row, { [d.url]: "https://example.com" });
    await set(row, { [d.url]: PR });
    await check();
    await set(row, { [d.url]: PR }, guest);
    expect(links()[0]).toMatchObject({ state: "open" });
    // Another number is not theirs to ask about.
    await set(row, { [d.url]: "https://github.com/acme/store/pull/8" }, guest);
    expect(links()).toHaveLength(0);
  });

  test("a purged row's goes with it", async () => {
    const d = await database();
    const row = await add(d, PR);
    expect((await world.call("DELETE", `/pages/${row}`)).status).toBe(200);
    world.database.db.exec(`UPDATE kp_pages SET trashed_at = '2020-01-01T00:00:00.000Z' WHERE trashed_at IS NOT NULL`);
    expect(await purgeExpiredTrash(world.env)).toMatchObject({ purged: 1 });
    expect(links()).toHaveLength(0);
  });
});

describe("GitHub's word of a change", () => {
  test("is taken from integrations-worker only", async () => {
    const body = { orgId: ORG_A, repo: "acme/store", numbers: [7] };
    expect((await tell(body, "api-edge")).status).toBe(404);
    expect((await tell(body, "integrations-worker", "api.example.com")).status).toBe(404);
    for (const bad of [{ ...body, orgId: "x" }, { ...body, repo: "acme" }, { ...body, repo: "Acme/Store" }, { ...body, numbers: ["7"] }, { ...body, headSha: "zz" }]) expect((await tell(bad)).status).toBe(422);
    expect((await tell(body)).status).toBe(200);
  });

  test("has the pull request asked about again, in that workspace only, by number or by commit", async () => {
    const d = await database();
    await add(d, PR);
    await check();
    github.set("acme/store#7", { title: "Add a cart", state: "merged" });
    await tell({ orgId: ORG_B, repo: "acme/store", numbers: [7] });
    await tell({ orgId: ORG_A, repo: "acme/other", numbers: [7] });
    await check(MINUTE);
    expect(asked).toHaveLength(1);
    await tell({ orgId: ORG_A, repo: "acme/store", numbers: [7] });
    await check(MINUTE);
    expect((await rowsOf(d.db))[0]!.github![d.url]).toMatchObject({ state: "merged" });
    await tell({ orgId: ORG_A, repo: "acme/store", numbers: [], headSha: "b".repeat(40) });
    await check(MINUTE);
    expect(asked).toHaveLength(3);
  });

  test("that comes while GitHub is being asked is not lost", async () => {
    const d = await database();
    await add(d, PR);
    const inner = env().INTEGRATIONS_WORKER as { fetch: (u: string, i: RequestInit) => Promise<Response> };
    env().INTEGRATIONS_WORKER = { fetch: async (u: string, i: RequestInit) => (await tell({ orgId: ORG_A, repo: "acme/store", numbers: [7] }), inner.fetch(u, i)) };
    await check();
    expect(links()[0]).toMatchObject({ state: "open" });
    expect(links()[0]!.next_check_at).not.toBeNull();
  });
});

describe("an automation on the pull request's state", () => {
  test("sets Status to Done when it is merged, once", async () => {
    const d = await database();
    expect((await automate(d, "merged")).status).toBe(201);
    const row = await add(d, PR);
    await check();
    expect(runs()).toHaveLength(0);
    github.set("acme/store#7", { state: "merged" });
    for (let i = 0; i < 2; i++) {
      await tell({ orgId: ORG_A, repo: "acme/store", numbers: [7] });
      await check(MINUTE);
    }
    expect(runs()).toHaveLength(1);
    expect(JSON.parse(runs()[0]!.trigger_snapshot)).toEqual({ actor: "github", changes: [{ propertyId: "github.state", from: "open", to: "merged" }] });
    await runDueAutomations(world.env, ORG_A, new Date());
    expect(runs()[0]).toMatchObject({ status: "succeeded", error: null });
    expect((await rowsOf(d.db)).find((r) => r.id === row)!.values[d.status]).toBe(d.done);
  });

  test("its message can say what it became, and that GitHub did it", async () => {
    const d = await database();
    const made = await world.call("POST", `/databases/${d.db}/automations`, {
      body: { name: "Tell", triggers: [{ type: "property.changed", propertyId: "github.state" }], actions: [{ type: "notify", to: { userIds: [OWNER.subjectId] }, message: "{{row.title}}: {{trigger.old}} to {{trigger.new}} by {{actor.name}}" }] },
    });
    expect(made.status).toBe(201);
    env().IDENTITY_WORKER = { fetch: async () => Response.json({ data: { users: [{ id: OWNER.subjectId, email: "o@example.com", displayName: "O" }] } }) };
    await add(d, PR);
    await check();
    github.set("acme/store#7", { state: "closed" });
    await tell({ orgId: ORG_A, repo: "acme/store", numbers: [7] });
    await check(MINUTE);
    await runDueAutomations(world.env, ORG_A, new Date());
    expect(runs().map((r) => r.error)).toEqual([null, null]);
    expect(sql(`SELECT message FROM kp_inbox_items WHERE kind = 'automation'`).map((r) => r.message)).toContain("Cart: open to closed by GitHub");
  });

  test("a copy, and what an automation wrote, set nothing off the first time", async () => {
    const d = await database();
    await automate(d);
    const setter = await world.call("POST", `/databases/${d.db}/automations`, { body: { name: "Link", triggers: [{ type: "row.created" }], actions: [{ type: "set_values", values: { [d.url]: PR } }] } });
    expect(setter.status).toBe(201);
    await world.call("POST", `/databases/${d.db}/rows`, { body: { title: "Empty" } });
    await runDueAutomations(world.env, ORG_A, new Date());
    expect(links()[0]).toMatchObject({ quiet: 1 });
    await check();
    expect(links()[0]).toMatchObject({ quiet: 0, state: "open" });
    expect(runs()).toHaveLength(1);

    await world.call("PUT", `/pages/${d.db}/template`, { body: {} });
    const used = await world.call("POST", `/templates/${d.db}/use`, { body: {} });
    expect(used.status).toBe(201);
    expect(links().at(-1)).toMatchObject({ quiet: 1 });
    expect(links()).toHaveLength(2);
  });

  test("a row that points elsewhere by the time GitHub answers is left alone", async () => {
    const d = await database();
    await automate(d);
    const row = await add(d, PR);
    const inner = env().INTEGRATIONS_WORKER as { fetch: (u: string, i: RequestInit) => Promise<Response> };
    env().INTEGRATIONS_WORKER = {
      fetch: async (u: string, i: RequestInit) => {
        if (asked.length === 0) await set(row, { [d.url]: "https://github.com/acme/store/pull/8" });
        return inner.fetch(u, i);
      },
    };
    await check();
    expect(links()[0]).toMatchObject({ state: null, title: null });
    expect(runs()).toHaveLength(0);
  });

  test("needs a URL property, and a state there is", async () => {
    const db = (await world.call("POST", "/pages", { body: { kind: "database", title: "None" } })).body.data.page.id as string;
    const d = await database(BUILDER);
    expect((await automate({ ...d, db })).status).toBe(422);
    expect((await automate(d, "reviewed")).status).toBe(422);
    expect((await automate(d, "draft")).status).toBe(201);
  });
});

test("the workspace's scheduler sets its alarm for a link, and asks at it", async () => {
  const alarms: number[] = [];
  const kept = new Map<string, unknown>();
  const state: SchedulerState = {
    storage: { get: async <T,>(k: string) => kept.get(k) as T | undefined, put: async (k, v) => void kept.set(k, v), setAlarm: async (t) => void alarms.push(Number(t)), deleteAlarm: async () => void alarms.push(-1) },
  };
  const scheduler = new WorkspaceScheduler(state, world.env);
  env().SCHEDULER = { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, i: RequestInit) => scheduler.fetch(new Request(u, i)) }) };
  const d = await database();
  await automate(d, "open");
  await add(d, PR);
  await new Promise((done) => setTimeout(done, 20));
  expect(alarms.at(-1)).toBeGreaterThan(Date.now());
  await scheduler.alarm();
  expect(links()[0]).toMatchObject({ state: "open" });
  // What it set off ran in the same alarm.
  expect(runs()[0]).toMatchObject({ status: "succeeded" });
  expect(alarms.at(-1)).toBe(-1);
});
