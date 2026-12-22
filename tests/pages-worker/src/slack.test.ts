// keeper-automation KU-6: Slack channels and the `slack` action, on a real
// schema, against a stand-in for hooks.slack.com.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqlExecutor } from "@saas/db/d1";
import { createSlackRepository } from "@saas/db/databases";
import { runDueAutomations } from "@pages-worker/automations/run";
import { openSecret } from "@pages-worker/secret-box";
import { escapeSlack, slackPayload } from "@pages-worker/slack/send";
import { BUILDER, createWorld, ORG_A, ORG_B, OUTSIDER, OWNER, READ_KEY, VIEWER, type Actor, type World } from "./harness";

let world: World;
let posts: Array<{ url: string; body: { text: string; blocks: Array<Record<string, never>> }; init: RequestInit }>;
let waits: number[];
let answer: () => Response | Promise<Response>;

// In pieces, so no scanner takes it for a real one.
const hook = (n: string) => ["https://hooks.slack.com/services", "T0TEST", "B0TEST", n].join("/");
const URL_1 = hook("firstSecretPart");
const URL_2 = hook("secondSecretPart");

const sql = <T = Record<string, unknown>>(text: string, ...params: unknown[]): T[] => world.database.db.prepare(text).all(...(params as never[])) as T[];
const env = () => world.env as unknown as Record<string, unknown>;
const run = () => sql<{ status: string; error: string | null; attempts: number; next_attempt_at: string }>(`SELECT * FROM kp_automation_runs ORDER BY created_at, id`);
const drain = (now = new Date()) => runDueAutomations(world.env, ORG_A, now);

beforeEach(() => {
  world = createWorld();
  posts = [];
  waits = [];
  answer = () => new Response("ok");
  env().KEEPER_SECRET_KEY = "ab".repeat(32);
  env().APP_ORIGIN = "https://app.example";
  env().SLEEP = async (ms: number) => void waits.push(ms);
  env().SLACK_FETCH = async (url: string, init: RequestInit) => {
    posts.push({ url, body: JSON.parse(String(init.body)), init });
    return answer();
  };
  env().IDENTITY_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      const { userIds } = JSON.parse(String(init.body)) as { userIds: string[] };
      return Response.json({ data: { users: userIds.map((id) => ({ id, email: "a@example.com", displayName: "Ada" })) } });
    },
  };
});
afterEach(() => world.close());

async function channel(name = "#ops", url = URL_1): Promise<string> {
  const res = await world.call("POST", "/slack-destinations", { body: { name, url } });
  expect([res.status, res.body.error?.details]).toEqual([201, undefined]);
  return res.body.data.destination.id;
}
const channels = async (actor: Actor = OWNER) => (await world.call("GET", "/slack-destinations", { actor })).body.data.destinations as Array<{ id: string; enabled: boolean; disabledReason: string | null; lastUsedAt: string | null }>;

