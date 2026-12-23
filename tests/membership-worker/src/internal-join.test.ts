// keeper-teams KT-6 (design §5.2, §5.3): identity-worker adds a person whose
// email or identity provider lets them in.

import { createHash } from "node:crypto";
import { createWorld, ORG, ORG_PUBLIC, OUTSIDER, OWNER, usr, type World } from "./harness";

let world: World;
/** What billing says `limit.members` is; null is an outage. */
let limit: number | null | "down";
beforeEach(() => {
  world = createWorld();
  limit = null;
  world.rows(`INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, 'Acme', 'acme', 'acme') ON CONFLICT DO NOTHING`, ORG);
  world.join(OWNER, "owner");
  (world.env as unknown as Record<string, unknown>).BILLING_WORKER = {
    fetch: async () =>
      limit === "down"
        ? new Response("", { status: 503 })
        : Response.json({ data: { orgId: ORG_PUBLIC, allowed: true, reason: "granted", entitlementKey: "limit.members", valueType: "quantity", limitValue: limit, enabled: true } }),
  };
});
afterEach(() => world.close());

const ask = (body: object = {}, caller: string | null = "identity-worker") => world.internal("members", { orgId: ORG, subjectId: OUTSIDER, role: "viewer", via: "domain", ...body }, caller, "POST");
const roles = (subjectId: string) => world.rows(`SELECT role, scope_kind FROM membership_role_assignments WHERE subject_id = ?`, subjectId);
const audit = () => world.rows(`SELECT event_type, actor_id, description FROM events_audit_entries WHERE event_type = 'membership.joined'`);

it("makes them a member at that role, once, with an entry", async () => {
  expect((await ask({ role: "builder", via: "sso" })).body.data).toEqual({ outcome: "joined", organization: { id: ORG_PUBLIC, name: "Acme", slug: "acme" } });
  expect(roles(OUTSIDER)).toEqual([{ role: "builder", scope_kind: "organization" }]);
  expect(audit()).toEqual([{ event_type: "membership.joined", actor_id: OUTSIDER, description: "Joined by signing in through the identity provider" }]);
  // Again, at another role: nothing changes.
  expect((await ask({ role: "viewer" })).body.data.outcome).toBe("member");
  expect(roles(OUTSIDER)).toHaveLength(1);
  expect(audit()).toHaveLength(1);
});

it("two sign-ins at once make one member", async () => {
  const outcomes = (await Promise.all([ask(), ask(), ask()])).map((r) => r.body.data.outcome).sort();
  expect(outcomes).toEqual(["joined", "member", "member"]);
  expect([roles(OUTSIDER).length, audit().length]).toEqual([1, 1]);
});

it("does not bring back somebody who was removed, or lower an owner", async () => {
  await ask();
  world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, OUTSIDER);
  world.rows(`DELETE FROM membership_role_assignments WHERE subject_id = ?`, OUTSIDER);
  expect((await ask()).body.data.outcome).toBe("removed");
  expect(roles(OUTSIDER)).toEqual([]);
  expect((await ask({ subjectId: OWNER })).body.data.outcome).toBe("member");
  expect(roles(OWNER)).toEqual([{ role: "owner", scope_kind: "organization" }]);
});

it("keeps to the plan's member limit, and joins nobody when that cannot be read", async () => {
  limit = 1;
  expect((await ask()).body.data.outcome).toBe("full");
  limit = "down";
  expect((await ask()).status).toBe(503);
  expect(roles(OUTSIDER)).toEqual([]);
  limit = 2;
  expect((await ask()).body.data.outcome).toBe("joined");
});

it("only says what would happen when asked to check", async () => {
  expect((await ask({ check: true })).body.data.outcome).toBe("can_join");
  expect((await ask({ check: true, subjectId: OWNER })).body.data.outcome).toBe("member");
  expect(roles(OUTSIDER)).toEqual([]);
});

it("answers identity-worker alone, and gives no role above builder", async () => {
  for (const caller of [null, "pages-worker", "api-edge"]) expect((await ask({}, caller)).status).toBe(404);
  for (const body of [{ role: "admin" }, { role: "owner" }, { subjectId: "sp_1" }, { orgId: ORG_PUBLIC }, { via: "invite" }]) expect((await ask(body)).status).toBe(422);
  expect((await ask({ orgId: crypto.randomUUID(), subjectId: usr(8) })).status).toBe(404);
});

