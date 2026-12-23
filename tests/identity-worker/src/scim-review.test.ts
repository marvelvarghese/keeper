/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-7: what the independent review of SCIM found, each against
// the real edge, identity-worker and membership-worker.

import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { ADMIN, BUILDER, orgPublic, ORG, OTHER_ORG, OWNER } from "./helpers/sso-world";

const TEAM = "11111111-1111-4111-8111-111111111111";
const OFF = { op: "replace", path: "active", value: false };
const ON = { op: "replace", path: "active", value: true };

let world: ScimWorld;
beforeEach(async () => {
  world = await createScimWorld();
});
afterEach(() => world.close());

const person = (userName: string, over: object = {}) => ({ userName, name: { givenName: "Rae", familyName: "Park" }, active: true, ...over });
const add = async (userName: string, over: object = {}) => {
  const made = await world.scim("POST", "/Users", person(userName, over));
  if (made.status !== 201) throw new Error(JSON.stringify(made.body));
  return made.body.id as string;
};
const patch = (path: string, ...Operations: object[]) => world.scim("PATCH", path, { Operations });
const standing = (who: string) => world.rows(`SELECT status FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, who)[0]?.status;
const roles = (who: string) => world.rows(`SELECT role FROM membership_role_assignments WHERE org_id = ? AND subject_id = ? AND revoked_at IS NULL ORDER BY role`, ORG, who).map((r) => r.role);
const audit = () => world.rows(`SELECT event_type FROM events_audit_entries WHERE actor_type = 'scim' ORDER BY rowid`).map((r) => r.event_type);
const sessionOf = async (token: string) => (await world.call("GET", "/v1/auth/session", token)).status;
const join = (session: string) => world.send("POST", "/v1/auth/joinable-workspaces", { token: session, body: { orgId: orgPublic(ORG) } });
const letTheDomainJoin = async () => {
  const { id } = world.rows(`SELECT id FROM identity_org_domains`)[0]!;
  const on = await world.admin("PATCH", `/domains/${id}`, { body: { autoJoin: true } });
  if (on.status !== 200) throw new Error(JSON.stringify(on.body));
};
const invite = (email: string, role = "admin") =>
  world.rows(
    `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, status, invited_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, '2099-01-01T00:00:00.000Z', ?)`,
    crypto.randomUUID(), ORG, email, email.toLowerCase(), role, crypto.randomUUID(), OWNER, new Date().toISOString(),
  );
const invitations = (email: string) => world.rows(`SELECT status FROM membership_organization_invitations WHERE email_lower = ?`, email).map((r) => r.status);
const teamspaceRole = (who: string, role = "project_admin") =>
  world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref) VALUES (?, ?, ?, 'user', ?, 'project', ?)`, crypto.randomUUID(), ORG, who, role, TEAM);

describe("a deactivation is never refused for what else the request says", () => {
  it.each<[string, (rae: string) => Promise<{ status: number; body: { active: boolean; userName: string; externalId?: string } }>]>([
    ["a PUT with another userName", (rae) => world.scim("PUT", `/Users/${rae}`, person("rae.new@acme.com", { active: false }))],
    ["a PUT with an externalId in use", (rae) => world.scim("PUT", `/Users/${rae}`, person("rae@acme.com", { active: false, externalId: "b" }))],
    ["a PUT without a userName, and an externalId that is none", (rae) => world.scim("PUT", `/Users/${rae}`, { active: "False", externalId: 7 })],
    ["a PATCH with another userName", (rae) => patch(`/Users/${rae}`, { op: "Replace", path: "userName", value: "rae.new@acme.com" }, { op: "Replace", path: "active", value: "False" })],
    ["a PATCH with an externalId in use", (rae) => patch(`/Users/${rae}`, { op: "Replace", path: "externalId", value: "b" }, { op: "Replace", path: "active", value: "False" })],
    ["a PATCH of both without paths", (rae) => patch(`/Users/${rae}`, { op: "replace", value: { active: false, userName: "rae.new@acme.com", externalId: "b" } })],
  ])("%s", async (_name, send) => {
    const rae = await add("rae@acme.com", { externalId: "a" });
    await add("bob@acme.com", { externalId: "b" });
    const session = await world.signIn("rae@acme.com");
    const off = await send(rae);
    expect([off.status, off.body.active, off.body.userName, off.body.externalId]).toEqual([200, false, "rae@acme.com", "a"]);
    expect([standing(rae), roles(rae), await sessionOf(session)]).toEqual(["removed", [], 401]);
  });

  it("while the same changes are still refused for somebody who stays", async () => {
    const rae = await add("rae@acme.com", { externalId: "a" });
    await add("bob@acme.com", { externalId: "b" });
    expect((await world.scim("PUT", `/Users/${rae}`, person("rae.new@acme.com"))).status).toBe(400);
    expect((await patch(`/Users/${rae}`, ON, { op: "replace", path: "externalId", value: "b" })).status).toBe(409);
    // The last thing it says of `active` counts.
    expect((await patch(`/Users/${rae}`, OFF, ON)).body.active).toBe(true);
    expect(standing(rae)).toBe("active");
  });

  it("and an externalId that is free is still taken", async () => {
    const rae = await add("rae@acme.com", { externalId: "a" });
    expect((await patch(`/Users/${rae}`, OFF, { op: "replace", path: "externalId", value: "c" })).body).toMatchObject({ active: false, externalId: "c" });
  });
});