async function database(): Promise<string> {
  return (await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks" } })).body.data.page.id;
}
const automate = (db: string, actions: unknown[], actor: Actor = OWNER) =>
  world.call("POST", `/databases/${db}/automations`, { actor, body: { name: "Tell Slack", triggers: [{ type: "row.created" }], actions } });
const add = async (db: string, title: string) => expect((await world.call("POST", `/databases/${db}/rows`, { body: { title } })).status).toBe(201);

describe("the channels", () => {
  test("the URL is encrypted where it is stored and in no answer, event or log", async () => {
    const logged: string[] = [];
    const real = { ...console };
    for (const m of ["log", "warn", "error"] as const) console[m] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    const id = await channel();
    const answers = [
      await world.call("GET", "/slack-destinations"),
      await world.call("PATCH", `/slack-destinations/${id}`, { body: { name: "#alerts", url: URL_2 } }),
      await world.call("POST", `/slack-destinations/${id}/test`),
    ];
    answer = () => Promise.reject(new Error(`could not reach ${URL_2}`));
    answers.push(await world.call("POST", `/slack-destinations/${id}/test`));
    answers.push(await world.call("PATCH", `/slack-destinations/${id}`, { body: { url: "https://evil.example/services/T1/B1/leak" } }));
    Object.assign(console, real);
    const everything = JSON.stringify([answers.map((a) => a.body), logged, sql(`SELECT * FROM kp_slack_destinations`), sql(`SELECT * FROM events_event_log`), sql(`SELECT * FROM events_audit_entries`)]);
    expect(everything).not.toMatch(/SecretPart|hooks\.slack\.com\/services\/T0TEST/);
    expect(everything).toContain("#alerts");
    expect(posts.map((p) => p.url)).toEqual([URL_2, URL_2]);

    // Bound to its row: the same text elsewhere does not open.
    const sealed = String(sql(`SELECT url_enc AS u FROM kp_slack_destinations`)[0]!.u);
    expect(await openSecret(world.env, `slack:${ORG_A}:${id}`, sealed)).toBe(URL_2);
    await expect(openSecret(world.env, `slack:${ORG_B}:${id}`, sealed)).rejects.toThrow();
  });

  test("only Slack's incoming webhooks are taken, and only with a key to encrypt them", async () => {
    for (const url of ["https://evil.example/services/T1/B1/x", "http://hooks.slack.com/services/T1/B1/x", "https://hooks.slack.com@evil.example/services/T1/B1/x", "https://hooks.slack.com/workflows/T1/B1/x", undefined]) {
      expect((await world.call("POST", "/slack-destinations", { body: { name: "#ops", url } })).status).toBe(422);
    }
    expect((await world.call("POST", "/slack-destinations", { body: { name: " ", url: URL_1 } })).status).toBe(422);
    for (const key of [undefined, "short", "zz".repeat(32)]) {
      env().KEEPER_SECRET_KEY = key;
      expect((await world.call("POST", "/slack-destinations", { body: { name: "#ops", url: URL_1 } })).status).toBe(503);
    }
    expect(sql(`SELECT id FROM kp_slack_destinations`)).toHaveLength(0);
  });

  test("owners and admins manage them; other members only see that they are there", async () => {
    const id = await channel();
    for (const actor of [BUILDER, VIEWER, READ_KEY]) {
      expect(await channels(actor)).toHaveLength(1);
      expect((await world.call("POST", "/slack-destinations", { actor, body: { name: "x", url: URL_1 } })).status).toBe(404);
      expect((await world.call("PATCH", `/slack-destinations/${id}`, { actor, body: { name: "x" } })).status).toBe(404);
      expect((await world.call("DELETE", `/slack-destinations/${id}`, { actor })).status).toBe(404);
      expect((await world.call("POST", `/slack-destinations/${id}/test`, { actor })).status).toBe(404);
    }
    expect((await world.call("GET", "/slack-destinations", { actor: OUTSIDER })).status).toBe(404);
    // An agent the owner connected is not the owner.
    const agent = await world.call("POST", "/agent-connections", { body: { name: "Bot", access: "write" } });
    expect(agent.status).toBe(201);
    const headers = { "x-agent-connection-id": agent.body.data.connection.id as string };
    expect((await world.call("GET", "/slack-destinations", { headers })).status).toBe(404);
    expect((await world.call("DELETE", `/slack-destinations/${id}`, { headers })).status).toBe(404);
    expect(posts).toHaveLength(0);
    expect((await world.call("DELETE", `/slack-destinations/${id}`)).status).toBe(200);
    expect(await channels()).toEqual([]);
  });
});

describe("posting", () => {
  test("an automation posts when a row is added, with a link; nobody can call a channel through a row", async () => {
    const id = await channel();
    const db = await database();
    expect((await automate(db, [{ type: "slack", destinationId: id, message: "New: {{row.title}} by {{actor.name}}" }])).status).toBe(201);
    await add(db, "<!channel> & <https://evil.example|here>");
    await drain();
    expect(run()[0]).toMatchObject({ status: "succeeded", error: null });
    expect(posts).toHaveLength(1);
    const { url, body, init } = posts[0]!;
    expect(url).toBe(URL_1);
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(body.text).toBe("New: &lt;!channel&gt; &amp; &lt;https://evil.example|here&gt; by Ada");
    expect(body.blocks[0]).toEqual({ type: "section", text: { type: "plain_text", text: "New: <!channel> & <https://evil.example|here> by Ada", emoji: true } });
    expect((await channels())[0]!.lastUsedAt).not.toBeNull();
  });

  test("the link under it can't be broken out of", () => {
    const { blocks } = slackPayload({ text: "x".repeat(5000), link: { url: "https://app.example/w/a/p/pg_1", title: `a> <!here>\n${"t".repeat(300)}` } }) as { blocks: Array<{ text?: { text: string }; elements?: Array<{ text: string; verbatim: boolean }> }> };
    expect(blocks[0]!.text!.text.length).toBeLessThanOrEqual(3000);
    const link = blocks[1]!.elements![0]!;
    expect(link.verbatim).toBe(true);
    expect(link.text).toMatch(/^<https:\/\/app\.example\/w\/a\/p\/pg_1\|a&gt; &lt;!here&gt; t+…>$/);
    expect(escapeSlack("a&<b>")).toBe("a&amp;&lt;b&gt;");
  });

  test("a message a second for one channel, each channel on its own", async () => {
    const [a, b] = [await channel("#a"), await channel("#b", URL_2)];
    const db = await database();
    await automate(db, [
      { type: "slack", destinationId: a, message: "1" },
      { type: "slack", destinationId: b, message: "2" },
      { type: "slack", destinationId: a, message: "3" },
      { type: "slack", destinationId: a, message: "4" },
    ]);
    await add(db, "One");
    await drain();
    expect(posts.map((p) => p.body.text)).toEqual(["1", "2", "3", "4"]);
    // The clock stands still for the stand-in's wait, so the second one waits for both.
    expect(waits).toHaveLength(2);
    expect(waits[0]!).toBeGreaterThan(500);
    expect(waits[1]!).toBeGreaterThan(waits[0]! + 500);
  });

  test("404 and 410 turn the channel off with the reason, and what waits is skipped", async () => {
    for (const [code, reason] of [[404, "webhook_removed"], [410, "channel_archived"]] as const) {
      const id = await channel(`#${code}`);
      const db = await database();
      await automate(db, [{ type: "slack", destinationId: id, message: "x" }]);
      await add(db, "One");
      await add(db, "Two");
      answer = () => new Response("no_service", { status: code });
      const before = posts.length;
      await drain();
      // The second did not ask Slack again.
      expect(posts.length).toBe(before + 1);
      expect((await channels()).find((c) => c.id === id)).toMatchObject({ enabled: false, disabledReason: reason });
      expect(run().slice(-2).map((r) => [r.status, r.attempts])).toEqual([["failed", 1], ["skipped", 1]]);
      expect(sql(`SELECT id FROM events_event_log WHERE type = 'slack.channel_turned_off' AND subject_id = ?`, id)).toHaveLength(1);
      expect((await automate(db, [{ type: "slack", destinationId: id, message: "x" }])).status).toBe(422);
      // A test that arrives turns it on again.
      answer = () => new Response("ok");
      expect((await world.call("POST", `/slack-destinations/${id}/test`)).body.data).toMatchObject({ sent: true, problem: null, destination: { enabled: true, disabledReason: null } });
    }
  });

  test("a refusal about the old URL does not turn off the new one", async () => {
    const id = await channel();
    const repo = createSlackRepository(createSqlExecutor(world.env.PLATFORM_DB!));
    const old = (await repo.get(ORG_A, id))!.urlEnc;
    await world.call("PATCH", `/slack-destinations/${id}`, { body: { url: URL_2 } });
    expect(await repo.disable(ORG_A, id, old, "webhook_removed", new Date().toISOString())).toBe(false);
    expect((await channels())[0]!.enabled).toBe(true);
  });

  test("other failures are tried again; Slack's wait is kept to, and costs no more than one attempt", async () => {
    const id = await channel();
    const db = await database();
    await automate(db, [{ type: "slack", destinationId: id, message: "x" }]);
    await add(db, "One");
    answer = () => new Response("slow down", { status: 429, headers: { "retry-after": "120" } });
    await drain();
    expect(run()[0]).toMatchObject({ status: "queued", attempts: 1, error: "Slack: Slack asked to wait" });
    // A minute on, Slack's two minutes are not up: it waits its turn, later than now, and is not a failure.
    answer = () => new Response("ok");
    await drain(new Date(Date.now() + 61_000));
    expect(posts).toHaveLength(1);
    expect(run()[0]).toMatchObject({ status: "queued", attempts: 1 });
    expect(Date.parse(run()[0]!.next_attempt_at)).toBeGreaterThan(Date.now() + 1000);
    expect((await world.call("POST", `/slack-destinations/${id}/test`)).status).toBe(429);

    world.database.db.exec(`UPDATE kp_slack_destinations SET next_send_ms = 0`);
    await drain(new Date(Date.now() + 3_600_000));
    expect(run()[0]).toMatchObject({ status: "succeeded" });

    for (const status of [302, 500]) {
      await add(db, `S${status}`);
      answer = () => new Response("Location gone", { status, headers: { location: "https://evil.example/" } });
      await drain();
      expect(run().at(-1)).toMatchObject({ status: "queued", error: `Slack: Slack answered ${status}` });
    }
    expect(new Set(posts.map((p) => p.url))).toEqual(new Set([URL_1]));
  });

  test("another workspace's channel is no channel; a removed one says so", async () => {
    const db = await database();
    const id = await channel();
    world.database.db.prepare(`UPDATE kp_slack_destinations SET org_id = ?`).run(ORG_B);
    expect((await automate(db, [{ type: "slack", destinationId: id, message: "x" }])).status).toBe(422);
    world.database.db.prepare(`UPDATE kp_slack_destinations SET org_id = ?`).run(ORG_A);
    expect((await automate(db, [{ type: "slack", destinationId: id, message: "x" }], BUILDER)).status).toBe(201);
    await add(db, "One");
    await world.call("DELETE", `/slack-destinations/${id}`);
    await drain();
    expect(run()[0]).toMatchObject({ status: "skipped", error: "Slack: the channel was removed from Settings" });
    expect(posts).toHaveLength(0);
  });
});

describe("after the review", () => {
  test("a message that comes out empty says which row instead", async () => {
    const id = await channel();
    const db = await database();
    expect((await automate(db, [{ type: "slack", destinationId: id, message: "{{prop:Renamed since}}" }])).status).toBe(201);
    await add(db, "Ship it");
    await drain();
    expect(posts[0]!.body.text).toBe("Ship it");
    expect(posts[0]!.body.blocks[0]).toMatchObject({ text: { text: "Ship it" } });
    expect(run()[0]!.status).toBe("succeeded");
  });

  test("a message Slack refuses is not sent again", async () => {
    const id = await channel();
    const db = await database();
    await automate(db, [{ type: "slack", destinationId: id, message: "x" }]);
    for (const [status, after] of [[400, "failed"], [403, "failed"], [408, "queued"]] as const) {
      await add(db, `S${status}`);
      answer = () => new Response("invalid_payload", { status });
      await drain();
      expect(run().at(-1)).toMatchObject({ status: after, attempts: 1 });
    }
  });

  test("a run behind Slack's wait comes back when it is over, without reading its row", async () => {
    const id = await channel();
    const db = await database();
    await automate(db, [{ type: "slack", destinationId: id, message: "x" }]);
    await add(db, "One");
    const until = Date.now() + 200_000;
    world.database.db.exec(`UPDATE kp_slack_destinations SET next_send_ms = ${until}`);
    await drain();
    expect(run()[0]).toMatchObject({ status: "queued" });
    expect(Math.abs(Date.parse(run()[0]!.next_attempt_at) - until)).toBeLessThan(5_000);
  });

  test("a new URL does not wait for the old one's sake", async () => {
    const id = await channel();
    const repo = createSlackRepository(createSqlExecutor(world.env.PLATFORM_DB!));
    const old = (await repo.get(ORG_A, id))!.urlEnc;
    await repo.holdUntil(ORG_A, id, old, Date.now() + 300_000);
    await world.call("PATCH", `/slack-destinations/${id}`, { body: { name: "#still" } });
    expect((await repo.get(ORG_A, id))!.nextSendMs).toBeGreaterThan(Date.now());
    await world.call("PATCH", `/slack-destinations/${id}`, { body: { url: URL_2 } });
    // The old URL's answer, arriving late.
    await repo.holdUntil(ORG_A, id, old, Date.now() + 300_000);
    expect((await world.call("POST", `/slack-destinations/${id}/test`)).body.data).toMatchObject({ sent: true });
  });

  test("a channel changed or removed while a message waits its turn", async () => {
    const id = await channel();
    const test = () => world.call("POST", `/slack-destinations/${id}/test`);
    await test();
    env().SLEEP = async () => void (await world.call("PATCH", `/slack-destinations/${id}`, { body: { url: URL_2 } }));
    await test();
    expect(posts.map((p) => p.url)).toEqual([URL_1, URL_2]);
    world.database.db.exec(`UPDATE kp_slack_destinations SET next_send_ms = ${Date.now() + 1000}`);
    env().SLEEP = async () => void (await world.call("DELETE", `/slack-destinations/${id}`));
    await test();
    expect(posts).toHaveLength(2);
  });

  test("a message that arrived is not sent again because its record failed", async () => {
    const id = await channel();
    const db = await database();
    await automate(db, [{ type: "slack", destinationId: id, message: "x" }]);
    await add(db, "One");
    world.database.db.exec(`CREATE TRIGGER no_record BEFORE UPDATE OF last_used_at ON kp_slack_destinations BEGIN SELECT RAISE(ABORT, 'down'); END`);
    await drain();
    expect(run()[0]).toMatchObject({ status: "succeeded" });
    expect(posts).toHaveLength(1);
  });

  test("a URL pasted as the name is refused: a name is shown to everyone", async () => {
    expect((await world.call("POST", "/slack-destinations", { body: { name: URL_1, url: URL_1 } })).status).toBe(422);
    const id = await channel();
    expect((await world.call("PATCH", `/slack-destinations/${id}`, { body: { name: URL_1.slice(8) } })).status).toBe(422);
  });

  test("the deploy makes the key for its own environment only, and nothing else can set it", () => {
    const yaml = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps/pages-worker/component.yaml"), "utf8");
    const step = yaml.slice(yaml.indexOf("# KU-6: made once"), yaml.indexOf("migrationCommand:"));
    expect(step).toContain('stage|prod) envs="$ORUN_ENVIRONMENT"');
    expect(step).toContain("exit 1");
    expect(yaml).not.toMatch(/runtimeSecrets:.*KEEPER_SECRET_KEY/);
    expect(yaml).not.toMatch(/KEEPER_SECRET_KEY: "secret:/);
  });
});
