// KS-7: sharing through pages-worker's routes — grants to members, guests
// and the workspace, restriction with a full grant in one batch, the access
// list, what was shared with a person, guests, orphaned restricted pages and
// their reclaim, and the rooms told to re-check.

import { route } from "@pages-worker/router";
import { AGENT, BUILDER, ORG_A, ORG_A_PUBLIC, OUTSIDER, OWNER, OWNER_KEY, READ_KEY, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
let rechecks: string[];
beforeEach(() => {
  world = createWorld();
  rechecks = [];
  world.env.SYNC_WORKER = {
    async fetch(input: string) {
      const url = new URL(input);
      if (url.pathname.endsWith("/recheck")) rechecks.push(url.pathname);
      return Response.json({ ok: true });
    },
  } as unknown as Fetcher;
  // membership-worker's internal summary route, beside its authorization seam.
  const membership = world.env.MEMBERSHIP_WORKER!;
  world.env.MEMBERSHIP_WORKER = {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === `/v1/internal/membership/organizations/${ORG_A_PUBLIC}/summary`) {
        return Response.json({ data: { organization: { id: ORG_A_PUBLIC, name: "Acme", slug: "acme" } } });
      }
      return membership.fetch(input as never, init);
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

const GUEST_EMAIL = "guest@example.com";
/** Someone signed in as the guest's email, not a member of the workspace. */
const asGuest = { actor: OUTSIDER, headers: { "x-actor-email": "Guest@Example.com" } };

async function createPage(title: string, opts: { parentId?: string; actor?: Actor } = {}): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(opts.parentId ? { parentId: opts.parentId } : {}) }, ...(opts.actor ? { actor: opts.actor } : {}) });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

function share(pageId: string, principal: unknown, role: string, actor: Actor = OWNER) {
  return world.call("PUT", `/pages/${pageId}/grants`, { actor, body: { principal, role } });
}

describe("grants and the access list", () => {
  test("an owner shares with a member; the list shows the grant, here and inherited below", async () => {
    const page = await createPage("Plans");
    const child = await createPage("Child", { parentId: page });
    const res = await share(page, { userId: VIEWER.subjectId }, "edit");
    expect(res.status).toBe(200);
    expect(res.body.data.grant).toMatchObject({ principal: { userId: VIEWER.subjectId }, role: "edit", from: page, inherited: false });
    // The viewer now edits it (a grant raises a member).
    expect((await world.call("GET", `/pages/${page}/access`, { actor: VIEWER })).body.data).toMatchObject({ level: "edit", write: true, canShare: false });
    const below = (await world.call("GET", `/pages/${child}/access`)).body.data;
    expect(below.entries).toEqual([expect.objectContaining({ from: page, inherited: true, role: "edit" })]);
    expect(rechecks.some((p) => p.includes(page))).toBe(true);
    expect(rechecks.some((p) => p.includes(child))).toBe(true);
  });

  test("changing a grant replaces its role; removing it ends it", async () => {
    const page = await createPage("Plans");
    await share(page, { userId: VIEWER.subjectId }, "edit");
    const again = await share(page, { userId: VIEWER.subjectId }, "comment");
    expect(again.body.data.grant.role).toBe("comment");
    const entries = (await world.call("GET", `/pages/${page}/access`)).body.data.entries as Array<{ grantId: string }>;
    expect(entries).toHaveLength(1);
    expect((await world.call("DELETE", `/pages/${page}/grants/${entries[0]!.grantId}`)).body.data.removed).toBe(true);
    expect((await world.call("GET", `/pages/${page}/access`, { actor: VIEWER })).body.data.level).toBe("comment");
  });

  test("with onlyRaise nobody is given less than they have, and nothing is said of it (KX-4)", async () => {
    const page = await createPage("Plans");
    const raise = (principal: unknown, role: string) => world.call("PUT", `/pages/${page}/grants`, { actor: OWNER, body: { principal, role, onlyRaise: true } });
    const said = () => (world.database.db.prepare("SELECT COUNT(*) AS n FROM events_event_log WHERE type = 'page.shared'").get() as { n: number }).n;
    await share(page, { email: GUEST_EMAIL }, "edit");
    await new Promise((done) => setTimeout(done, 5));
    const before = said();
    const kept = await raise({ email: GUEST_EMAIL }, "view");
    expect([kept.status, kept.body.data.grant.role]).toEqual([200, "edit"]);
    expect(said()).toBe(before);
    expect((await raise({ email: GUEST_EMAIL }, "full")).body.data.grant.role).toBe("full");
    expect((await raise({ userId: VIEWER.subjectId }, "view")).body.data.grant.role).toBe("view");
    expect(said()).toBe(before + 2);
    expect((await world.call("PUT", `/pages/${page}/grants`, { actor: OWNER, body: { principal: { email: GUEST_EMAIL }, role: "view", onlyRaise: "yes" } })).status).toBe(422);
  });

  test("only full access may share; a member id must be a member; bad input is 422", async () => {
    const page = await createPage("Plans");
    expect((await share(page, { userId: VIEWER.subjectId }, "view", BUILDER)).status).toBe(404);
    expect((await share(page, { userId: OUTSIDER.subjectId }, "view")).status).toBe(422);
    expect((await share(page, { email: "not an email" }, "view")).status).toBe(422);
    expect((await share(page, { userId: VIEWER.subjectId }, "admin")).status).toBe(422);
    expect((await share(page, { userId: VIEWER.subjectId, email: "a@b.co" }, "view")).status).toBe(422);
  });
});

