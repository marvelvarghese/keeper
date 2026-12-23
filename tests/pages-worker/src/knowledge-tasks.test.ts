// keeper-knowledge KE-4: a meeting's action items become tasks, once each, in
// the member's own Tasks or the teamspace's.

import { sameness } from "@pages-worker/knowledge/tasks";
import { BUILDER, OUTSIDER, OWNER, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
  Object.assign(world.env, { APP_ORIGIN: "https://app.test/" });
  const membership = world.env.MEMBERSHIP_WORKER!;
  world.env.MEMBERSHIP_WORKER = {
    fetch: async (input: string, init?: RequestInit) => (init?.method === "GET" ? Response.json({ data: { organization: { slug: "acme" } } }) : membership.fetch(input, init)),
  } as unknown as Fetcher;
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = BUILDER): Promise<any> {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect([method, path, res.body.error]).toEqual([method, path, undefined]);
  return res.body.data;
}
interface Item {
  owner?: string;
  task: string;
  mine?: boolean;
  ms?: number | null;
  due?: string | null;
}
const post = (page: string, items: Item[], add: unknown = "mine", actor: Actor = BUILDER, caller = "meetings-worker") =>
  world.call("POST", "/knowledge/tasks", { actor, headers: { "x-internal-caller": caller }, body: { meetingPageId: page, items: items.map((i) => ({ owner: "Bea", mine: true, ms: null, due: null, ...i })), add } });
async function ask(page: string, items: Item[], add?: unknown, actor?: Actor) {
  const res = await post(page, items, add, actor);
  expect([res.status, res.body.error]).toEqual([200, undefined]);
  return res.body.data as { place: { databaseId: string; title: string; teamspace: boolean } | null; states: string[] };
}
const page = async (extra: object = {}, actor: Actor = BUILDER) => (await ok("POST", "/pages", { title: "Call", ...extra }, actor)).page.id as string;
const own = async () => (await ok("POST", "/knowledge", {})).roles as Record<"people" | "companies" | "tasks", { databaseId: string; columns: Record<string, string> }>;
const rows = async (id: string, actor: Actor = BUILDER) => (await ok("POST", `/databases/${id}/query`, {}, actor)).rows as Array<{ id: string; title: string; values: Record<string, any> }>;
const PLAN = { task: "Write the launch plan by Friday", ms: 41_000, due: "2026-12-25" };
const PRICE = { owner: "Ada", task: "Send the revised price", mine: false };

