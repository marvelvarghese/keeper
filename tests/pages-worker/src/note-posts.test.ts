// keeper-followup KX-6: a meeting's notes posted to a Slack channel, on the
// real schema and access rules, against a stand-in for hooks.slack.com.

import { createSqlExecutor, executeBatch } from "@saas/db/d1";
import { queueNotePosts, STUCK_ERROR, workspacesWithOverduePosts } from "@saas/db/databases";
import { WorkspaceScheduler } from "@pages-worker/scheduler";
import { notePoints, runDueNotePosts } from "@pages-worker/slack/notes";
import { AGENT, BUILDER, createWorld, ORG_A, ORG_B, OUTSIDER, OWNER, OWNER_KEY, pageUuid, VIEWER, type Actor, type World } from "./harness";

let world: World;
let posts: Array<{ url: string; text: string; link: string }>;
let answer: () => Response | Promise<Response>;
let identity: () => Response;

const hook = (n: string) => ["https://hooks.slack.com/services", "T0TEST", "B0TEST", n].join("/");
const sql = <T = Record<string, unknown>>(text: string, ...params: unknown[]): T[] => world.database.db.prepare(text).all(...(params as never[])) as T[];
const exec = (text: string, ...params: unknown[]) => world.database.db.prepare(text).run(...(params as never[]));
const env = () => world.env as unknown as Record<string, unknown>;
interface Post { id: string; status: string; error: string | null; attempts: number; next_attempt_at: string; page_id: string }
const queue = () => sql<Post>(`SELECT * FROM kx_note_posts ORDER BY created_at, rowid`);
const drain = (now = new Date()) => runDueNotePosts(world.env, ORG_A, now);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

beforeEach(() => {
  world = createWorld();
  posts = [];
  answer = () => new Response("ok");
  identity = () => Response.json({ data: { users: [BUILDER, OWNER].map((a) => ({ id: a.subjectId, email: "a@example.com", displayName: "Ada" })) } });
  env().KEEPER_SECRET_KEY = "ab".repeat(32);
  env().APP_ORIGIN = "https://app.example/";
  env().SLEEP = async () => undefined;
  env().SLACK_FETCH = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { blocks: Array<{ text?: { text: string }; elements?: Array<{ text: string }> }> };
    posts.push({ url, text: body.blocks[0]!.text!.text, link: body.blocks[1]!.elements![0]!.text });
    return answer();
  };
  env().IDENTITY_WORKER = { fetch: async () => identity() };
  const membership = world.env.MEMBERSHIP_WORKER!;
  env().MEMBERSHIP_WORKER = {
    fetch: (url: string, init?: RequestInit) => (init?.method === "GET" ? Promise.resolve(Response.json({ data: { organization: { slug: "acme" } } })) : membership.fetch(url, init)),
  };
});
afterEach(() => world.close());

