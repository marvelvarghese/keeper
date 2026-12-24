// keeper-teams KT-2: teamspaces, and what being in one does to who can open a
// page. The rule as a table first, then the routes against the real SQL: the
// tree, search, moves between sections, and the ways a private teamspace
// could leak to someone who is not in it.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { keyBetween } from "@pages-worker/positions";
import { decideAccess, sectionBase, type Level, type WorkspaceAccess } from "@pages-worker/access";
import { route } from "@pages-worker/router";
import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { isUnnamed } from "@pages-worker/unnamed-events";
import { createSqlExecutor } from "@saas/db/d1";
import { AGENT, BUILDER, ORG_A, ORG_A_PUBLIC, ORG_B, OUTSIDER, OWNER, OWNER_KEY, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
let rechecks: string[];
beforeEach(() => {
  world = createWorld();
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

const ids = (pages: Array<{ id: string }> | undefined) => (pages ?? []).map((p) => p.id);

type Access = "open" | "closed" | "private";
/** A teamspace of the builder's, unless said otherwise. */
async function teamspace(name: string, access: Access, actor: Actor = BUILDER, more: Record<string, unknown> = {}): Promise<string> {
  const res = await world.call("POST", "/teamspaces", { actor, body: { name, access, ...more } });
  expect([res.status, res.body.error]).toEqual([201, undefined]);
  return res.body.data.teamspace.id as string;
}
async function page(title: string, opts: { in?: string; parentId?: string; kind?: string; actor?: Actor } = {}): Promise<string> {
  const res = await world.call("POST", "/pages", {
    actor: opts.actor ?? BUILDER,
    body: { title, ...(opts.in ? { teamspaceId: opts.in } : {}), ...(opts.parentId ? { parentId: opts.parentId } : {}), ...(opts.kind ? { kind: opts.kind } : {}) },
  });
  expect([title, res.status]).toEqual([title, 201]);
  return res.body.data.page.id as string;
}
function people(teamspaceId: string): Map<string, string> {
  return world.people.get(pageUuid(teamspaceId))!;
}
const open = async (id: string, actor: Actor, headers: Record<string, string> = {}) => (await world.call("GET", `/pages/${id}`, { actor, headers })).status;
const sectionOf = (id: string) =>
  (world.database.db.prepare(`SELECT teamspace_id FROM kp_pages WHERE id = ?`).get(pageUuid(id)) as { teamspace_id: string | null }).teamspace_id;

// ── The rule ─────────────────────────────────────────────────

describe("a teamspace's base access", () => {
  const T = "tttttttt";
  const who = (level: Level, own?: Level): WorkspaceAccess => ({ level, member: level !== "none", teamspaces: new Map(own ? [[T, own]] : []) });

  test.each<[string, WorkspaceAccess, string | null, Level]>([
    ["open: a member of the workspace reads", who("edit"), "open", "view"],
    ["open: a workspace owner reads, no more", who("full"), "open", "view"],
    ["open: its member edits", who("edit", "edit"), "open", "edit"],
    ["open: a workspace viewer who owns it has full", who("view", "full"), "open", "full"],
    ["open: someone outside the workspace has nothing", who("none"), "open", "none"],
    ["closed: a workspace owner has nothing", who("full"), "closed", "none"],
    ["closed: its viewer reads", who("full", "view"), "closed", "view"],
    ["private: a workspace owner has nothing", who("full"), "private", "none"],
    ["private: its owner has full", who("view", "full"), "private", "full"],
    ["a role left behind by someone who is no longer in the workspace gives nothing", who("none", "full"), "open", "none"],
    ["a teamspace with no row gives nothing, even to its people", who("full", "full"), null, "none"],
  ])("%s", (_name, workspace, access, expected) => {
    expect(sectionBase(workspace, T, access)).toBe(expected);
  });

  type Row = Parameters<typeof decideAccess>[0][number];
  const row = (page: string, depth: number, more: Partial<Row> = {}): Row => ({
    start_id: "c", page_id: page, depth, parent_id: null, trashed_at: null, teamspace_id: T, teamspace_access: "private", restricted: null, principal: null, role: null, ...more,
  });
  const level = (rows: Row[], workspace: WorkspaceAccess, email: string | null = null) =>
    decideAccess(rows, ["c"], { subjectId: "usr_me", email }, workspace).get("c");

  test("grants, restrictions and guests work inside a teamspace as outside it", () => {
    expect(level([row("c", 0), row("a", 1)], who("full"))).toBe("none");
    expect(level([row("c", 0, { principal: "usr_me", role: "comment" }), row("a", 1)], who("view"))).toBe("comment");
    expect(level([row("c", 0), row("a", 1, { principal: "email:g@example.com", role: "view" })], who("none"), "g@example.com")).toBe("view");
    // A restriction cuts the teamspace's base, its owner's included.
    expect(level([row("c", 0, { restricted: "c" }), row("a", 1)], who("view", "full"))).toBe("none");
  });

  test("were a chain ever to hold two sections, the lower base would hold", () => {
    const mixed = [row("c", 0, { teamspace_access: "open" }), row("a", 1, { teamspace_id: "other", teamspace_access: "private" })];
    expect(level(mixed, who("full", "full"))).toBe("none");
    expect(level([row("c", 0, { teamspace_id: null, teamspace_access: null }), row("a", 1)], who("full"))).toBe("none");
  });
});

// ── Teamspaces ───────────────────────────────────────────────

describe("the teamspace routes", () => {
  test("creating one makes a project with a neutral name, its owner, its settings and an audit entry", async () => {
    const res = await world.call("POST", "/teamspaces", { actor: BUILDER, body: { name: "  Secret deal ", icon: "🤝", access: "private" } });
    expect(res.status).toBe(201);
    expect(res.body.data.teamspace).toMatchObject({ name: "Secret deal", icon: "🤝", access: "private", defaultRole: "project_builder", joined: true, level: "full", canManage: true, archivedAt: null });
    expect(world.projects.created).toHaveLength(1);
    // Every member can list projects: the name is not there.
    expect(world.projects.created[0]).toMatchObject({ name: "Teamspace", actor: BUILDER.subjectId });
    expect(people(res.body.data.teamspace.id).get(BUILDER.subjectId)).toBe("project_admin");
    expect(world.database.count("events_audit_entries", "event_type = 'teamspace.created' AND category = 'teamspaces'")).toBe(1);
  });

  test("a failure after the project is made puts the project away and leaves no teamspace", async () => {
    world.database.intercept = (sql) => {
      if (sql.includes("INSERT INTO kp_teamspaces")) throw new Error("no");
    };
    expect((await world.call("POST", "/teamspaces", { actor: BUILDER, body: { name: "X" } })).status).toBe(503);
    world.database.intercept = null;
    expect(world.projects.archived).toEqual([world.projects.created[0]!.id]);
    expect(world.database.count("kp_teamspaces")).toBe(0);
    expect(world.database.count("events_audit_entries", "category = 'teamspaces'")).toBe(0);
  });

  test("who may create: an owner and a builder; not a viewer, an API key, an agent or an outsider", async () => {
    for (const actor of [VIEWER, AGENT, OWNER_KEY, OUTSIDER]) {
      expect((await world.call("POST", "/teamspaces", { actor, body: { name: "X" } })).status).toBe(404);
    }
    const conn = (await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "A", access: "write" } })).body.data.connection.id as string;
    expect((await world.call("POST", "/teamspaces", { actor: BUILDER, body: { name: "X" }, headers: { "x-agent-connection-id": conn } })).status).toBe(404);
    expect(world.projects.created).toHaveLength(0);
    await teamspace("Mine", "open", OWNER);
  });

  test("bad settings are refused before anything is made", async () => {
    for (const body of [{}, { name: " " }, { name: "x".repeat(101) }, { name: "X", access: "secret" }, { name: "X", defaultRole: "project_admin" }, { name: "X", icon: 3 }]) {
      expect((await world.call("POST", "/teamspaces", { actor: BUILDER, body })).status).toBe(422);
    }
    expect(world.projects.created).toHaveLength(0);
  });

  test("the list: one's own, the open and the closed; a private one only to its people, or named to an owner who asks for all", async () => {
    const o = await teamspace("Open", "open");
    const c = await teamspace("Closed", "closed");
    const p = await teamspace("Private", "private");
    const list = async (actor: Actor, query = "") => (await world.call("GET", `/teamspaces${query}`, { actor })).body.data.teamspaces as Array<Record<string, unknown>>;
    expect((await list(BUILDER)).map((t) => t.id)).toEqual([o, c, p]);
    expect((await list(VIEWER)).map((t) => [t.name, t.level, t.joined, t.canManage])).toEqual([["Open", "view", false, false], ["Closed", "none", false, false]]);
    expect((await list(VIEWER, "?all=1")).map((t) => t.id)).toEqual([o, c]);
    expect((await list(OWNER)).map((t) => t.id)).toEqual([o, c]);
    expect((await list(OWNER, "?all=1")).map((t) => [t.name, t.level, t.canManage])).toEqual([["Open", "view", true], ["Closed", "none", true], ["Private", "none", true]]);
    expect((await world.call("GET", "/teamspaces", { actor: OUTSIDER })).status).toBe(404);
    // An owner's API key manages nothing.
    expect((await list(OWNER_KEY, "?all=1")).map((t) => [t.name, t.canManage])).toEqual([["Open", false], ["Closed", false]]);
  });

  test("changing one: its owner and a workspace owner; others get 404, as for one that is not there", async () => {
    const p = await teamspace("Private", "private");
    for (const actor of [VIEWER, AGENT, OUTSIDER]) {
      expect((await world.call("PATCH", `/teamspaces/${p}`, { actor, body: { name: "Y" } })).status).toBe(404);
      expect((await world.call("POST", `/teamspaces/${p}/archive`, { actor })).status).toBe(404);
    }
    people(p).set(VIEWER.subjectId, "project_builder");
    expect((await world.call("PATCH", `/teamspaces/${p}`, { actor: VIEWER, body: { name: "Y" } })).status).toBe(404);
    expect((await world.call("PATCH", `/teamspaces/prj_${"0".repeat(32)}`, { body: { name: "Y" } })).status).toBe(404);

    const renamed = await world.call("PATCH", `/teamspaces/${p}`, { actor: BUILDER, body: { name: "Deal", defaultRole: "project_viewer" } });
    expect(renamed.body.data.teamspace).toMatchObject({ name: "Deal", defaultRole: "project_viewer", access: "private" });
    expect((await world.call("PATCH", `/teamspaces/${p}`, { body: { access: "closed" } })).body.data.teamspace.access).toBe("closed");
    expect((await world.call("PATCH", `/teamspaces/${p}`, { body: { position: "not an index!" } })).status).toBe(422);
    // Saving what is there already is no change and no entry.
    expect((await world.call("PATCH", `/teamspaces/${p}`, { body: { name: "Deal" } })).status).toBe(200);
    expect(world.database.count("events_audit_entries", "event_type = 'teamspace.updated'")).toBe(2);
  });

  test("archiving keeps its pages for its people, takes no new ones at the top, and is undone", async () => {
    const t = await teamspace("Old", "closed");
    const kept = await page("Kept", { in: t });
    const elsewhere = await page("Elsewhere");
    expect((await world.call("POST", `/teamspaces/${t}/archive`, { actor: BUILDER })).body.data.teamspace.archivedAt).not.toBeNull();
    expect((await world.call("GET", "/teamspaces", { actor: BUILDER })).body.data.teamspaces).toEqual([]);
    expect(ids((await world.call("GET", "/teamspaces?archived=1", { actor: BUILDER })).body.data.teamspaces)).toEqual([t]);
    expect((await world.call("GET", "/teamspaces?archived=1", { actor: VIEWER })).body.data.teamspaces).toEqual([]);
    expect(await open(kept, BUILDER)).toBe(200);
    expect((await world.call("POST", "/pages", { actor: BUILDER, body: { title: "New", teamspaceId: t } })).status).toBe(409);
    expect((await world.call("PATCH", `/pages/${elsewhere}`, { actor: OWNER, body: { teamspaceId: t } })).status).toBe(404);
    people(t).set(OWNER.subjectId, "project_builder");
    expect((await world.call("PATCH", `/pages/${elsewhere}`, { actor: OWNER, body: { teamspaceId: t } })).status).toBe(409);
    expect((await world.call("POST", `/teamspaces/${t}/unarchive`, { actor: BUILDER })).body.data.teamspace.archivedAt).toBeNull();
    await page("New", { in: t });
  });

  test("joining: an open one, with its default role; a closed one is by invitation, a private one is not there", async () => {
    const o = await teamspace("Open", "open", OWNER);
    const doc = await page("Doc", { in: o, actor: OWNER });
    expect((await world.call("PATCH", `/pages/${doc}`, { actor: BUILDER, body: { title: "x" } })).status).toBe(404);
    const joined = await world.call("POST", `/teamspaces/${o}/join`, { actor: BUILDER });
    expect(joined.body.data.teamspace).toMatchObject({ joined: true, level: "edit", canManage: false });
    expect((await world.call("PATCH", `/pages/${doc}`, { actor: BUILDER, body: { title: "x" } })).status).toBe(200);
    // Its owner joining again stays its owner.
    expect((await world.call("POST", `/teamspaces/${o}/join`, { actor: OWNER })).body.data.teamspace.level).toBe("full");

    const c = await teamspace("Closed", "closed", OWNER);
    const p = await teamspace("Private", "private", OWNER);
    expect((await world.call("POST", `/teamspaces/${c}/join`, { actor: BUILDER })).status).toBe(409);
    expect((await world.call("POST", `/teamspaces/${p}/join`, { actor: BUILDER })).status).toBe(404);
    expect(people(c).has(BUILDER.subjectId) || people(p).has(BUILDER.subjectId)).toBe(false);
    expect((await world.call("POST", `/teamspaces/${o}/join`, { actor: AGENT })).status).toBe(404);
  });
});

