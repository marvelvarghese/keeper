// keeper-teams KT-4: a page shared with a group is each of its members', while
// they are in it. The rule first, then the routes against the real SQL.

import { decideAccess, type Level, type WorkspaceAccess } from "@pages-worker/access";
import { route } from "@pages-worker/router";
import { AGENT, BUILDER, ORG_A, ORG_B, OUTSIDER, OWNER, OWNER_KEY, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

const DESIGN = `grp_${"d".repeat(32)}`;
const EMPTY = `grp_${"e".repeat(32)}`;
const ELSEWHERE = `grp_${"f".repeat(32)}`;

describe("a grant to a group", () => {
  type Row = Parameters<typeof decideAccess>[0][number];
  const row = (more: Partial<Row>): Row => ({ start_id: "c", page_id: "c", depth: 0, parent_id: null, trashed_at: null, restricted: "c", principal: DESIGN, role: "edit", ...more });
  const who = (level: Level, groups: string[] = []): WorkspaceAccess => ({ level, member: level !== "none", groups: new Set(groups) });
  const level = (workspace: WorkspaceAccess, more: Partial<Row> = {}, isUser = true, agent?: { access: "read" | "write"; rootPageId: string | null }) =>
    decideAccess([row(more)], ["c"], { subjectId: "usr_me", email: null, isUser }, workspace, agent).get("c");

  test.each<[string, Level | undefined, Level]>([
    ["someone in the group has the grant's level", level(who("edit", [DESIGN])), "edit"],
    ["a workspace viewer in it too, as with a grant to them", level(who("view", [DESIGN]), { role: "full" }), "full"],
    ["someone not in it has nothing", level(who("full", [EMPTY])), "none"],
    ["someone in no group has nothing", level(who("full")), "none"],
    ["a group left behind by someone who left the workspace gives nothing", level(who("none", [DESIGN])), "none"],
    ["an API key is in no group", level(who("full", [DESIGN]), {}, false), "none"],
    ["an agent is capped as ever", level(who("full", [DESIGN]), { role: "full" }, true, { access: "read", rootPageId: null }), "view"],
    ["an id that is not a group's never matches as one", level({ level: "edit", member: true, groups: new Set(["email:x@example.com"]) }, { principal: "email:x@example.com" }), "none"],
  ])("%s", (_name, got, expected) => expect(got).toBe(expected));
});

let world: World;
let rechecks: string[];
beforeEach(() => {
  world = createWorld();
  world.groups.set(DESIGN, { orgId: ORG_A, people: new Set([VIEWER.subjectId]) });
  world.groups.set(EMPTY, { orgId: ORG_A, people: new Set() });
  world.groups.set(ELSEWHERE, { orgId: ORG_B, people: new Set([VIEWER.subjectId]) });
  rechecks = [];
  world.env.SYNC_WORKER = {
    fetch: async (input: string) => {
      const path = new URL(input).pathname;
      if (path.endsWith("/recheck")) rechecks.push(path.split("/").at(-2)!);
      return Response.json({ ok: true });
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

async function page(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { actor: BUILDER, body: { title, ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}
const share = (id: string, principal: unknown, role = "view", actor: Actor = BUILDER, headers: Record<string, string> = {}) =>
  world.call("PUT", `/pages/${id}/grants`, { actor, body: { principal, role }, headers });
const restrict = async (id: string) => expect((await world.call("PUT", `/pages/${id}/restriction`, { actor: BUILDER })).status).toBe(200);
const open = async (id: string, actor: Actor) => (await world.call("GET", `/pages/${id}`, { actor })).status;
const titles = (res: { body: { data?: { pages?: Array<{ title: string }> } } }) => (res.body.data?.pages ?? []).map((p) => p.title);

/** The builder, who may purge nothing, holds full on a page they restricted. */
async function secret(title = "Secret"): Promise<string> {
  const id = await page(title);
  const full = await world.call("PUT", `/pages/${id}/grants`, { actor: OWNER, body: { principal: { userId: BUILDER.subjectId }, role: "full" } });
  expect(full.status).toBe(200);
  await restrict(id);
  return id;
}

describe("sharing with a group", () => {
  test("its members read the page and what is under it; leaving the group ends it on the next request", async () => {
    const id = await secret();
    const child = await page("Child", id);
    expect(await open(id, VIEWER)).toBe(404);
    const shared = await share(id, { groupId: DESIGN });
    expect([shared.status, shared.body.data.grant.principal]).toEqual([200, { groupId: DESIGN }]);
    expect([await open(id, VIEWER), await open(child, VIEWER)]).toEqual([200, 200]);
    // A workspace owner who is not in it still does not.
    expect(await open(id, OWNER)).toBe(404);
    expect(titles(await world.call("GET", "/shared", { actor: VIEWER }))).toEqual([]);
    expect((await world.call("GET", `/pages/${id}/access`, { actor: VIEWER })).body.data).toMatchObject({ level: "view", write: false, canShare: false });

    world.groups.get(DESIGN)!.people.delete(VIEWER.subjectId);
    expect([await open(id, VIEWER), await open(child, VIEWER)]).toEqual([404, 404]);
  });

  test("a page whose parent they cannot open is among what is shared with them", async () => {
    const parent = await secret("Parent");
    const child = await page("Shared child", parent);
    await share(child, { groupId: DESIGN });
    expect(titles(await world.call("GET", "/shared", { actor: VIEWER }))).toEqual(["Shared child"]);
    world.groups.get(DESIGN)!.people.clear();
    expect(titles(await world.call("GET", "/shared", { actor: VIEWER }))).toEqual([]);
  });

  test("only a group of this workspace, and only by a person", async () => {
    const id = await secret();
    for (const groupId of [ELSEWHERE, `grp_${"1".repeat(32)}`, "grp_x", 4]) expect((await share(id, { groupId })).status).toBe(422);
    expect((await share(id, { groupId: DESIGN, workspace: true })).status).toBe(422);
    expect((await share(id, { groupId: DESIGN }, "view", OWNER_KEY)).status).toBe(404);
    expect((await share(id, { groupId: DESIGN }, "view", AGENT)).status).toBe(404);
    // Someone the page is only shared with does not share it on.
    await share(id, { groupId: DESIGN }, "edit");
    expect((await share(id, { groupId: EMPTY }, "view", VIEWER)).status).toBe(404);
  });

  // (review) A 404 makes a live room drop unsaved edits; an outage is not "no access".
  test("when membership-worker cannot say who someone is, a page is unavailable, not missing", async () => {
    const id = await page("Open");
    world.env.MEMBERSHIP_WORKER = { fetch: async () => new Response("", { status: 500 }) } as unknown as Fetcher;
    expect(await open(id, BUILDER)).toBe(503);
  });

  test("when membership-worker cannot say whether the group exists, nothing is shared", async () => {
    const id = await secret();
    const { MEMBERSHIP_WORKER } = world.env;
    world.env.MEMBERSHIP_WORKER = {
      fetch: (url: string, init: RequestInit) => (url.includes("/groups/lookup") ? Promise.resolve(new Response("", { status: 503 })) : MEMBERSHIP_WORKER!.fetch(url, init)),
    } as unknown as Fetcher;
    expect((await share(id, { groupId: DESIGN })).status).toBe(503);
  });

  test("a group with full access does not free the page of its last person, but keeps it from being reclaimed", async () => {
    const id = await secret();
    await share(id, { groupId: DESIGN }, "full");
    const own = (await world.call("GET", `/pages/${id}/access`, { actor: BUILDER })).body.data.entries.find((e: { principal: { userId?: string } }) => e.principal.userId === BUILDER.subjectId);
    expect((await world.call("DELETE", `/pages/${id}/grants/${own.grantId}`, { actor: BUILDER })).status).toBe(409);
    // The builder leaves the workspace: their grant is there, and matches nobody.
    world.database.db.prepare(`UPDATE kp_page_grants SET principal = ? WHERE page_id = ? AND principal = ?`).run(OUTSIDER.subjectId, pageUuid(id), BUILDER.subjectId);
    const orphans = async () => titles(await world.call("GET", "/restricted-pages", { actor: OWNER }));
    expect(await orphans()).toEqual([]);
    expect((await world.call("POST", `/pages/${id}/access/reclaim`, { actor: OWNER })).status).toBe(404);
    world.groups.get(DESIGN)!.people.clear();
    expect(await orphans()).toEqual(["Secret"]);
  });

  test("its people changed: the open pages shared with it, and those under them, check again", async () => {
    const id = await secret();
    const child = await page("Child", id);
    await page("Elsewhere");
    await share(id, { groupId: DESIGN });
    rechecks = [];
    const ask = (body: unknown, caller = "membership-worker") =>
      route(new Request("https://pages.internal/v1/internal/pages/teamspaces/recheck", {
        method: "POST", headers: { "content-type": "application/json", "x-internal-caller": caller }, body: JSON.stringify(body),
      }), world.env);
    expect((await ask({ orgId: ORG_A, projectIds: [], groupIds: [DESIGN] })).status).toBe(200);
    expect(rechecks.sort()).toEqual([id, child].sort());
    rechecks = [];
    expect((await ask({ orgId: ORG_B, projectIds: [], groupIds: [DESIGN] })).status).toBe(200);
    expect(rechecks).toEqual([]);
    expect((await ask({ orgId: ORG_A, projectIds: [], groupIds: ["usr_x"] })).status).toBe(422);
    expect((await ask({ orgId: ORG_A, projectIds: [], groupIds: [DESIGN] }, "api-edge")).status).toBe(404);
  });
});
