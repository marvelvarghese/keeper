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
  const body = (subjectId: string, role = "project_admin", projectId = NEW) => ({ orgId: ORG, projectId, subjectId, role });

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
});
