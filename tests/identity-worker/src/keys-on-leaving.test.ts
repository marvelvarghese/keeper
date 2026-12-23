/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-7: the API keys somebody made stop working when they leave
// the workspace, against the real edge, identity-worker and membership-worker.
// With one kept, an admin who was turned off could invite themselves back.

import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { ADMIN, BUILDER, orgPublic, ORG, OTHER_ORG, OWNER } from "./helpers/sso-world";

let world: ScimWorld;
let admin: string;
beforeEach(async () => {
  world = await createScimWorld();
  admin = await world.signIn(EMAIL[ADMIN]!);
});
afterEach(() => world.close());

interface Key {
  id: string;
  secret: string;
  sp: string;
}
const org = (path: string, of = ORG) => `/v1/organizations/${orgPublic(of)}${path}`;
const ask = (token: string, label: string, role = "admin", of = ORG) => world.call("POST", org("/api-keys", of), token, { label, role });
const make = async (token: string, label: string, role = "admin", of = ORG): Promise<Key> => {
  const made = await ask(token, label, role, of);
  if (made.status !== 201) throw new Error(JSON.stringify(made.body));
  const { id, secret, servicePrincipal } = made.body.data.apiKey;
  return { id, secret, sp: servicePrincipal.subjectId };
};
/** What it opens: 200 while it works. */
const works = async (key: Key, of = ORG) => (await world.call("GET", org("/members", of), key.secret)).status;
const roles = (key: Key) => world.rows(`SELECT role FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL`, key.sp).map((r) => r.role);
const memberId = (who: string) => `mem_${String(world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, who)[0]!.id).replace(/-/g, "")}`;
const remove = (who: string, by = world.owner) => world.call("DELETE", org(`/members/${memberId(who)}`), by);
const revoked = () =>
  world
    .rows(`SELECT e.actor_type, e.actor_id, e.subject_id, e.payload FROM events_event_log e WHERE e.type = 'api_key.revoked' ORDER BY e.rowid`)
    .map((r) => ({ by: r.actor_id, key: r.subject_id, payload: JSON.parse(String(r.payload)) }));
/** Has the provider look after somebody who is here, then turns them off. */
const turnOff = async (email: string) => {
  const made = await world.scim("POST", "/Users", { userName: email, active: true });
  return () => world.scim("PATCH", `/Users/${made.body.id}`, { Operations: [{ op: "replace", path: "active", value: false }] });
};

it("an admin removes them: their keys stop, everybody else's go on", async () => {
  const [theirs, second, owners] = [await make(admin, "Deploys"), await make(admin, "Reports", "viewer"), await make(world.owner, "Backup")];
  expect([await works(theirs), await works(second), await works(owners)]).toEqual([200, 200, 200]);
  expect((await remove(ADMIN)).status).toBe(200);
  expect([await works(theirs), await works(second), await works(owners)]).toEqual([401, 401, 200]);
  expect([roles(theirs), roles(second), roles(owners)]).toEqual([[], [], ["admin"]]);
  const entries = revoked();
  expect(entries.map((e) => [e.by, e.key]).sort()).toEqual([[OWNER, theirs.id], [OWNER, second.id]].sort());
  expect(entries.find((e) => e.key === theirs.id)!.payload).toMatchObject({ apiKeyId: theirs.id, orgId: orgPublic(ORG), label: "Deploys", reason: "maker_left", madeBy: ADMIN });
});

it("their provider turns them off: the same, once", async () => {
  const off = await turnOff(EMAIL[ADMIN]!);
  const key = await make(admin, "Deploys");
  expect((await off()).body.active).toBe(false);
  expect([await works(key), roles(key)]).toEqual([401, []]);
  expect(revoked()).toMatchObject([{ by: world.tokenId, key: key.id }]);
  await off();
  expect(revoked()).toHaveLength(1);
});

it("keys made with their keys stop too, also behind one that was revoked before", async () => {
  const first = await make(admin, "First");
  const second = await make(first.secret, "Second");
  const third = await make(second.secret, "Third");
  expect((await world.call("DELETE", org(`/api-keys/${second.id}`), world.owner)).status).toBe(200);
  expect(await works(third)).toBe(200);
  await remove(ADMIN);
  expect([await works(first), await works(second), await works(third)]).toEqual([401, 401, 401]);
  expect(revoked().map((e) => e.key)).toHaveLength(3);
});

