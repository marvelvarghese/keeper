// keeper-release KR-25: the pages shared with somebody's email address close to
// them when they are taken out of the workspace. Through the worker's router on
// a real SQLite: that it is one batch, and only the removal's own, is in the SQL.

import { ADMIN, BUILDER, ORG, OTHER_ORG, OWNER, VIEWER, createWorld, usr, type World } from "./harness";

const EMAIL = "kim@example.com";
const SECOND_OWNER = usr(6);
const SCIM = `scim_${"a".repeat(32)}`;

let world: World;
let pages: number;
beforeEach(() => {
  world = createWorld();
  pages = 0;
  world.join(OWNER, "owner");
  world.join(SECOND_OWNER, "owner");
  world.join(ADMIN, "admin");
  world.join(BUILDER, "builder");
  world.join(VIEWER, "viewer");
  account(BUILDER, "Kim@Example.com");
  account(VIEWER, "lee@example.com");
});
afterEach(() => world.close());

function account(subject: string, email: string) {
  const hex = subject.slice(4);
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  world.rows(`INSERT INTO identity_users (id, email, email_lower) VALUES (?, ?, ?)`, id, email, email.toLowerCase());
}
function share(principal: string, org = ORG, role = "view") {
  world.rows(
    `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'usr_1', '2026-01-01', '2026-01-01')`,
    crypto.randomUUID(), org, `page-${++pages}`, principal, role,
  );
}
const shares = (org = ORG) => world.rows(`SELECT principal FROM kp_page_grants WHERE org_id = ? ORDER BY page_id`, org).map((r) => r.principal);
const standing = (subject: string) => world.rows(`SELECT status FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, subject)[0]?.status;
const memberId = (subject: string) =>
  `mem_${String(world.rows(`SELECT id FROM membership_organization_members WHERE org_id = ? AND subject_id = ?`, ORG, subject)[0]!.id).replace(/-/g, "")}`;
const remove = (actor: string, subject: string) => world.call("DELETE", `/members/${memberId(subject)}`, { actor });
const scimRemove = (subject: string, more: Record<string, unknown> = {}) =>
  world.internal("members/remove", { orgId: ORG, subjectId: subject, by: SCIM, ...more }, "identity-worker", "POST");
const audit = () => world.rows(`SELECT description FROM events_audit_entries WHERE description LIKE '%removed from organization%'`).map((r) => String(r.description));

it.each([
  ["an admin removes them", () => remove(ADMIN, BUILDER)],
  ["the directory takes them out", () => scimRemove(BUILDER)],
])("closes them when %s, whatever their role", async (_how, takeOut) => {
  for (const role of ["view", "comment", "edit", "full"]) share(`email:${EMAIL}`, ORG, role);
  share("email:lee@example.com");
  share("email:somebody@example.org");
  share(BUILDER);
  share("workspace");
  share(`email:${EMAIL}`, OTHER_ORG);
  expect((await takeOut()).status).toBe(200);
  expect(standing(BUILDER)).toBe("removed");
  // What they were given as a member counts only for a member, and is there if they come back.
  expect(shares()).toEqual(["email:lee@example.com", "email:somebody@example.org", BUILDER, "workspace"]);
  expect(shares(OTHER_ORG)).toEqual([`email:${EMAIL}`]);
});

it("asks the open rooms of those pages to check again", async () => {
  const asked: Array<Record<string, unknown>> = [];
  world.env.PAGES_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)));
      return Response.json({ data: { ok: true } });
    },
  } as unknown as Fetcher;
  for (let i = 0; i < 120; i++) share(`email:${EMAIL}`);
  expect((await remove(ADMIN, BUILDER)).status).toBe(200);
  expect(asked.map((body) => (body.pageIds as string[]).length)).toEqual([100, 20]);
  expect(asked.map((body) => body.left)).toEqual([BUILDER, undefined]);
});

it("changes nothing about a page's public link or restriction", async () => {
  share(`email:${EMAIL}`);
  world.rows(`INSERT INTO kp_public_links (page_id, org_id, slug, created_by, created_at) VALUES ('page-1', ?, 'aaaaaaaaaaaaaaaaaaaaaa', ?, '2026-01-01')`, ORG, BUILDER);
  world.rows(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES ('page-1', ?, ?, '2026-01-01')`, ORG, BUILDER);
  const before = ["kp_public_links", "kp_page_restrictions"].map((table) => world.rows(`SELECT * FROM ${table}`));
  expect((await remove(ADMIN, BUILDER)).status).toBe(200);
  expect(shares()).toEqual([]);
  expect(["kp_public_links", "kp_page_restrictions"].map((table) => world.rows(`SELECT * FROM ${table}`))).toEqual(before);
});

it("closes them when an owner leaves", async () => {
  account(OWNER, "owner@example.com");
  share("email:owner@example.com");
  expect((await remove(OWNER, OWNER)).status).toBe(200);
  expect(shares()).toEqual([]);
});

it("says in the audit log how many, and nothing of them when there are none", async () => {
  share(`email:${EMAIL}`);
  share(`email:${EMAIL}`);
  await remove(OWNER, BUILDER);
  await remove(OWNER, VIEWER);
  const [first, second] = audit();
  expect(first).toMatch(/; 2 pages shared with their email closed to them$/);
  expect(second).toMatch(/removed from organization$/);
  const removals = world.rows(`SELECT payload FROM events_event_log WHERE type = 'membership.removed'`).map((r) => JSON.parse(String(r.payload)).emailSharesEnded);
  expect(removals.sort()).toEqual([0, 2]);
  // The entries name no address.
  for (const table of ["events_event_log", "events_audit_entries"]) expect(JSON.stringify(world.rows(`SELECT * FROM ${table}`)).toLowerCase()).not.toContain(EMAIL);
});

it("leaves a share made after the removal, also when the directory says it again", async () => {
  share(`email:${EMAIL}`);
  const first = await scimRemove(BUILDER);
  expect(first.body.data.outcome).toBe("removed");
  share(`email:${EMAIL}`);
  for (const more of [{}, { done: first.body.data.since }, { forget: true }]) {
    expect((await scimRemove(BUILDER, more)).body.data.outcome).toBe("not_a_member");
    expect(shares()).toEqual([`email:${EMAIL}`]);
  }
});

it("closes nothing for somebody who stays, or who was never in", async () => {
  account(OWNER, "owner@example.com");
  account(usr(7), "guest@example.com");
  share("email:owner@example.com");
  share("email:guest@example.com");
  expect((await scimRemove(OWNER)).body.data.outcome).toBe("last_owner");
  expect((await scimRemove(usr(7))).body.data.outcome).toBe("not_a_member");
  expect(shares()).toEqual(["email:owner@example.com", "email:guest@example.com"]);
});

it("leaves the share to the removal that came first, when two come together", async () => {
  share(`email:${EMAIL}`);
  const batch = world.env.PLATFORM_DB!.batch.bind(world.env.PLATFORM_DB);
  let calls = 0;
  // Another removal takes them out between this one's read and its write, and the page is shared anew by then.
  world.env.PLATFORM_DB!.batch = (async (statements: never) => {
    const done = await batch(statements);
    if (++calls === 1) {
      world.rows(`UPDATE membership_organization_members SET status = 'removed', updated_at = '2026-01-02T00:00:00.000Z' WHERE org_id = ? AND subject_id = ?`, ORG, BUILDER);
    }
    return done;
  }) as never;
  expect((await scimRemove(BUILDER)).body.data.outcome).toBe("not_a_member");
  expect(shares()).toEqual([`email:${EMAIL}`]);
});
