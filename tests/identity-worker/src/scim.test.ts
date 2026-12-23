/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-7 (design §6): SCIM as Okta and Entra ID speak it, against
// the real edge, identity-worker and membership-worker.

import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { ADMIN, BUILDER, orgPublic, ORG, OTHER_ORG, OTHER_OWNER, OWNER } from "./helpers/sso-world";

const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const TOKENS = `/v1/organizations/${orgPublic(ORG)}/scim/tokens`;

let world: ScimWorld;
beforeEach(async () => {
  world = await createScimWorld();
});
afterEach(() => world.close());

const person = (userName: string, over: object = {}) => ({ schemas: [USER], userName, name: { givenName: "Rae", familyName: "Park" }, emails: [{ value: userName, primary: true }], active: true, ...over });
const add = async (userName: string, over: object = {}) => {
  const made = await world.scim("POST", "/Users", person(userName, over));
  if (made.status !== 201) throw new Error(JSON.stringify(made.body));
  return made.body.id as string;
};
const patch = (path: string, ...Operations: object[]) => world.scim("PATCH", path, { schemas: [PATCH], Operations });
const find = (kind: "Users" | "Groups", filter: string) => world.scim("GET", `/${kind}?filter=${encodeURIComponent(filter)}`);
const roles = (who: string, org = ORG) => world.rows(`SELECT role FROM membership_role_assignments WHERE org_id = ? AND subject_id = ? AND scope_kind = 'organization' AND revoked_at IS NULL`, org, who).map((r) => r.role);
const audit = () => world.rows(`SELECT event_type, actor_type, actor_id, category, description FROM events_audit_entries WHERE actor_type = 'scim' ORDER BY rowid`);
const sessionOf = async (token: string) => (await world.call("GET", "/v1/auth/session", token)).status;
const inGroup = (id: string) => world.rows(`SELECT user_id FROM membership_group_members WHERE group_id = ? ORDER BY user_id`, id).map((r) => r.user_id);

describe("a workspace's tokens", () => {
  it("are made by an owner or admin, shown once, listed with when they were used, and revoked at once", async () => {
    const listed = await world.call("GET", TOKENS, world.owner);
    expect(listed.body.data.tokens).toEqual([{ id: world.tokenId, label: "Okta", createdBy: OWNER, createdAt: expect.any(String), lastUsedAt: null }]);
    expect(JSON.stringify(listed.body)).not.toContain(world.token);
    expect(JSON.stringify(world.rows(`SELECT * FROM identity_scim_tokens`))).not.toContain(world.token);
    expect((await world.scim("GET", "/Users")).status).toBe(200);
    expect((await world.call("GET", TOKENS, world.owner)).body.data.tokens[0].lastUsedAt).toEqual(expect.any(String));

    expect((await world.call("DELETE", `${TOKENS}/${world.tokenId}`, world.owner)).body.data).toEqual({ revoked: true });
    expect((await world.scim("GET", "/Users")).status).toBe(401);
    expect((await world.call("GET", TOKENS, world.owner)).body.data.tokens).toEqual([]);
    expect((await world.call("DELETE", `${TOKENS}/${world.tokenId}`, world.owner)).status).toBe(404);
    expect(world.rows(`SELECT event_type, category, actor_id FROM events_audit_entries WHERE event_type LIKE 'scim_token%' ORDER BY rowid`)).toEqual([
      { event_type: "scim_token.created", category: "security", actor_id: OWNER },
      { event_type: "scim_token.revoked", category: "security", actor_id: OWNER },
    ]);
    expect(JSON.stringify(world.rows(`SELECT * FROM events_event_log`))).not.toContain(world.token);
  });

  it("are not for members, other workspaces' owners or API keys", async () => {
    const bea = await world.signIn(EMAIL[BUILDER]!);
    const boss = await world.signIn("boss@other.com");
    const admin = await world.signIn(EMAIL[ADMIN]!);
    for (const who of [bea, boss]) {
      expect((await world.call("GET", TOKENS, who)).status).toBe(404);
      expect((await world.call("POST", TOKENS, who, { label: "Mine" })).status).toBe(404);
      expect((await world.call("DELETE", `${TOKENS}/${world.tokenId}`, who)).status).toBe(404);
    }
    expect((await world.admin("GET", "/scim/tokens", { type: "service_principal" })).status).toBe(404);
    expect((await world.call("GET", TOKENS, admin)).status).toBe(200);
    expect((await world.call("POST", TOKENS, world.owner, { label: " " })).status).toBe(422);
  });

  it("are at most five", async () => {
    for (let i = 0; i < 4; i++) await world.newToken(world.owner);
    expect((await world.call("POST", TOKENS, world.owner, { label: "Sixth" })).status).toBe(412);
  });

  it("open their own workspace only, and nothing under /v1; nothing else opens SCIM", async () => {
    expect((await world.scim("GET", "/Users", undefined, { org: OTHER_ORG })).status).toBe(404);
    for (const path of [TOKENS, `/v1/organizations/${orgPublic(ORG)}/members`, `/v1/organizations/${orgPublic(ORG)}/groups`, "/v1/organizations", "/v1/auth/session", "/v1/auth/resolve", "/v1/auth/profile"])
      expect([path, (await world.call("GET", path, world.token)).status]).toEqual([path, 401]);
    const key = await world.call("POST", `/v1/organizations/${orgPublic(ORG)}/api-keys`, world.owner, { label: "Key", role: "admin" });
    expect(key.status).toBe(201);
    for (const token of [key.body.data.apiKey.secret, world.owner, null, `scim_${"0".repeat(64)}`]) {
      const refused = await world.scim("GET", "/Users", undefined, { token: token as string });
      expect([refused.status, refused.headers.get("www-authenticate"), refused.headers.get("content-type")]).toEqual([401, "Bearer", "application/scim+json"]);
    }
  });
});

