// keeper-teams KT-1: the people of a teamspace, through the worker's router,
// on a real SQLite with the real policy engine.

import {
  ADMIN, BUILDER, ORG, ORG_PUBLIC, OTHER, OTHER_ORG, OTHER_ORG_PUBLIC, OUTSIDER, OWNER, TEAM, TEAM_PUBLIC, VIEWER,
  createWorld, sp, usr, type World,
} from "./harness";

let world: World;
beforeEach(() => {
  world = createWorld();
  world.join(OWNER, "owner");
  world.join(ADMIN, "admin");
  world.join(BUILDER, "builder");
  world.join(VIEWER, "viewer");
  world.join(OTHER, "builder");
  world.join(OUTSIDER, "owner", OTHER_ORG);
  // BUILDER made the teamspace: its first and only owner.
  world.give(BUILDER, "project_admin");
});
afterEach(() => world.close());

const MEMBERS = `/projects/${TEAM_PUBLIC}/members`;
const put = (subject: string, role: string, actor = BUILDER) => world.call("PUT", `${MEMBERS}/${subject}`, { actor, body: { role } });
const del = (subject: string, actor = BUILDER) => world.call("DELETE", `${MEMBERS}/${subject}`, { actor });
const list = (actor = BUILDER) => world.call("GET", MEMBERS, { actor });
const roles = async () => Object.fromEntries(((await list()).body.data.members as Array<{ subjectId: string; role: string }>).map((m) => [m.subjectId, m.role]));
const events = () => world.rows(`SELECT event_type, category, actor_id, project_id, payload FROM events_audit_entries ORDER BY rowid`);

describe("reading", () => {
  it("a member and the workspace's owners and admins see the people; anyone else gets 404", async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.data.members).toEqual([{ subjectType: "user", subjectId: BUILDER, role: "project_admin", via: "direct", joinedAt: expect.any(String) }]);
    expect((await list(OWNER)).status).toBe(200);
    expect((await list(ADMIN)).status).toBe(200);
    expect((await list(OTHER)).status).toBe(404);
    expect((await list(VIEWER)).status).toBe(404);
    expect((await list(OUTSIDER)).status).toBe(404);
  });

  it("a project nobody ever held, or one of another workspace, is not a teamspace here", async () => {
    const other = `prj_${"d".repeat(32)}`;
    expect((await world.call("GET", `/projects/${other}/members`)).status).toBe(404);
    expect((await world.call("PUT", `/projects/${other}/members/${OTHER}`, { body: { role: "project_viewer" } })).status).toBe(404);
    expect((await world.call("GET", MEMBERS, { actor: OUTSIDER, org: OTHER_ORG_PUBLIC })).status).toBe(404);
    expect((await world.call("PUT", `${MEMBERS}/${OUTSIDER}`, { actor: OUTSIDER, org: OTHER_ORG_PUBLIC, body: { role: "project_admin" } })).status).toBe(404);
  });

  it("leaves out people who are no longer in the workspace, and API keys", async () => {
    world.give(OTHER, "project_viewer");
    world.give(sp(7), "project_admin");
    world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, OTHER);
    expect(await roles()).toEqual({ [BUILDER]: "project_admin" });
  });
});