// ── Pages in teamspaces ──────────────────────────────────────

describe("pages in a teamspace", () => {
  test("open is read by every member and written by its people; closed and private by its people only", async () => {
    for (const [access, outside] of [["open", 200], ["closed", 404], ["private", 404]] as const) {
      const t = await teamspace(access, access);
      const top = await page("Top", { in: t });
      const below = await page("Below", { parentId: top });
      expect(sectionOf(below)).toBe(pageUuid(t));
      for (const id of [top, below]) {
        expect([access, await open(id, BUILDER)]).toEqual([access, 200]);
        for (const actor of [OWNER, VIEWER]) expect([access, await open(id, actor)]).toEqual([access, outside]);
        expect((await world.call("PATCH", `/pages/${id}`, { actor: OWNER, body: { title: "x" } })).status).toBe(404);
        expect(await open(id, OUTSIDER)).toBe(404);
      }
      expect((await world.call("POST", "/pages", { actor: OWNER, body: { title: "x", teamspaceId: t } })).status).toBe(404);
      expect((await world.call("POST", "/pages", { actor: OWNER, body: { title: "x", parentId: top } })).status).toBe(404);
      // An API key is a member of the workspace and in no teamspace.
      expect([access, await open(top, OWNER_KEY)]).toEqual([access, outside]);
      // Leaving ends it on the next request.
      people(t).delete(BUILDER.subjectId);
      expect([access, await open(top, BUILDER)]).toEqual([access, outside]);
    }
  });

  test("a teamspace role on an API key, were one ever written, gives it nothing", async () => {
    const t = await teamspace("P", "private");
    const top = await page("Top", { in: t });
    people(t).set(OWNER_KEY.subjectId, "project_admin");
    expect(await open(top, OWNER_KEY)).toBe(404);
  });

  test("a page of a private teamspace shared with an API key (KU-2) opens for it, and only that page", async () => {
    const t = await teamspace("P", "private");
    const shared = await page("Shared", { in: t });
    const other = await page("Other", { in: t });
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (page_id, org_id, principal, role, created_by, created_at, updated_at) SELECT id, org_id, ?, 'view', 'usr_x', '2026-12-23', '2026-12-23' FROM kp_pages WHERE id = ?`)
      .run(OWNER_KEY.subjectId, pageUuid(shared));
    expect([await open(shared, OWNER_KEY), await open(other, OWNER_KEY)]).toEqual([200, 404]);
  });

  test("the top level is one list per section, and `teamspace` picks one", async () => {
    const a = await teamspace("A", "closed");
    const b = await teamspace("B", "private");
    const inA = await page("In A", { in: a });
    const inB = await page("In B", { in: b });
    const none = await page("Workspace");
    const list = async (query: string, actor = BUILDER) => ids((await world.call("GET", `/pages${query}`, { actor })).body.data.pages);
    expect(await list("?parent=root&teamspace=none")).toEqual([none]);
    expect(await list(`?teamspace=${a}`)).toEqual([inA]);
    expect(await list(`?teamspace=${b}`)).toEqual([inB]);
    expect((await list("")).sort()).toEqual([inA, inB, none].sort());
    // Someone not in it, one that is not there: both empty.
    expect(await list(`?teamspace=${b}`, OWNER)).toEqual([]);
    expect(await list(`?teamspace=prj_${"0".repeat(32)}`, OWNER)).toEqual([]);
    expect((await world.call("GET", "/pages?teamspace=nope")).status).toBe(422);
    expect((await world.call("GET", `/pages?parent=${none}&teamspace=${a}`)).status).toBe(422);
    // Both teamspaces hold their first slot: positions are per section.
    const position = (id: string) => (world.database.db.prepare(`SELECT position FROM kp_pages WHERE id = ?`).get(pageUuid(id)) as { position: string }).position;
    expect(new Set([inA, inB, none].map(position)).size).toBe(1);
  });

  test("a create names a real section: not with a parent, not one that is missing, and a replay must match", async () => {
    const t = await teamspace("T", "open");
    const top = await page("Top", { in: t });
    const ws = await page("Workspace");
    const create = (body: Record<string, unknown>) => world.call("POST", "/pages", { actor: BUILDER, body: { title: "N", ...body } });
    expect((await create({ parentId: top, teamspaceId: t })).status).toBe(422);
    expect((await create({ teamspaceId: "T" })).status).toBe(422);
    expect((await create({ teamspaceId: `prj_${"0".repeat(32)}` })).status).toBe(404);
    expect((await create({ teamspaceId: t, afterId: ws })).status).toBe(422);
    expect((await create({ teamspaceId: t, afterId: top })).status).toBe(201);
    const id = `pg_${crypto.randomUUID().replace(/-/g, "")}`;
    expect((await create({ id, teamspaceId: t })).status).toBe(201);
    expect((await create({ id, teamspaceId: t })).status).toBe(200);
    expect((await create({ id })).status).toBe(409);
    expect((await create({ id, teamspaceId: t })).body.data.page.teamspaceId).toBe(t);
  });

  test("a guest reaches a page of a private teamspace by its grant alone, and its teamspace not at all", async () => {
    const t = await teamspace("P", "private");
    const shared = await page("Shared", { in: t });
    const other = await page("Other", { in: t });
    expect((await world.call("PUT", `/pages/${shared}/grants`, { actor: BUILDER, body: { principal: { email: "g@example.com" }, role: "view" } })).status).toBe(200);
    const guest = { "x-actor-email": "g@example.com" };
    expect(await open(shared, OUTSIDER, guest)).toBe(200);
    expect(await open(other, OUTSIDER, guest)).toBe(404);
    expect((await world.call("GET", "/teamspaces", { actor: OUTSIDER, headers: guest })).status).toBe(404);
  });

  test("Shared shows a member a page shared with them from a teamspace they are not in", async () => {
    const t = await teamspace("P", "private");
    const shared = await page("Shared", { in: t });
    await world.call("PUT", `/pages/${shared}/grants`, { actor: BUILDER, body: { principal: { userId: VIEWER.subjectId }, role: "view" } });
    expect(JSON.stringify((await world.call("GET", "/shared", { actor: VIEWER })).body.data)).toContain(shared);
    // Once they are in it, it is in their tree instead.
    people(t).set(VIEWER.subjectId, "project_viewer");
    expect(JSON.stringify((await world.call("GET", "/shared", { actor: VIEWER })).body.data)).not.toContain(shared);
  });

  test("a restricted page left with no holder is not named to a workspace owner outside its teamspace", async () => {
    const t = await teamspace("P", "private");
    const secret = await page("Lost and secret", { in: t });
    expect((await world.call("PUT", `/pages/${secret}/restriction`, { actor: BUILDER })).status).toBe(200);
    world.database.db.prepare(`UPDATE kp_page_grants SET principal = 'usr_${"9".repeat(32)}' WHERE page_id = ?`).run(pageUuid(secret));
    expect(JSON.stringify((await world.call("GET", "/restricted-pages")).body)).not.toContain("Lost and secret");
    expect((await world.call("POST", `/pages/${secret}/access/reclaim`)).status).toBe(404);
    // In the teamspace (an audited change), they may.
    people(t).set(OWNER.subjectId, "project_viewer");
    expect(JSON.stringify((await world.call("GET", "/restricted-pages")).body)).toContain("Lost and secret");
    expect((await world.call("POST", `/pages/${secret}/access/reclaim`)).status).toBe(200);
  });
});

// ── Moves ────────────────────────────────────────────────────

describe("moving pages between sections", () => {
  const move = (id: string, body: Record<string, unknown>, actor: Actor = BUILDER) => world.call("PATCH", `/pages/${id}`, { actor, body });

  test("the whole subtree goes, trashed pages included, with one audit entry and a re-check of its rooms", async () => {
    const t = await teamspace("T", "private");
    const top = await page("Top", { in: t });
    const child = await page("Child", { parentId: top });
    const gone = await page("Gone", { parentId: child });
    expect((await world.call("DELETE", `/pages/${gone}`, { actor: BUILDER })).status).toBe(200);
    rechecks = [];
    const res = await move(top, { teamspaceId: null });
    expect([res.status, res.body.data.page.teamspaceId, res.body.data.page.parentId]).toEqual([200, null, null]);
    expect([top, child, gone].map(sectionOf)).toEqual([null, null, null]);
    expect(await open(child, OWNER)).toBe(200);
    expect(rechecks).toEqual(expect.arrayContaining([top, child]));
    const entry = world.database.db.prepare(`SELECT payload FROM events_audit_entries WHERE event_type = 'page.moved'`).all() as Array<{ payload: string }>;
    expect(entry.map((e) => JSON.parse(e.payload))).toEqual([expect.objectContaining({ fromTeamspaceId: t, toTeamspaceId: null })]);
  });

  test("under a page of another section it takes that section; `parentId: null` alone stays in its own", async () => {
    const t = await teamspace("T", "closed");
    const host = await page("Host", { in: t });
    // The builder has edit in the workspace section, which is not enough to take a page out of it.
    const mine = await page("Mine");
    expect((await move(mine, { parentId: host })).status).toBe(404);
    people(t).set(OWNER.subjectId, "project_builder");
    expect((await move(mine, { parentId: host }, OWNER)).status).toBe(200);
    expect(sectionOf(mine)).toBe(pageUuid(t));
    const res = await move(mine, { parentId: null });
    expect([res.status, res.body.data.page.teamspaceId]).toEqual([200, t]);
    // Reordering beside a sibling of its own section works; one of another section is refused.
    expect((await move(mine, { beforeId: host })).status).toBe(200);
    const ws = await page("Workspace");
    expect((await move(mine, { afterId: ws })).status).toBe(422);
    expect((await move(mine, { parentId: host, teamspaceId: t })).status).toBe(422);
  });

  test("it takes full on the page and edit where it lands", async () => {
    const mine = await teamspace("Mine", "private");
    const theirs = await teamspace("Theirs", "private", OWNER);
    const doc = await page("Doc", { in: mine });
    // Not in it: 404, as if it were not there.
    expect((await move(doc, { teamspaceId: theirs })).status).toBe(404);
    people(theirs).set(BUILDER.subjectId, "project_viewer");
    expect((await move(doc, { teamspaceId: theirs })).status).toBe(404);
    people(theirs).set(BUILDER.subjectId, "project_builder");
    // Edit on the page is not enough to take it away from the others.
    people(mine).set(BUILDER.subjectId, "project_builder");
    expect((await move(doc, { teamspaceId: theirs })).status).toBe(404);
    people(mine).set(BUILDER.subjectId, "project_admin");
    expect((await move(doc, { teamspaceId: theirs })).status).toBe(200);
  });

  test("a restricted page inside that the mover cannot open refuses the move, trashed or not", async () => {
    const t = await teamspace("T", "closed");
    const top = await page("Top", { in: t });
    people(t).set(OWNER.subjectId, "project_builder");
    const hidden = await page("Hidden", { parentId: top, actor: OWNER });
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(pageUuid(hidden), ORG_A, OWNER.subjectId);
    expect((await move(top, { teamspaceId: null })).status).toBe(409);
    world.database.db.prepare(`UPDATE kp_pages SET trashed_at = '2026-12-22', trashed_root = id WHERE id = ?`).run(pageUuid(hidden));
    expect((await move(top, { teamspaceId: null })).status).toBe(409);
    expect([top, hidden].map(sectionOf)).toEqual([pageUuid(t), pageUuid(t)]);
  });

  test("a move that loses to another one leaves every page in one section", async () => {
    const a = await teamspace("A", "closed");
    const b = await teamspace("B", "closed");
    const top = await page("Top", { in: a });
    const child = await page("Child", { parentId: top });
    let raced = false;
    world.database.intercept = async (sql) => {
      if (raced || !sql.startsWith("UPDATE kp_pages SET")) return;
      raced = true;
      world.database.intercept = null;
      expect((await move(top, { teamspaceId: null })).status).toBe(200);
    };
    const res = await move(top, { teamspaceId: b });
    expect([raced, res.status]).toEqual([true, 409]);
    expect([top, child].map(sectionOf)).toEqual([null, null]);
  });

  test("a restore whose place is gone lands at the top of its own teamspace", async () => {
    const t = await teamspace("T", "private");
    const top = await page("Top", { in: t });
    const child = await page("Child", { parentId: top });
    await world.call("DELETE", `/pages/${child}`, { actor: BUILDER });
    await world.call("DELETE", `/pages/${top}`, { actor: BUILDER });
    const res = await world.call("POST", `/pages/${child}/restore`, { actor: BUILDER });
    expect([res.status, res.body.data.page.parentId, res.body.data.page.teamspaceId]).toEqual([200, null, t]);
    expect(await open(child, OWNER)).toBe(404);
  });
});

// ── Leaks ────────────────────────────────────────────────────

describe("a private teamspace tells nobody outside it anything", () => {
  test("the tree, search, backlinks, recents, favourites, trash, databases, readable-pages and an agent", async () => {
    const pub = await page("Public");
    const t = await teamspace("Zebracorn takeover", "private");
    const secret = await page("Zebracorn plan", { in: t });
    const below = await page("Zebracorn budget", { parentId: secret });
    const db = await page("Zebracorn table", { in: t, kind: "database" });
    expect((await world.call("POST", `/databases/${db}/rows`, { actor: BUILDER, body: { title: "Zebracorn row" } })).status).toBe(201);
    await world.call("POST", `/pages/${secret}/blocks`, { actor: BUILDER, body: { blocks: [{ type: "paragraph", content: [{ type: "text", text: "zebracorn body", styles: {} }, { type: "pageLink", props: { pageId: pub } }] }] } });
    const trashed = await page("Zebracorn bin", { in: t });
    // The owner was in it once, opened and starred its page, and has left.
    people(t).set(OWNER.subjectId, "project_viewer");
    expect(await open(secret, OWNER)).toBe(200);
    await world.call("PUT", `/favorites/${secret}`);
    await world.call("DELETE", `/pages/${trashed}`, { actor: BUILDER });
    people(t).delete(OWNER.subjectId);

    const connection = (await world.call("POST", "/agent-connections", { body: { name: "Agent", access: "write" } })).body.data.connection.id as string;
    const gets = [
      "/pages", "/pages?all=1", "/pages?q=zebracorn", `/pages?teamspace=${t}`, `/pages?parent=${secret}`, "/search?q=zebracorn", `/pages/${pub}/backlinks`,
      "/recents", "/favorites", "/trash", "/shared", "/restricted-pages", "/templates", "/my-tasks", "/teamspaces", "/teamspaces?archived=1",
      `/pages/${secret}`, `/pages/${below}`, `/pages/${secret}/content`, `/pages/${secret}/blocks`, `/pages/${secret}/access`, `/databases/${db}`, `/pages/${secret}/export?format=markdown&subtree=1`,
    ];
    const control = JSON.stringify((await world.call("GET", "/search?q=zebracorn", { actor: BUILDER })).body);
    expect(control).toMatch(/zebracorn/i);
    for (const headers of [{}, { "x-agent-connection-id": connection }] as Record<string, string>[]) {
      for (const actor of headers["x-agent-connection-id"] ? [OWNER] : [OWNER, VIEWER, OWNER_KEY]) {
        for (const path of gets) {
          const res = await world.call("GET", path, { actor, headers });
          const text = JSON.stringify(res.body).replaceAll("?q=zebracorn", "");
          expect([path, /zebracorn/i.test(text)]).toEqual([path, false]);
          expect([path, [secret, below, db].some((id) => text.includes(id))]).toEqual([path, false]);
        }
        const readable = await world.call("POST", "/readable-pages", { actor, headers, body: { pageIds: [secret, below, db, pub] } });
        expect(readable.body.data.pageIds).toEqual([pub]);
      }
    }
    expect((await world.call("POST", `/databases/${db}/query`, { body: {} })).status).toBe(404);
  });

  test("an agent works in its member's teamspaces up to its own access, and a confined one sees none", async () => {
    const t = await teamspace("T", "private");
    const top = await page("Top", { in: t });
    const connect = async (body: Record<string, unknown>) =>
      ({ "x-agent-connection-id": (await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "A", ...body } })).body.data.connection.id as string });
    const [write, read, confined] = [await connect({ access: "write" }), await connect({ access: "read" }), await connect({ access: "write", rootPageId: top })];
    const create = (headers: Record<string, string>) => world.call("POST", "/pages", { actor: BUILDER, headers, body: { title: "By agent", teamspaceId: t } });
    expect([(await create(write)).status, (await create(read)).status, (await create(confined)).status]).toEqual([201, 404, 404]);
    expect((await world.call("GET", "/teamspaces", { actor: BUILDER, headers: write })).body.data.teamspaces).toMatchObject([{ level: "edit", canManage: false }]);
    expect((await world.call("GET", "/teamspaces", { actor: BUILDER, headers: read })).body.data.teamspaces).toMatchObject([{ level: "view" }]);
    expect((await world.call("GET", "/teamspaces", { actor: BUILDER, headers: confined })).body.data.teamspaces).toEqual([]);
    // Moving a page out of a teamspace needs full, which no agent has.
    expect((await world.call("PATCH", `/pages/${top}`, { actor: BUILDER, headers: write, body: { teamspaceId: null } })).status).toBe(404);
  });
});

// ── Live rooms ───────────────────────────────────────────────

describe("the rooms of a teamspace's pages check again", () => {
  test("when its access changes, not when its name does", async () => {
    const t = await teamspace("T", "open");
    const a = await page("A", { in: t });
    const b = await page("B", { parentId: a });
    await page("Elsewhere");
    rechecks = [];
    await world.call("PATCH", `/teamspaces/${t}`, { actor: BUILDER, body: { name: "U" } });
    expect(rechecks).toEqual([]);
    await world.call("PATCH", `/teamspaces/${t}`, { actor: BUILDER, body: { access: "private" } });
    expect(rechecks.sort()).toEqual([a, b].sort());
  });

  test("when membership-worker says its people changed, and for nobody else", async () => {
    const t = await teamspace("T", "open");
    const a = await page("A", { in: t });
    const tell = (caller: string | null, body: unknown, host = "pages.internal") =>
      route(
        new Request(`https://${host}/v1/internal/pages/teamspaces/recheck`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(caller ? { "x-internal-caller": caller } : {}) },
          body: JSON.stringify(body),
        }),
        world.env,
      );
    const good = { orgId: ORG_A, projectIds: [pageUuid(t)] };
    rechecks = [];
    for (const caller of [null, "mcp-worker"]) expect((await tell(caller, good)).status).toBe(404);
    expect((await tell("membership-worker", good, "keeper.example")).status).toBe(404);
    expect((await tell("membership-worker", { orgId: ORG_A_PUBLIC, projectIds: [] })).status).toBe(422);
    expect(rechecks).toEqual([]);
    expect((await tell("membership-worker", good)).status).toBe(200);
    expect(rechecks).toEqual([a]);

    // KT-7: somebody left. Being in the workspace opened its own pages and an open teamspace's.
    const loose = await page("Loose");
    rechecks = [];
    expect((await tell("membership-worker", { orgId: ORG_A, projectIds: [], left: "somebody" })).status).toBe(422);
    expect(rechecks).toEqual([]);
    expect((await tell("membership-worker", { orgId: ORG_A, projectIds: [], left: `usr_${"9".repeat(32)}` })).status).toBe(200);
    expect(rechecks.sort()).toEqual([a, loose].sort());

    // KR-25: pages that were shared with their email, and what is under them.
    const child = await page("Child", { parentId: loose });
    rechecks = [];
    expect((await tell("membership-worker", { orgId: ORG_A, projectIds: [], pageIds: [loose] })).status).toBe(422);
    expect((await tell("membership-worker", { orgId: ORG_B, projectIds: [], pageIds: [pageUuid(loose)] })).status).toBe(200);
    expect(rechecks).toEqual([]);
    expect((await tell("membership-worker", { orgId: ORG_A, projectIds: [], pageIds: [pageUuid(loose)] })).status).toBe(200);
    expect(rechecks.sort()).toEqual([loose, child].sort());
  });
});