describe("Users", () => {
  it("adds a person at the connection's role, finds them, and says it did", async () => {
    await world.connected("oidc", { defaultRole: "builder" });
    expect((await find("Users", `userName eq "rae@acme.com"`)).body).toEqual({ schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });
    const made = await world.scim("POST", "/Users", person("Rae@acme.com", { externalId: "00u1" }));
    expect(made.status).toBe(201);
    const location = `https://api.keeper.test/scim/v2/${orgPublic(ORG)}/Users/${made.body.id}`;
    expect(made.body).toEqual({
      schemas: [USER], id: expect.stringMatching(/^usr_[0-9a-f]{32}$/), externalId: "00u1", userName: "Rae@acme.com", displayName: "Rae Park", name: { formatted: "Rae Park" },
      emails: [{ value: "Rae@acme.com", type: "work", primary: true }], active: true, meta: { resourceType: "User", created: expect.any(String), lastModified: expect.any(String), location },
    });
    expect([made.headers.get("location"), made.headers.get("content-type")]).toEqual([location, "application/scim+json"]);
    expect(roles(made.body.id)).toEqual(["builder"]);
    for (const filter of [`userName eq "RAE@acme.com"`, `externalId eq "00u1"`, `username EQ "rae@acme.com"`]) expect((await find("Users", filter)).body.Resources).toEqual([made.body]);
    expect((await world.scim("GET", `/Users/${made.body.id}`)).body).toEqual(made.body);
    expect(audit()).toEqual([{ event_type: "membership.joined", actor_type: "scim", actor_id: world.tokenId, category: "membership", description: "Added a person to the workspace" }]);
    // They sign in to the account that was made for them.
    expect(await sessionOf(await world.signIn("rae@acme.com"))).toBe(200);
    expect((await world.scim("POST", "/Users", person("rae@acme.com"))).body).toMatchObject({ status: "409", scimType: "uniqueness" });
  });

  it("takes over somebody who is here, at the role they have, and shows nobody it did not add", async () => {
    expect((await world.scim("GET", "/Users")).body.totalResults).toBe(0);
    expect((await world.scim("GET", `/Users/${ADMIN}`)).status).toBe(404);
    expect((await world.scim("DELETE", `/Users/${ADMIN}`)).status).toBe(404);
    expect(await add(EMAIL[ADMIN]!)).toBe(ADMIN);
    expect(roles(ADMIN)).toEqual(["admin"]);
    expect((await world.scim("GET", "/Users")).body.Resources.map((u: { id: string }) => u.id)).toEqual([ADMIN]);
    expect(audit().map((a) => a.event_type)).toEqual(["scim.user.linked"]);
  });

  it("refuses an email that is not at a domain of the workspace's, whoever verified it", async () => {
    await world.verified("other.com", OTHER_ORG, OTHER_OWNER);
    for (const email of ["rae@gmail.com", "boss@other.com", "rae", "", "rae@sub.acme.com"]) expect((await world.scim("POST", "/Users", person(email))).body).toMatchObject({ status: "400", scimType: "invalidValue" });
    expect(world.rows(`SELECT id FROM identity_users WHERE email_lower LIKE 'rae%'`)).toEqual([]);
    expect(roles(OTHER_OWNER)).toEqual([]);
  });

  it.each([
    ["Okta's", { op: "replace", value: { active: false } }],
    ["Entra ID's", { op: "Replace", path: "active", value: "False" }],
  ])("%s deactivation takes them out and signs them out, and leaves their other workspace theirs", async (_name, operation) => {
    const rae = await add("rae@acme.com");
    world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES ('m9', ?, ?, 'user')`, OTHER_ORG, rae);
    world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES ('r9', ?, ?, 'user', 'admin', 'organization')`, OTHER_ORG, rae);
    const sessions = [await world.signIn("rae@acme.com"), await world.signIn("rae@acme.com")];
    const off = await patch(`/Users/${rae}`, operation);
    expect([off.status, off.body.active]).toEqual([200, false]);
    for (const session of sessions) expect(await sessionOf(session)).toBe(401);
    expect(await sessionOf(world.owner)).toBe(200);
    expect([roles(rae), roles(rae, OTHER_ORG)]).toEqual([[], ["admin"]]);
    expect(audit().slice(-2)).toMatchObject([
      { event_type: "membership.removed", actor_id: world.tokenId, category: "membership", description: "Removed a person from the workspace" },
      { event_type: "scim.user.signed_out", actor_id: world.tokenId, category: "security", description: "Signed a person out everywhere" },
    ]);

    // The provider says it again on its next sync: they are not signed out of the other workspace again.
    const later = await world.signIn("rae@acme.com");
    await patch(`/Users/${rae}`, operation);
    expect(await sessionOf(later)).toBe(200);
    // Back again, at the role someone new gets; and off again signs out again.
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: true })).body.active).toBe(true);
    expect(roles(rae)).toEqual(["viewer"]);
    await patch(`/Users/${rae}`, operation);
    expect(await sessionOf(later)).toBe(401);
  });

  it("a deactivation that failed half way is finished by the next try", async () => {
    const rae = await add("rae@acme.com");
    const session = await world.signIn("rae@acme.com");
    world.breakSql = /UPDATE identity_sessions SET revoked_at/;
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: false })).status).toBe(503);
    world.breakSql = null;
    expect([roles(rae), await sessionOf(session)]).toEqual([[], 200]);
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: false })).status).toBe(200);
    expect(await sessionOf(session)).toBe(401);
  });

  it("does not sign out somebody whose email's domain is no longer the workspace's, nor bring them back", async () => {
    const rae = await add("rae@acme.com");
    const session = await world.signIn("rae@acme.com");
    world.rows(`UPDATE identity_org_domains SET verified_at = NULL`);
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: false })).body.active).toBe(false);
    expect([roles(rae), await sessionOf(session)]).toEqual([[], 200]);
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: true })).status).toBe(400);
    expect(roles(rae)).toEqual([]);
  });

  it("deletes the same way, and adds them again after", async () => {
    const rae = await add("rae@acme.com");
    const session = await world.signIn("rae@acme.com");
    const gone = await world.scim("DELETE", `/Users/${rae}`);
    expect([gone.status, gone.body]).toEqual([204, null]);
    expect([roles(rae), await sessionOf(session), (await world.scim("GET", `/Users/${rae}`)).status]).toEqual([[], 401, 404]);
    expect(await add("rae@acme.com")).toBe(rae);
    expect(roles(rae)).toEqual(["viewer"]);
  });

  describe("an owner", () => {
    const off = { op: "replace", path: "active", value: false };
    const makeOwner = (who: string) => world.rows(`UPDATE membership_role_assignments SET role = 'owner' WHERE org_id = ? AND subject_id = ? AND revoked_at IS NULL`, ORG, who);
    const refuses = (res: { status: number; body: { status: string; detail: string } }) => {
      expect([res.status, res.body.status]).toEqual([409, "409"]);
      expect(res.body.detail).toMatch(/owner.*change their role/i);
    };

    it.each([["the only one", false], ["one of two", true]])("stays, being %s, however the provider takes them out", async (_which, two) => {
      if (two) makeOwner(ADMIN);
      const session = await world.signIn(EMAIL[OWNER]!);
      world.rows(
        `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, 'viewer', 'hash', ?, '2099-01-01T00:00:00.000Z')`,
        crypto.randomUUID(), ORG, EMAIL[OWNER]!, EMAIL[OWNER]!, ADMIN,
      );
      const entries = () => world.rows(`SELECT event_type FROM events_audit_entries WHERE actor_type = 'scim'`).map((r) => r.event_type);
      refuses(await world.scim("POST", "/Users", person(EMAIL[OWNER]!, { active: false })));
      const owner = await add(EMAIL[OWNER]!);
      refuses(await patch(`/Users/${owner}`, off));
      refuses(await patch(`/Users/${owner}`, { op: "replace", value: { active: "False" } }));
      refuses(await world.scim("PUT", `/Users/${owner}`, person(EMAIL[OWNER]!, { active: false, externalId: "x" })));
      refuses(await world.scim("DELETE", `/Users/${owner}`));
      expect([roles(OWNER), await sessionOf(session), await sessionOf(world.owner)]).toEqual([["owner"], 200, 200]);
      expect(world.rows(`SELECT status, revoked_at FROM membership_organization_invitations`)).toEqual([{ status: "pending", revoked_at: null }]);
      // Only that the provider looks after them now, from the add that was not refused.
      expect(entries()).toEqual(["scim.user.linked"]);
      // Still looked after, active, and with nothing of a refused request kept.
      const shown = (await world.scim("GET", `/Users/${owner}`)).body;
      expect([shown.active, shown.externalId]).toEqual([true, undefined]);
    });

    it("keeps their role when the provider adds them or turns them on", async () => {
      makeOwner(ADMIN);
      const admin = await add(EMAIL[ADMIN]!);
      expect((await patch(`/Users/${admin}`, { op: "replace", path: "active", value: true })).status).toBe(200);
      expect((await world.scim("PUT", `/Users/${admin}`, person(EMAIL[ADMIN]!))).status).toBe(200);
      expect(roles(ADMIN)).toEqual(["owner"]);
    });

    it("stays when they become one while they are being taken out", async () => {
      const admin = await add(EMAIL[ADMIN]!);
      world.meanwhile = { sql: /SET status = 'removed'/, run: () => makeOwner(ADMIN) };
      refuses(await patch(`/Users/${admin}`, off));
      expect([world.meanwhile, roles(ADMIN)]).toEqual([null, ["owner"]]);
      expect(world.rows(`SELECT 1 FROM events_audit_entries WHERE event_type = 'membership.removed'`)).toEqual([]);
    });

    it("goes once another owner has changed their role", async () => {
      makeOwner(ADMIN);
      const admin = await add(EMAIL[ADMIN]!);
      refuses(await patch(`/Users/${admin}`, off));
      const member = world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN)[0]!.id as string;
      expect((await world.call("PATCH", `/v1/organizations/${orgPublic(ORG)}/members/mem_${member.replace(/-/g, "")}`, world.owner, { role: "viewer" })).status).toBe(200);
      expect((await patch(`/Users/${admin}`, off)).body.active).toBe(false);
      expect(roles(ADMIN)).toEqual([]);
    });
  });

  it("shows somebody an admin removed as inactive, and brings them back when the provider says so", async () => {
    const rae = await add("rae@acme.com");
    const member = world.rows(`SELECT id FROM membership_organization_members WHERE subject_id = ?`, rae)[0]!.id as string;
    expect((await world.call("DELETE", `/v1/organizations/${orgPublic(ORG)}/members/mem_${member.replace(/-/g, "")}`, world.owner)).status).toBe(200);
    expect((await world.scim("GET", `/Users/${rae}`)).body.active).toBe(false);
    expect((await world.scim("PUT", `/Users/${rae}`, person("rae@acme.com"))).body.active).toBe(true);
  });

  it("keeps to the plan's members", async () => {
    world.limit = 3;
    expect((await world.scim("POST", "/Users", person("rae@acme.com"))).status).toBe(403);
    expect((await find("Users", `userName eq "rae@acme.com"`)).body.totalResults).toBe(0);
    world.limit = 4;
    await add("rae@acme.com");
  });

  it("adds somebody inactive without letting them in", async () => {
    const made = await world.scim("POST", "/Users", person("rae@acme.com", { active: false }));
    expect([made.status, made.body.active, roles(made.body.id)]).toEqual([201, false, []]);
  });

  it("changes the external id, but not the email, and leaves a person's own name alone", async () => {
    const rae = await add("rae@acme.com", { externalId: "a" });
    const bob = await add("bob@acme.com", { externalId: "b" });
    expect((await patch(`/Users/${rae}`, { op: "add", path: "externalId", value: "c" }, { op: "replace", path: `emails[type eq "work"].value`, value: "x@acme.com" }, { op: "replace", path: "displayName", value: "Rae P" })).body).toMatchObject({ externalId: "c", displayName: "Rae Park", userName: "rae@acme.com" });
    expect((await patch(`/Users/${bob}`, { op: "replace", path: "externalId", value: "c" })).body).toMatchObject({ status: "409", scimType: "uniqueness" });
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "userName", value: "new@acme.com" })).body.scimType).toBe("mutability");
    expect((await world.scim("PUT", `/Users/${rae}`, person("new@acme.com"))).body.scimType).toBe("mutability");
    // A PUT without `active` or `externalId` leaves both.
    expect((await world.scim("PUT", `/Users/${rae}`, { schemas: [USER], userName: "RAE@acme.com" })).body).toMatchObject({ active: true, externalId: "c" });
  });

  it("pages, and refuses a filter it cannot follow instead of answering with everybody", async () => {
    for (const n of ["a", "b", "c"]) await add(`${n}@acme.com`);
    const page = await world.scim("GET", "/Users?startIndex=2&count=1");
    expect([page.body.totalResults, page.body.startIndex, page.body.itemsPerPage, page.body.Resources.length]).toEqual([3, 2, 1, 1]);
    expect((await world.scim("GET", "/Users?count=0")).body).toMatchObject({ totalResults: 3, Resources: [] });
    for (const filter of [`userName sw "a"`, `userName eq "a@acme.com" or userName pr`, `title eq "x"`, `userName eq a@acme.com`]) expect((await find("Users", filter)).body).toMatchObject({ status: "400", scimType: "invalidFilter" });
  });

  it("answers what it cannot read, and an outage, as SCIM errors", async () => {
    const rae = await add("rae@acme.com");
    for (const body of ["{", "[]", { Operations: [] }, { Operations: [{ op: "test", path: "active" }] }]) expect((await world.scim("PATCH", `/Users/${rae}`, body)).body).toMatchObject({ status: "400" });
    expect((await patch(`/Users/${rae}`, { op: "replace", path: "active", value: "maybe" })).status).toBe(400);
    expect((await world.scim("PATCH", "/Users", {})).status).toBe(405);
    expect((await world.scim("GET", "/Nope")).status).toBe(404);
    world.membershipDown = true;
    for (const answer of [await world.scim("GET", "/Users"), await world.scim("DELETE", `/Users/${rae}`), await world.scim("GET", "/Groups")]) {
      expect([answer.status, answer.body.schemas]).toEqual([503, ["urn:ietf:params:scim:api:messages:2.0:Error"]]);
    }
    world.membershipDown = false;
    expect(roles(rae)).toEqual(["viewer"]);
  });
});