describe("changing", () => {
  it("its owner adds people, changes a role and removes them; each is audited", async () => {
    expect((await put(OTHER, "project_viewer")).body.data).toEqual({ member: { subjectId: OTHER, role: "project_viewer" } });
    expect((await put(OTHER, "project_builder")).status).toBe(200);
    expect(await roles()).toEqual({ [BUILDER]: "project_admin", [OTHER]: "project_builder" });
    expect((await del(OTHER)).body.data).toEqual({ removed: true });
    expect(await roles()).toEqual({ [BUILDER]: "project_admin" });
    expect((await del(OTHER)).status).toBe(404);
    expect(events().map((e) => [e.event_type, e.category, e.actor_id, e.project_id])).toEqual([
      ["teamspace.member.added", "teamspaces", BUILDER, TEAM],
      ["teamspace.member.added", "teamspaces", BUILDER, TEAM],
      ["teamspace.member.removed", "teamspaces", BUILDER, TEAM],
    ]);
    expect(JSON.parse(String(events()[1]!.payload))).toMatchObject({ projectId: TEAM_PUBLIC, subjectId: OTHER, role: "project_builder", previousRole: "project_viewer", self: false });
  });

  it("setting the role a person already has writes nothing", async () => {
    await put(OTHER, "project_viewer");
    const before = world.rows(`SELECT COUNT(*) AS n FROM membership_role_assignments`)[0]!.n;
    expect((await put(OTHER, "project_viewer")).status).toBe(200);
    expect(world.rows(`SELECT COUNT(*) AS n FROM membership_role_assignments`)[0]!.n).toBe(before);
    expect(events()).toHaveLength(1);
  });

  it("a member who is not an owner cannot change anyone, or raise themselves; they can leave", async () => {
    await put(OTHER, "project_builder");
    expect((await put(OTHER, "project_admin", OTHER)).status).toBe(404);
    expect((await put(VIEWER, "project_viewer", OTHER)).status).toBe(404);
    expect((await del(BUILDER, OTHER)).status).toBe(404);
    expect((await del(OTHER, OTHER)).status).toBe(200);
    // And nobody adds themselves: joining goes through pages-worker.
    expect((await put(OTHER, "project_viewer", OTHER)).status).toBe(404);
  });

  it("a workspace admin may add themselves, and the entry says they did", async () => {
    expect((await put(ADMIN, "project_viewer", ADMIN)).status).toBe(200);
    expect(JSON.parse(String(events()[0]!.payload))).toMatchObject({ subjectId: ADMIN, self: true });
  });

  it("refuses someone outside the workspace, an API key as a member, and a role that is not a teamspace's", async () => {
    expect((await put(OUTSIDER, "project_viewer")).status).toBe(422);
    expect((await put(sp(7), "project_viewer")).status).toBe(404);
    expect((await put(OTHER, "admin")).status).toBe(422);
    expect((await put(OTHER, "owner")).status).toBe(422);
    expect(await roles()).toEqual({ [BUILDER]: "project_admin" });
  });

  it("an API key never changes people, whatever role it holds", async () => {
    world.join(sp(8), "owner");
    expect((await put(OTHER, "project_viewer", sp(8))).status).toBe(404);
    expect((await del(BUILDER, sp(8))).status).toBe(404);
  });

  it("adding someone in a teamspace leaves their workspace role alone", async () => {
    await put(OTHER, "project_admin");
    await del(OTHER);
    expect(world.rows(`SELECT role FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL`, OTHER)).toEqual([{ role: "builder" }]);
  });
});

