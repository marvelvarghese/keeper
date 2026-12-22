// Local look at the app: next dev behind a proxy whose pages answer every API call from memory.
import http from "node:http";
import { spawn } from "node:child_process";
const APP = 3107, PORT = 4107, dir = process.argv[2];
const child = spawn("pnpm", ["exec", "next", "dev", "-p", String(APP)], { cwd: dir, stdio: "inherit", env: { ...process.env, NEXT_PUBLIC_DEPLOY_ENV: "stage", NEXT_TELEMETRY_DISABLED: "1" } });
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => { child.kill(s); process.exit(0); });
const ORG = "org_" + "1".repeat(32), ME = "usr_" + "1".repeat(32), now = new Date().toISOString();
const usr = (n) => "usr_" + String(n).repeat(32), prj = (n) => "prj_" + String(n).repeat(32), pg = (n) => "pg_" + String(n).padStart(8, "0") + "-0000-4000-8000-000000000000".replace(/-/g, "");
const people = [[1, "Rae Local"], [2, "Ada Example"], [3, "Alan Example"], [4, "Grace Example"]].map(([n, displayName]) => ({ id: "mem_" + n, subjectType: "user", subjectId: usr(n), status: "active", displayName, email: displayName.split(" ")[0].toLowerCase() + "@example.test", joinedAt: now, roles: [{ role: n === 1 ? "owner" : "builder", scopeKind: "organization" }] }));
let seq = 10;
const page = (n, title, o = {}) => ({ id: pg(n), orgId: ORG, parentId: null, teamspaceId: null, kind: "page", databaseId: null, title, icon: null, cover: null, position: "a" + n, createdBy: ME, updatedBy: ME, createdAt: now, updatedAt: now, trashedAt: null, trashedRoot: null, hasChildren: false, ...o });
const pages = [page(1, "Weekly notes"), page(2, "Hiring plan", { hasChildren: true, icon: "🌱" }), page(3, "Interview questions", { parentId: pg(2) }), page(4, "Design principles", { teamspaceId: prj(1) }), page(5, "Roadmap with a rather long title that has to be cut", { teamspaceId: prj(1), hasChildren: true }), page(6, "Q1", { parentId: pg(5), teamspaceId: prj(1) })];
const ts = (n, name, o = {}) => ({ id: prj(n), name, icon: null, access: "open", defaultRole: "project_builder", position: "a" + n, createdAt: now, archivedAt: null, joined: true, level: "full", canManage: true, ...o });
const spaces = [ts(1, "Design", { icon: "🎨" }), ts(2, "A teamspace with a very long name indeed, for cutting", { access: "private" }), ts(3, "Sales", { joined: false, level: "view" }), ts(4, "Legal", { joined: false, access: "closed", level: "none" }), ts(5, "Readers", { level: "view", canManage: false }), ts(6, "Retired", { archivedAt: now, joined: false })];
const roles = { [prj(1)]: { [ME]: "project_admin", [usr(2)]: "project_builder" }, [prj(2)]: { [ME]: "project_admin" }, [prj(5)]: { [ME]: "project_viewer", [usr(4)]: "project_admin" } };
const groups = [{ id: "grp_" + "1".repeat(32), name: "Design team", description: "Everyone who draws", people: [usr(2), usr(3)], managedBy: "keeper" }, { id: "grp_" + "2".repeat(32), name: "A group with quite a long name from the identity provider, for cutting", description: null, people: [usr(4)], managedBy: "scim" }];
const pub = ({ people: p, ...g }) => ({ ...g, memberCount: p.length, createdAt: now, updatedAt: now });
const groupRoles = { [prj(1)]: { ["grp_" + "1".repeat(32)]: "project_viewer" } };
const grants = [{ grantId: "grt_1", principal: { userId: ME }, role: "full" }, { grantId: "grt_2", principal: { groupId: "grp_" + "1".repeat(32) }, role: "edit" }, { grantId: "grt_3", principal: { groupId: "grp_" + "9".repeat(32) }, role: "view" }];
const kids = (p, t) => pages.filter((x) => x.parentId === p && (p || (x.teamspaceId ?? null) === t) && !x.trashedAt);
const SET = { guestsAllowed: true, publishAllowed: true, exportAllowed: true, teamspaceCreation: "members" }, live = { pages: 3, forms: 1 };
const DOMS = [{ id: "dom_1", domain: "example.test", record: { name: "_keeper.example.test", value: "keeper-verify=x" }, verifiedAt: now, autoJoin: true, autoJoinRole: "builder", requireSso: false }], CONNS = [];
const KINDS = [["pages", "page.created", "Created \"Weekly notes\"", "Weekly notes", 1], ["sharing", "page.shared", "Shared Hiring plan with a group", "Hiring plan", 2], ["sharing", "page.shared", "A restricted page: page shared", "A restricted page", 3], ["security", "workspace.settings.updated", "Turned publishing to the web off", null, 0], ["members", "invitation.created", "Invited grace@example.test as a builder with a rather long sentence after it that has to wrap onto another line", null, 0]];
const AUDIT = Array.from({ length: 130 }, (_, i) => { const [k, eventType, description, name, n] = KINDS[i % 5]; const a = i % 7 === 3 ? ["agent", "agc_1", null] : i % 7 === 5 ? ["service_principal", "sp_1", null] : ["user", usr(1 + (i % 4)), people[i % 4].displayName]; return { id: "aud_" + i, k, eventType, description, category: k, actorType: a[0], actorId: a[1], actorName: a[2], subject: { kind: n ? "page" : "workspace", id: "x", name }, payload: n ? { pageId: pg(n) } : {}, occurredAt: new Date(Date.now() - i * 5400e3).toISOString(), requestId: "req_" + i }; });
function api(method, path, q, body) {
  const o = `/v1/organizations/${ORG}`; let m;
  const ws = { id: ORG, name: "Local", slug: "local", createdAt: now, role: "owner" };
  const user = { id: ME, displayName: "Rae Local", email: "rae@example.test", lastOrgSlug: "local" };
  if (path === "/v1/organizations") return { organizations: [ws] };
  if (path === "/v1/auth/profile") return { user };
  if (path === "/v1/auth/session") return { user };
  if (path === "/v1/auth/oauth/providers") return { providers: [] };
  if (path === "/v1/auth/sso/start") return /@acme\.test$/.test(body.email) ? { sso: true, name: "Okta", redirectUrl: /^dead/.test(body.email) ? "/healthz-provider-down" : body.returnTo.replace(/^https?:\/\/[^/]+/, "") + (/^full/.test(body.email) ? "#token=sps_ses_x.y&notice=workspace_full" : /^ok/.test(body.email) ? "#token=sps_ses_x.y" : "#error=sso_email_unverified") } : { sso: false };
  if (path === "/v1/auth/login/start") return /^(?!dead).*@acme\.test$/.test(body.email) ? { error: 403, code: "sso_required" } : { challengeId: "chl_1", expiresAt: now, delivery: { mode: "local_debug", code: "123456" } };
  if (path === "/v1/auth/joinable-workspaces") return method === "GET" ? { workspaces: [{ id: "org_2", name: "Acme", slug: "acme" }] } : { workspace: { id: ORG, name: "Local", slug: "local" } };
  if (path === o + "/scim/tokens") { globalThis.SCIMS ??= []; if (method === "GET") return { tokens: SCIMS }; if (/fail/.test(body.label)) return { error: 503, code: "internal_error" }; const t = { id: "scim_" + String(++seq).padStart(32, "0"), label: body.label, createdBy: "usr_1", createdAt: now, lastUsedAt: SCIMS.length % 2 ? now : null }; SCIMS.unshift(t); return { token: { ...t, secret: "scim_" + "0123456789abcdef".repeat(4) } }; }
  if ((m = path.match(/\/scim\/tokens\/(scim_\w+)$/))) { SCIMS.splice(SCIMS.findIndex((t) => t.id === m[1]), 1); return { revoked: true }; }
  if (path === o + "/domains") { if (method === "GET") return { domains: DOMS }; if (/gmail/.test(body.domain)) return { error: 422, code: "public_email_domain" }; const d = { id: "dom_" + ++seq, domain: body.domain, record: { name: "_keeper." + body.domain, value: "keeper-verify=0123456789abcdef0123456789abcdef01234567" }, verifiedAt: null, recordMissingSince: null, autoJoin: false, autoJoinRole: "viewer", requireSso: false }; DOMS.push(d); return { domain: d }; }
  if ((m = path.match(/\/domains\/(dom_\w+)(\/verify)?$/))) { const d = DOMS.find((x) => x.id === m[1]); if (m[2]) { d.tried = (d.tried ?? 0) + 1; if (d.tried < 2) return { error: 409, code: "domain_record_not_found" }; { d.verifiedAt = now; if (/gone/.test(d.domain)) d.recordMissingSince = now; } } else if (method === "DELETE") { DOMS.splice(DOMS.indexOf(d), 1); return { deleted: true }; } else if (body.requireSso && !CONNS.some((c) => c.status === "active" && c.lastSignInAt)) return { error: 409, code: "needs_working_connection" }; else Object.assign(d, body); return { domain: d }; }
  if (path === o + "/sso/connections") { if (method === "GET") return { connections: CONNS, oidcAvailable: true, canChange: !q.get("admin") }; const id = "sso_" + String(++seq).padStart(32, "0"); const c = { id, protocol: body.protocol, name: body.name, defaultRole: "viewer", status: "draft", lastSignInAt: null, oidc: body.protocol === "oidc" ? { issuer: "", clientId: "", hasClientSecret: false, acceptUnverifiedEmail: false } : null, saml: body.protocol === "saml" ? { entityId: "", ssoUrl: "", certificates: [] } : null, provider: { redirectUrl: `https://api.example.test/v1/auth/sso/${body.protocol}/${id}/${body.protocol === "oidc" ? "callback" : "acs"}`, entityId: body.protocol === "saml" ? `https://api.example.test/v1/auth/sso/saml/${id}/metadata` : null } }; CONNS.push(c); return { connection: c }; }
  if ((m = path.match(/\/sso\/connections\/(sso_\w+)$/))) { const c = CONNS.find((x) => x.id === m[1]); if (method === "DELETE") { CONNS.splice(CONNS.indexOf(c), 1); return { deleted: true }; } if (body.status === "active" && !(c.oidc?.issuer || c.saml?.entityId)) return { error: 422, code: "validation_failed", details: { fields: { issuer: ["Required"] } } }; if (body.oidc) { const { clientSecret, ...r } = body.oidc; Object.assign(c.oidc, r); if (clientSecret) c.oidc.hasClientSecret = true; } if (body.saml) Object.assign(c.saml, body.saml); for (const k of ["name", "defaultRole", "status"]) if (body[k]) c[k] = body[k]; return { connection: c }; }
  if (path === o + "/audit") { let all = AUDIT; const k = q.get("kind"); if (k) all = all.filter((e) => e.k === k); if (q.get("actorId")) all = all.filter((e) => e.actorId === q.get("actorId")); if (q.get("from")) all = all.filter((e) => e.occurredAt >= q.get("from")); if (q.get("to")) all = all.filter((e) => e.occurredAt <= q.get("to")); const at = Number(q.get("cursor") ?? 0), n = Number(q.get("limit") ?? 50); return { auditEntries: all.slice(at, at + n), __cursor: at + n < all.length ? String(at + n) : null }; }
  if (path === o + "/workspace-settings/unpublish-all") { const removed = { ...live }; live.pages = 0; live.forms = 0; return { removed }; }
  if (path === o + "/workspace-settings") { if (method === "PATCH") Object.assign(SET, body); return { settings: { ...SET }, published: { ...live } }; }
  if (path === o + "/agent-connections") return { connections: [{ id: "agc_1", name: "Claude", access: "read", rootPageId: null, createdAt: now, createdBy: ME, lastUsedAt: null, revokedAt: null }] };
  if (path === o + "/api-keys") return { apiKeys: [{ id: "key_1", label: "Deploys", servicePrincipal: { subjectId: "sp_1" }, createdAt: now }] };
  if ((m = path.match(/\/pages\/(pg_\w+)\/public-link$/))) return { publicLink: null };
  if (path === o + "/groups" && method === "GET") return { groups: groups.map(pub) };
  if (path === o + "/groups") { if (groups.some((g) => g.name.toLowerCase() === body.name.toLowerCase())) return { error: 409, code: "conflict", details: { reason: "name_taken" } }; const g = { id: "grp_" + String(++seq).padStart(32, "0"), name: body.name, description: null, people: [], managedBy: "keeper" }; groups.push(g); return { group: pub(g) }; }
  if ((m = path.match(/\/projects\/(prj_\w+)\/groups\/(grp_\w+)$/))) { const r = (groupRoles[m[1]] ??= {}); if (method === "PUT") { r[m[2]] = body.role; return { group: { groupId: m[2], role: body.role } }; } delete r[m[2]]; return { removed: true }; }
  if ((m = path.match(/\/groups\/(grp_\w+)(?:\/members\/(usr_\w+))?$/))) { const g = groups.find((x) => x.id === m[1]); if (!g) return { error: 404, code: "not_found" };
    if (m[2]) { g.people = g.people.filter((x) => x !== m[2]); if (method === "PUT") g.people.push(m[2]); return { member: { userId: m[2] } }; }
    if (method === "DELETE") { groups.splice(groups.indexOf(g), 1); return { deleted: true }; }
    if (method === "PATCH") Object.assign(g, body);
    return { group: pub(g), members: g.people.map((userId) => ({ userId, addedAt: now })) }; }
  if ((m = path.match(/\/pages\/(pg_\w+)\/access$/))) return { allowed: { guests: SET.guestsAllowed, publish: SET.publishAllowed, export: SET.exportAllowed }, level: "full", canShare: true, restricted: null, entries: grants.map((g) => ({ ...g, from: m[1], fromTitle: "This", inherited: false })) };
  if ((m = path.match(/\/pages\/(pg_\w+)\/(?:grants|access\/grants)(?:\/(\w+))?$/))) { if (method === "DELETE") { grants.splice(grants.findIndex((g) => g.grantId === m[2]), 1); return { revoked: true }; } const { role, ...rest } = body; const g = { grantId: "grt_" + ++seq, principal: rest.principal ?? rest, role }; grants.push(g); return { grant: g }; }
  if (path === o + "/members") return { members: people };
  if (path === o + "/teamspaces" && method === "GET") return { canCreate: true, teamspaces: spaces.filter((t) => (q.get("archived") || !t.archivedAt)) };
  if (path === o + "/teamspaces") { const t = ts(++seq, body.name, { access: body.access ?? "open", position: "b" + seq }); t.id = "prj_" + String(seq).padStart(32, "0"); spaces.push(t); roles[t.id] = { [ME]: "project_admin" }; return { teamspace: t }; }
  if ((m = path.match(/\/teamspaces\/(prj_\w+)(?:\/(\w+))?$/))) { const t = spaces.find((x) => x.id === m[1]); if (m[2] === "join") { t.joined = true; (roles[t.id] ??= {})[ME] = t.defaultRole; } else if (m[2] === "archive") t.archivedAt = now; else if (m[2] === "unarchive") t.archivedAt = null; else Object.assign(t, body); return { teamspace: t }; }
  if ((m = path.match(/\/projects\/(prj_\w+)\/members(?:\/(\w+))?$/))) {
    const r = (roles[m[1]] ??= {});
    if (method === "GET") return { members: Object.entries(r).map(([id, role]) => { const p = people.find((x) => x.subjectId === id); return { subjectType: "user", subjectId: id, role, via: "direct", joinedAt: now, displayName: p.displayName, email: p.email }; }).concat(Object.entries(groupRoles[m[1]] ?? {}).flatMap(([gid, role]) => (groups.find((g) => g.id === gid)?.people ?? []).filter((u) => !(u in r)).map((u) => { const p = people.find((x) => x.subjectId === u); return { subjectType: "user", subjectId: u, role, via: gid, joinedAt: now, displayName: p.displayName, email: p.email }; }))), groups: Object.entries(groupRoles[m[1]] ?? {}).flatMap(([gid, role]) => { const g = groups.find((x) => x.id === gid); return g ? [{ groupId: gid, name: g.name, role, memberCount: g.people.length }] : []; }) };
    const next = { ...r }; if (method === "PUT") next[m[2]] = body.role; else delete next[m[2]];
    if (!Object.values(next).includes("project_admin")) return { error: 409, code: "conflict", details: { reason: "last_owner" } };
    roles[m[1]] = next; const t = spaces.find((x) => x.id === m[1]); if (m[2] === ME) t.joined = ME in next;
    return method === "PUT" ? { member: { subjectId: m[2], role: body.role } } : { removed: true };
  }
  if (path === o + "/pages" && method === "GET") { const par = q.get("parent"); const t = q.get("teamspace"); return { pages: kids(par && par !== "root" ? par : null, !t || t === "none" ? null : t) }; }
  if (path === o + "/pages") { const par = pages.find((x) => x.id === body.parentId); const p = page(++seq, body.title ?? "", { parentId: body.parentId ?? null, teamspaceId: par ? par.teamspaceId : (body.teamspaceId ?? null), position: "b" + seq }); p.id = body.id; pages.push(p); if (par) par.hasChildren = true; return { page: p }; }
  if (path === o + "/favorites") return { favorites: [] };
  if (path === o + "/recents") return { recents: [] };
  if (path === o + "/shared") return { pages: [] };
  if (path === o + "/templates") return { templates: [] };
  if (path === o + "/trash") return { pages: [] };
  if ((m = path.match(/\/pages\/(pg_\w+)$/))) {
    const p = pages.find((x) => x.id === m[1]); if (!p) return { error: 404, code: "not_found" };
    if (method === "PATCH") { if (body.teamspaceId !== undefined) { p.parentId = null; p.teamspaceId = body.teamspaceId; p.position = "c" + ++seq; const down = (id) => pages.filter((x) => x.parentId === id).forEach((x) => { x.teamspaceId = p.teamspaceId; down(x.id); }); down(p.id); } else if (body.parentId !== undefined) p.parentId = body.parentId; if (body.title !== undefined) p.title = body.title; return { page: p }; }
    const crumb = []; for (let c = pages.find((x) => x.id === p.parentId); c; c = pages.find((x) => x.id === c.parentId)) crumb.unshift({ id: c.id, title: c.title, icon: c.icon });
    return { page: p, breadcrumb: crumb };
  }
  return { error: 404, code: "not_found" };
}
const INJECT = `<script>(()=>{if(location.pathname==="/login")localStorage.removeItem("keeper.next.token");else localStorage.setItem("keeper.next.token","local-fake-token");const f=window.fetch.bind(window);window.fetch=(i,n)=>{const u=new URL(typeof i==="string"?i:i.url??i,location.href);if(u.hostname.endsWith("workers.dev"))return f("/__fake"+u.pathname+u.search,{method:n?.method??"GET",headers:{"content-type":"application/json"},body:n?.body});if(u.origin!==location.origin&&!/^(data|blob):/.test(u.protocol))return Promise.reject(new TypeError("blocked"));return f(i,n)};window.WebSocket=new Proxy(window.WebSocket,{construct(T,[u,p]){if(String(u).includes("workers.dev"))throw new Error("blocked");return new T(u,p)}})})()</script>`;
const server = http.createServer((req, res) => {
  const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
    const raw = Buffer.concat(chunks);
    if (req.url.startsWith("/__fake")) {
      const u = new URL(req.url.slice(7), "http://x"); let body = null; try { body = JSON.parse(raw.toString()); } catch {}
      const out = api(req.method, u.pathname, u.searchParams, body); if (out.error === 404) console.log("404", req.method, u.pathname);
      res.writeHead(out.error ?? 200, { "content-type": "application/json" });
      return res.end(JSON.stringify(out.error ? { error: { code: out.code, message: out.code, details: out.details ?? {}, requestId: "r" } } : { data: out, meta: { requestId: "r", cursor: out.__cursor ?? null } }));
    }
    const up = http.request({ port: APP, path: req.url, method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (r) => {
      const h = { ...r.headers }; delete h["content-security-policy"];
      if (!String(h["content-type"]).includes("text/html")) { res.writeHead(r.statusCode, h); return r.pipe(res); }
      const parts = []; r.on("data", (c) => parts.push(c)); r.on("end", () => { delete h["content-length"]; delete h["transfer-encoding"]; res.writeHead(r.statusCode, h); res.end(Buffer.concat(parts).toString().replace("<head>", "<head>" + INJECT)); });
    });
    up.on("error", () => { res.writeHead(503); res.end("starting"); }); up.end(raw);
  });
});
server.on("upgrade", (req, sock) => { const up = http.request({ port: APP, path: req.url, headers: req.headers }); up.on("upgrade", (r, s) => { sock.write("HTTP/1.1 101 Switching Protocols\r\n" + Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n") + "\r\n\r\n"); s.pipe(sock).pipe(s); s.on("error", () => sock.destroy()); }); up.on("error", () => sock.destroy()); sock.on("error", () => {}); up.end(); });
server.listen(PORT, "127.0.0.1", () => console.log("proxy on", PORT));
