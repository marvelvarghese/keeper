// keeper-teams KT-4: groups through the worker's router, on a real SQLite
// with the real policy engine: who may change one, and what being in one gives.

import {
  ADMIN, BUILDER, ORG, OTHER, OTHER_ORG, OTHER_ORG_PUBLIC, OUTSIDER, OWNER, TEAM, TEAM_PUBLIC, VIEWER,
  createWorld, sp, type World,
} from "./harness";

let world: World;
let rechecks: Array<{ projectIds: string[]; groupIds?: string[] }>;
beforeEach(() => {
  world = createWorld();
  world.join(OWNER, "owner");
  world.join(ADMIN, "admin");
  world.join(BUILDER, "builder");
  world.join(VIEWER, "viewer");
  world.join(OTHER, "builder");
  world.join(OUTSIDER, "owner", OTHER_ORG);
  world.give(BUILDER, "project_admin");
  rechecks = [];
  world.env.PAGES_WORKER = {
    fetch: async (_url: string, init?: RequestInit) => {
      rechecks.push(JSON.parse(String(init?.body)));
      return Response.json({ data: { ok: true } });
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

async function make(name: string, people: string[] = [], actor = OWNER): Promise<string> {
  const res = await world.call("POST", "/groups", { actor, body: { name } });
  expect([name, res.status]).toEqual([name, 201]);
  const id = res.body.data.group.id as string;
  for (const person of people) expect((await member("PUT", id, person)).status).toBe(200);
  return id;
}
const member = (method: "PUT" | "DELETE", group: string, person: string, actor = OWNER) => world.call(method, `/groups/${group}/members/${person}`, { actor });
const inTeam = (method: "PUT" | "DELETE", group: string, role?: string, actor = BUILDER) =>
  world.call(method, `/projects/${TEAM_PUBLIC}/groups/${group}`, { actor, ...(role ? { body: { role } } : {}) });
const team = (actor = BUILDER) => world.call("GET", `/projects/${TEAM_PUBLIC}/members`, { actor });
const context = async (id: string, org = ORG, type = "user") =>
  (await world.internal("authorization-context", { subject: { type, id }, orgId: org }, null, "POST")).body.data as { memberships: Array<{ role: string; scope: { kind: string; projectId?: string } }>; groups?: string[] };
const projectRoles = async (id: string) => (await context(id)).memberships.filter((m) => m.scope.kind === "project").map((m) => m.role);
const audit = () => world.rows(`SELECT event_type, category, actor_id FROM events_audit_entries ORDER BY rowid`).map((r) => [r.event_type, r.category, r.actor_id]);
const NOBODY = `grp_${"e".repeat(32)}`;

describe("groups", () => {
  it("an owner or admin makes, renames and deletes one; each is audited", async () => {
    const id = await make("  Design  ");
    expect(id).toMatch(/^grp_[0-9a-f]{32}$/);
    const renamed = await world.call("PATCH", `/groups/${id}`, { actor: ADMIN, body: { name: "Product design", description: "Who draws" } });
    expect(renamed.body.data.group).toMatchObject({ name: "Product design", description: "Who draws", memberCount: 0, managedBy: "keeper" });
    // Saying what is already so writes nothing.
    expect((await world.call("PATCH", `/groups/${id}`, { body: { name: "Product design" } })).status).toBe(200);
    expect((await world.call("DELETE", `/groups/${id}`, { actor: ADMIN })).body.data).toEqual({ deleted: true });
    expect((await world.call("GET", `/groups/${id}`)).status).toBe(404);
    expect((await world.call("DELETE", `/groups/${id}`)).status).toBe(404);
    expect(audit()).toEqual([["group.created", "groups", OWNER], ["group.updated", "groups", ADMIN], ["group.deleted", "groups", ADMIN]]);
  });

  it("every member reads them; only owners and admins change them; an API key never does", async () => {
    const id = await make("Design", [OTHER]);
    world.join(sp(1), "admin");
    for (const actor of [ADMIN, BUILDER, VIEWER]) {
      expect((await world.call("GET", "/groups", { actor })).body.data.groups).toEqual([expect.objectContaining({ id, name: "Design", memberCount: 1 })]);
      expect((await world.call("GET", `/groups/${id}`, { actor })).body.data.members).toEqual([{ userId: OTHER, addedAt: expect.any(String) }]);
    }
    for (const actor of [BUILDER, VIEWER, OUTSIDER, sp(1)]) {
      const tries = [
        world.call("POST", "/groups", { actor, body: { name: "Mine" } }),
        world.call("PATCH", `/groups/${id}`, { actor, body: { name: "Mine" } }),
        world.call("DELETE", `/groups/${id}`, { actor }),
        member("PUT", id, VIEWER, actor),
        member("DELETE", id, OTHER, actor),
      ];
      expect((await Promise.all(tries)).map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    }
    expect((await world.call("GET", "/groups", { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("GET", "/groups", { actor: null })).status).toBe(401);
  });

  it("a name is one group's, whatever its case, until the group is deleted", async () => {
    const id = await make("Design");
    const taken = await world.call("POST", "/groups", { body: { name: "DESIGN" } });
    expect([taken.status, taken.body.error?.details.reason]).toEqual([409, "name_taken"]);
    const other = await make("Sales");
    expect((await world.call("PATCH", `/groups/${other}`, { body: { name: "design" } })).status).toBe(409);
    await world.call("DELETE", `/groups/${id}`);
    await make("Design");
    // The refusals left no audit entry.
    expect(audit().map((r) => r[0])).toEqual(["group.created", "group.created", "group.deleted", "group.created"]);
    for (const name of ["", "   ", "x".repeat(81), 3]) expect((await world.call("POST", "/groups", { body: { name } })).status).toBe(422);
  });

  it("only members of the workspace go in, and one of another workspace cannot be reached", async () => {
    const id = await make("Design");
    expect((await member("PUT", id, OUTSIDER)).status).toBe(422);
    expect((await member("PUT", id, sp(1))).status).toBe(404);
    expect((await member("PUT", NOBODY, OTHER)).status).toBe(404);
    expect((await member("DELETE", id, OTHER)).status).toBe(404);
    expect((await world.call("GET", `/groups/${id}`, { actor: OUTSIDER, org: OTHER_ORG_PUBLIC })).status).toBe(404);
    expect((await world.call("PUT", `/groups/${id}/members/${OUTSIDER}`, { actor: OUTSIDER, org: OTHER_ORG_PUBLIC })).status).toBe(404);
    expect((await world.call("DELETE", `/groups/${id}`, { actor: OUTSIDER, org: OTHER_ORG_PUBLIC })).status).toBe(404);
    // Twice is once: one row, one audit entry.
    await member("PUT", id, OTHER);
    expect((await member("PUT", id, OTHER)).status).toBe(200);
    expect(audit().filter((r) => r[0] === "group.member.added")).toHaveLength(1);
  });

  it("a group SCIM manages is read-only, except for what it is given", async () => {
    const id = await make("Design", [OTHER]);
    world.rows(`UPDATE membership_groups SET scim_id = 'ext-1' WHERE id = ?`, id);
    const before = audit().length;
    for (const res of [
      await world.call("PATCH", `/groups/${id}`, { body: { name: "x" } }),
      await world.call("DELETE", `/groups/${id}`),
      await member("PUT", id, VIEWER),
      await member("DELETE", id, OTHER),
    ]) expect([res.status, res.body.error?.details.reason]).toEqual([409, "managed_by_scim"]);
    expect(audit()).toHaveLength(before);
    expect((await world.call("GET", `/groups/${id}`)).body.data).toMatchObject({ group: { name: "Design", managedBy: "scim", memberCount: 1 } });
    expect((await inTeam("PUT", id, "project_viewer")).status).toBe(200);
  });
});

describe("the authorization context", () => {
  it("names a person's groups and gives them the groups' teamspace roles, until they leave", async () => {
    const id = await make("Design", [OTHER]);
    expect((await inTeam("PUT", id, "project_builder")).body.data).toEqual({ group: { groupId: id, role: "project_builder" } });
    expect(await context(OTHER)).toEqual({
      memberships: [
        { kind: "role_assignment", role: "builder", scope: { kind: "organization", orgId: ORG } },
        { kind: "role_assignment", role: "project_builder", scope: { kind: "project", orgId: ORG, projectId: TEAM } },
      ],
      groups: [id],
    });
    expect((await context(VIEWER)).groups).toEqual([]);
    expect((await context(OTHER, OTHER_ORG)).groups).toEqual([]);
    expect((await context(sp(1), ORG, "service_principal")).groups).toBeUndefined();
    await member("DELETE", id, OTHER);
    expect(await context(OTHER)).toMatchObject({ groups: [], memberships: [{ role: "builder" }] });
  });

  it("a role changed, a group taken out, and a group deleted all count at once", async () => {
    const id = await make("Design", [OTHER]);
    await inTeam("PUT", id, "project_builder");
    await inTeam("PUT", id, "project_viewer");
    expect(await projectRoles(OTHER)).toEqual(["project_viewer"]);
    await inTeam("DELETE", id);
    expect(await projectRoles(OTHER)).toEqual([]);
    expect((await inTeam("DELETE", id)).status).toBe(404);
    await inTeam("PUT", id, "project_viewer");
    await world.call("DELETE", `/groups/${id}`);
    expect(await context(OTHER)).toMatchObject({ groups: [], memberships: [{ role: "builder" }] });
    expect(world.rows(`SELECT * FROM membership_group_members`)).toEqual([]);
    expect(world.rows(`SELECT * FROM membership_group_project_roles`)).toEqual([]);
  });

  it("someone removed from the workspace has nothing, and coming back does not bring the groups back", async () => {
    const id = await make("Design", [OTHER]);
    await inTeam("PUT", id, "project_viewer");
    const people = (await world.call("GET", "/members")).body.data.members as Array<{ id: string; subjectId: string }>;
    rechecks = [];
    expect((await world.call("DELETE", `/members/${people.find((p) => p.subjectId === OTHER)!.id}`)).status).toBe(200);
    expect(await context(OTHER)).toEqual({ memberships: [], groups: [] });
    expect(rechecks).toEqual([{ orgId: ORG, projectIds: [TEAM], groupIds: [id], left: OTHER }]);
    world.rows(`UPDATE membership_organization_members SET status = 'active' WHERE subject_id = ?`, OTHER);
    expect((await context(OTHER)).groups).toEqual([]);
  });

  it("a row left behind by someone who is gone gives nothing", async () => {
    const id = await make("Design", [OTHER]);
    await inTeam("PUT", id, "project_admin");
    world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, OTHER);
    expect((await context(OTHER)).groups).toEqual([]);
    expect(await projectRoles(OTHER)).toEqual([]);
    expect((await team(OTHER)).status).toBe(404);
    expect((await world.call("GET", `/groups/${id}`)).body.data).toMatchObject({ group: { memberCount: 0 }, members: [] });
  });
});

describe("a group in a teamspace", () => {
  it("its people see the teamspace's people, and one that owns it manages it", async () => {
    const id = await make("Design", [OTHER, VIEWER]);
    expect((await team(OTHER)).status).toBe(404);
    await inTeam("PUT", id, "project_viewer");
    const listed = (await team(OTHER)).body.data;
    expect(listed.groups).toEqual([{ groupId: id, name: "Design", role: "project_viewer", memberCount: 2 }]);
    const lines = Object.fromEntries((listed.members as Array<{ subjectId: string; role: string; via: string }>).map((m) => [m.subjectId, [m.role, m.via]]));
    expect(lines).toEqual({ [BUILDER]: ["project_admin", "direct"], [VIEWER]: ["project_viewer", id], [OTHER]: ["project_viewer", id] });
    expect((await world.call("PUT", `/projects/${TEAM_PUBLIC}/members/${ADMIN}`, { actor: OTHER, body: { role: "project_viewer" } })).status).toBe(404);
    await inTeam("PUT", id, "project_admin");
    expect((await world.call("PUT", `/projects/${TEAM_PUBLIC}/members/${ADMIN}`, { actor: OTHER, body: { role: "project_viewer" } })).status).toBe(200);
  });

  it("one line a person: their own role, or the highest of their groups'", async () => {
    const low = await make("Low", [OTHER, BUILDER]);
    const high = await make("High", [OTHER]);
    await inTeam("PUT", low, "project_viewer");
    await inTeam("PUT", high, "project_builder");
    const { members } = (await team()).body.data as { members: Array<{ subjectId: string; role: string; via: string }> };
    expect(members.map((m) => [m.subjectId, m.role, m.via])).toEqual([[BUILDER, "project_admin", "direct"], [OTHER, "project_builder", high]]);
  });

  it("only who manages the teamspace puts a group in it", async () => {
    const id = await make("Design");
    for (const actor of [OTHER, VIEWER, OUTSIDER]) expect((await inTeam("PUT", id, "project_viewer", actor)).status).toBe(404);
    expect((await inTeam("PUT", id, "project_viewer", ADMIN)).status).toBe(200);
    expect((await inTeam("PUT", id, "owner")).status).toBe(422);
    expect((await inTeam("PUT", NOBODY, "project_viewer")).status).toBe(404);
    expect((await world.call("PUT", `/projects/prj_${"d".repeat(32)}/groups/${id}`, { body: { role: "project_viewer" } })).status).toBe(404);
  });

  it("a group that owns it is not its last owner", async () => {
    const id = await make("Design", [OTHER]);
    await inTeam("PUT", id, "project_admin");
    const left = await world.call("DELETE", `/projects/${TEAM_PUBLIC}/members/${BUILDER}`, { actor: BUILDER });
    expect([left.status, left.body.error?.details.reason]).toEqual([409, "last_owner"]);
  });

  it("someone in it through a group cannot be taken out one by one, and is told why", async () => {
    const id = await make("Design", [OTHER]);
    await inTeam("PUT", id, "project_viewer");
    for (const actor of [OTHER, BUILDER]) {
      const res = await world.call("DELETE", `/projects/${TEAM_PUBLIC}/members/${OTHER}`, { actor });
      expect([res.status, res.body.error?.details.reason]).toEqual([409, "through_group"]);
    }
  });

  it("every change of who has what asks the open pages to check again", async () => {
    const id = await make("Design");
    await inTeam("PUT", id, "project_viewer");
    await inTeam("PUT", id, "project_viewer");
    expect(rechecks).toEqual([{ orgId: ORG, projectIds: [TEAM] }]);
    rechecks = [];
    await member("PUT", id, OTHER);
    await member("DELETE", id, OTHER);
    await world.call("DELETE", `/groups/${id}`);
    expect(rechecks).toEqual([1, 2, 3].map(() => ({ orgId: ORG, projectIds: [TEAM], groupIds: [id] })));
  });
});

describe("the lookup", () => {
  it("answers pages-worker only, with the live groups of that workspace", async () => {
    const id = await make("Design", [OTHER]);
    const gone = await make("Gone");
    await world.call("DELETE", `/groups/${gone}`);
    const ask = (orgId: string, caller: string | null = "pages-worker") => world.internal("groups/lookup", { orgId, groupIds: [id, gone, NOBODY] }, caller, "POST");
    expect((await ask(ORG)).body.data).toEqual({ groups: [{ id, name: "Design", memberCount: 1 }] });
    expect((await ask(OTHER_ORG)).body.data).toEqual({ groups: [] });
    expect((await ask(ORG, null)).status).toBe(404);
    expect((await ask(ORG, "meetings-worker")).status).toBe(404);
  });
});

// What the independent review of KT-4 found and showed on the code before the fix.
describe("review", () => {
  const events = (type: string) =>
    world.rows(`SELECT project_id, payload FROM events_event_log WHERE type = ? ORDER BY rowid`, type).map((r): Record<string, unknown> => ({ project: r.project_id, ...(JSON.parse(String(r.payload)) as object) }));
  const memberId = async (person: string) => (await world.call("GET", "/members")).body.data.members.find((m: { subjectId: string }) => m.subjectId === person).id as string;

  it("leaving the workspace is recorded in each group left", async () => {
    const [a, b] = [await make("A", [OTHER]), await make("B", [OTHER])];
    world.rows(`UPDATE membership_groups SET scim_id = 'ext' WHERE id = ?`, b);
    expect((await world.call("DELETE", `/members/${await memberId(OTHER)}`)).status).toBe(200);
    expect(events("group.member.removed")).toEqual(expect.arrayContaining([a, b].map((groupId) => expect.objectContaining({ groupId, subjectId: OTHER, reason: "left_workspace" }))));
    expect(events("group.member.removed")).toHaveLength(2);
  });

  it("a removal whose group part fails changes nothing and can be tried again", async () => {
    await make("A", [OTHER]);
    const id = await memberId(OTHER);
    world.rows(`CREATE TRIGGER stuck BEFORE DELETE ON membership_group_members BEGIN SELECT RAISE(ABORT, 'no'); END`);
    expect((await world.call("DELETE", `/members/${id}`)).status).toBe(500);
    world.rows(`DROP TRIGGER stuck`);
    expect((await world.call("DELETE", `/members/${id}`)).status).toBe(200);
    expect(world.rows(`SELECT * FROM membership_group_members`)).toEqual([]);
  });

  it("deleting a group is in the history of each teamspace it was in, and its own entry names none", async () => {
    const id = await make("A", [OTHER]);
    await inTeam("PUT", id, "project_viewer");
    await world.call("DELETE", `/groups/${id}`);
    expect(events("teamspace.member.removed")).toEqual([expect.objectContaining({ project: TEAM, groupId: id, reason: "group_deleted" })]);
    expect(JSON.stringify(events("group.deleted"))).not.toContain(TEAM.replace(/-/g, ""));
    expect(JSON.stringify(events("group.deleted"))).not.toContain(TEAM);
  });

  it("two changes at once both hold, and the history says what happened", async () => {
    const id = await make("Old");
    const both = await Promise.all([world.call("PATCH", `/groups/${id}`, { body: { name: "New" } }), world.call("PATCH", `/groups/${id}`, { body: { description: "Desc" } })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await world.call("GET", `/groups/${id}`)).body.data.group).toMatchObject({ name: "New", description: "Desc" });
    const last = events("group.updated").at(-1) as { after?: unknown };
    expect(last.after).toEqual({ name: "New", description: "Desc" });
    await inTeam("PUT", id, "project_viewer");
    await Promise.all([inTeam("PUT", id, "project_builder"), inTeam("PUT", id, "project_admin")]);
    const steps = events("teamspace.member.added").filter((e) => e.groupId === id) as Array<{ role?: string; previousRole?: string | null }>;
    steps.forEach((s, i) => expect(s.previousRole).toBe(i === 0 ? null : steps[i - 1]!.role));
  });

  it("someone with a role of their own is also listed with what a group gives them", async () => {
    const id = await make("A", [OTHER]);
    world.give(OTHER, "project_viewer");
    await inTeam("PUT", id, "project_admin");
    const lines = (await team()).body.data.members.filter((m: { subjectId: string }) => m.subjectId === OTHER);
    expect(lines).toEqual([expect.objectContaining({ role: "project_viewer", via: "direct", alsoVia: { groupId: id, role: "project_admin" } })]);
    expect((await team()).body.data.members.find((m: { subjectId: string }) => m.subjectId === BUILDER)).not.toHaveProperty("alsoVia");
  });

  it("a name is unique in any script, however its accents are written", async () => {
    await make("Équipe");
    for (const name of ["équipe", "E\u0301QUIPE"]) expect((await world.call("POST", "/groups", { body: { name } })).status).toBe(409);
  });
});