describe("restriction", () => {
  test("restricting writes the restriction and a full grant to the restricter in one batch; others lose it", async () => {
    const page = await createPage("Secret");
    world.database.batches.length = 0;
    expect((await world.call("PUT", `/pages/${page}/restriction`)).status).toBe(200);
    const batch = world.database.batches.find((b) => b.some((s) => /kp_page_restrictions/.test(s)));
    expect(batch?.some((s) => /kp_page_grants/.test(s))).toBe(true);
    expect((await world.call("GET", `/pages/${page}`, { actor: BUILDER })).status).toBe(404);
    const access = (await world.call("GET", `/pages/${page}/access`)).body.data;
    expect(access.restricted).toEqual({ pageId: page, title: "Secret", inherited: false });
    expect(access.entries).toEqual([expect.objectContaining({ principal: { userId: OWNER.subjectId }, role: "full" })]);
    // Everyone at the workspace, back at view.
    await share(page, { workspace: true }, "view");
    expect((await world.call("GET", `/pages/${page}`, { actor: BUILDER })).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/access`, { actor: BUILDER })).body.data.level).toBe("view");
    // And inheriting again.
    expect((await world.call("DELETE", `/pages/${page}/restriction`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/access`, { actor: BUILDER })).body.data.level).toBe("edit");
  });

  test("a restricted page keeps its last member with full access; a row cannot be restricted", async () => {
    const page = await createPage("Secret");
    await world.call("PUT", `/pages/${page}/restriction`);
    const entries = (await world.call("GET", `/pages/${page}/access`)).body.data.entries as Array<{ grantId: string }>;
    expect((await world.call("DELETE", `/pages/${page}/grants/${entries[0]!.grantId}`)).status).toBe(409);
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "T" } });
    const row = (await world.call("POST", `/databases/${db.body.data.page.id}/rows`, { body: { title: "R" } })).body.data.page.id as string;
    expect((await world.call("PUT", `/pages/${row}/restriction`)).status).toBe(422);
  });
});