describe("the member's own Tasks", () => {
  test("their items are added with status, day, themselves and the moment; others' are only offered", async () => {
    const { tasks } = await own();
    const call = await page();
    expect(await ask(call, [PLAN, PRICE])).toEqual({ place: { databaseId: tasks.databaseId, title: "Tasks", teamspace: false }, states: ["there", "new"] });
    const [row, ...rest] = await rows(tasks.databaseId);
    const c = tasks.columns;
    const status = (await ok("GET", `/databases/${tasks.databaseId}`)).database.properties.find((p: { id: string }) => p.id === c.status).config.options[0];
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ title: PLAN.task, values: { [c.status!]: status.id, [c.due!]: { start: "2026-12-25" }, [c.assignee!]: [BUILDER.subjectId], [c.from!]: `https://app.test/w/acme/p/${call}#t=00:41` } });
    // On Home, in My tasks.
    expect((await ok("GET", "/my-tasks")).tasks.map((t: { title: string }) => t.title)).toEqual([PLAN.task]);
    // Ticked: added, and not as the member's to do.
    expect((await ask(call, [PLAN, PRICE], [1])).states).toEqual(["there", "there"]);
    const price = (await rows(tasks.databaseId)).find((r) => r.title === PRICE.task)!;
    expect(price.values[c.assignee!]).toBeUndefined();
    expect(price.values[c.due!]).toBeUndefined();
  });

  test("notes written again: the same words, or nearly, add nothing and change nothing a person changed", async () => {
    const { tasks } = await own();
    const call = await page();
    await ask(call, [PLAN, { task: "Book the room for the workshop in January" }]);
    const [plan] = (await rows(tasks.databaseId)).filter((r) => r.title === PLAN.task);
    const done = (await ok("GET", `/databases/${tasks.databaseId}`)).database.properties.find((p: { id: string }) => p.id === tasks.columns.status).config.options.at(-1).id;
    await ok("PATCH", `/pages/${plan!.id}/values`, { [tasks.columns.status!]: done, [tasks.columns.due!]: null });
    const again = await ask(call, [{ ...PLAN, task: "write the launch plan by Friday." }, { task: "Book the room for the January workshop" }]);
    expect(again.states).toEqual(["there", "there"]);
    expect(await rows(tasks.databaseId)).toHaveLength(2);
    // The moment is the same and much of the words: still that task.
    expect((await ask(call, [{ ...PLAN, task: "Draft the plan for the launch" }])).states).toEqual(["there"]);
    const now = (await rows(tasks.databaseId)).find((r) => r.id === plan!.id)!;
    expect([now.title, now.values[tasks.columns.status!], now.values[tasks.columns.due!]]).toEqual([PLAN.task, done, undefined]);
    // Another meeting with the same words is another task.
    await ask(await page(), [PLAN]);
    expect(await rows(tasks.databaseId)).toHaveLength(3);
  });

  test("one the member deleted is not added again, from the trash or gone from it", async () => {
    const { tasks } = await own();
    const call = await page();
    await ask(call, [PLAN]);
    const [row] = await rows(tasks.databaseId);
    await ok("DELETE", `/pages/${row!.id}`);
    expect((await ask(call, [PLAN])).states).toEqual(["removed"]);
    expect((await ask(call, [{ ...PLAN, task: "Write the launch plan before Friday" }])).states).toEqual(["removed"]);
    await ok("DELETE", `/pages/${row!.id}?permanent=1`);
    expect((await ask(call, [PLAN], [0])).states).toEqual(["removed"]);
    expect(await rows(tasks.databaseId)).toEqual([]);
  });

  test("two tasks that share words are two; twice at once is once", async () => {
    const { tasks } = await own();
    const call = await page();
    const items = [{ task: "Send Acme the price" }, { task: "Send Beta the price" }];
    await Promise.all([ask(call, items), ask(call, items)]);
    expect((await rows(tasks.databaseId)).map((r) => r.title).sort()).toEqual(["Send Acme the price", "Send Beta the price"]);
  });

  test("linked to who it is with, when the meeting leaves no doubt", async () => {
    const { people, companies, tasks } = await own();
    const call = await page();
    const add = async (db: string, title: string) => (await ok("POST", `/databases/${db}/rows`, { title })).page.id as string;
    const link = (row: string) => world.database.db.prepare(`INSERT INTO kp_row_page_links (org_id, row_id, page_id, kind, source, at) SELECT org_id, ?, id, 'meeting', 'fill', 'x' FROM kp_pages WHERE id = ?`).run(pageUuid(row), pageUuid(call));
    const [ada, acme] = [await add(people.databaseId, "Ada Lind"), await add(companies.databaseId, "Acme")];
    link(ada);
    link(acme);
    await ask(call, [PLAN, PRICE], [0, 1]);
    for (const r of await rows(tasks.databaseId)) expect([r.values[tasks.columns.person!], r.values[tasks.columns.company!]]).toEqual([[ada], [acme]]);
    // Two people: only the one it names.
    link(await add(people.databaseId, "Cy Moor"));
    await ask(call, [{ task: "Call the printer" }, { owner: "Cy", task: "Check the contract", mine: false }], [0, 1]);
    const by = Object.fromEntries((await rows(tasks.databaseId)).map((r) => [r.title, r.values[tasks.columns.person!]?.length ?? 0]));
    expect(by).toMatchObject({ "Call the printer": 0, "Check the contract": 1 });
  });

  test("without a Tasks database, turned off, or opened to others, there is no place", async () => {
    const call = await page();
    expect(await ask(call, [PLAN])).toEqual({ place: null, states: ["new"] });
    const { tasks } = await own();
    await ok("PUT", `/pages/${tasks.databaseId}/grants`, { principal: { userId: OWNER.subjectId }, role: "view" });
    expect((await ask(call, [PLAN])).place).toBeNull();
    await ok("DELETE", "/knowledge/tasks");
    expect((await ask(call, [PLAN])).place).toBeNull();
    expect(await rows(tasks.databaseId)).toEqual([]);
  });

  test("only meetings-worker asks, and only about a meeting its member can open", async () => {
    await own();
    const call = await page();
    expect((await post(call, [PLAN], "mine", BUILDER, "mcp-worker")).status).toBe(404);
    const secret = await page({}, OWNER);
    await ok("PUT", `/pages/${secret}/restriction`, undefined, OWNER);
    expect((await post(secret, [PLAN])).status).toBe(404);
    expect((await post(call, [PLAN], "all")).status).toBe(422);
  });

  test("how alike two tasks are", () => {
    expect(sameness("Send the price!", "send  the price")).toBe(1);
    expect(sameness("Send Acme the price", "Send Beta the price")).toBeLessThan(0.8);
  });
});

