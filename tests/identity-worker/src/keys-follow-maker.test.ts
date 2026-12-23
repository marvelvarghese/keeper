/// <reference types="@cloudflare/workers-types" />
// An API key does no more than its maker's current role allows, against the
// real edge, identity-worker and membership-worker with the real policy engine.

import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { ADMIN, orgPublic, ORG, OWNER } from "./helpers/sso-world";

let world: ScimWorld;
let second: string;
beforeEach(async () => {
  world = await createScimWorld();
  // ADMIN starts as an owner here, and their role changes.
  world.rows(`UPDATE membership_role_assignments SET role = 'owner' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN);
  second = await world.signIn(EMAIL[ADMIN]!);
});
afterEach(() => world.close());

interface Key {
  id: string;
  secret: string;
  sp: string;
}
const org = (path = "") => `/v1/organizations/${orgPublic(ORG)}${path}`;
const make = async (token: string, role: string, projectId?: string): Promise<Key> => {
  const made = await world.call("POST", org("/api-keys"), token, { label: role, role, ...(projectId ? { projectId } : {}) });
  if (made.status !== 201) throw new Error(JSON.stringify(made.body));
  const { id, secret, servicePrincipal } = made.body.data.apiKey;
  return { id, secret, sp: servicePrincipal.subjectId };
};
const memberId = (who: string) => `mem_${String(world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, who)[0]!.id).replace(/-/g, "")}`;
const setRole = async (token: string, who: string, role: string) => (await world.call("PATCH", org(`/members/${memberId(who)}`), token, { role })).status;
const roleOf = (who: string) => world.rows(`SELECT role FROM membership_role_assignments WHERE org_id = ? AND subject_id = ? AND scope_kind = 'organization' AND revoked_at IS NULL`, ORG, who).map((r) => r.role);

it("a key changes roles only as its maker's current role allows", async () => {
  const key = await make(second, "owner");
  expect(await setRole(world.owner, ADMIN, "viewer")).toBe(200);
  expect(await setRole(key.secret, ADMIN, "owner")).not.toBe(200);
  expect(roleOf(ADMIN)).toEqual(["viewer"]);
});

const PROJECT = "a0000000-0000-4000-8000-00000000000a";
const PROJECT_ID = `prj_${PROJECT.replace(/-/g, "")}`;
/** The roles every Worker is told the key has. */
const facts = async (key: Key) => {
  const res = await (world.env as unknown as { MEMBERSHIP_WORKER: Fetcher }).MEMBERSHIP_WORKER.fetch("http://membership-worker/v1/internal/membership/authorization-context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ subject: { type: "service_principal", id: key.sp }, orgId: ORG }),
  });
  return ((await res.json()) as { data: { memberships: Array<{ role: string; scope: { projectId?: string } }> } }).data.memberships.map((m) => (m.scope.projectId ? `${m.role}@project` : m.role));
};
const opens = async (key: Key) => (await world.call("GET", org("/members"), key.secret)).status;
const listed = async (key: Key) => (await world.call("GET", org("/api-keys"), world.owner)).body.data.apiKeys.find((k: { id: string }) => k.id === key.id).servicePrincipal.role;
const stored = (key: Key) => world.rows(`SELECT role FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL`, key.sp).map((r) => r.role);

it("a key goes down with its maker, keeps what is within their role, and comes back with them", async () => {
  const [owner, admin, viewer, theirs] = [await make(second, "owner"), await make(second, "admin"), await make(second, "viewer"), await make(world.owner, "owner")];
  await setRole(world.owner, ADMIN, "admin");
  expect([await facts(owner), await facts(admin), await facts(viewer)]).toEqual([["admin"], ["admin"], ["viewer"]]);
  await setRole(world.owner, ADMIN, "builder");
  expect([await facts(owner), await facts(admin), await facts(viewer)]).toEqual([["builder"], ["builder"], ["viewer"]]);
  expect([await opens(owner), await opens(viewer)]).toEqual([200, 200]);
  expect([await listed(owner), await listed(viewer)]).toEqual(["builder", "viewer"]);
  expect(await facts(theirs)).toEqual(["owner"]);
  await setRole(world.owner, ADMIN, "owner");
  expect([await facts(owner), await listed(owner)]).toEqual([["owner"], "owner"]);
});

it("follows the role as it is stored, whoever wrote it", async () => {
  const key = await make(second, "owner");
  world.rows(`UPDATE membership_role_assignments SET role = 'viewer' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN);
  expect(await facts(key)).toEqual(["viewer"]);
  expect((await world.call("POST", org("/api-keys"), key.secret, { label: "x", role: "viewer" })).status).toBe(404);
  expect((await world.call("POST", org("/invitations"), key.secret, { email: "x@acme.com", role: "owner" })).status).not.toBe(201);
});