describe("a teamspace keeps an owner", () => {
  it("the last owner cannot be removed, leave or step down (409), and nothing is written", async () => {
    await put(OTHER, "project_builder");
    for (const res of [await del(BUILDER, OWNER), await del(BUILDER), await put(BUILDER, "project_viewer"), await put(BUILDER, "project_builder", OWNER)]) {
      expect(res.status).toBe(409);
      expect(res.body.error!.details).toEqual({ reason: "last_owner" });
    }
    expect(await roles()).toEqual({ [BUILDER]: "project_admin", [OTHER]: "project_builder" });
    expect(events()).toHaveLength(1);
  });

  it("with a second owner either may go, not both at once", async () => {
    await put(OTHER, "project_admin");
    const statuses = (await Promise.all([del(BUILDER, OWNER), del(OTHER, OWNER)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(Object.values(await rolesAs(OWNER))).toEqual(["project_admin"]);
  });

  it("an API key or someone who left the workspace is not the owner that remains", async () => {
    world.give(sp(7), "project_admin");
    world.give(OTHER, "project_admin");
    world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, OTHER);
    expect((await del(BUILDER)).status).toBe(409);
  });

  const rolesAs = async (actor: string) =>
    Object.fromEntries(((await list(actor)).body.data.members as Array<{ subjectId: string; role: string }>).map((m) => [m.subjectId, m.role]));
});

describe("PUT /v1/internal/membership/project-members", () => {
  const NEW = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const body = (subjectId: string, role = "project_admin", projectId = NEW, mode = role === "project_admin" ? "create" : "join") => ({ orgId: ORG, projectId, subjectId, role, mode });

  it("gives a new teamspace its owner, and lets a person join, for pages-worker only", async () => {
    expect((await world.internal("project-members", body(OTHER))).status).toBe(200);
    const res = await world.call("GET", `/projects/prj_${NEW.replace(/-/g, "")}/members`, { actor: OTHER });
    expect(res.body.data.members).toMatchObject([{ subjectId: OTHER, role: "project_admin" }]);
    expect(events()[0]).toMatchObject({ actor_id: OTHER, event_type: "teamspace.member.added" });
    expect((await world.internal("project-members", body(VIEWER), null)).status).toBe(404);
    expect((await world.internal("project-members", body(VIEWER), "api-edge")).status).toBe(404);
  });

  it("refuses a person outside the workspace and malformed input", async () => {
    expect((await world.internal("project-members", body(OUTSIDER))).status).toBe(422);
    expect((await world.internal("project-members", body("sp_1"))).status).toBe(422);
    expect((await world.internal("project-members", body(OTHER, "admin"))).status).toBe(422);
    expect((await world.internal("project-members", { ...body(OTHER), orgId: ORG_PUBLIC })).status).toBe(422);
    expect((await world.internal("project-members", body(usr(3)), "pages-worker", "POST")).status).toBe(405);
  });

  // Review of KT-1, M2.
  it("joining never changes a role someone already has, and answers with it", async () => {
    await put(OTHER, "project_admin");
    const res = await world.internal("project-members", body(OTHER, "project_viewer", TEAM));
    expect(res.status).toBe(200);
    expect(res.body.data.member).toEqual({ subjectId: OTHER, role: "project_admin" });
    expect(await roles()).toEqual({ [BUILDER]: "project_admin", [OTHER]: "project_admin" });
    expect(events()).toHaveLength(1);
  });

  it("nobody becomes an owner by joining, and a teamspace is created once", async () => {
    expect((await world.internal("project-members", body(OTHER, "project_admin", TEAM, "join"))).status).toBe(422);
    expect((await world.internal("project-members", body(OTHER, "project_viewer", NEW, "create"))).status).toBe(422);
    expect((await world.internal("project-members", { ...body(OTHER), mode: undefined })).status).toBe(422);
    expect((await world.internal("project-members", body(OTHER, "project_admin", TEAM))).status).toBe(409);
    // Not even after everyone has gone: the project was a teamspace already.
    world.rows(`UPDATE membership_role_assignments SET revoked_at = '2026-01-01' WHERE scope_ref = ?`, TEAM);
    expect((await world.internal("project-members", body(OTHER, "project_admin", TEAM))).status).toBe(409);
  });
});

// Review of KT-1, M4: the audit entry is the control on who enters a private
// teamspace, so a change without one does not happen.
describe("a change and its audit entry land together", () => {
  it("when the entry cannot be written, neither is the change", async () => {
    await put(OTHER, "project_viewer");
    world.db.exec(`CREATE TRIGGER no_audit BEFORE INSERT ON events_audit_entries BEGIN SELECT RAISE(ABORT, 'audit down'); END`);
    expect((await put(ADMIN, "project_admin", ADMIN)).status).toBe(503);
    expect((await put(OTHER, "project_builder")).status).toBe(503);
    expect((await del(OTHER)).status).toBe(503);
    world.db.exec(`DROP TRIGGER no_audit`);
    expect(await roles()).toEqual({ [BUILDER]: "project_admin", [OTHER]: "project_viewer" });
  });

  it("a refused change leaves no entry", async () => {
    expect((await put(BUILDER, "project_viewer")).status).toBe(409);
    expect((await del(BUILDER)).status).toBe(409);
    expect((await put(OUTSIDER, "project_viewer")).status).toBe(422);
    expect(events()).toEqual([]);
  });
});

// Review of KT-1, M3: a project-scoped API key is not one of its people.
it("an API key with a role in the teamspace does not read its people", async () => {
  world.give(sp(7), "project_viewer");
  expect((await world.call("GET", MEMBERS, { actor: sp(7) })).status).toBe(404);
});

// Review of KT-1, M1: leaving the workspace ends teamspace roles too.
describe("removing someone from the workspace", () => {
  const remove = (subject: string) => {
    const id = String(world.rows(`SELECT id FROM membership_organization_members WHERE subject_id = ? AND org_id = ?`, subject, ORG)[0]!.id);
    return world.call("DELETE", `/members/mem_${id.replace(/-/g, "")}`, { actor: ADMIN });
  };

  it("audits each teamspace they leave, and names the ones left without an owner", async () => {
    await put(OTHER, "project_builder");
    const res = await remove(BUILDER);
    expect(res.status).toBe(200);
    expect(res.body.data.teamspacesWithoutOwner).toEqual([TEAM_PUBLIC]);
    const left = events().filter((e) => e.event_type === "teamspace.member.removed");
    expect(left).toMatchObject([{ category: "teamspaces", actor_id: ADMIN, project_id: TEAM }]);
    expect(JSON.parse(String(left[0]!.payload))).toMatchObject({ projectId: TEAM_PUBLIC, subjectId: BUILDER, previousRole: "project_admin", ownerless: true, reason: "left_workspace" });
    // An admin can give it an owner again.
    expect((await put(OTHER, "project_admin", ADMIN)).status).toBe(200);
  });

  it("takes out somebody in more teamspaces than one batch records, with an entry for each", async () => {
    const teams = Array.from({ length: 230 }, (_, i) => `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, "0")}`);
    for (const team of teams) world.give(OTHER, "project_admin", team);
    expect((await remove(OTHER)).body.data.teamspacesWithoutOwner).toHaveLength(230);
    expect(events().filter((e) => e.event_type === "teamspace.member.removed").map((e) => e.project_id).sort()).toEqual(teams);
    expect(world.rows(`SELECT id FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL`, OTHER)).toEqual([]);
  });

  it("names none when another owner stays", async () => {
    await put(OTHER, "project_admin");
    const res = await remove(BUILDER);
    expect(res.body.data.teamspacesWithoutOwner).toEqual([]);
    expect(await world.call("GET", MEMBERS, { actor: OTHER }).then((r) => r.body.data.members.map((m: { subjectId: string }) => m.subjectId))).toEqual([OTHER]);
  });
});

// KT-2: whose pages someone may open changed, so pages-worker is told and the
// live rooms ask again.
describe("telling pages-worker to check its rooms", () => {
  let told: Array<{ url: string; caller: string | null; body: unknown }>;
  let answer: () => Promise<Response>;
  beforeEach(() => {
    told = [];
    answer = async () => Response.json({ ok: true });
    world.env.PAGES_WORKER = {
      fetch: async (url: string, init: RequestInit) => {
        told.push({ url, caller: new Headers(init.headers).get("x-internal-caller"), body: JSON.parse(String(init.body)) });
        return answer();
      },
    } as unknown as Fetcher;
  });

  it("after a role changes, someone is removed, and someone leaves the workspace", async () => {
    await put(OTHER, "project_viewer");
    await del(OTHER);
    expect(told).toEqual(Array(2).fill({
      url: "https://pages.internal/v1/internal/pages/teamspaces/recheck", caller: "membership-worker", body: { orgId: ORG, projectIds: [TEAM] },
    }));
    await put(OTHER, "project_admin");
    told = [];
    const id = String(world.rows(`SELECT id FROM membership_organization_members WHERE subject_id = ? AND org_id = ?`, OTHER, ORG)[0]!.id);
    expect((await world.call("DELETE", `/members/mem_${id.replace(/-/g, "")}`, { actor: ADMIN })).status).toBe(200);
    expect(told.map((t) => t.body)).toEqual([{ orgId: ORG, projectIds: [TEAM], left: OTHER }]);
  });

  it("names only a person as having left: pages-worker refuses a key's id, and the teamspaces with it", async () => {
    const id = crypto.randomUUID();
    world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'service_principal')`, id, ORG, sp(7));
    world.give(sp(7), "project_admin");
    expect((await world.call("DELETE", `/members/mem_${id.replace(/-/g, "")}`, { actor: ADMIN })).status).toBe(200);
    expect(told.map((t) => t.body)).toEqual([{ orgId: ORG, projectIds: [TEAM] }]);
  });

  it("not for a refused change, and a failure there does not undo the change", async () => {
    expect((await put(OUTSIDER, "project_viewer")).status).not.toBe(200);
    expect(told).toEqual([]);
    answer = async () => { throw new Error("down"); };
    expect((await put(OTHER, "project_viewer")).status).toBe(200);
    expect(await roles()).toMatchObject({ [OTHER]: "project_viewer" });
  });
});