describe("a teamspace's Tasks", () => {
  const team = async (access = "private") => (await ok("POST", "/teamspaces", { name: "Sales", access })).teamspace.id as string;

  test("made in the teamspace by someone who edits there; its meetings use it, others do not", async () => {
    const { tasks: mine } = await own();
    const id = await team();
    const made = (await ok("POST", `/knowledge?teamspace=${id}`, {})).roles;
    expect(made.tasks).toMatchObject({ state: "on", shared: false, waiting: false });
    expect(made.people.state).toBe("none");
    expect((await ok("GET", `/pages/${made.tasks.databaseId}`)).page).toMatchObject({ teamspaceId: id, parentId: null });
    const call = await page({ teamspaceId: id });
    expect((await ask(call, [PLAN])).place).toMatchObject({ databaseId: made.tasks.databaseId, teamspace: true });
    expect(await rows(mine.databaseId)).toEqual([]);
    expect((await ask(await page(), [PLAN])).place).toMatchObject({ databaseId: mine.databaseId, teamspace: false });
    // The member's own are as they were.
    expect((await ok("GET", "/knowledge")).roles.tasks.databaseId).toBe(mine.databaseId);
  });

  test("two of its people make one task of the same item", async () => {
    const id = await team();
    const { tasks } = (await ok("POST", `/knowledge?teamspace=${id}`, {})).roles;
    world.people.get(pageUuid(id))!.set(OWNER.subjectId, "project_builder");
    const call = await page({ teamspaceId: id });
    await ask(call, [PLAN]);
    expect((await ask(call, [{ ...PLAN, mine: false }], "none", OWNER)).states).toEqual(["there"]);
    expect(await rows(tasks.databaseId, OWNER)).toHaveLength(1);
  });

  test("who can only read there uses their own, and changes nothing about the teamspace's", async () => {
    const id = await team("open");
    const { tasks } = (await ok("POST", `/knowledge?teamspace=${id}`, {})).roles;
    const call = await page({ teamspaceId: id });
    expect((await ok("GET", `/knowledge?teamspace=${id}`, undefined, VIEWER)).canSetUp).toBe(false);
    expect((await ask(call, [PLAN], "mine", VIEWER)).place).toBeNull();
    const viewer = (method: string, path: string, body?: unknown) => world.call(method, `${path}?teamspace=${id}`, { actor: VIEWER, ...(body ? { body } : {}) });
    expect((await viewer("DELETE", "/knowledge/tasks")).status).toBe(404);
    expect((await viewer("POST", "/knowledge", {})).status).toBe(403);
    expect((await viewer("PUT", "/knowledge/tasks", { databaseId: tasks.databaseId })).status).toBe(404);
    expect(await rows(tasks.databaseId)).toEqual([]);
  });

  test("a private teamspace is not found from outside, and takes only databases of its own", async () => {
    const id = await team();
    for (const actor of [OWNER, OUTSIDER]) expect((await world.call("GET", `/knowledge?teamspace=${id}`, { actor })).status).toBe(404);
    expect((await world.call("GET", "/knowledge?teamspace=nonsense", { actor: BUILDER })).status).toBe(404);
    expect((await world.call("POST", `/knowledge?teamspace=${id}`, { actor: BUILDER, body: { roles: ["friends"] } })).status).toBe(422);
    const outside = await page({ kind: "database" });
    expect((await world.call("PUT", `/knowledge/tasks?teamspace=${id}`, { actor: BUILDER, body: { databaseId: outside } })).status).toBe(422);
    const inside = await page({ kind: "database", teamspaceId: id });
    expect((await ok("PUT", `/knowledge/tasks?teamspace=${id}`, { databaseId: inside })).roles.tasks).toMatchObject({ state: "on", databaseId: inside });
  });
});
