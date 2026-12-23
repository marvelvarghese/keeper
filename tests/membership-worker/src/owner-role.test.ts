// Only an owner makes an owner, changes one's role or removes one. Through the worker's
// router, on a real SQLite with the real policy engine: the policy lets an
// admin change roles, invite and remove, so which role is the handlers' to check.

import { ADMIN, BUILDER, ORG, OTHER, OUTSIDER, OWNER, ORG_PUBLIC, OTHER_ORG, VIEWER, createWorld, sp, usr, type World } from "./harness";

const SECOND_OWNER = usr(6);
const OWNER_KEY = sp(1);
const ADMIN_KEY = sp(2);

let world: World;
beforeEach(() => {
  world = createWorld();
  world.join(OWNER, "owner");
  world.join(SECOND_OWNER, "owner");
  world.join(ADMIN, "admin");
  world.join(BUILDER, "builder");
  world.join(VIEWER, "viewer");
  world.join(OTHER, "admin");
  world.join(OUTSIDER, "owner", OTHER_ORG);
  world.join(OWNER_KEY, "owner");
  world.join(ADMIN_KEY, "admin");
  world.env.BILLING_WORKER = {
    fetch: async () => Response.json({ data: { allowed: true, orgId: ORG_PUBLIC, entitlementKey: "limit.members", valueType: "quantity", limitValue: null, source: "plan" } }),
  } as unknown as Fetcher;
  world.env.DEBUG_DELIVERY = "true";
});
afterEach(() => world.close());

const memberId = (subject: string) =>
  `mem_${String(world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, subject)[0]!.id).replace(/-/g, "")}`;
const setRole = (actor: string, subject: string, role: string) => world.call("PATCH", `/members/${memberId(subject)}`, { actor, body: { role } });
const invite = (actor: string, role: string) => world.call("POST", "/invitations", { actor, body: { email: "new@example.com", role } });
const rolesOf = (subject: string) =>
  world.rows(`SELECT role FROM membership_role_assignments WHERE org_id = ? AND subject_id = ? AND revoked_at IS NULL`, ORG, subject).map((r) => r.role);
const count = (table: string) => Number(world.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);

describe("changing a role", () => {
  it.each([
    ["themselves", ADMIN, ADMIN, "admin"],
    ["another admin", ADMIN, OTHER, "admin"],
    ["a member", ADMIN, BUILDER, "builder"],
    ["a member, with an API key", ADMIN_KEY, BUILDER, "builder"],
  ])("an admin cannot make %s an owner", async (_who, actor, subject, before) => {
    const res = await setRole(actor, subject, "owner");
    expect([res.status, res.body.error?.code]).toEqual([403, "forbidden"]);
    expect(rolesOf(subject)).toEqual([before]);
    expect(count("events_audit_entries")).toBe(0);
  });

  it.each(["admin", "builder", "viewer", "billing_admin", "owner"])("an admin cannot give an owner the role %s", async (role) => {
    const res = await setRole(ADMIN, SECOND_OWNER, role);
    expect([res.status, res.body.error?.code]).toEqual([403, "forbidden"]);
    expect(rolesOf(SECOND_OWNER)).toEqual(["owner"]);
    expect(count("events_audit_entries")).toBe(0);
  });

  it("an owner of another workspace, or of a teamspace, is not an owner here", async () => {
    expect((await setRole(OUTSIDER, BUILDER, "owner")).status).toBe(404);
    world.give(ADMIN, "project_admin");
    expect((await setRole(ADMIN, BUILDER, "owner")).status).toBe(403);
    // Whoever may not change roles at all still learns nothing.
    expect((await setRole(BUILDER, BUILDER, "owner")).status).toBe(404);
  });

  it("an owner makes an owner and changes one, and the last one stays", async () => {
    expect((await setRole(OWNER, BUILDER, "owner")).status).toBe(200);
    expect(rolesOf(BUILDER)).toEqual(["owner"]);
    expect((await setRole(OWNER_KEY, VIEWER, "owner")).status).toBe(200);
    for (const subject of [SECOND_OWNER, BUILDER, VIEWER]) expect((await setRole(OWNER, subject, "admin")).status).toBe(200);
    expect(rolesOf(SECOND_OWNER)).toEqual(["admin"]);
    expect((await setRole(OWNER, OWNER, "admin")).status).toBe(422);
    expect(rolesOf(OWNER)).toEqual(["owner"]);
  });

  it("an admin still changes everyone else's role", async () => {
    expect((await setRole(ADMIN, BUILDER, "admin")).status).toBe(200);
    expect((await setRole(ADMIN, OTHER, "viewer")).status).toBe(200);
    expect([rolesOf(BUILDER), rolesOf(OTHER)]).toEqual([["admin"], ["viewer"]]);
  });
});