describe("a removal is whole or not at all", () => {
  it.each([
    ["the roles", /UPDATE membership_role_assignments/],
    ["the entry", /INSERT INTO events_audit_entries/],
    ["the groups", /DELETE FROM membership_group_members/],
  ])("when %s cannot be written, nothing is, and the next try does it all", async (_name, sql) => {
    await add(EMAIL[ADMIN]!);
    teamspaceRole(ADMIN);
    world.breakSql = sql;
    expect((await patch(`/Users/${ADMIN}`, OFF)).status).toBe(503);
    world.breakSql = null;
    expect([standing(ADMIN), roles(ADMIN)]).toEqual(["active", ["admin", "project_admin"]]);
    expect(audit()).not.toContain("membership.removed");
    world.rechecks.length = 0;
    expect((await patch(`/Users/${ADMIN}`, OFF)).status).toBe(200);
    expect([standing(ADMIN), roles(ADMIN)]).toEqual(["removed", []]);
    expect(audit()).toEqual(expect.arrayContaining(["membership.removed", "teamspace.member.removed"]));
    expect(world.rechecks[0]).toMatchObject({ projectIds: [TEAM] });
    expect((await patch(`/Users/${ADMIN}`, ON)).status).toBe(200);
    expect(roles(ADMIN)).toEqual(["viewer"]);
  });

  it("roles a removal before this one left behind do not come back with the person", async () => {
    const rae = await add("rae@acme.com");
    teamspaceRole(rae);
    world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, rae);
    expect((await patch(`/Users/${rae}`, ON)).body.active).toBe(true);
    expect(roles(rae)).toEqual(["viewer"]);
    world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, rae);
    await patch(`/Users/${rae}`, OFF);
    expect(roles(rae)).toEqual([]);
  });

  it("never takes the last owner, whoever else goes in between", async () => {
    world.rows(`UPDATE membership_role_assignments SET role = 'owner' WHERE subject_id = ? AND org_id = ?`, ADMIN, ORG);
    await add(EMAIL[OWNER]!);
    world.meanwhile = { sql: /UPDATE membership_organization_members/, run: () => void world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, ADMIN) };
    expect((await patch(`/Users/${OWNER}`, OFF)).status).toBe(409);
    expect([standing(OWNER), roles(OWNER)]).toEqual(["active", ["owner"]]);
    expect(audit()).not.toContain("membership.removed");
  });
});

