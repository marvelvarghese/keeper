// keeper-teams KT-5: what a workspace lets its people do, against the real
// SQL: who may read and change it, and that each setting holds on its route.
// And the audit log's side of it: what each kind of entry holds, and that a
// restricted page's title is in none.

import { AUDIT_KIND_RULES, type AuditKind } from "@saas/contracts/events";
import { createSqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import { route } from "@pages-worker/router";
import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { AGENT, BILLING, BUILDER, ORG_A, ORG_A_PUBLIC, ORG_B_PUBLIC, OUTSIDER, OWNER, OWNER_KEY, READ_KEY, VIEWER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => (world = createWorld()));
afterEach(() => world.close());

const OFF = "turned_off_by_workspace";
const settings = (actor: Actor = OWNER, org = ORG_A_PUBLIC) => world.call("GET", "/workspace-settings", { actor, org });
const change = (body: unknown, actor: Actor = OWNER) => world.call("PATCH", "/workspace-settings", { actor, body });
const unpublishAll = (actor: Actor = OWNER) => world.call("POST", "/workspace-settings/unpublish-all", { actor });
const outcome = (res: { status: number; body: { error?: { code: string } } }) => [res.status, res.body.error?.code];

/** A page; at the top level the builder is given full access to it, as sharing and publishing take. */
async function page(title: string, more: Record<string, unknown> = {}, actor: Actor = BUILDER): Promise<string> {
  const res = await world.call("POST", "/pages", { actor, body: { title, ...more } });
  expect(res.status).toBe(201);
  const id = res.body.data.page.id as string;
  if (actor === BUILDER && !more.parentId)
    expect((await world.call("PUT", `/pages/${id}/grants`, { actor: OWNER, body: { principal: { userId: BUILDER.subjectId }, role: "full" } })).status).toBe(200);
  return id;
}
const restrict = async (id: string) => expect((await world.call("PUT", `/pages/${id}/restriction`, { actor: BUILDER })).status).toBe(200);
const share = (id: string, principal: unknown, role: string, actor: Actor = BUILDER) => world.call("PUT", `/pages/${id}/grants`, { actor, body: { principal, role } });
const publish = (id: string, body: unknown = {}, actor: Actor = BUILDER) => world.call("PUT", `/pages/${id}/public-link`, { actor, body });
async function exported(id: string, actor: Actor): Promise<number> {
  const res = await route(
    new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/pages/${id}/export?format=markdown`, {
      headers: { "x-request-id": "req_x", "x-actor-subject-id": actor.subjectId, "x-actor-subject-type": actor.subjectType },
    }),
    world.env,
  );
  await res.text();
  return res.status;
}
async function visitor(slug: string): Promise<number> {
  const res = await route(new Request(`https://pages.internal/v1/public/pages/${slug}`), world.env);
  await res.text();
  return res.status;
}
async function publicForm(): Promise<{ db: string; view: string; put: () => ReturnType<World["call"]> }> {
  const db = await page("Requests", { kind: "database" });
  const form = { title: "Ask", description: "", access: "public", closedAt: null, confirmation: "", questions: [{ propertyId: "title", label: "What?", help: "", required: true }] };
  const view = (await world.call("POST", `/databases/${db}/views`, { actor: BUILDER, body: { name: "Form", type: "form", config: { form } } })).body.data.view.id as string;
  return { db, view, put: () => world.call("PUT", `/databases/${db}/views/${view}/form-link`, { actor: BUILDER }) };
}
interface Entry {
  event_type: string;
  category: string;
  description: string;
  subject_name: string | null;
  payload: string;
  actor_id: string;
}
const audit = (where = "1 = 1") => world.database.db.prepare(`SELECT * FROM events_audit_entries WHERE ${where} ORDER BY rowid`).all() as unknown as Entry[];

// ── Who ──────────────────────────────────────────────────────

test("only a person who manages the workspace's security finds the settings; to anyone else there is nothing", async () => {
  const first = await settings();
  expect(first.status).toBe(200);
  expect(first.body.data).toEqual({
    settings: { guestsAllowed: true, publishAllowed: true, exportAllowed: true, teamspaceCreation: "members" },
    published: { pages: 0, forms: 0 },
  });
  for (const actor of [BUILDER, VIEWER, BILLING, OUTSIDER, AGENT, READ_KEY, OWNER_KEY]) {
    expect(outcome(await settings(actor))).toEqual([404, "not_found"]);
    expect(outcome(await change({ exportAllowed: false }, actor))).toEqual([404, "not_found"]);
    expect(outcome(await unpublishAll(actor))).toEqual([404, "not_found"]);
  }
  expect(outcome(await settings(OWNER, ORG_B_PUBLIC))).toEqual([404, "not_found"]);
  expect(world.database.count("kp_workspace_settings")).toBe(0);
});

test("a change keeps the other settings, is one entry in the log, and says nothing when nothing changed", async () => {
  expect((await change({ publishAllowed: false })).body.data.settings).toEqual({ guestsAllowed: true, publishAllowed: false, exportAllowed: true, teamspaceCreation: "members" });
  expect((await change({ teamspaceCreation: "admins", publishAllowed: false })).body.data.settings).toMatchObject({ publishAllowed: false, teamspaceCreation: "admins" });
  expect((await change({ publishAllowed: false })).status).toBe(200);
  expect((await change({})).status).toBe(200);
  const entries = audit("event_type = 'workspace.settings.updated'");
  expect(entries.map((e) => [e.category, e.actor_id, e.description])).toEqual([
    ["security", OWNER.subjectId, "Turned publishing to the web off"],
    ["security", OWNER.subjectId, "Let only owners and admins create teamspaces"],
  ]);
  expect(JSON.parse(entries[1]!.payload)).toMatchObject({ before: { teamspaceCreation: "members" }, after: { teamspaceCreation: "admins" } });
});

test("a value or a name that is not a setting is refused whole", async () => {
  for (const body of [{ exportAllowed: "no" }, { teamspaceCreation: "viewers" }, { exportAllowed: false, export: false }, { updatedBy: "x" }]) expect((await change(body)).status).toBe(422);
  expect((await settings()).body.data.settings.exportAllowed).toBe(true);
});

test("the entry and the setting land together or not at all", async () => {
  world.database.intercept = (query) => {
    if (query.includes("INSERT INTO events_audit_entries")) throw new Error("full");
  };
  expect((await change({ exportAllowed: false })).status).toBe(503);
  world.database.intercept = null;
  expect((await settings()).body.data.settings.exportAllowed).toBe(true);
});

// ── Guests ───────────────────────────────────────────────────

test("guests off: nobody outside gets in or gets more; one who is there can be given less and removed; members are shared with as before", async () => {
  const id = await page("Plan");
  const ada = { email: "ada@example.com" };
  expect((await share(id, ada, "edit")).status).toBe(200);
  await change({ guestsAllowed: false });
  expect(outcome(await share(id, { email: "new@example.com" }, "view"))).toEqual([403, OFF]);
  // Owners and admins too.
  expect(outcome(await share(id, { email: "new@example.com" }, "view", OWNER))).toEqual([403, OFF]);
  expect(outcome(await share(id, ada, "full"))).toEqual([403, OFF]);
  expect((await share(id, ada, "view")).status).toBe(200);
  // What they had before counts for nothing now.
  expect(outcome(await share(id, ada, "edit"))).toEqual([403, OFF]);
  // Nor does access to another page.
  expect(outcome(await share(await page("Other"), ada, "view"))).toEqual([403, OFF]);
  expect((await share(id, { userId: VIEWER.subjectId }, "edit")).status).toBe(200);
  const grants = (await world.call("GET", `/pages/${id}/access`, { actor: BUILDER })).body.data;
  expect(grants.allowed).toEqual({ guests: false, publish: true, export: true });
  const mine = grants.entries.find((e: { principal: { email?: string } }) => e.principal.email === ada.email);
  expect((await world.call("DELETE", `/pages/${id}/grants/${mine.grantId}`, { actor: BUILDER })).status).toBe(200);
  // Someone who may not share the page learns nothing of the setting.
  expect(outcome(await share(id, { email: "new@example.com" }, "view", OUTSIDER))).toEqual([404, "not_found"]);
});

// ── Publishing ───────────────────────────────────────────────

test("publishing off: no new link; the ones there work until Unpublish all, which takes pages and forms", async () => {
  const [old, fresh] = [await page("Old"), await page("Fresh")];
  const form = await publicForm();
  const slug = (await publish(old)).body.data.publicLink.slug as string;
  expect((await form.put()).status).toBe(201);
  expect((await change({ publishAllowed: false })).body.data.published).toEqual({ pages: 1, forms: 1 });

  expect(outcome(await publish(fresh))).toEqual([403, OFF]);
  expect(outcome(await publish(fresh, {}, OWNER))).toEqual([403, OFF]);
  expect(outcome(await publish(old, { indexable: true }))).toEqual([403, OFF]);
  expect((await publish(old, { indexable: false })).status).toBe(200);
  // The form's own link is still answered; a new one is not made.
  expect((await form.put()).status).toBe(200);
  const second = await world.call("POST", `/databases/${form.db}/views`, {
    actor: BUILDER,
    body: { name: "Again", type: "form", config: { form: { title: "Again", description: "", access: "public", closedAt: null, confirmation: "", questions: [{ propertyId: "title", label: "What?", help: "", required: true }] } } },
  });
  expect(outcome(await world.call("PUT", `/databases/${form.db}/views/${second.body.data.view.id}/form-link`, { actor: BUILDER }))).toEqual([403, OFF]);
  expect(await visitor(slug)).toBe(200);

  expect((await unpublishAll()).body.data).toEqual({ removed: { pages: 1, forms: 1 } });
  expect(await visitor(slug)).toBe(404);
  expect((await settings()).body.data.published).toEqual({ pages: 0, forms: 0 });
  expect(outcome(await form.put())).toEqual([403, OFF]);
  expect((await unpublishAll()).body.data).toEqual({ removed: { pages: 0, forms: 0 } });
  expect(audit("event_type = 'workspace.unpublished'").map((e) => e.description)).toEqual(["Unpublished everything: 1 page and 1 form"]);
});

test("unpublishing one workspace leaves another's links", async () => {
  const theirs = await world.call("POST", "/pages", { actor: OUTSIDER, org: ORG_B_PUBLIC, body: { title: "Theirs" } });
  const slug = (await world.call("PUT", `/pages/${theirs.body.data.page.id}/public-link`, { actor: OUTSIDER, org: ORG_B_PUBLIC, body: {} })).body.data.publicLink.slug as string;
  await publish(await page("Ours"));
  await unpublishAll();
  expect(await visitor(slug)).toBe(200);
});

/** Runs `act` in the moment between a route's check of the setting and its write. */
function between(check: string, act: () => void): void {
  let armed = true;
  let seen = false;
  world.database.intercept = (query) => {
    if (armed && seen && !query.includes("SELECT * FROM kp_workspace_settings")) {
      armed = false;
      act();
    }
    if (query.includes(check)) seen = true;
  };
}
const off = (column: string) =>
  world.database.db.prepare(`INSERT INTO kp_workspace_settings (org_id, ${column}, updated_by, updated_at) VALUES (?, 0, 'usr_x', 'now') ON CONFLICT (org_id) DO UPDATE SET ${column} = 0`).run(ORG_A);
const SETTING = "SELECT * FROM kp_workspace_settings";

test("turned off between the check and the write, nothing is published or shared", async () => {
  const id = await page("Plan");
  const form = await publicForm();
  const free = () => {
    world.database.intercept = null;
    world.database.db.prepare("UPDATE kp_workspace_settings SET publish_allowed = 1, guests_allowed = 1").run();
  };
  between(SETTING, () => off("publish_allowed"));
  expect(outcome(await publish(id))).toEqual([403, OFF]);
  expect(world.database.count("kp_public_links")).toBe(0);
  free();
  between(SETTING, () => off("publish_allowed"));
  expect(outcome(await form.put())).toEqual([403, OFF]);
  expect(world.database.count("kp_form_links")).toBe(0);
  free();
  between(SETTING, () => off("guests_allowed"));
  expect(outcome(await share(id, { email: "ada@example.com" }, "view"))).toEqual([403, OFF]);
  world.database.intercept = null;
  expect(audit("event_type IN ('page.published', 'database.form.published')")).toEqual([]);
});

test("a link removed while its page's settings are being changed does not come back", async () => {
  const id = await page("Plan");
  await publish(id);
  between("SELECT * FROM kp_public_links WHERE org_id", () => {
    off("publish_allowed");
    world.database.db.prepare("DELETE FROM kp_public_links").run();
  });
  expect((await publish(id, { indexable: false })).status).toBe(403);
  world.database.intercept = null;
  expect(world.database.count("kp_public_links")).toBe(0);
});

test("the count is of links that open; Unpublish all takes the ones in the trash too", async () => {
  const id = await page("Plan");
  const slug = (await publish(id)).body.data.publicLink.slug as string;
  const form = await publicForm();
  await form.put();
  await world.call("DELETE", `/pages/${id}`, { actor: BUILDER });
  await world.call("DELETE", `/pages/${form.db}`, { actor: BUILDER });
  expect((await settings()).body.data.published).toEqual({ pages: 0, forms: 0 });
  expect((await unpublishAll()).body.data.removed).toEqual({ pages: 1, forms: 1 });
  expect((await world.call("POST", `/pages/${id}/restore`, { actor: BUILDER })).status).toBe(200);
  expect(await visitor(slug)).toBe(404);
});

test("a purged database takes its form's link with it", async () => {
  const form = await publicForm();
  await form.put();
  await world.call("DELETE", `/pages/${form.db}`, { actor: BUILDER });
  await world.call("DELETE", `/pages/${form.db}?permanent=1`, { actor: BUILDER });
  expect(world.database.count("kp_pages", "id = '" + pageUuid(form.db) + "'")).toBe(0);
  expect(world.database.count("kp_form_links")).toBe(0);
});

// ── Export ───────────────────────────────────────────────────

test("export off holds for people, owners, agents and API keys, and only after the page is theirs to read", async () => {
  const id = await page("Plan");
  for (const actor of [OWNER, BUILDER, VIEWER, READ_KEY]) expect(await exported(id, actor)).toBe(200);
  await change({ exportAllowed: false });
  for (const actor of [OWNER, BUILDER, VIEWER, READ_KEY, AGENT]) expect(await exported(id, actor)).toBe(403);
  expect(await exported(id, OUTSIDER)).toBe(404);
  await change({ exportAllowed: true });
  expect(await exported(id, VIEWER)).toBe(200);
});

// ── Teamspaces ───────────────────────────────────────────────

test("only owners and admins create teamspaces when the workspace says so, and the app is told who may", async () => {
  const make = (actor: Actor) => world.call("POST", "/teamspaces", { actor, body: { name: "Design" } });
  const may = async (actor: Actor) => (await world.call("GET", "/teamspaces", { actor })).body.data.canCreate as boolean;
  expect([await may(OWNER), await may(BUILDER), await may(VIEWER)]).toEqual([true, true, false]);
  expect((await make(BUILDER)).status).toBe(201);
  await change({ teamspaceCreation: "admins" });
  expect([await may(OWNER), await may(BUILDER), await may(VIEWER)]).toEqual([true, false, false]);
  expect(outcome(await make(BUILDER))).toEqual([403, OFF]);
  expect(outcome(await make(VIEWER))).toEqual([404, "not_found"]);
  expect((await make(OWNER)).status).toBe(201);
});

// ── When the settings cannot be read ─────────────────────────

test("a setting that cannot be read refuses the act", async () => {
  const id = await page("Plan");
  world.database.intercept = (query) => {
    if (query.includes("kp_workspace_settings")) throw new Error("down");
  };
  expect((await share(id, { email: "ada@example.com" }, "view")).status).toBe(503);
  expect((await publish(id)).status).toBe(503);
  expect(await exported(id, OWNER)).toBe(503);
  expect((await world.call("POST", "/teamspaces", { actor: OWNER, body: { name: "Design" } })).status).toBe(503);
  // Who has access is still answered: rooms ask it to let people edit.
  const access = await world.call("GET", `/pages/${id}/access`, { actor: BUILDER });
  expect([access.status, access.body.data.allowed]).toEqual([200, undefined]);
});

// ── What the audit log says ──────────────────────────────────

test("an entry about a restricted page, one under it or a file in it carries no title; ids stay", async () => {
  const id = await page("Layoffs");
  const before = audit().length;
  await restrict(id);
  const child = await page("Severance", { parentId: id });
  await share(id, { userId: VIEWER.subjectId }, "view");
  await world.call("PATCH", `/pages/${child}`, { actor: BUILDER, body: { title: "Severance terms" } });
  await exported(id, BUILDER);
  await world.call("DELETE", `/pages/${child}`, { actor: BUILDER });
  await world.call("DELETE", `/pages/${child}?permanent=1`, { actor: BUILDER });
  const said = audit().slice(before);
  expect(said.map((e) => e.event_type)).toEqual(expect.arrayContaining(["page.restricted", "page.shared", "page.created", "page.exported", "page.trashed"]));
  expect(JSON.stringify(said)).not.toMatch(/Layoffs|Severance/);
  expect(said.every((e) => e.subject_name === "A restricted page")).toBe(true);
  expect(said.find((e) => e.event_type === "page.shared")!.payload).toContain(id);
  // Opened again, it is named again.
  await world.call("DELETE", `/pages/${id}/restriction`, { actor: BUILDER });
  expect(audit("event_type = 'page.unrestricted'")[0]!.description).toContain("Layoffs");
});

test("a page made from a restricted template does not say which", async () => {
  const id = await page("Layoffs");
  expect((await world.call("PUT", `/pages/${id}/template`, { actor: BUILDER, body: {} })).status).toBeLessThan(300);
  await restrict(id);
  expect((await world.call("POST", `/templates/${id}/use`, { actor: BUILDER, body: { title: "Neutral" } })).status).toBe(201);
  // KR-15: the copy is the copier's, so it is not named either.
  const [mine] = audit("event_type = 'template.used'");
  expect(JSON.stringify(mine)).not.toMatch(/Layoffs|Neutral/);
  // One that everyone may read makes an open copy, which is named.
  await world.call("PUT", `/pages/${id}/grants`, { actor: BUILDER, body: { principal: { workspace: true }, role: "view" } });
  expect((await world.call("POST", `/templates/${id}/use`, { actor: BUILDER, body: { title: "Open" } })).status).toBe(201);
  const used = audit("event_type = 'template.used'").filter((e) => String(e.description).includes("Open"));
  expect(used).toHaveLength(1);
  expect(JSON.stringify(used)).not.toContain("Layoffs");
});

test("a restricted page the trash deletes after its days is not named either", async () => {
  const id = await page("Layoffs");
  await restrict(id);
  await world.call("DELETE", `/pages/${id}`, { actor: BUILDER });
  world.database.db.prepare("UPDATE kp_pages SET trashed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(pageUuid(id));
  await purgeExpiredTrash(world.env, new Date());
  const [gone] = audit("event_type = 'page.purged'");
  expect(gone).toBeDefined();
  expect(JSON.stringify(gone)).not.toContain("Layoffs");
});

test("each kind holds its entries and no other's", async () => {
  const id = await page("Plan");
  await share(id, { userId: VIEWER.subjectId }, "view");
  await publish(id);
  await world.call("POST", "/teamspaces", { actor: BUILDER, body: { name: "Design" } });
  await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "Claude", access: "read" } });
  await change({ exportAllowed: false });
  await unpublishAll();
  const repo = createEventsRepository(createSqlExecutor(world.env.PLATFORM_DB!));
  const of = async (kind: AuditKind, more: { actorId?: string; from?: string; to?: string } = {}) => {
    const res = await repo.queryAuditByOrg(ORG_A, { limit: 50, cursor: null }, undefined, { kind: AUDIT_KIND_RULES[kind], ...more });
    if (!res.ok) throw new Error("query failed");
    return res.value.items.map((e) => e.eventType).sort();
  };
  expect(await of("pages")).toEqual(["page.created"]);
  expect(await of("sharing")).toEqual(["page.published", "page.shared", "page.shared", "workspace.unpublished"]);
  expect(await of("teamspaces")).toEqual(["teamspace.created"]);
  expect(await of("security")).toEqual(["agent.connected", "workspace.settings.updated"]);
  expect(await of("members")).toEqual([]);
  expect(await of("sharing", { actorId: OWNER.subjectId })).toEqual(["page.shared", "workspace.unpublished"]);
  expect(await of("sharing", { to: "2020-01-01T00:00:00.000Z" })).toEqual([]);
});

test("an owner can list revoked connections by name; a member still sees only their own active ones", async () => {
  const made = await world.call("POST", "/agent-connections", { actor: BUILDER, body: { name: "Claude", access: "read" } });
  await world.call("DELETE", `/agent-connections/${made.body.data.connection.id}`, { actor: BUILDER });
  const names = async (actor: Actor, query = "") => (await world.call("GET", `/agent-connections${query}`, { actor })).body.data.connections.map((c: { name: string }) => c.name);
  expect(await names(OWNER)).toEqual([]);
  expect(await names(OWNER, "?revoked=1")).toEqual(["Claude"]);
  expect(await names(BUILDER, "?revoked=1")).toEqual([]);
});