describe("inviting", () => {
  it.each([["an admin", ADMIN], ["an admin's API key", ADMIN_KEY]])("%s cannot invite an owner", async (_who, actor) => {
    const res = await invite(actor, "owner");
    expect([res.status, res.body.error?.code]).toEqual([403, "forbidden"]);
    expect(count("membership_organization_invitations")).toBe(0);
    expect(count("events_audit_entries")).toBe(0);
  });

  it("an owner invites an owner; an admin invites the rest; a member nobody", async () => {
    expect((await invite(OWNER, "owner")).body.data.invitation.role).toBe("owner");
    for (const role of ["admin", "builder", "viewer", "billing_admin"]) expect([role, (await invite(ADMIN, role)).status]).toEqual([role, 201]);
    expect((await invite(BUILDER, "owner")).status).toBe(404);
  });
});

describe("removing", () => {
  const remove = (actor: string, subject: string) => world.call("DELETE", `/members/${memberId(subject)}`, { actor });
  const standing = (subject: string) => world.rows(`SELECT status FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, subject)[0]!.status;

  it.each([["an admin", ADMIN], ["an admin's API key", ADMIN_KEY]])("%s cannot remove an owner", async (_who, actor) => {
    const res = await remove(actor, SECOND_OWNER);
    expect([res.status, res.body.error?.code]).toEqual([403, "forbidden"]);
    expect([standing(SECOND_OWNER), rolesOf(SECOND_OWNER)]).toEqual(["active", ["owner"]]);
    expect(count("events_audit_entries")).toBe(0);
  });

  it("an owner removes an owner, or leaves; the last one cannot", async () => {
    expect((await remove(OWNER, SECOND_OWNER)).status).toBe(200);
    expect([standing(SECOND_OWNER), rolesOf(SECOND_OWNER)]).toEqual(["removed", []]);
    expect((await remove(OWNER, OWNER)).status).toBe(422);
    expect((await setRole(OWNER, BUILDER, "owner")).status).toBe(200);
    expect((await remove(OWNER, OWNER)).status).toBe(200);
    expect(standing(OWNER)).toBe("removed");
  });

  it("somebody who is an owner by the time they are removed stays, for an admin", async () => {
    const batch = world.env.PLATFORM_DB!.batch.bind(world.env.PLATFORM_DB);
    let reads = 0;
    // The removal reads what they have, then removes them: the role changes in between.
    world.env.PLATFORM_DB!.batch = (async (statements: never) => {
      const done = await batch(statements);
      if (++reads === 1) world.rows(`UPDATE membership_role_assignments SET role = 'owner' WHERE org_id = ? AND subject_id = ?`, ORG, BUILDER);
      return done;
    }) as never;
    const res = await remove(ADMIN, BUILDER);
    expect(reads).toBeGreaterThan(1);
    expect([res.status, res.body.error?.code]).toEqual([403, "forbidden"]);
    expect([standing(BUILDER), rolesOf(BUILDER)]).toEqual(["active", ["owner"]]);
    expect(count("events_audit_entries")).toBe(0);
    expect((await remove(OWNER, BUILDER)).status).toBe(200);
  });

  it("an admin still removes everyone else, and a member nobody", async () => {
    for (const subject of [OTHER, VIEWER]) expect((await remove(ADMIN, subject)).status).toBe(200);
    expect((await remove(BUILDER, SECOND_OWNER)).status).toBe(404);
    expect((await remove(OUTSIDER, SECOND_OWNER)).status).toBe(404);
  });
});