// ── What the review of KT-2 found ────────────────────────────

describe("a database and its rows stay in one section", () => {
  async function database(actor: Actor, where?: string): Promise<{ db: string; row: string }> {
    const db = await page("Deals", { kind: "database", actor, ...(where ? { in: where } : {}) });
    const made = await world.call("POST", `/databases/${db}/rows`, { actor, body: { title: "SecretRow" } });
    expect(made.status).toBe(201);
    return { db, row: made.body.data.page.id as string };
  }

  it("a row does not leave its database: not to a section, not to the top, not under another page", async () => {
    const t = await teamspace("Private", "private");
    people(t).set(OWNER.subjectId, "project_admin");
    const { db, row } = await database(OWNER);
    const other = await page("Other", { actor: OWNER });
    for (const body of [{ teamspaceId: t }, { parentId: null }, { parentId: other }, { teamspaceId: null }]) {
      const moved = await world.call("PATCH", `/pages/${row}`, { actor: OWNER, body });
      expect([body, moved.status]).toEqual([body, 422]);
    }
    // Naming its own database, a rename and a reorder still work.
    expect((await world.call("PATCH", `/pages/${row}`, { actor: OWNER, body: { parentId: db, title: "Renamed" } })).status).toBe(200);
  });

  it("a row detached before this rule follows its database into a private teamspace", async () => {
    const t = await teamspace("Private", "private");
    people(t).set(OWNER.subjectId, "project_admin");
    const { db, row } = await database(OWNER);
    world.database.db.prepare(`UPDATE kp_pages SET parent_id = NULL, position = 'zz' WHERE id = ?`).run(pageUuid(row));
    expect((await world.call("PATCH", `/pages/${db}`, { actor: OWNER, body: { teamspaceId: t } })).status).toBe(200);
    expect(sectionOf(row)).toBe(pageUuid(t));
    expect([await open(db, VIEWER), await open(row, VIEWER)]).toEqual([404, 404]);
  });

  it("a detached row the mover has no access to refuses the move", async () => {
    const t = await teamspace("Private", "private");
    people(t).set(OWNER.subjectId, "project_admin");
    const { db, row } = await database(OWNER);
    world.database.db.prepare(`UPDATE kp_pages SET parent_id = NULL, position = 'zz' WHERE id = ?`).run(pageUuid(row));
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, 'x', '2026-01-01')`).run(pageUuid(row), ORG_A);
    expect((await world.call("PATCH", `/pages/${db}`, { actor: OWNER, body: { teamspaceId: t } })).status).toBe(409);
  });
});

describe("a list rollup keeps a teamspace's rows inside it", () => {
  async function rollup(source: string): Promise<string> {
    const linked = (await world.call("POST", `/databases/${source}/rows`, { actor: BUILDER, body: { title: "ZEBRA" } })).body.data.page.id;
    const db = await page("Reader", { kind: "database" });
    const row = (await world.call("POST", `/databases/${db}/rows`, { actor: BUILDER, body: { title: "r" } })).body.data.page.id;
    const relation = await world.call("POST", `/databases/${db}/properties`, { actor: BUILDER, body: { name: "R", type: "relation", config: { targetDatabaseId: source } } });
    const relationId = relation.body.data.property.id as string;
    expect((await world.call("PUT", `/pages/${row}/relations/${relationId}`, { actor: BUILDER, body: { targetRowIds: [linked] } })).status).toBe(200);
    const rolled = await world.call("POST", `/databases/${db}/properties`, {
      actor: BUILDER,
      body: { name: "Names", type: "rollup", config: { relationPropertyId: relationId, targetPropertyId: "title", fn: "show_original" } },
    });
    expect(rolled.status).toBe(201);
    return db;
  }
  const shows = async (db: string, actor: Actor) => JSON.stringify((await world.call("POST", `/databases/${db}/query`, { actor, body: {} })).body).includes("ZEBRA");

  it("rows of a private or closed teamspace are not shown outside it; an open one's are", async () => {
    for (const [access, shown] of [["private", false], ["closed", false], ["open", true]] as const) {
      const source = await page(`Source ${access}`, { kind: "database", in: await teamspace(`T ${access}`, access) });
      expect([access, await shows(await rollup(source), VIEWER)]).toEqual([access, shown]);
    }
  });

  it("moving the source into a private teamspace takes its values away", async () => {
    const t = await teamspace("Private", "private", OWNER);
    const source = await page("Source", { kind: "database" });
    const db = await rollup(source);
    expect(await shows(db, VIEWER)).toBe(true);
    expect((await world.call("PATCH", `/pages/${source}`, { actor: OWNER, body: { teamspaceId: t } })).status).toBe(200);
    expect(await shows(db, VIEWER)).toBe(false);
  });

  it("closing an open teamspace takes its values away, and opening it brings them back", async () => {
    const t = await teamspace("Open", "open");
    const db = await rollup(await page("Source", { kind: "database", in: t }));
    expect(await shows(db, VIEWER)).toBe(true);
    expect((await world.call("PATCH", `/teamspaces/${t}`, { actor: BUILDER, body: { access: "private" } })).status).toBe(200);
    expect(await shows(db, VIEWER)).toBe(false);
    expect((await world.call("PATCH", `/teamspaces/${t}`, { actor: BUILDER, body: { access: "open" } })).status).toBe(200);
    expect(await shows(db, VIEWER)).toBe(true);
  });
});

describe("the audit log names no page of a teamspace its reader may not be in", () => {
  const log = () => JSON.stringify([
    world.database.db.prepare("SELECT * FROM events_audit_entries").all(),
    world.database.db.prepare("SELECT * FROM events_event_log").all(),
  ]);

  /** An export answers a file, not JSON; its body is read so the event is written. */
  async function exportPage(id: string): Promise<void> {
    const res = await route(
      new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/pages/${id}/export?format=markdown`, {
        headers: { "x-request-id": "req_test", "x-actor-subject-id": BUILDER.subjectId, "x-actor-subject-type": BUILDER.subjectType },
      }),
      world.env,
    );
    expect(res.status).toBe(200);
    await res.arrayBuffer();
  }

  it("private and closed: the entry is there, without the title or a name from the page", async () => {
    for (const access of ["private", "closed"] as const) {
      const t = await teamspace(`T ${access}`, access);
      const id = await page("Zebra secret", { in: t, kind: "database" });
      await world.call("POST", `/databases/${id}/properties`, { actor: BUILDER, body: { name: "Quagga", type: "text" } });
      await world.call("PUT", `/pages/${id}/template`, { actor: BUILDER, body: {} });
      await exportPage(id);
      await world.call("POST", `/pages/${id}/comments`, { actor: BUILDER, body: { body: "hm", blockId: "block-1" } });
      await world.call("DELETE", `/pages/${id}`, { actor: BUILDER });
      expect(log()).toContain(id);
    }
    await purgeExpiredTrash(world.env, new Date(Date.now() + 40 * 24 * 60 * 60 * 1000));
    const types = (world.database.db.prepare("SELECT DISTINCT type FROM events_event_log").all() as Array<{ type: string }>).map((r) => r.type);
    expect(types).toEqual(expect.arrayContaining(["page.created", "database.property.created", "template.marked", "page.exported", "comment.created", "page.trashed", "page.purged"]));
    expect(log()).not.toMatch(/Zebra|Quagga/);
  });

  it("a page or teamspace that cannot be found is not named", async () => {
    const executor = createSqlExecutor(world.env.PLATFORM_DB!);
    const nobody = "00000000-0000-4000-8000-000000000000";
    expect(await isUnnamed(executor, ORG_A, { pageId: nobody })).toBe(true);
    expect(await isUnnamed(executor, ORG_A, { teamspaceId: nobody })).toBe(true);
    expect(await isUnnamed(executor, ORG_A, { teamspaceId: null })).toBe(false);
  });

  it("open, and the workspace section: with the title, as before", async () => {
    await page("Heron notes", { in: await teamspace("Open", "open") });
    await page("Egret notes");
    expect(log()).toMatch(/Heron notes/);
    expect(log()).toMatch(/Egret notes/);
  });
});