describe("somebody the directory has off", () => {
  it("who was never let in cannot join by their domain", async () => {
    await letTheDomainJoin();
    const made = await world.scim("POST", "/Users", person("rae@acme.com", { active: false }));
    expect([made.status, made.body.active]).toEqual([201, false]);
    const session = await world.signIn("rae@acme.com");
    expect((await join(session)).status).toBe(404);
    expect([standing(made.body.id), roles(made.body.id)]).toEqual(["removed", []]);
    expect((await patch(`/Users/${made.body.id}`, ON)).body.active).toBe(true);
    expect(roles(made.body.id)).toEqual(["viewer"]);
  });

  it("does not come back by an invitation from before, and does by one sent after", async () => {
    await letTheDomainJoin();
    const rae = await add("rae@acme.com");
    invite("rae@acme.com");
    await patch(`/Users/${rae}`, OFF);
    expect(invitations("rae@acme.com")).toEqual(["revoked"]);
    expect(audit()).toContain("invite.revoked");
    const session = await world.signIn("rae@acme.com");
    expect((await join(session)).status).toBe(404);
    expect(standing(rae)).toBe("removed");
    // An admin's own decision, which the provider's next sync does not undo.
    invite("rae@acme.com", "builder");
    await patch(`/Users/${rae}`, OFF);
    expect(invitations("rae@acme.com")).toEqual(["revoked", "pending"]);
    expect((await join(session)).status).toBe(200);
    expect(roles(rae)).toEqual(["builder"]);
  });

  it("who was let back in from Keeper is signed out again, even if the first try fails", async () => {
    const rae = await add("rae@acme.com");
    await patch(`/Users/${rae}`, OFF);
    world.rows(`UPDATE membership_organization_members SET status = 'active' WHERE subject_id = ?`, rae);
    const session = await world.signIn("rae@acme.com");
    world.breakSql = /UPDATE identity_sessions SET revoked_at/;
    expect((await patch(`/Users/${rae}`, OFF)).status).toBe(503);
    world.breakSql = null;
    expect((await patch(`/Users/${rae}`, OFF)).status).toBe(200);
    expect(await sessionOf(session)).toBe(401);
  });

  it("added inactive, is signed out before the provider is told it is done", async () => {
    world.rows(`INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES ('22222222-2222-4222-8222-222222222222', 'rae@acme.com', 'rae@acme.com', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
    const session = await world.signIn("rae@acme.com");
    world.breakSql = /UPDATE identity_sessions SET revoked_at/;
    expect((await world.scim("POST", "/Users", person("rae@acme.com", { active: false }))).status).toBe(503);
    world.breakSql = null;
    expect((await world.scim("GET", "/Users")).body.totalResults).toBe(0);
    expect((await world.scim("POST", "/Users", person("rae@acme.com", { active: false }))).status).toBe(201);
    expect(await sessionOf(session)).toBe(401);
  });

  it("shows no name of theirs to a workspace that no longer has their domain", async () => {
    const rae = await add("rae@acme.com");
    await patch(`/Users/${rae}`, OFF);
    world.rows(`UPDATE identity_users SET display_name = 'A new name' WHERE email_lower = 'rae@acme.com'`);
    expect((await world.scim("GET", `/Users/${rae}`)).body.displayName).toBe("A new name");
    world.rows(`DELETE FROM identity_org_domains`);
    for (const shown of [(await world.scim("GET", `/Users/${rae}`)).body, (await world.scim("GET", "/Users")).body.Resources[0]]) {
      expect(shown).toMatchObject({ id: rae, userName: "rae@acme.com", active: false });
      expect(JSON.stringify(shown)).not.toContain("A new name");
    }
  });
});

describe("groups the provider manages", () => {
  const make = async (...members: string[]) => (await world.scim("POST", "/Groups", { displayName: "Design", members: members.map((value) => ({ value })) })).body.id as string;
  const shown = async (id: string) => (await world.scim("GET", `/Groups/${id}`)).body.members.map((m: { value: string }) => m.value).sort();
  const inKeeper = async (id: string) => (await world.call("GET", `/v1/organizations/${orgPublic(ORG)}/groups/${id}`, world.owner)).body.data.group.memberCount;

  it("keep somebody who is off, who counts for nothing until they are back", async () => {
    const rae = await add("rae@acme.com");
    const id = await make(rae);
    const mine = (await world.call("POST", `/v1/organizations/${orgPublic(ORG)}/groups`, world.owner, { name: "Ours" })).body.data.group.id;
    expect((await world.call("PUT", `/v1/organizations/${orgPublic(ORG)}/groups/${mine}/members/${rae}`, world.owner)).status).toBeLessThan(300);
    world.rechecks.length = 0;
    await patch(`/Users/${rae}`, OFF);
    expect([await shown(id), await inKeeper(id)]).toEqual([[rae], 0]);
    expect((world.rechecks[0]!.groupIds as string[]).sort()).toEqual([id, mine].sort());
    await patch(`/Users/${rae}`, ON);
    expect([await shown(id), await inKeeper(id), await inKeeper(mine)]).toEqual([[rae], 1, 0]);
  });

  it("change for somebody who is off", async () => {
    const rae = await add("rae@acme.com");
    const bob = await add("bob@acme.com", { active: false });
    const id = await make(rae);
    await patch(`/Users/${rae}`, OFF);
    await patch(`/Groups/${id}`, { op: "remove", path: `members[value eq "${rae}"]` }, { op: "add", path: "members", value: [{ value: bob }] });
    expect(await shown(id)).toEqual([bob]);
    await patch(`/Users/${rae}`, ON);
    await patch(`/Users/${bob}`, ON);
    expect([await shown(id), await inKeeper(id)]).toEqual([[bob], 1]);
  });

  it("let go of somebody the provider deletes, or an admin removes", async () => {
    const rae = await add("rae@acme.com");
    const bob = await add("bob@acme.com");
    const id = await make(rae, bob);
    await patch(`/Users/${rae}`, OFF);
    expect((await world.scim("DELETE", `/Users/${rae}`)).status).toBe(204);
    expect(await shown(id)).toEqual([bob]);
    const member = world.rows(`SELECT id FROM membership_organization_members WHERE subject_id = ?`, bob)[0]!.id as string;
    await world.call("DELETE", `/v1/organizations/${orgPublic(ORG)}/members/mem_${member.replace(/-/g, "")}`, world.owner);
    expect(await shown(id)).toEqual([]);
  });

  it("may have a name as long as a directory's", async () => {
    const name = "d".repeat(256);
    expect((await world.scim("POST", "/Groups", { displayName: name })).body.displayName).toBe(name);
    expect((await world.scim("POST", "/Groups", { displayName: `${name}d` })).status).toBe(400);
  });
});

describe("the audit log", () => {
  it("says that somebody was added who is off, and nothing of taking over", async () => {
    await world.scim("POST", "/Users", person("rae@acme.com", { active: false }));
    expect(audit()).toEqual(["scim.user.added"]);
  });

  it("does not call somebody it added itself a member it took over", async () => {
    world.breakSql = /INSERT INTO identity_scim_users/;
    expect((await world.scim("POST", "/Users", person("rae@acme.com"))).status).toBe(503);
    world.breakSql = null;
    await add("rae@acme.com");
    expect(JSON.stringify(world.rows(`SELECT description FROM events_audit_entries`))).not.toMatch(/took over/i);
  });

  it("says that somebody's sessions were ended, when they had any", async () => {
    const rae = await add("rae@acme.com");
    await patch(`/Users/${rae}`, OFF);
    expect(audit()).not.toContain("scim.user.signed_out");
    await patch(`/Users/${rae}`, ON);
    await world.signIn("rae@acme.com");
    await patch(`/Users/${rae}`, OFF);
    expect(audit().filter((type) => type === "scim.user.signed_out")).toHaveLength(1);
    await patch(`/Users/${rae}`, OFF);
    expect(audit().filter((type) => type === "scim.user.signed_out")).toHaveLength(1);
  });

  it("the only owner is not taken in by a request to add them turned off", async () => {
    for (let i = 0; i < 2; i++) expect((await world.scim("POST", "/Users", person(EMAIL[OWNER]!, { active: false }))).body.detail).toMatch(/only owner/);
    expect((await world.scim("GET", "/Users")).body.totalResults).toBe(0);
    expect([roles(OWNER), await sessionOf(world.owner)]).toEqual([["owner"], 200]);
  });
});

it("whoever leaves is named to the open pages, even with no group or teamspace", async () => {
  await add(EMAIL[BUILDER]!);
  world.rechecks.length = 0;
  await patch(`/Users/${BUILDER}`, OFF);
  expect(world.rechecks).toEqual([{ orgId: ORG, projectIds: [], left: BUILDER }]);
});

it("nobody else's workspace is touched", async () => {
  const rae = await add("rae@acme.com");
  world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES ('m9', ?, ?, 'user')`, OTHER_ORG, rae);
  world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES ('r9', ?, ?, 'user', 'admin', 'organization')`, OTHER_ORG, rae);
  await patch(`/Users/${rae}`, OFF);
  await world.scim("DELETE", `/Users/${rae}`);
  expect(world.rows(`SELECT status FROM membership_organization_members WHERE id = 'm9'`)).toEqual([{ status: "active" }]);
  expect(world.rows(`SELECT revoked_at FROM membership_role_assignments WHERE id = 'r9'`)).toEqual([{ revoked_at: null }]);
});

// The second review, of the fixes to the first.
describe("the second review", () => {
  const removeInKeeper = async (who: string) => {
    const member = String(world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, who)[0]!.id);
    const gone = await world.call("DELETE", `/v1/organizations/${orgPublic(ORG)}/members/mem_${member.replace(/-/g, "")}`, world.owner);
    if (gone.status !== 200) throw new Error(JSON.stringify(gone.body));
  };
  const letIn = (who: string) => {
    world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user') ON CONFLICT (org_id, subject_id) DO UPDATE SET status = 'active'`, crypto.randomUUID(), ORG, who);
    world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, 'user', 'viewer', 'organization')`, crypto.randomUUID(), ORG, who);
  };

  it("reads the people of a page of groups in one query, by the group", async () => {
    const rae = await add("rae@acme.com");
    for (const displayName of ["A", "B", "C"]) await world.scim("POST", "/Groups", { displayName, externalId: `x-${displayName}`, members: [{ value: rae }] });
    const seen: string[] = [];
    world.breakSql = { test: (sql: string) => (/FROM membership_group_members gm/.test(sql) && seen.push(sql), false) } as unknown as RegExp;
    const all = await world.scim("GET", "/Groups");
    expect(all.body.Resources.map((g: { displayName: string; members: Array<{ value: string }> }) => [g.displayName, g.members.map((m) => m.value)])).toEqual([["A", [rae]], ["B", [rae]], ["C", [rae]]]);
    expect(seen).toHaveLength(1);
    await world.scim("GET", `/Groups/${all.body.Resources[0].id}`);
    world.breakSql = null;
    const people = seen.filter((sql) => /SELECT gm\.(group_id, gm\.)?user_id/.test(sql));
    expect(people).toHaveLength(2);
    for (const sql of people) expect(JSON.stringify(world.rows(`EXPLAIN QUERY PLAN ${sql}`))).not.toContain("membership_group_members_user_idx");
    const find = async (filter: string, more = "") => (await world.scim("GET", `/Groups?filter=${encodeURIComponent(filter)}${more}`)).body;
    expect((await find('displayName eq "b"')).Resources.map((g: { displayName: string }) => g.displayName)).toEqual(["B"]);
    expect((await find('externalId eq "x-C"')).Resources.map((g: { displayName: string }) => g.displayName)).toEqual(["C"]);
    expect((await find('displayName eq "b"', "&count=0"))).toMatchObject({ totalResults: 1, itemsPerPage: 0 });
    expect((await world.scim("GET", "/Groups?startIndex=2&count=1")).body).toMatchObject({ totalResults: 3, itemsPerPage: 1, Resources: [{ displayName: "B" }] });
  });

  it("takes out somebody who joins while they are being turned off", async () => {
    const id = `usr_${"2".repeat(32)}`;
    world.rows(`INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES ('22222222-2222-2222-2222-222222222222', 'rae@acme.com', 'rae@acme.com', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
    const joins = { sql: /DELETE FROM membership_group_members/, run: () => letIn(id) };
    world.meanwhile = joins;
    const made = await world.scim("POST", "/Users", person("rae@acme.com", { active: false }));
    expect([made.status, made.body.active, standing(id), roles(id)]).toEqual([201, false, "removed", []]);
    world.meanwhile = joins;
    expect((await patch(`/Users/${id}`, OFF)).body.active).toBe(false);
    expect([standing(id), roles(id)]).toEqual(["removed", []]);
  });

  it("makes a group with its people or not at all", async () => {
    const rae = await add("rae@acme.com");
    const design = { displayName: "Design", members: [{ value: rae }] };
    world.breakSql = /INSERT INTO membership_group_members/;
    expect((await world.scim("POST", "/Groups", design)).status).toBe(503);
    world.breakSql = null;
    const made = await world.scim("POST", "/Groups", design);
    expect([made.status, made.body.members.length]).toEqual([201, 1]);
    expect(audit().filter((type) => String(type).startsWith("group."))).toEqual(["group.created", "group.member.added"]);
    const many = Array.from({ length: 2001 }, (_, i) => `usr_f${String(i).padStart(31, "0")}`);
    world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) SELECT 'many-' || value, ?, value, 'user' FROM json_each(?)`, ORG, JSON.stringify(many));
    const big = (n: number) => world.scim("POST", "/Groups", { displayName: "Everyone", members: many.slice(0, n).map((value) => ({ value })) });
    expect((await big(2001)).status).toBe(400);
    const fits = await big(2000);
    expect([fits.status, fits.body.members.length]).toEqual([201, 2000]);
  });

  it("does not take back an admin's invitation at every sync, whoever's the domain is", async () => {
    const rae = await add("rae@acme.com");
    const session = await world.signIn("rae@acme.com");
    world.rows(`DELETE FROM identity_org_domains`);
    await patch(`/Users/${rae}`, OFF);
    invite("rae@acme.com", "builder");
    await patch(`/Users/${rae}`, OFF);
    expect(invitations("rae@acme.com")).toEqual(["pending"]);
    expect(await sessionOf(session)).toBe(200);
    // The domain is the workspace's again, and so is their account.
    await world.verified("acme.com");
    await patch(`/Users/${rae}`, OFF);
    expect([invitations("rae@acme.com"), await sessionOf(session)]).toEqual([["pending"], 401]);
  });

  it("signs out somebody who came back and was removed in Keeper before the directory turned them off again", async () => {
    await letTheDomainJoin();
    const rae = await add("rae@acme.com");
    await patch(`/Users/${rae}`, OFF);
    invite("rae@acme.com", "builder");
    const session = await world.signIn("rae@acme.com");
    expect((await join(session)).status).toBe(200);
    await removeInKeeper(rae);
    invite("rae@acme.com", "builder");
    expect((await patch(`/Users/${rae}`, OFF)).status).toBe(200);
    expect(await sessionOf(session)).toBe(401);
    expect(invitations("rae@acme.com")).toEqual(["accepted", "revoked"]);
  });

  it.each<[string, object[]]>([
    ["a list of one", [{ op: "replace", path: "active", value: [{ value: "False" }] }]],
    ["a number", [{ op: "replace", path: "active", value: 0 }]],
    ["under the schema's name", [{ op: "replace", value: { "urn:ietf:params:scim:schemas:core:2.0:User": { active: false } } }]],
    ["with the schema as the path", [{ op: "replace", path: "urn:ietf:params:scim:schemas:core:2.0:User", value: { active: false } }]],
    ["before an operation that is none", [OFF, { op: "move", path: "title", value: "x" }]],
    ["after a removal without a path", [{ op: "remove" }, OFF]],
    ["before one that says nothing", [OFF, { op: "replace", path: "active", value: "maybe" }]],
  ])("turns somebody off however it is said: %s", async (_name, operations) => {
    const rae = await add("rae@acme.com");
    const off = await patch(`/Users/${rae}`, ...operations);
    expect([off.status, off.body.active, standing(rae)]).toEqual([200, false, "removed"]);
  });

  it("ends the sessions of their connected apps too, such as the web clipper", async () => {
    const rae = await add("rae@acme.com");
    const made = await world.send("POST", "/v1/auth/sessions/delegate", { token: await world.signIn("rae@acme.com"), body: { label: "Web clipper" } });
    expect(made.status).toBe(201);
    const resolve = async () => (await world.send("GET", "/v1/auth/resolve", { token: made.body.data.token })).status;
    expect(await resolve()).toBe(200);
    await patch(`/Users/${rae}`, OFF);
    expect(await resolve()).toBe(401);
  });

  it("revokes an invitation from before, also when an admin removes them at the same moment", async () => {
    const rae = await add("rae@acme.com");
    invite("rae@acme.com");
    world.meanwhile = { sql: /UPDATE membership_organization_members/, run: () => void world.rows(`UPDATE membership_organization_members SET status = 'removed', updated_at = '2026-06-01T00:00:00.000Z' WHERE subject_id = ?`, rae) };
    expect((await patch(`/Users/${rae}`, OFF)).body.active).toBe(false);
    expect([invitations("rae@acme.com"), roles(rae)]).toEqual([["revoked"], []]);
  });

  it("leaves an invitation sent between a sign-out that failed and the next try", async () => {
    const rae = await add("rae@acme.com");
    const session = await world.signIn("rae@acme.com");
    world.breakSql = /UPDATE identity_sessions SET revoked_at/;
    expect((await patch(`/Users/${rae}`, OFF)).status).toBe(503);
    world.breakSql = null;
    invite("rae@acme.com", "builder");
    expect((await patch(`/Users/${rae}`, OFF)).status).toBe(200);
    expect([invitations("rae@acme.com"), await sessionOf(session)]).toEqual([["pending"], 401]);
  });

  it("does nothing but turn them off for a request it cannot read whole", async () => {
    const rae = await add("rae@acme.com", { externalId: "a" });
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "externalId", value: "b" }, OFF, { op: "move" })).body).toMatchObject({ active: false, externalId: "a" });
  });

  it("while a request it cannot read whole changes nothing else", async () => {
    const rae = await add("rae@acme.com", { externalId: "a" });
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "externalId", value: "b" }, { op: "move" })).status).toBe(400);
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: "maybe" })).status).toBe(400);
    expect((await world.scim("GET", `/Users/${rae}`)).body).toMatchObject({ active: true, externalId: "a" });
  });
});
