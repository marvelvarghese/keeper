// keeper-release KR-27: the invitations waiting for somebody's email address end
// when they are taken out of the workspace, whichever way, and one made
// afterwards works. Through the worker's router on a real SQLite.

import { ADMIN, BUILDER, ORG, ORG_PUBLIC, OTHER_ORG, OWNER, createWorld, usr, type World } from "./harness";

const EMAIL = "kim@example.com";
const SCIM = `scim_${"a".repeat(32)}`;

let world: World;
beforeEach(() => {
  world = createWorld();
  world.join(OWNER, "owner");
  world.join(usr(6), "owner");
  world.join(ADMIN, "admin");
  world.join(BUILDER, "builder");
  account(BUILDER, "Kim@Example.com");
  world.env.BILLING_WORKER = {
    fetch: async () => Response.json({ data: { allowed: true, orgId: ORG_PUBLIC, entitlementKey: "limit.members", valueType: "quantity", limitValue: null, source: "plan" } }),
  } as unknown as Fetcher;
  world.env.DEBUG_DELIVERY = "true";
});
afterEach(() => world.close());

function account(subject: string, email: string) {
  const hex = subject.slice(4);
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  world.rows(`INSERT INTO identity_users (id, email, email_lower) VALUES (?, ?, ?)`, id, email, email.toLowerCase());
}
const invite = async (email: string): Promise<string> => {
  const res = await world.call("POST", "/invitations", { actor: ADMIN, body: { email, role: "viewer" } });
  expect(res.status).toBe(201);
  return res.body.data.delivery.token;
};
const accept = async (token: string) => (await world.call("POST", "/invitations/accept", { actor: BUILDER, headers: { "x-actor-email": EMAIL }, body: { token } })).status;
const standing = () => world.rows(`SELECT status FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, BUILDER)[0]!.status;
const statuses = (org = ORG) => world.rows(`SELECT email_lower, status FROM membership_organization_invitations WHERE org_id = ? ORDER BY rowid`, org).map((r) => `${r.email_lower} ${r.status}`);
const memberId = (subject: string) =>
  `mem_${String(world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, subject)[0]!.id).replace(/-/g, "")}`;
const remove = (actor: string, subject: string) => world.call("DELETE", `/members/${memberId(subject)}`, { actor });
const scimRemove = (more: Record<string, unknown> = {}) => world.internal("members/remove", { orgId: ORG, subjectId: BUILDER, by: SCIM, ...more }, "identity-worker", "POST");

it.each([
  ["an admin removes them", () => remove(ADMIN, BUILDER)],
  ["the directory takes them out", () => scimRemove()],
  ["the directory knows them by another address", () => scimRemove({ email: "k.lee@example.com" })],
])("ends them when %s", async (_how, takeOut) => {
  const tokens = [await invite(EMAIL), await invite("KIM@example.com")];
  await invite("somebody@example.org");
  world.rows(
    `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, status, invited_by, expires_at) VALUES (?, ?, ?, ?, 'viewer', 'h', 'pending', ?, '2099-01-01T00:00:00.000Z')`,
    crypto.randomUUID(), OTHER_ORG, EMAIL, EMAIL, OWNER,
  );
  expect((await takeOut()).status).toBe(200);
  expect(standing()).toBe("removed");
  expect(statuses()).toEqual([`${EMAIL} revoked`, `${EMAIL} revoked`, "somebody@example.org pending"]);
  expect(statuses(OTHER_ORG)).toEqual([`${EMAIL} pending`]);
  expect(world.rows(`SELECT id FROM events_event_log WHERE type = 'invite.revoked'`)).toHaveLength(2);
  for (const token of tokens) expect(await accept(token)).toBeGreaterThanOrEqual(400);
  expect(standing()).toBe("removed");
});

it("ends one made at the same moment, with its entry", async () => {
  const batch = world.env.PLATFORM_DB!.batch.bind(world.env.PLATFORM_DB);
  let calls = 0;
  world.env.PLATFORM_DB!.batch = (async (statements: never) => {
    const done = await batch(statements);
    // Between the removal's read and its write.
    if (++calls === 1) {
      world.rows(
        `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, status, invited_by, expires_at) VALUES (?, ?, ?, ?, 'viewer', 'h', 'pending', ?, '2099-01-01T00:00:00.000Z')`,
        crypto.randomUUID(), ORG, EMAIL, EMAIL, OWNER,
      );
    }
    return done;
  }) as never;
  expect((await scimRemove()).body.data.outcome).toBe("removed");
  expect(statuses()).toEqual([`${EMAIL} revoked`]);
  expect(world.rows(`SELECT id FROM events_event_log WHERE type = 'invite.revoked'`)).toHaveLength(1);
});

it("ends them when somebody leaves", async () => {
  account(OWNER, "owner@example.com");
  await invite("owner@example.com");
  expect((await remove(OWNER, OWNER)).status).toBe(200);
  expect(statuses()).toEqual(["owner@example.com revoked"]);
});

it.each([
  ["an admin's", async () => void (await remove(ADMIN, BUILDER))],
  // As identity-worker sends it: with their address, and when they went.
  ["the directory's, said again", async () => (await scimRemove({ email: EMAIL })).body.data.since as string],
])("leaves one made after the removal (%s), which lets them back in", async (_whose, takeOut) => {
  const since = await takeOut();
  const token = await invite(EMAIL);
  if (since) expect((await scimRemove({ email: EMAIL, done: since })).body.data).toEqual({ outcome: "not_a_member", since });
  expect(statuses()).toEqual([`${EMAIL} pending`]);
  expect(await accept(token)).toBe(200);
  expect(standing()).toBe("active");
});

it("ends none for an owner whom the directory may not remove", async () => {
  account(OWNER, "owner@example.com");
  await invite("owner@example.com");
  const res = await world.internal("members/remove", { orgId: ORG, subjectId: OWNER, by: SCIM }, "identity-worker", "POST");
  expect(res.body.data.outcome).toBe("last_owner");
  expect(statuses()).toEqual(["owner@example.com pending"]);
});
