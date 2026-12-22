// The reviewer's probes, unfinished. They print, they do not assert. To run: copy to tests/identity-worker/src/.
import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { ADMIN, BUILDER, orgPublic, ORG, OWNER } from "./helpers/sso-world";
let w: ScimWorld;
beforeEach(async () => { w = await createScimWorld(); });
afterEach(() => w.close());
const person = (userName: string, over: object = {}) => ({ userName, name: { givenName: "Rae", familyName: "Park" }, active: true, ...over });
const add = async (u: string, over: object = {}) => { const m = await w.scim("POST", "/Users", person(u, over)); if (m.status !== 201) throw new Error(JSON.stringify(m.body)); return m.body.id as string; };
const patch = (p: string, ...Operations: object[]) => w.scim("PATCH", p, { Operations });
const roles = (who: string) => w.rows("SELECT role, scope_kind FROM membership_role_assignments WHERE org_id = ? AND subject_id = ? AND revoked_at IS NULL", ORG, who).map((r) => r.role + ":" + r.scope_kind);
const member = (who: string) => w.rows("SELECT status FROM membership_organization_members WHERE org_id = ? AND subject_id = ?", ORG, who).map((r) => r.status);
const out = (name: string, v: unknown) => process.stdout.write("## " + name + " " + JSON.stringify(v) + "\n");
const audit = () => w.rows("SELECT event_type, description FROM events_audit_entries WHERE actor_type = 'scim' ORDER BY rowid").map((r) => r.event_type);

it("rename + off", async () => {
  const rae = await add("rae@acme.com", { externalId: "a" });
  await add("bob@acme.com", { externalId: "b" });
  const s = await w.signIn("rae@acme.com");
  const put = await w.scim("PUT", "/Users/" + rae, person("rae.new@acme.com", { active: false }));
  const p = await patch("/Users/" + rae, { op: "Replace", path: "userName", value: "rae.new@acme.com" }, { op: "Replace", path: "active", value: "False" });
  const x = await patch("/Users/" + rae, { op: "Replace", path: "externalId", value: "b" }, { op: "Replace", path: "active", value: "False" });
  out("rename+off", [put.status, put.body, p.status, x.status, member(rae), (await w.call("GET", "/v1/auth/session", s)).status]);
});
it("half removal brings roles back", async () => {
  await add(EMAIL[ADMIN]!);
  w.rows("INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref) VALUES ('t1', ?, ?, 'user', 'project_admin', 'project', '11111111-1111-4111-8111-111111111111')", ORG, ADMIN);
  w.breakSql = /UPDATE membership_role_assignments/;
  const a = await patch("/Users/" + ADMIN, { op: "replace", path: "active", value: false });
  w.breakSql = null;
  const b = await patch("/Users/" + ADMIN, { op: "replace", path: "active", value: false });
  const mid = [member(ADMIN), roles(ADMIN), audit(), w.rechecks.length];
  const c = await patch("/Users/" + ADMIN, { op: "replace", path: "active", value: true });
  out("half", [a.status, b.status, mid, c.status, roles(ADMIN)]);
});
it("inactive create, autojoin", async () => {
  const id = w.rows("SELECT id FROM identity_org_domains")[0]!.id;
  const on = await w.admin("PATCH", "/domains/" + id, { body: { autoJoin: true } });
  const rae = await w.scim("POST", "/Users", person("rae@acme.com", { active: false }));
  const s = await w.signIn("rae@acme.com");
  const j = await w.call("POST", "/v1/auth/joinable-workspaces", s, { orgId: orgPublic(ORG) });
  const j2 = await w.send("POST", "/v1/auth/joinable-workspaces", { body: { orgId: orgPublic(ORG) }, headers: { authorization: "Bearer " + s } } as never);
  out("inactive", [on.status, on.body, rae.body.active, audit(), j.status, j2.status, j2.body, member(rae.body.id), (await w.scim("GET", "/Users/" + rae.body.id)).body.active]);
});
it("two owners at once", async () => {
  w.rows("UPDATE membership_role_assignments SET role='owner' WHERE subject_id = ? AND org_id = ?", ADMIN, ORG);
  await add(EMAIL[OWNER]!); await add(EMAIL[ADMIN]!);
  const off = { op: "replace", path: "active", value: false };
  const r = await Promise.all([patch("/Users/" + OWNER, off), patch("/Users/" + ADMIN, off)]);
  out("owners", [r.map((x) => x.status), member(OWNER), member(ADMIN), roles(OWNER), roles(ADMIN)]);
});
it("groups after reactivation", async () => {
  const rae = await add("rae@acme.com");
  const g = await w.scim("POST", "/Groups", { displayName: "D", members: [{ value: rae }] });
  await patch("/Users/" + rae, { op: "replace", path: "active", value: false });
  await patch("/Users/" + rae, { op: "replace", path: "active", value: true });
  out("groups", (await w.scim("GET", "/Groups/" + g.body.id)).body.members);
});
it("last owner created inactive", async () => {
  const r = await w.scim("POST", "/Users", person(EMAIL[OWNER]!, { active: false }));
  const again = await w.scim("POST", "/Users", person(EMAIL[OWNER]!, { active: false }));
  out("lastowner", [r.status, r.body.detail, again.status, again.body.detail, audit()]);
});
it("name after lapse", async () => {
  const rae = await add("rae@acme.com");
  await patch("/Users/" + rae, { op: "replace", path: "active", value: false });
  w.rows("DELETE FROM identity_org_domains");
  w.rows("UPDATE identity_users SET display_name = 'New Private Name' WHERE email_lower = 'rae@acme.com'");
  out("lapse", (await w.scim("GET", "/Users/" + rae)).body);
});
it("join then failed add", async () => {
  w.breakSql = /INSERT INTO identity_scim_users/;
  const a = await w.scim("POST", "/Users", person("rae@acme.com"));
  w.breakSql = null;
  const b = await w.scim("POST", "/Users", person("rae@acme.com"));
  out("retry", [a.status, b.status, audit()]);
});
it("auth identity", async () => {
  w.breakSql = /INSERT INTO identity_auth_identities/;
  const a = await w.scim("POST", "/Users", person("rae@acme.com"));
  w.breakSql = null;
  let si = "ok"; try { await w.signIn("rae@acme.com"); } catch (e) { si = String(e); }
  out("authid", [a.status, si, w.rows("SELECT provider, subject FROM identity_auth_identities WHERE subject='rae@acme.com'")]);
});