it("does not touch another workspace's", async () => {
  world.rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user')`, crypto.randomUUID(), OTHER_ORG, ADMIN);
  world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, 'user', 'admin', 'organization')`, crypto.randomUUID(), OTHER_ORG, ADMIN);
  const [here, there] = [await make(admin, "Here"), await make(admin, "There", "admin", OTHER_ORG)];
  await remove(ADMIN);
  expect([await works(here), await works(there, OTHER_ORG)]).toEqual([401, 200]);
});

it("stay revoked when they come back", async () => {
  const off = await turnOff(EMAIL[ADMIN]!);
  const key = await make(admin, "Deploys");
  const { id } = (await off()).body;
  expect((await world.scim("PATCH", `/Users/${id}`, { Operations: [{ op: "replace", path: "active", value: true }] })).body.active).toBe(true);
  expect(await works(key)).toBe(401);
});

it("nothing is revoked when they could not be removed", async () => {
  const key = await make(world.owner, "Backup");
  expect((await remove(OWNER, admin)).status).toBe(403);
  // The last owner, by themselves.
  expect((await remove(OWNER)).status).toBe(422);
  expect([await works(key), revoked()]).toEqual([200, []]);

  const theirs = await make(admin, "Deploys");
  world.breakSql = /UPDATE identity_api_keys SET status = 'revoked'/;
  expect((await remove(ADMIN)).status).toBe(500);
  world.breakSql = null;
  expect([await works(theirs), revoked(), world.rows(`SELECT status FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN)[0]!.status]).toEqual([200, [], "active"]);
});

it("a key made while they are being removed does not outlive it", async () => {
  // Made just before the removal is written: taken with it, and in the log.
  const seen = await make(admin, "Seen");
  const late = crypto.randomUUID();
  world.meanwhile = {
    sql: /UPDATE membership_organization_members SET status = 'removed'/,
    run: () => {
      const sp = crypto.randomUUID();
      const by = world.rows(`SELECT created_by FROM identity_api_keys WHERE id = ?`, seen.id)[0]!.created_by;
      world.rows(`INSERT INTO identity_service_principals (id, org_id, display_name, created_by) VALUES (?, ?, 'Late', ?)`, sp, ORG, by);
      world.rows(`INSERT INTO identity_api_keys (id, service_principal_id, org_id, key_prefix, key_hash, label, created_by) VALUES (?, ?, ?, 'sk_late', 'late', 'Late', ?)`, late, sp, ORG, by);
    },
  };
  expect((await remove(ADMIN)).status).toBe(200);
  expect(world.rows(`SELECT status FROM identity_api_keys WHERE id = ?`, late)[0]!.status).toBe("revoked");
  expect(revoked().map((e) => e.key).sort()).toEqual([seen.id, late].sort());
});

it("a key for one teamspace is in the log under it", async () => {
  const team = "11111111-1111-4111-8111-111111111111";
  const made = await world.call("POST", org("/api-keys"), admin, { label: "Team", role: "project_viewer", projectId: `prj_${team.replace(/-/g, "")}` });
  expect(made.status).toBe(201);
  await remove(ADMIN);
  const row = world.rows(`SELECT e.project_id, a.project_id AS audited, a.category FROM events_event_log e JOIN events_audit_entries a ON a.event_id = e.id WHERE e.type = 'api_key.revoked'`);
  expect(row).toMatchObject([{ project_id: team, audited: team, category: "api_keys" }]);
});

it("a key that is ended after somebody else removed them is in the log too", async () => {
  const key = await make(admin, "Deploys");
  // As a membership-worker from before this would, while both are deployed: their row alone.
  world.meanwhile = {
    sql: /UPDATE membership_organization_members SET status = 'removed'/,
    run: () => void world.rows(`UPDATE membership_organization_members SET status = 'removed', updated_at = '2026-06-01T00:00:00.000Z' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN),
  };
  await remove(ADMIN);
  expect([await works(key), revoked().map((e) => e.key)]).toEqual([401, [key.id]]);
});

it("nor does one whose maker was removed just before it was written", async () => {
  world.meanwhile = {
    sql: /INSERT INTO identity_api_keys/,
    run: () => {
      world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN);
      world.rows(`UPDATE membership_role_assignments SET revoked_at = '2026-06-01T00:00:00.000Z' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN);
    },
  };
  expect((await ask(admin, "Deploys")).status).toBe(503);
  expect(world.rows(`SELECT id FROM identity_api_keys`)).toEqual([]);
  expect(world.rows(`SELECT role FROM membership_role_assignments WHERE subject_id LIKE 'sp_%' AND revoked_at IS NULL`)).toEqual([]);
});