describe("when the access question cannot be answered", () => {
  it("a page answers 503, not 404: a room drops a person's edits on a 404", async () => {
    const id = await page("Here");
    world.database.db.exec(`ALTER TABLE kp_teamspaces RENAME TO kp_teamspaces_gone`);
    expect(await open(id, BUILDER)).toBe(503);
    expect((await world.call("GET", `/pages/${id}/access`, { actor: BUILDER })).status).toBe(503);
  });
});

it("a change of people asks a bounded number of rooms to check again", async () => {
  const { recheckBudget, RECHECK_TOTAL } = await import("@pages-worker/handlers/teamspaces");
  expect(recheckBudget(1)).toBe(200);
  for (const n of [1, 3, 10, 100]) expect(recheckBudget(n) * n).toBeLessThanOrEqual(RECHECK_TOTAL);
  expect(recheckBudget(100)).toBeGreaterThan(0);
});

describe("the order of teamspaces (KR-20)", () => {
  const make = async (name: string, access: string, actor = OWNER) =>
    (await world.call("POST", "/teamspaces", { actor, body: { name, access } })).body.data.teamspace.id as string;
  const listed = async (actor = VIEWER, query = "") =>
    ((await world.call("GET", `/teamspaces${query}`, { actor })).body.data.teamspaces as Array<{ id: string; name: string; position: string }>).sort((a, b) => (a.position < b.position ? -1 : 1));

  test("a member's positions follow one another; who manages all has the stored ones", async () => {
    await make("One", "open");
    for (const name of ["P1", "P2"]) await make(name, "private");
    await make("Two", "open");
    expect((await listed()).map((t) => [t.name, t.position])).toEqual([["One", "a0"], ["Two", "a1"]]);
    expect((await listed(OWNER, "?all=1")).map((t) => t.position)).toEqual(["a0", "a1", "a2", "a3"]);
  });

  test("its owner moves a teamspace by the positions they see", async () => {
    await make("One", "open");
    await make("P", "private");
    await make("Two", "open");
    const mine = await make("Mine", "open", BUILDER);
    const move = (position: string) => world.call("PATCH", `/teamspaces/${mine}`, { actor: BUILDER, body: { position } });
    const [one, two, last] = await listed(BUILDER);
    expect((await move(last!.position)).body.data.teamspace.position).toBe(last!.position);
    const between = await move(keyBetween(one!.position, two!.position)!);
    expect(between.status).toBe(200);
    expect((await listed(BUILDER)).map((t) => t.name)).toEqual(["One", "Mine", "Two"]);
    expect(between.body.data.teamspace.position).toBe((await listed(BUILDER))[1]!.position);
    await move(keyBetween(null, one!.position)!);
    expect((await listed()).map((t) => t.name)).toEqual(["Mine", "One", "Two"]);
    expect((await move("b05")).status).toBe(200);
    expect((await listed(OWNER, "?all=1")).map((t) => t.name).filter((n) => n !== "P")).toEqual(["One", "Two", "Mine"]);
  });

  test("a move gives a position no other teamspace has", async () => {
    for (const [name, access] of [["P0", "private"], ["One", "open"], ["P1", "private"], ["P2", "private"], ["Two", "open"], ["P3", "private"]] as const) await make(name, access);
    const mine = await make("Mine", "open", BUILDER);
    const all = async () => {
      const stored = await listed(OWNER, "?all=1");
      expect(new Set(stored.map((t) => t.position)).size).toBe(stored.length);
      return stored.map((t) => t.name);
    };
    const move = async (position: string) => expect((await world.call("PATCH", `/teamspaces/${mine}`, { actor: BUILDER, body: { position } })).status).toBe(200);
    const [one, two] = await listed(BUILDER);
    await move(keyBetween(one!.position, two!.position)!);
    expect(await all()).toEqual(["P0", "One", "Mine", "P1", "P2", "Two", "P3"]);
    await move("b05");
    expect(await all()).toEqual(["P0", "One", "P1", "P2", "Two", "Mine", "P3"]);
    await move(keyBetween(null, one!.position)!);
    expect(await all()).toEqual(["P0", "Mine", "One", "P1", "P2", "Two", "P3"]);
  });

  test("the only one a person knows of stays where it is", async () => {
    await make("P", "private");
    const mine = await make("Mine", "open", BUILDER);
    expect((await world.call("PATCH", `/teamspaces/${mine}`, { actor: BUILDER, body: { position: "a5" } })).body.data.teamspace.position).toBe("a0");
    expect((await listed(OWNER, "?all=1")).map((t) => [t.name, t.position])).toEqual([["P", "a0"], ["Mine", "a1"]]);
  });

  test("two with one position: a move goes after both", async () => {
    const [a, b] = [await make("A", "open"), await make("B", "open")];
    await make("C", "open");
    const mine = await make("Mine", "open", BUILDER);
    world.database.db.prepare(`UPDATE kp_teamspaces SET position = 'a0' WHERE name IN ('A', 'B')`).run();
    const [first, second] = await listed(BUILDER);
    expect(new Set([first!.id, second!.id])).toEqual(new Set([a, b]));
    await world.call("PATCH", `/teamspaces/${mine}`, { actor: BUILDER, body: { position: keyBetween(first!.position, second!.position)! } });
    expect((await listed(BUILDER)).map((t) => t.name).slice(2)).toEqual(["Mine", "C"]);
  });

  test("an archived one leaves no gap for who is not in it", async () => {
    await make("One", "open");
    const old = await make("Old", "open");
    await make("Two", "open");
    await world.call("POST", `/teamspaces/${old}/archive`);
    expect((await listed()).map((t) => t.position)).toEqual(["a0", "a1"]);
  });
});

/** KR-29: the fields the public API's document says every teamspace has, and those of an object in it. */
function promised(name: string): string[] {
  const file = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "apps/api-edge/src/generated/openapi.json");
  type Schema = { required?: string[]; properties?: Record<string, Schema> };
  const schema = (JSON.parse(readFileSync(file, "utf8")) as { components: { schemas: Record<string, Schema> } }).components.schemas[name]!;
  return schema.required!.flatMap((key) => [key, ...(schema.properties![key]!.required ?? []).map((inner) => `${key}.${inner}`)]);
}
const has = (item: unknown, path: string): boolean => {
  let at = item;
  for (const key of path.split(".")) {
    if (!at || typeof at !== "object" || !(key in at)) return false;
    at = (at as Record<string, unknown>)[key];
  }
  return true;
};

test("a key gets every field the public API's document promises (KR-29)", async () => {
  await teamspace("Sales", "open");
  const res = await world.call("GET", "/teamspaces", { actor: AGENT });
  expect([res.status, res.body.data.teamspaces.length]).toEqual([200, 1]);
  expect(promised("Teamspace").filter((path) => !has(res.body.data.teamspaces[0], path))).toEqual([]);
});