describe("somebody with an invitation", () => {
  const EMAIL = "rae@acme.com";
  const invite = (role = "admin", over: { expires?: string; email?: string } = {}) => {
    const id = crypto.randomUUID();
    world.rows(
      `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ORG, over.email ?? EMAIL, over.email ?? EMAIL, role, hash(over.email ?? TOKEN), OWNER, over.expires ?? "2099-01-01T00:00:00.000Z",
    );
    return id;
  };
  const TOKEN = "a".repeat(64);
  const hash = (token: string) => createHash("sha256").update(token).digest("hex");
  const accept = (subject = OUTSIDER) => world.call("POST", "/invitations/accept", { actor: subject, body: { token: TOKEN }, headers: { "x-actor-email": EMAIL } });
  const invitation = () => world.rows(`SELECT status FROM membership_organization_invitations`)[0]!.status;

  it("joins with the role they were invited to, which uses the invitation up", async () => {
    invite("admin");
    // The invitation already holds a place, so a full workspace has room.
    limit = 1;
    expect((await ask({ email: "Rae@Acme.com" })).body.data.outcome).toBe("joined");
    expect([roles(OUTSIDER), invitation()]).toEqual([[{ role: "admin", scope_kind: "organization" }], "accepted"]);
    expect(audit()).toHaveLength(1);
  });

  it("can be left to accept it", async () => {
    invite("admin");
    expect((await ask({ email: EMAIL, leaveInvitation: true })).body.data.outcome).toBe("invited");
    expect([roles(OUTSIDER), invitation()]).toEqual([[], "pending"]);
    expect((await accept()).status).toBe(200);
    expect(roles(OUTSIDER)).toEqual([{ role: "admin", scope_kind: "organization" }]);
  });

  it("does not get it from an expired one, or somebody else's", async () => {
    invite("admin", { expires: "2020-01-01T00:00:00.000Z" });
    invite("admin", { email: "eve@acme.com" });
    expect((await ask({ email: EMAIL })).body.data.outcome).toBe("joined");
    expect(roles(OUTSIDER)).toEqual([{ role: "viewer", scope_kind: "organization" }]);
  });

  it("comes back after being removed, by joining or by accepting", async () => {
    for (const way of ["join", "accept"]) {
      invite("builder");
      if (way === "join") await ask({ email: EMAIL });
      else expect((await accept()).status).toBe(200);
      expect(world.rows(`SELECT status FROM membership_organization_members WHERE subject_id = ?`, OUTSIDER)).toEqual([{ status: "active" }]);
      expect(world.rows(`SELECT role FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL`, OUTSIDER)).toEqual([{ role: "builder" }]);
      world.rows(`UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?`, OUTSIDER);
      world.rows(`UPDATE membership_role_assignments SET revoked_at = '2026-01-01T00:00:00.000Z' WHERE subject_id = ?`, OUTSIDER);
      world.rows(`DELETE FROM membership_organization_invitations`);
    }
  });

  it("who is a member already keeps the role they have", async () => {
    await ask();
    invite("admin");
    expect((await accept()).status).toBe(409);
    expect((await ask({ email: EMAIL })).body.data.outcome).toBe("member");
    expect([roles(OUTSIDER), invitation()]).toEqual([[{ role: "viewer", scope_kind: "organization" }], "pending"]);
  });
});

// keeper-teams KT-7: the directory adds and removes people.
describe("for SCIM", () => {
  const by = `scim_${"a".repeat(32)}`;
  const scim = (path: string, body: object, caller: string | null = "identity-worker") => world.internal(`members${path}`, { orgId: ORG, subjectId: OUTSIDER, by, ...body }, caller, "POST");

  it("only for identity-worker, and only as a token", async () => {
    for (const path of ["/standing", "/remove"]) for (const caller of [null, "pages-worker", "api-edge"]) expect((await scim(path, { subjectIds: [] }, caller)).status).toBe(404);
    expect((await scim("/remove", { subjectId: OWNER, by: OWNER })).status).toBe(422);
    expect((await scim("", { role: "viewer", via: "scim", by: undefined })).status).toBe(422);
    expect(roles(OWNER)).toHaveLength(1);
  });

  it("brings back somebody who was removed, at the role given and none they had", async () => {
    await ask({ role: "builder" });
    const removed = (await scim("/remove", {})).body.data;
    expect(removed).toEqual({ outcome: "removed", since: expect.any(String) });
    // Said again, it is the same removal.
    expect((await scim("/remove", {})).body.data).toEqual({ outcome: "not_a_member", since: removed.since });
    expect((await ask()).body.data.outcome).toBe("removed");
    expect((await scim("", { role: "viewer", via: "scim" })).body.data.outcome).toBe("joined");
    expect(world.rows(`SELECT role FROM membership_role_assignments WHERE subject_id = ? AND revoked_at IS NULL`, OUTSIDER)).toEqual([{ role: "viewer" }]);
    expect((await scim("/standing", { subjectIds: [OUTSIDER, OWNER, usr(77)] })).body.data.active.sort()).toEqual([OWNER, OUTSIDER].sort());
    expect(world.rows(`SELECT actor_type, actor_id FROM events_audit_entries WHERE event_type IN ('membership.removed', 'membership.joined') ORDER BY rowid`).slice(1)).toEqual([
      { actor_type: "scim", actor_id: by },
      { actor_type: "scim", actor_id: by },
    ]);
  });

  it("keeps an owner, whether or not there is another", async () => {
    expect((await scim("/remove", { subjectId: OWNER })).body.data).toEqual({ outcome: "last_owner" });
    world.join(usr(6), "owner");
    for (const subjectId of [OWNER, usr(6)]) expect((await scim("/remove", { subjectId, forget: true })).body.data).toEqual({ outcome: "last_owner" });
    expect(roles(OWNER)).toHaveLength(1);
  });

  it("groups answer to api-edge with a token as the actor, and nobody else", async () => {
    const { route } = await import("@membership-worker/router");
    const at = async (headers: Record<string, string>) => (await route(new Request(`https://membership.internal/scim/v2/${ORG_PUBLIC}/Groups`, { headers }), world.env)).status;
    const good = { "x-internal-caller": "api-edge", "x-actor-subject-id": by, "x-actor-subject-type": "scim" };
    expect(await at(good)).toBe(200);
    expect(await at({ ...good, "x-internal-caller": "pages-worker" })).toBe(404);
    expect(await at({ ...good, "x-actor-subject-type": "user", "x-actor-subject-id": OWNER })).toBe(404);
  });
});