async function channel(name = "#team", url = hook("one")): Promise<string> {
  const res = await world.call("POST", "/slack-destinations", { body: { name, url } });
  expect(res.status).toBe(201);
  return res.body.data.destination.id as string;
}
async function teamspace(access: "open" | "closed" | "private" = "open", actor: Actor = BUILDER): Promise<string> {
  const res = await world.call("POST", "/teamspaces", { actor, body: { name: "Sales", access } });
  expect(res.status).toBe(201);
  return res.body.data.teamspace.id as string;
}
const line = (type: string, text: string, props: Record<string, unknown> = {}) => ({ type, props, content: [{ type: "text", text, styles: {} }] });
const NOTES = [
  line("bulletListItem", "ask about the salary"),
  line("heading", "Enhanced notes", { level: 1 }),
  line("heading", "Summary", { level: 2 }),
  line("paragraph", "They met."),
  line("heading", "Decisions", { level: 2 }),
  line("bulletListItem", "Ship on Friday 12:31"),
  line("heading", "Action items", { level: 2 }),
  line("bulletListItem", "Ana — write the note 1:02"),
  line("heading", "Pricing", { level: 2 }),
  ...["one", "two", "three", "four"].map((t) => line("bulletListItem", `Point ${t}`)),
];
let n = 0;
/** A meeting whose notes are being written; `finish` is what ends that. */
async function meeting(opts: { in?: string; parentId?: string; series?: string; by?: Actor; blocks?: unknown[] } = {}) {
  const by = opts.by ?? BUILDER;
  const made = await world.call("POST", "/pages", { actor: by, body: { title: "Weekly sync", ...(opts.in ? { teamspaceId: opts.in } : {}), ...(opts.parentId ? { parentId: opts.parentId } : {}) } });
  expect(made.status).toBe(201);
  const page = made.body.data.page.id as string;
  expect((await world.call("POST", `/pages/${page}/blocks`, { actor: by, body: { blocks: opts.blocks ?? NOTES } })).status).toBe(201);
  const id = crypto.randomUUID();
  exec(`INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, recorded_by, calendar_event, created_at, updated_at) VALUES (?, ?, ?, 'ready', ?, ?, ?, '2026-12-23', '2026-12-23')`,
    id, ORG_A, pageUuid(page), by.subjectId, by.subjectId, opts.series ? JSON.stringify({ provider: "google", seriesId: opts.series }) : null);
  return { id, page };
}
async function finish(m: { id: string }, state = "running"): Promise<void> {
  const run = crypto.randomUUID();
  exec(`INSERT INTO kg_enhance_runs (id, org_id, meeting_id, created_by, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, run, ORG_A, m.id, BUILDER.subjectId, state, `2026-12-23T00:00:${String(n++ % 60).padStart(2, "0")}Z`, "2026-12-23");
  await executeBatch(createSqlExecutor(world.database.binding), [queueNotePosts(ORG_A, m.id, run, new Date().toISOString())]);
  exec(`UPDATE kg_enhance_runs SET state = 'succeeded', updated_at = ? WHERE id = ?`, new Date().toISOString(), run);
}
const choose = (scope: Record<string, string>, destinationId: string | null, actor: Actor = BUILDER) => world.call("PUT", "/note-posts", { actor, body: { ...scope, destinationId } });
const look = (scope: Record<string, string>, actor: Actor = BUILDER) => world.call("GET", `/note-posts?${new URLSearchParams(scope)}`, { actor });
async function set(scope: Record<string, string>, destinationId: string | null, actor: Actor = BUILDER) {
  const res = await choose(scope, destinationId, actor);
  expect([res.status, res.body.error]).toEqual([200, undefined]);
}

describe("choosing a channel", () => {
  test("a teamspace's managers choose, its people see, others don't", async () => {
    const [slack, team] = [await channel(), await teamspace("closed")];
    world.people.get(pageUuid(team))!.set(VIEWER.subjectId, "project_builder");
    await set({ teamspace: team }, slack);
    expect((await look({ teamspace: team })).body.data).toEqual({ destinationId: slack, canEdit: true, paused: null, posts: [] });
    expect((await look({ teamspace: team }, VIEWER)).body.data).toMatchObject({ destinationId: slack, canEdit: false });
    expect((await choose({ teamspace: team }, null, VIEWER)).status).toBe(404);
    for (const actor of [OUTSIDER, OWNER_KEY, AGENT]) {
      expect((await look({ teamspace: team }, actor)).status).toBe(404);
      expect((await choose({ teamspace: team }, slack, actor)).status).toBe(404);
    }
    expect(sql(`SELECT type, payload FROM events_event_log WHERE type LIKE 'slack.notes%'`)).toHaveLength(1);
    await set({ teamspace: team }, null);
    expect(sql(`SELECT id FROM kx_note_rules`)).toEqual([]);
    expect(sql<{ type: string }>(`SELECT type FROM events_event_log WHERE type LIKE 'slack.notes%' ORDER BY rowid`).map((e) => e.type)).toEqual(["slack.notes_started", "slack.notes_stopped"]);
  });

  test("a series is the member's own, and what they post of theirs is not named", async () => {
    const slack = await channel();
    await set({ series: "google:weekly-secret" }, slack);
    expect((await look({ series: "google:weekly-secret" }, OWNER)).body.data.destinationId).toBeNull();
    expect((await look({ series: "google:weekly-secret" }, OUTSIDER)).status).toBe(404);
    expect(JSON.stringify(sql(`SELECT * FROM events_event_log`))).not.toContain("weekly-secret");
  });

  test("only one scope, and a channel of this workspace", async () => {
    const team = await teamspace();
    const other = `slk_${"0".repeat(32)}`;
    exec(`INSERT INTO kp_slack_destinations (id, org_id, name, url_enc, created_by, created_at) VALUES (?, ?, '#b', 'x', 'usr_1', '2026')`, other, ORG_B);
    for (const body of [{ destinationId: null }, { teamspace: team, series: "google:a", destinationId: null }, { series: "ical:a", destinationId: null }, { teamspace: team }, { teamspace: team, destinationId: "x" }, { teamspace: team, destinationId: other }]) {
      expect((await world.call("PUT", "/note-posts", { actor: BUILDER, body })).status).toBe(422);
    }
  });
});

describe("posting", () => {
  test("a teamspace's meeting is posted once: its title, five points and a link; not the member's own words, nor times", async () => {
    const [slack, team] = [await channel(), await teamspace()];
    await set({ teamspace: team }, slack);
    const m = await meeting({ in: team });
    await finish(m);
    await finish(m);
    expect(await drain()).toBe(1);
    expect(await drain()).toBe(0);
    expect(posts).toEqual([{ url: hook("one"), text: "Weekly sync\n• Ship on Friday\n• Ana — write the note\n• Point one\n• Point two\n• Point three", link: `<https://app.example/w/acme/p/${m.page}|Open the notes>` }]);
    expect((await look({ teamspace: team })).body.data.posts).toMatchObject([{ pageId: m.page, title: "Weekly sync", status: "sent", error: null }]);
    // Written again later: it stays posted once.
    await finish(m);
    expect(queue()).toHaveLength(1);
  });

  test("a series and its teamspace in one channel make one post; in two, one each", async () => {
    const [a, b, team] = [await channel(), await channel("#other", hook("two")), await teamspace()];
    await set({ teamspace: team }, a);
    await set({ series: "google:weekly" }, a);
    await finish(await meeting({ in: team, series: "weekly" }));
    expect(queue()).toHaveLength(1);
    await set({ series: "google:weekly" }, b);
    await finish(await meeting({ in: team, series: "weekly" }));
    await drain();
    expect(posts.map((p) => p.url).sort()).toEqual([hook("one"), hook("one"), hook("two")]);
  });

  test("nothing for another series, another member's, a page elsewhere, or a run that is not finishing", async () => {
    const [slack, team] = [await channel(), await teamspace()];
    await set({ teamspace: team }, slack);
    await set({ series: "google:weekly" }, slack);
    await finish(await meeting({ series: "monthly" }));
    await finish(await meeting({ series: "weekly", by: OWNER }));
    await finish(await meeting());
    await finish(await meeting({ in: team }), "failed");
    expect(queue()).toEqual([]);
  });

  test("not from a page someone else made, though the meeting is the member's", async () => {
    const slack = await channel();
    await set({ series: "google:weekly" }, slack);
    const m = await meeting({ series: "weekly" });
    exec(`UPDATE kp_pages SET created_by = ? WHERE id = ?`, OWNER.subjectId, pageUuid(m.page));
    await finish(m);
    expect(queue()).toEqual([]);
  });

  test("an old meeting whose notes are written again is not posted; one still without notes is, and pressing the same channel again changes neither", async () => {
    const [a, b, team] = [await channel(), await channel("#other", hook("two")), await teamspace()];
    const [old, open] = [await meeting({ in: team }), await meeting({ in: team })];
    await finish(old);
    await new Promise((done) => setTimeout(done, 5));
    await set({ teamspace: team }, a);
    await finish(old);
    expect(queue()).toEqual([]);
    await finish(open);
    expect(queue()).toHaveLength(1);
    // The same channel again: a meeting since the first choice is still a new one.
    const since = await meeting({ in: team });
    await finish(since);
    exec(`DELETE FROM kx_note_posts`);
    await new Promise((done) => setTimeout(done, 5));
    await set({ teamspace: team }, a);
    await finish(old);
    await finish(since);
    expect(queue().map((p) => p.page_id)).toEqual([pageUuid(since.page)]);
    // Another channel: those before it are old to it.
    await new Promise((done) => setTimeout(done, 5));
    await set({ teamspace: team }, b);
    await finish(open);
    await finish(since);
    expect(queue()).toHaveLength(1);
  });

  test("a channel with a new webhook is paused for a series and a teamspace until it is chosen again; a new name is not", async () => {
    const [slack, team] = [await channel(), await teamspace()];
    await set({ series: "google:weekly" }, slack);
    expect((await world.call("PATCH", `/slack-destinations/${slack}`, { body: { name: "#renamed" } })).status).toBe(200);
    await finish(await meeting({ series: "weekly" }));
    await drain();
    expect(posts).toHaveLength(1);
    await set({ teamspace: team }, slack);
    // Whoever replaces the URL has not chosen for them.
    expect((await world.call("PATCH", `/slack-destinations/${slack}`, { body: { url: hook("elsewhere") } })).status).toBe(200);
    await finish(await meeting({ series: "weekly" }));
    await finish(await meeting({ in: team }));
    await drain(later(1));
    expect(posts).toHaveLength(1);
    expect(queue().slice(1)).toMatchObject([1, 2].map(() => ({ status: "skipped", error: "#renamed has a new webhook, and was not chosen again since" })));
    for (const scope of [{ series: "google:weekly" }, { teamspace: team }] as Array<Record<string, string>>) {
      expect((await look(scope)).body.data.paused).toBe("channel");
      await set(scope, slack);
      expect((await look(scope)).body.data.paused).toBeNull();
    }
    await finish(await meeting({ series: "weekly" }));
    await drain(later(2));
    expect(posts.map((p) => p.url)).toEqual([hook("one"), hook("elsewhere")]);
  });

  test("a teamspace closed after the channel was chosen is paused; one opened since is not", async () => {
    const [slack, team] = [await channel(), await teamspace()];
    await set({ teamspace: team }, slack);
    const access = (to: string) => exec(`UPDATE kp_teamspaces SET access = ? WHERE project_id = ?`, to, pageUuid(team));
    access("private");
    await finish(await meeting({ in: team }));
    await drain();
    expect(queue()).toMatchObject([{ status: "skipped", error: "The teamspace is less open than when the channel was chosen" }]);
    expect((await look({ teamspace: team })).body.data.paused).toBe("teamspace");
    await set({ teamspace: team }, slack);
    await finish(await meeting({ in: team }));
    access("closed");
    await drain(later(1));
    expect(posts).toHaveLength(1);
  });

  test("whoever can't open a page in the log is not told its name", async () => {
    const [slack, team] = [await channel(), await teamspace("closed")];
    world.people.get(pageUuid(team))!.set(VIEWER.subjectId, "project_builder");
    await set({ teamspace: team }, slack);
    const m = await meeting({ in: team });
    await finish(m);
    await drain();
    exec(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026')`, pageUuid(m.page), ORG_A, BUILDER.subjectId);
    expect((await look({ teamspace: team }, VIEWER)).body.data.posts).toMatchObject([{ pageId: null, title: null, status: "sent" }]);
  });

  test.each<[string, (x: { page: string; team: string; slack: string }) => unknown, RegExp]>([
    ["restricted", ({ page }) => exec(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026')`, pageUuid(page), ORG_A, BUILDER.subjectId), /restricted/],
    ["in the trash", ({ page }) => exec(`UPDATE kp_pages SET trashed_at = '2026' WHERE id = ?`, pageUuid(page)), /trash/],
    ["moved out", ({ page }) => exec(`UPDATE kp_pages SET teamspace_id = NULL WHERE id = ?`, pageUuid(page)), /moved out/],
    ["AI notes off", () => exec(`INSERT INTO kg_workspace_prefs (org_id, ai_notes, updated_at) VALUES (?, 0, '2026')`, ORG_A), /AI notes off/],
    ["channel off", ({ slack }) => exec(`UPDATE kp_slack_destinations SET disabled_at = '2026' WHERE id = ?`, slack), /turned off/],
    ["channel removed", ({ slack }) => exec(`DELETE FROM kp_slack_destinations WHERE id = ?`, slack), /removed/],
    ["the one who chose can no longer edit", ({ team }) => world.people.get(pageUuid(team))!.delete(BUILDER.subjectId), /can't edit/],
    ["the one who chose has left", () => exec(`UPDATE kx_note_rules SET author = ?`, OUTSIDER.subjectId), /no longer in the workspace/],
    ["posting turned off", ({ team }) => set({ teamspace: team }, null), /turned off/],
    ["another channel chosen", async ({ team }) => set({ teamspace: team }, await channel("#new", hook("new"))), /Another channel/],
  ])("not when %s before it is sent", async (_name, change, why) => {
    const [slack, team] = [await channel(), await teamspace()];
    await set({ teamspace: team }, slack);
    const { page } = await meeting({ in: team });
    await finish({ id: String(sql(`SELECT id FROM kg_meetings`)[0]!.id) });
    await change({ page, team, slack });
    await drain();
    expect(posts).toEqual([]);
    expect(queue()).toMatchObject([{ status: "skipped", error: expect.stringMatching(why) as string }]);
  });

  test("a series filed in a closed teamspace, or under a restricted page, is not posted", async () => {
    const [slack, team] = [await channel(), await teamspace("closed")];
    await set({ series: "google:weekly" }, slack);
    await finish(await meeting({ in: team, series: "weekly" }));
    const above = (await world.call("POST", "/pages", { actor: BUILDER, body: { title: "Private" } })).body.data.page.id as string;
    exec(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026')`, pageUuid(above), ORG_A, BUILDER.subjectId);
    exec(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'full', ?, '2026', '2026')`, crypto.randomUUID(), ORG_A, pageUuid(above), BUILDER.subjectId, BUILDER.subjectId);
    await finish(await meeting({ parentId: above, series: "weekly" }));
    await drain();
    expect(posts).toEqual([]);
    expect(queue().map((p) => p.status)).toEqual(["skipped", "skipped"]);
  });
});

describe("when it does not work", () => {
  async function one() {
    const [slack, team] = [await channel(), await teamspace()];
    await set({ teamspace: team }, slack);
    await finish(await meeting({ in: team }));
  }
  test("Slack's trouble is tried again, three times, and then has failed", async () => {
    await one();
    answer = () => new Response("no", { status: 500 });
    for (const minutes of [0, 2, 10, 60]) await drain(later(minutes));
    expect(posts).toHaveLength(4);
    expect(queue()).toMatchObject([{ status: "failed", error: "Slack answered 500", attempts: 4 }]);
  });
  test("no answer is not tried again: it may have arrived", async () => {
    await one();
    answer = () => Promise.reject(new Error("timeout"));
    await drain();
    await drain(later(60));
    expect(posts).toHaveLength(1);
    expect(queue()).toMatchObject([{ status: "failed", error: "Slack did not answer. The message may have arrived" }]);
  });
  test("so is one that was cut off", async () => {
    await one();
    exec(`UPDATE kx_note_posts SET status = 'running', started_at = ?`, later(-11).toISOString());
    await drain();
    expect(posts).toEqual([]);
    expect(queue()).toMatchObject([{ status: "failed", error: STUCK_ERROR }]);
  });
  test("a check that could not be made waits, and is not taken for a no", async () => {
    await one();
    const { MEMBERSHIP_WORKER } = world.env;
    env().MEMBERSHIP_WORKER = { fetch: async () => new Response("", { status: 503 }) };
    await drain();
    env().MEMBERSHIP_WORKER = MEMBERSHIP_WORKER;
    identity = () => new Response("", { status: 503 });
    await drain(later(2));
    expect(queue()).toMatchObject([{ status: "queued", attempts: 2 }]);
    identity = () => Response.json({ data: { users: [] } });
    await drain(later(10));
    expect(queue()).toMatchObject([{ status: "sent" }]);
  });
  test("a channel Slack says is gone is turned off", async () => {
    await one();
    answer = () => new Response("", { status: 404 });
    await drain();
    expect(queue()).toMatchObject([{ status: "failed" }]);
    expect(sql(`SELECT id FROM events_event_log WHERE type = 'slack.channel_turned_off'`)).toHaveLength(1);
  });
});

test("the workspace's alarm posts it; meetings-worker's word, and only its, sets the alarm", async () => {
  const [slack, team] = [await channel(), await teamspace()];
  await set({ teamspace: team }, slack);
  await finish(await meeting({ in: team }));
  const kept = new Map<string, unknown>();
  let alarm: number | null = null;
  const scheduler = new WorkspaceScheduler(
    { storage: { get: async <T,>(k: string) => kept.get(k) as T | undefined, put: async (k: string, v: unknown) => void kept.set(k, v), setAlarm: async (at: number | Date) => void (alarm = Number(at)), deleteAlarm: async () => void (alarm = null) } },
    world.env,
  );
  env().SCHEDULER = { idFromName: (name: string) => name, get: () => ({ fetch: (url: string, init: RequestInit) => scheduler.fetch(new Request(url, init)) }) };
  expect((await world.call("POST", "/note-posts/wake")).status).toBe(404);
  expect(alarm).toBeNull();
  expect((await world.call("POST", "/note-posts/wake", { headers: { "x-internal-caller": "meetings-worker" } })).status).toBe(200);
  expect(alarm).not.toBeNull();
  expect(await workspacesWithOverduePosts(createSqlExecutor(world.database.binding), later(6).toISOString(), 5)).toEqual([ORG_A]);
  await scheduler.alarm();
  expect(posts).toHaveLength(1);
  expect(alarm).toBeNull();
  expect(await workspacesWithOverduePosts(createSqlExecutor(world.database.binding), later(6).toISOString(), 5)).toEqual([]);
});

test("the points: nothing said twice, empty sections left out, paragraphs only without a list, long ones cut", () => {
  const h = (text: string, level = 2) => ({ type: "heading", text, props: { level } });
  const b = (text: string, type = "bulletListItem") => ({ type, text, props: {} });
  expect(notePoints([b("mine")])).toEqual([]);
  expect(notePoints([h("Enhanced notes", 1), h("Decisions"), b("None."), h("Summary"), b("They met.", "paragraph"), h("My own", 1), b("private")])).toEqual(["They met."]);
  const long = notePoints([h("Enhanced notes", 1), b("Same"), b("Same"), b("word ".repeat(100))]);
  expect(long).toHaveLength(2);
  expect(long[1]!.length).toBeLessThanOrEqual(300);
  expect(long[1]).toMatch(/word…$/);
});