describe("guests", () => {
  test("an email grant returns the link on stage; the guest opens only that page; shared-with-me names the workspace", async () => {
    world.env.DEBUG_DELIVERY = "true";
    const page = await createPage("Shared with a guest");
    const child = await createPage("Its child", { parentId: page });
    const other = await createPage("Not shared");
    const res = await share(page, { email: " Guest@Example.com " }, "comment");
    expect(res.status).toBe(200);
    expect(res.body.data.grant.principal).toEqual({ email: GUEST_EMAIL });
    expect(res.body.data.inviteLink).toContain(`/shared/${ORG_A_PUBLIC}/${page}`);

    expect((await world.call("GET", `/pages/${page}`, asGuest)).status).toBe(200);
    expect((await world.call("GET", `/pages/${child}`, asGuest)).status).toBe(200);
    expect((await world.call("GET", `/pages/${other}`, asGuest)).status).toBe(404);
    // Without the email, the same account is a stranger.
    expect((await world.call("GET", `/pages/${page}`, { actor: OUTSIDER })).status).toBe(404);

    const response = await route(
      new Request("https://pages.internal/v1/shared-with-me", {
        headers: { "x-request-id": "req_test", "x-actor-subject-id": OUTSIDER.subjectId, "x-actor-subject-type": "user", "x-actor-email": "guest@example.com" },
      }),
      world.env,
    );
    expect(response.status).toBe(200);
    const listed = (await response.json()) as { data: { workspaces: unknown } };
    expect(listed.data.workspaces).toEqual([
      { orgId: ORG_A_PUBLIC, name: "Acme", slug: "acme", pages: [{ id: page, title: "Shared with a guest", icon: null, role: "comment" }] },
    ]);
  });

  test("owners list guests and remove them; nobody else may", async () => {
    const page = await createPage("P");
    await share(page, { email: GUEST_EMAIL }, "view");
    expect((await world.call("GET", "/guests", { actor: BUILDER })).status).toBe(404);
    expect((await world.call("GET", "/guests")).body.data.guests).toEqual([{ email: GUEST_EMAIL, pages: 1 }]);
    expect((await world.call("DELETE", `/guests/${encodeURIComponent(GUEST_EMAIL)}`, { actor: BUILDER })).status).toBe(404);
    expect((await world.call("DELETE", `/guests/${encodeURIComponent(GUEST_EMAIL)}`)).body.data.removedGrants).toBe(1);
    expect((await world.call("GET", `/pages/${page}`, asGuest)).status).toBe(404);
  });
});

describe("what was shared with me, and orphaned pages", () => {
  test("GET /shared lists the tops of what a member can open below pages they cannot", async () => {
    const secret = await createPage("Secret");
    const inside = await createPage("Inside", { parentId: secret });
    await world.call("PUT", `/pages/${secret}/restriction`);
    await share(inside, { userId: BUILDER.subjectId }, "edit");
    const shared = await world.call("GET", "/shared", { actor: BUILDER });
    expect((shared.body.data.pages as Array<{ id: string }>).map((p) => p.id)).toEqual([inside]);
    // The owner opens the parent, so for them it is not a top.
    expect((await world.call("GET", "/shared")).body.data.pages).toEqual([]);
  });

  test("a restricted page whose full holders all left is listed to owners and reclaimed by one", async () => {
    const page = await createPage("Left behind");
    const id = pageUuid(page);
    const gone = "usr_0000000000000000000000000000dead";
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(id, ORG_A, gone);
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'full', ?, '2026-12-22', '2026-12-22')`)
      .run(crypto.randomUUID(), ORG_A, id, gone, gone);
    expect((await world.call("GET", `/pages/${page}`)).status).toBe(404);
    expect((await world.call("GET", "/restricted-pages", { actor: BUILDER })).status).toBe(404);
    expect((await world.call("GET", "/restricted-pages")).body.data.pages).toEqual([{ id: page, title: "Left behind" }]);
    expect((await world.call("POST", `/pages/${page}/access/reclaim`, { actor: BUILDER })).status).toBe(404);
    expect((await world.call("POST", `/pages/${page}/access/reclaim`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}`)).status).toBe(200);
    expect((await world.call("GET", "/restricted-pages")).body.data.pages).toEqual([]);
  });
});

// ── The independent review of KS-7 ───────────────────────────