it("counts the person behind keys made with keys, one in between revoked", async () => {
  const first = await make(second, "owner");
  const middle = await make(first.secret, "owner");
  const last = await make(middle.secret, "owner");
  expect((await world.call("DELETE", org(`/api-keys/${middle.id}`), world.owner)).status).toBe(200);
  expect(await facts(last)).toEqual(["owner"]);
  await setRole(world.owner, ADMIN, "viewer");
  expect([await facts(first), await facts(last)]).toEqual([["viewer"], ["viewer"]]);
});

it("a maker who left holds nothing, also with role rows left behind", async () => {
  const key = await make(second, "admin");
  world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN);
  expect(await facts(key)).toEqual([]);
  expect(await opens(key)).not.toBe(200);
});

it("a key left with nothing is still listed, and revoking it ends its row", async () => {
  const key = await make(second, "viewer");
  await setRole(world.owner, ADMIN, "billing_admin");
  expect([await facts(key), await listed(key), stored(key)]).toEqual([[], "none", ["viewer"]]);
  expect((await world.call("DELETE", org(`/api-keys/${key.id}`), world.owner)).status).toBe(200);
  expect(stored(key)).toEqual([]);
});

it("billing: an admin's billing key goes on; an admin key does not turn into one", async () => {
  const [billing, admin] = [await make(second, "billing_admin"), await make(second, "admin")];
  await setRole(world.owner, ADMIN, "admin");
  expect(await facts(billing)).toEqual(["billing_admin"]);
  await setRole(world.owner, ADMIN, "billing_admin");
  expect([await facts(billing), await facts(admin)]).toEqual([["billing_admin"], []]);
  await setRole(world.owner, ADMIN, "builder");
  expect(await facts(billing)).toEqual([]);
});

it("a project's key follows the maker's role in the workspace or in the project, by a group too", async () => {
  const key = await make(second, "project_admin", PROJECT_ID);
  expect(await facts(key)).toEqual(["project_admin@project"]);
  await setRole(world.owner, ADMIN, "viewer");
  expect(await facts(key)).toEqual(["project_viewer@project"]);
  const at = "2026-01-01T00:00:00.000Z";
  world.rows(`INSERT INTO membership_groups (id, org_id, name, name_key, created_by, created_at, updated_at) VALUES ('grp_1', ?, 'G', 'g', ?, ?, ?)`, ORG, OWNER, at, at);
  world.rows(`INSERT INTO membership_group_members (group_id, org_id, user_id, added_by, added_at) VALUES ('grp_1', ?, ?, ?, ?)`, ORG, ADMIN, OWNER, at);
  world.rows(`INSERT INTO membership_group_project_roles (group_id, org_id, project_id, role, added_by, added_at) VALUES ('grp_1', ?, ?, 'project_builder', ?, ?)`, ORG, PROJECT, OWNER, at);
  expect(await facts(key)).toEqual(["project_builder@project"]);
  world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref) VALUES (?, ?, ?, 'user', 'project_admin', 'project', ?)`, crypto.randomUUID(), ORG, ADMIN, PROJECT);
  expect(await facts(key)).toEqual(["project_admin@project"]);
});

it("in a workspace a key is a member of, that key is the maker: keys it makes work while it is in it", async () => {
  const key = await make(second, "admin");
  // KR-16: only a person makes a workspace, so this one is written as it stands.
  expect((await world.call("POST", "/v1/organizations", key.secret, { name: "A key's" })).status).toBe(403);
  const id = crypto.randomUUID();
  world.rows(`INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, 'A key''s', 'a-keys', 'a-keys')`, id);
  world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'service_principal')`, crypto.randomUUID(), id, key.sp);
  world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, 'service_principal', 'owner', 'organization')`, crypto.randomUUID(), id, key.sp);
  const there = orgPublic(id);
  const inner = (await world.call("POST", `/v1/organizations/${there}/api-keys`, key.secret, { label: "x", role: "admin" })).body.data.apiKey;
  const last = (await world.call("POST", `/v1/organizations/${there}/api-keys`, inner.secret, { label: "y", role: "viewer" })).body.data.apiKey;
  const read = async (secret: string) => (await world.call("GET", `/v1/organizations/${there}/members`, secret)).status;
  expect([await read(key.secret), await read(inner.secret), await read(last.secret)]).toEqual([200, 200, 200]);
  world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, key.sp);
  expect([await read(inner.secret), await read(last.secret)]).toEqual([404, 404]);
});