describe("Groups", () => {
  const group = (displayName: string, members: string[] = [], over: object = {}) => ({ schemas: [GROUP], displayName, members: members.map((value) => ({ value })), ...over });
  const make = async (displayName: string, members: string[] = [], over: object = {}) => {
    const made = await world.scim("POST", "/Groups", group(displayName, members, over));
    if (made.status !== 201) throw new Error(JSON.stringify(made.body));
    return made.body.id as string;
  };

  it("makes a group with its people, which Keeper then only reads", async () => {
    const rae = await add("rae@acme.com");
    const made = await world.scim("POST", "/Groups", group("Design", [rae, "usr_ffffffffffffffffffffffffffffffff"], { externalId: "g1" }));
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ schemas: [GROUP], displayName: "Design", externalId: "g1", members: [{ value: rae }], meta: { resourceType: "Group", location: `https://api.keeper.test/scim/v2/${orgPublic(ORG)}/Groups/${made.body.id}` } });
    for (const filter of [`displayName eq "design"`, `externalId eq "g1"`]) expect((await find("Groups", filter)).body.Resources.map((g: { id: string }) => g.id)).toEqual([made.body.id]);
    expect((await world.scim("GET", `/Groups/${made.body.id}?excludedAttributes=members`)).body.members).toBeUndefined();

    const path = `/v1/organizations/${orgPublic(ORG)}/groups/${made.body.id}`;
    expect((await world.call("GET", path, world.owner)).body.data.group).toMatchObject({ name: "Design", managedBy: "scim", memberCount: 1 });
    expect((await world.call("PATCH", path, world.owner, { name: "Mine" })).status).toBe(409);
    expect((await world.call("DELETE", `${path}/members/${rae}`, world.owner)).status).toBe(409);
    expect(audit().slice(-2).map((a) => [a.event_type, a.description])).toEqual([["group.created", `Created the group "Design"`], ["group.member.added", `Added a person to the group "Design"`]]);
  });

  it("does not see or take over a group made in Keeper", async () => {
    const mine = (await world.call("POST", `/v1/organizations/${orgPublic(ORG)}/groups`, world.owner, { name: "Ours" })).body.data.group.id;
    expect((await world.scim("GET", "/Groups")).body.totalResults).toBe(0);
    for (const [method, body] of [["GET"], ["PUT", group("Theirs")], ["PATCH", { Operations: [{ op: "replace", path: "displayName", value: "Theirs" }] }], ["DELETE"]] as const) expect([method, (await world.scim(method, `/Groups/${mine}`, body)).status]).toEqual([method, 404]);
    expect((await world.scim("POST", "/Groups", group("OURS"))).body).toMatchObject({ status: "409", scimType: "uniqueness" });
    expect((await world.call("GET", `/v1/organizations/${orgPublic(ORG)}/groups/${mine}`, world.owner)).body.data.group.name).toBe("Ours");
  });

  it("adds, removes and replaces people as each provider writes it, and has open pages checked again", async () => {
    const [a, b, c] = [await add("a@acme.com"), await add("b@acme.com"), await add("c@acme.com")];
    const id = await make("Design", [a]);
    world.rechecks.length = 0;
    await patch(`/Groups/${id}`, { op: "Add", path: "members", value: [{ value: b }, { value: c }] });
    expect(inGroup(id)).toEqual([a, b, c].sort());
    expect(world.rechecks).toEqual([{ orgId: ORG, projectIds: [], groupIds: [id] }]);
    await patch(`/Groups/${id}`, { op: "remove", path: `members[value eq "${a}"]` });
    expect(inGroup(id)).toEqual([b, c].sort());
    await patch(`/Groups/${id}`, { op: "Remove", path: "members", value: [{ value: b }] });
    expect(inGroup(id)).toEqual([c]);
    await patch(`/Groups/${id}`, { op: "replace", value: { displayName: "Studio", members: [{ value: a }, { value: b }] } });
    expect(inGroup(id)).toEqual([a, b].sort());
    expect((await world.scim("PUT", `/Groups/${id}`, group("Studio", [c]))).body.members.map((m: { value: string }) => m.value)).toEqual([c]);
    // Nothing changed: nothing recorded, nobody checked.
    const [entries, checks] = [audit().length, world.rechecks.length];
    await world.scim("PUT", `/Groups/${id}`, group("Studio", [c]));
    await patch(`/Groups/${id}`, { op: "add", path: "members", value: [{ value: c }] });
    expect([audit().length, world.rechecks.length]).toEqual([entries, checks]);
    await patch(`/Groups/${id}`, { op: "remove", path: "members" });
    expect(inGroup(id)).toEqual([]);
  });

  it("moves a large group in a few statements, naming everyone in the log", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `usr_${String(i + 1000).padStart(32, "0")}`);
    for (const id of ids) world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user')`, crypto.randomUUID(), ORG, id);
    const id = await make("Everyone", ids);
    expect(inGroup(id)).toHaveLength(250);
    const named = world.rows(`SELECT payload FROM events_event_log WHERE type = 'group.member.added'`).flatMap((r) => JSON.parse(String(r.payload)).subjectIds);
    expect(new Set(named)).toEqual(new Set(ids));
  });

  it("renames and deletes, and one name is one group", async () => {
    const id = await make("Design");
    await make("Legal");
    expect((await patch(`/Groups/${id}`, { op: "replace", path: "displayName", value: "legal" })).body.scimType).toBe("uniqueness");
    expect((await patch(`/Groups/${id}`, { op: "replace", path: "displayName", value: "Studio" })).body.displayName).toBe("Studio");
    expect((await world.scim("DELETE", `/Groups/${id}`)).status).toBe(204);
    expect((await world.scim("GET", `/Groups/${id}`)).status).toBe(404);
    await make("Studio");
  });
});

it("says what it supports", async () => {
  expect((await world.scim("GET", "/ServiceProviderConfig")).body).toMatchObject({ patch: { supported: true }, bulk: { supported: false }, filter: { supported: true } });
  expect((await world.scim("GET", "/ResourceTypes")).body.Resources.map((r: { id: string }) => r.id)).toEqual(["User", "Group"]);
  expect((await world.scim("GET", `/Schemas/${USER}`)).body.id).toBe(USER);
  expect((await world.scim("GET", "/Schemas/none")).status).toBe(404);
  expect((await world.scim("POST", "/Schemas", {})).status).toBe(405);
});