describe("KS-7 review", () => {
  const events = (type: string) =>
    world.database.db.prepare("SELECT payload FROM events_event_log WHERE type = ? ORDER BY rowid").all(type) as Array<{ payload: string }>;

  test("the last full holder of a restricted page cannot be lowered by a grant either", async () => {
    const page = await createPage("Secret");
    await world.call("PUT", `/pages/${page}/restriction`);
    expect((await share(page, { userId: OWNER.subjectId }, "view")).status).toBe(409);
    expect((await world.call("GET", `/pages/${page}/access`)).body.data.level).toBe("full");
    // With a second full holder, lowering one is fine.
    await share(page, { userId: BUILDER.subjectId }, "full");
    expect((await share(page, { userId: OWNER.subjectId }, "view")).status).toBe(200);
  });

  test("two unshares at once cannot remove both of the last two full holders", async () => {
    const page = await createPage("Secret");
    await world.call("PUT", `/pages/${page}/restriction`);
    await share(page, { userId: BUILDER.subjectId }, "full");
    const entries = (await world.call("GET", `/pages/${page}/access`)).body.data.entries as Array<{ grantId: string }>;
    expect(entries).toHaveLength(2);
    const results = await Promise.all(entries.map((e) => world.call("DELETE", `/pages/${page}/grants/${e.grantId}`)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const left = world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_page_grants WHERE page_id = ? AND role = 'full'").get(pageUuid(page)) as { n: number };
    expect(left.n).toBe(1);
  });

  test("a guest of a sub-page learns neither the pages above it nor who holds them", async () => {
    const top = await createPage("Top secret plans");
    const child = await createPage("Child", { parentId: top });
    await world.call("PUT", `/pages/${top}/restriction`);
    await share(top, { email: "other-guest@example.com" }, "view");
    await share(child, { email: GUEST_EMAIL }, "view");
    const res = await world.call("GET", `/pages/${child}/access`, asGuest);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body.data);
    expect(text).not.toContain("Top secret plans");
    expect(text).not.toContain("other-guest@example.com");
    expect(text).not.toContain(OWNER.subjectId);
    expect(res.body.data.level).toBe("view");
  });

  test("an API key cannot share, unshare or open a page again, even at the owner's level", async () => {
    const page = await createPage("Plans");
    expect((await share(page, { email: "x@example.com" }, "view", OWNER_KEY)).status).toBe(404);
    await world.call("PUT", `/pages/${page}/restriction`);
    const grant = (await world.call("GET", `/pages/${page}/access`)).body.data.entries[0].grantId as string;
    expect((await world.call("DELETE", `/pages/${page}/grants/${grant}`, { actor: OWNER_KEY })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${page}/restriction`, { actor: OWNER_KEY })).status).toBe(404);
  });

  test("a guest with full access cannot restrict the page and lock the workspace out", async () => {
    const page = await createPage("Shared");
    await share(page, { email: GUEST_EMAIL }, "full");
    expect((await world.call("PUT", `/pages/${page}/restriction`, asGuest)).status).toBe(403);
    expect((await world.call("GET", `/pages/${page}`, { actor: BUILDER })).status).toBe(200);
  });

  test("events are design §6's, with the principal's kind and never a guest's address", async () => {
    const page = await createPage("Plans");
    await share(page, { email: GUEST_EMAIL }, "view");
    await share(page, { userId: BUILDER.subjectId }, "edit");
    await world.call("PUT", `/pages/${page}/restriction`);
    await world.call("DELETE", `/pages/${page}/restriction`);
    await world.call("DELETE", `/guests/${encodeURIComponent(GUEST_EMAIL)}`);
    expect(events("page.shared").map((e) => JSON.parse(e.payload).principal)).toEqual(["guest", "member"]);
    expect(events("page.restricted")).toHaveLength(1);
    expect(events("page.unrestricted")).toHaveLength(1);
    expect(events("page.unshared").map((e) => JSON.parse(e.payload).principal)).toEqual(["guest"]);
    const all = JSON.stringify(world.database.db.prepare("SELECT payload FROM events_event_log").all());
    expect(all).not.toContain(GUEST_EMAIL);
  });

  test("reclaim finds an orphaned page however many restricted pages sort before it", async () => {
    for (let i = 0; i < 201; i += 1) {
      const p = await createPage(`aaa ${String(i).padStart(3, "0")}`);
      expect((await world.call("PUT", `/pages/${p}/restriction`)).status).toBe(200);
    }
    const page = await createPage("zzz left behind");
    const id = pageUuid(page);
    const gone = "usr_0000000000000000000000000000dead";
    world.database.db.prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`).run(id, ORG_A, gone);
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'full', ?, '2026-12-22', '2026-12-22')`)
      .run(crypto.randomUUID(), ORG_A, id, gone, gone);
    expect((await world.call("POST", `/pages/${page}/access/reclaim`)).status).toBe(200);
  }, 60_000);
});

// ── KS-8: share_page, the one share an agent makes ───────────

describe("KS-8 share_page through mcp-worker", () => {
  const MCP = { "x-internal-caller": "mcp-worker" };

  async function connect(actor: Actor, access: "read" | "write"): Promise<string> {
    const res = await world.call("POST", "/agent-connections", { actor, body: { name: "Agent", access } });
    expect(res.status).toBe(201);
    return res.body.data.connection.id as string;
  }

  function agentShare(pageId: string, actor: Actor, connection: string, principal: unknown, role: string, headers: Record<string, string> = MCP) {
    return world.call("PUT", `/pages/${pageId}/grants`, { actor, body: { principal, role }, headers: { ...headers, "x-agent-connection-id": connection } });
  }

  test("a write connection of a member with full access shares by email and with a member", async () => {
    world.env.DEBUG_DELIVERY = "true";
    const page = await createPage("Plans");
    const conn = await connect(OWNER, "write");
    const byEmail = await agentShare(page, OWNER, conn, { email: GUEST_EMAIL }, "comment");
    expect(byEmail.status).toBe(200);
    expect(byEmail.body.data.grant).toMatchObject({ principal: { email: GUEST_EMAIL }, role: "comment" });
    expect(byEmail.body.data.inviteLink).toContain(`/shared/${ORG_A_PUBLIC}/${page}`);
    expect((await agentShare(page, OWNER, conn, { userId: VIEWER.subjectId }, "edit")).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}`, asGuest)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/access`, { actor: VIEWER })).body.data.level).toBe("edit");
  });

  test("a read connection, a connection of an edit-only member, a request without mcp-worker's header and an API key are refused", async () => {
    const page = await createPage("Plans");
    const read = await connect(OWNER, "read");
    expect((await agentShare(page, OWNER, read, { email: GUEST_EMAIL }, "view")).status).toBe(404);
    const builders = await connect(BUILDER, "write");
    expect((await agentShare(page, BUILDER, builders, { email: GUEST_EMAIL }, "view")).status).toBe(404);
    const owners = await connect(OWNER, "write");
    expect((await agentShare(page, OWNER, owners, { email: GUEST_EMAIL }, "view", {})).status).toBe(404);
    expect((await agentShare(page, OWNER, owners, { email: GUEST_EMAIL }, "view", { "x-internal-caller": "sync-worker" })).status).toBe(404);
    expect((await world.call("PUT", `/pages/${page}/grants`, { actor: OWNER_KEY, body: { principal: { email: GUEST_EMAIL }, role: "view" }, headers: MCP })).status).toBe(404);
    expect((await world.call("GET", "/guests")).body.data.guests).toEqual([]);
  });

  test("an agent gives neither full access nor the workspace, nor lowers a full holder", async () => {
    const page = await createPage("Plans");
    const conn = await connect(OWNER, "write");
    expect((await agentShare(page, OWNER, conn, { email: GUEST_EMAIL }, "full")).status).toBe(404);
    expect((await agentShare(page, OWNER, conn, { workspace: true }, "view")).status).toBe(404);
    await world.call("PUT", `/pages/${page}/restriction`);
    await share(page, { userId: BUILDER.subjectId }, "full");
    expect((await agentShare(page, OWNER, conn, { userId: BUILDER.subjectId }, "view")).status).toBe(404);
    expect((await world.call("GET", `/pages/${page}/access`, { actor: BUILDER })).body.data.level).toBe("full");
  });

  test("agents still cannot restrict, unrestrict or unshare, even through mcp-worker", async () => {
    const page = await createPage("Plans");
    const conn = await connect(OWNER, "write");
    const headers = { ...MCP, "x-agent-connection-id": conn };
    expect((await world.call("PUT", `/pages/${page}/restriction`, { headers })).status).toBe(404);
    await share(page, { email: GUEST_EMAIL }, "view");
    const grant = (await world.call("GET", `/pages/${page}/access`)).body.data.entries[0].grantId as string;
    expect((await world.call("DELETE", `/pages/${page}/grants/${grant}`, { headers })).status).toBe(404);
    await world.call("PUT", `/pages/${page}/restriction`);
    expect((await world.call("DELETE", `/pages/${page}/restriction`, { headers })).status).toBe(404);
  });
});

describe("API keys as connections (KU-2)", () => {
  const key = { serviceId: AGENT.subjectId };

  async function restricted(title: string): Promise<string> {
    const page = await createPage(title);
    expect((await world.call("PUT", `/pages/${page}/restriction`, { actor: OWNER })).status).toBe(200);
    return page;
  }

  test("a restricted page is a key's only once it is shared with it, and stops being so when unshared", async () => {
    const page = await restricted("Payroll");
    const child = await createPage("Below", { parentId: page });
    expect((await world.call("GET", `/pages/${page}`, { actor: AGENT })).status).toBe(404);
    const granted = await share(page, key, "view");
    expect(granted.status).toBe(200);
    expect(granted.body.data.grant.principal).toEqual(key);
    expect((await world.call("GET", `/pages/${page}`, { actor: AGENT })).status).toBe(200);
    expect((await world.call("GET", `/pages/${child}`, { actor: AGENT })).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}`, { actor: OWNER_KEY })).status).toBe(404);
    // Shared to view: the key, a builder, does not write here.
    expect((await world.call("PATCH", `/pages/${page}`, { actor: AGENT, body: { title: "x" } })).status).toBe(404);
    expect((await share(page, key, "edit")).status).toBe(200);
    expect((await world.call("PATCH", `/pages/${page}`, { actor: AGENT, body: { title: "x" } })).status).toBe(200);
    const list = (await world.call("GET", `/pages/${page}/access`)).body.data.entries as Array<{ grantId: string; principal: unknown }>;
    const entry = list.find((e) => JSON.stringify(e.principal) === JSON.stringify(key))!;
    expect((await world.call("DELETE", `/pages/${page}/grants/${entry.grantId}`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}`, { actor: AGENT })).status).toBe(404);
  });

  test("a key never gets full access, and a principal that is no key of the workspace is refused", async () => {
    const page = await createPage("Plans");
    expect((await share(page, key, "full")).status).toBe(422);
    expect((await share(page, { serviceId: "sp_ffffffffffffffffffffffffffffffff" }, "view")).status).toBe(422);
    expect((await share(page, { serviceId: OWNER.subjectId }, "view")).status).toBe(422);
    expect((await share(page, { userId: AGENT.subjectId }, "view")).status).toBe(422);
    // A key shares with nobody, itself included.
    expect((await share(page, key, "edit", AGENT)).status).toBe(404);
  });

  test("review: a Read key reads and does not comment, whatever a page is shared with it as", async () => {
    const page = await createPage("Plans");
    const comment = (actor: Actor) =>
      world.call("POST", `/pages/${page}/comments`, { actor, body: { blockId: "b1", body: "hi" } });
    expect((await share(page, { serviceId: READ_KEY.subjectId }, "comment")).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}`, { actor: READ_KEY })).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/access`, { actor: READ_KEY })).body.data.level).toBe("view");
    expect((await comment(READ_KEY)).status).toBe(404);
    expect((await comment(VIEWER)).status).toBe(201);
  });

  test("review: a key makes no agent connection, which would outlive it", async () => {
    for (const actor of [AGENT, OWNER_KEY]) {
      expect((await world.call("POST", "/agent-connections", { actor, body: { name: "x", access: "read" } })).status).toBe(404);
    }
    expect((await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "x", access: "read" } })).status).toBe(201);
  });

  test("review: a key with an owner's role does not reclaim a page", async () => {
    const page = await restricted("Orphan");
    world.database.db.prepare("DELETE FROM kp_page_grants WHERE page_id = ?").run(pageUuid(page));
    expect((await world.call("POST", `/pages/${page}/access/reclaim`, { actor: OWNER_KEY })).status).toBe(404);
    expect((await world.call("POST", `/pages/${page}/access/reclaim`)).status).toBe(200);
  });
});