it("nor one of somebody who is out but was left a role", async () => {
  world.meanwhile = { sql: /INSERT INTO identity_api_keys/, run: () => void world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE org_id = ? AND subject_id = ?`, ORG, ADMIN) };
  expect((await ask(admin, "Deploys")).status).toBe(503);
  expect(world.rows(`SELECT id FROM identity_api_keys`)).toEqual([]);
});

it("a role that a refused key left behind goes with them", async () => {
  const sp = crypto.randomUUID();
  const subject = `sp_${sp.replace(/-/g, "")}`;
  const by = ADMIN.replace(/^usr_(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  world.rows(`INSERT INTO identity_service_principals (id, org_id, display_name, created_by) VALUES (?, ?, 'Refused', ?)`, sp, ORG, by);
  world.rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, 'service_principal', 'admin', 'organization')`, crypto.randomUUID(), ORG, subject);
  await remove(ADMIN);
  expect(roles({ id: "", secret: "", sp: subject })).toEqual([]);
});

describe("changing a role at the same moment", () => {
  const change = (who: string, role: string, by = world.owner) => world.call("PATCH", org(`/members/${memberId(who)}`), by, { role });
  const live = (who: string) => world.rows(`SELECT role FROM membership_role_assignments WHERE org_id = ? AND subject_id = ? AND revoked_at IS NULL`, ORG, who).map((r) => r.role);
  const end = (who: string) => void world.rows(`UPDATE membership_role_assignments SET revoked_at = '2026-06-01T00:00:00.000Z' WHERE org_id = ? AND subject_id = ?`, ORG, who);
  const updates = () => world.rows(`SELECT type FROM events_event_log WHERE type = 'membership.updated'`).length;

  it("gives no role to somebody who was removed", async () => {
    world.meanwhile = {
      sql: /INSERT INTO membership_role_assignments/,
      run: () => {
        world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE org_id = ? AND subject_id = ?`, ORG, BUILDER);
        end(BUILDER);
      },
    };
    expect((await change(BUILDER, "admin")).status).toBe(404);
    expect([live(BUILDER), updates()]).toEqual([[], 0]);
  });

  it("does not take the last owner's when the other one went first", async () => {
    expect((await change(BUILDER, "owner")).status).toBe(200);
    world.meanwhile = { sql: /UPDATE membership_role_assignments\s+SET revoked_at/, run: () => end(OWNER) };
    expect((await change(BUILDER, "viewer")).status).toBe(422);
    expect([live(BUILDER), updates()]).toEqual([["owner"], 1]);
  });

  it("does not leave them without one when it fails", async () => {
    world.breakSql = /INSERT INTO membership_role_assignments/;
    expect((await change(BUILDER, "viewer")).status).toBe(500);
    world.breakSql = null;
    expect(live(BUILDER)).toEqual(["builder"]);
  });

  it("an admin cannot take it from somebody who was just made an owner", async () => {
    world.meanwhile = { sql: /UPDATE membership_role_assignments\s+SET revoked_at/, run: () => void world.rows(`UPDATE membership_role_assignments SET role = 'owner' WHERE org_id = ? AND subject_id = ?`, ORG, BUILDER) };
    expect((await change(BUILDER, "viewer", admin)).status).toBeGreaterThanOrEqual(400);
    expect(live(BUILDER)).toEqual(["owner"]);
  });
});

it("the workspace's SCIM token goes on, or its provisioning would stop", async () => {
  const { secret } = await world.newToken(admin);
  await remove(ADMIN);
  expect((await world.scim("GET", "/Users", undefined, { token: secret })).status).toBe(200);
});

it("somebody without keys leaves as before", async () => {
  expect((await remove(BUILDER)).status).toBe(200);
  expect(revoked()).toEqual([]);
});
