// KS-4: the one access function — the rule as a table (decideAccess), and
// every page route of the router answering a restricted page with 404 to a
// member it was not shared with, with lists, breadcrumbs, search and
// backlinks leaving it out.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decideAccess, type WorkspaceAccess } from "@pages-worker/access";
import { BUILDER, OWNER, VIEWER, createWorld, pageUuid, type World } from "./harness.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── The rule ────────────────────────────────────────────────────────────

type Row = { start_id: string; page_id: string; parent_id?: string | null; trashed_at?: string | null; depth: number; restricted: string | null; principal: string | null; role: string | null };

/** Chain rows for page "c" under "b" under "a", with the given restrictions and grants. */
function chain(opts: { restricted?: string[]; grants?: Array<[page: string, principal: string, role: string]> }): Row[] {
  const pages = [
    ["c", 0],
    ["b", 1],
    ["a", 2],
  ] as const;
  const rows: Row[] = [];
  for (const [page, depth] of pages) {
    const restricted = opts.restricted?.includes(page) ? page : null;
    const grants = (opts.grants ?? []).filter(([p]) => p === page);
    if (grants.length === 0) rows.push({ start_id: "c", page_id: page, depth, restricted, principal: null, role: null });
    for (const [, principal, role] of grants) rows.push({ start_id: "c", page_id: page, depth, restricted, principal, role });
  }
  return rows;
}

const ME = "usr_00000000000000000000000000000abc";
const member = (level: WorkspaceAccess["level"]): WorkspaceAccess => ({ level, member: level !== "none" });
const nonMember: WorkspaceAccess = { level: "none", member: false };

function decide(rows: Row[], workspace: WorkspaceAccess, email: string | null = null) {
  return decideAccess(rows, ["c"], { subjectId: ME, email }, workspace).get("c");
}

describe("the access rule", () => {
  test.each([
    ["no grants: the workspace level", chain({}), member("edit"), null, "edit"],
    ["inherit: a grant on an ancestor raises a member", chain({ grants: [["a", ME, "full"]] }), member("view"), null, "full"],
    ["a grant never lowers", chain({ grants: [["a", ME, "view"]] }), member("edit"), null, "edit"],
    ["restricted: the workspace rule stops", chain({ restricted: ["b"] }), member("edit"), null, "none"],
    ["restricted, granted on the restricted page", chain({ restricted: ["b"], grants: [["b", ME, "comment"]] }), member("edit"), null, "comment"],
    ["restricted: a grant above the restriction does not reach", chain({ restricted: ["b"], grants: [["a", ME, "full"]] }), member("edit"), null, "none"],
    ["nested restrict: the nearest restriction cuts", chain({ restricted: ["a", "c"], grants: [["b", ME, "edit"]] }), member("view"), null, "none"],
    ["nested restrict: granted below both", chain({ restricted: ["a", "c"], grants: [["c", ME, "edit"]] }), member("view"), null, "edit"],
    ["workspace grant on a restricted page, capped by the member's level", chain({ restricted: ["b"], grants: [["b", "workspace", "full"]] }), member("comment"), null, "comment"],
    ["workspace grant does not match a non-member", chain({ restricted: ["b"], grants: [["b", "workspace", "view"]] }), nonMember, null, "none"],
    ["guest: an email grant matches any caller with that email", chain({ grants: [["a", "email:guest@example.com", "view"]] }), nonMember, "Guest@Example.com", "view"],
    ["guest: another email does not", chain({ grants: [["a", "email:guest@example.com", "view"]] }), nonMember, "other@example.com", "none"],
    ["removed member: their member grant no longer matches", chain({ restricted: ["b"], grants: [["b", ME, "full"]] }), nonMember, null, "none"],
    ["a non-member with nothing: none", chain({}), nonMember, null, "none"],
  ] as const)("%s", (_name, rows, workspace, email, expected) => {
    expect(decide([...rows], workspace, email)).toBe(expected);
  });

  test("a page with no chain (missing, another org) is none", () => {
    expect(decideAccess([], ["x"], { subjectId: ME, email: null }, member("full")).get("x")).toBe("none");
  });

  test("review: a guest grant does not match an API key with its creator's email", () => {
    const rows = chain({ grants: [["a", "email:guest@example.com", "view"]] });
    expect(decideAccess(rows, ["c"], { subjectId: "sp_1", email: "guest@example.com", isUser: false }, nonMember).get("c")).toBe("none");
  });

  test("KU-2: an API key's grant is capped by the key's own access; a person's is not", () => {
    const rows = chain({ grants: [["a", "sp_1", "edit"], ["a", ME, "edit"]] });
    const as = (subjectId: string, isUser: boolean, level: WorkspaceAccess["level"]) =>
      decideAccess(rows, ["c"], { subjectId, email: null, isUser }, member(level)).get("c");
    expect(as("sp_1", false, "view")).toBe("view");
    expect(as("sp_1", false, "edit")).toBe("edit");
    expect(as(ME, true, "view")).toBe("edit");
  });

  test("review: a chain cut by the depth limit fails closed", () => {
    const rows: Row[] = Array.from({ length: 65 }, (_, depth) => ({
      start_id: "c",
      page_id: depth === 0 ? "c" : `p${depth}`,
      parent_id: `p${depth + 1}`,
      depth,
      restricted: null,
      principal: null,
      role: null,
    })) as Row[];
    expect(decideAccess(rows, ["c"], { subjectId: ME, email: null }, member("edit")).get("c")).toBe("none");
    // A chain that reaches its top (no parent) inside the limit is decided as usual.
    const top = rows.slice(0, 10).map((r, i) => (i === 9 ? { ...r, parent_id: null } : r));
    expect(decideAccess(top, ["c"], { subjectId: ME, email: null }, member("edit")).get("c")).toBe("edit");
  });

  test("KS-5: an agent is capped by its connection and confined to its root", () => {
    const rows = chain({ grants: [["a", ME, "full"]] });
    const as = (agent: { access: "read" | "write"; rootPageId: string | null }) =>
      decideAccess(rows, ["c"], { subjectId: ME, email: null }, member("full"), agent).get("c");
    expect(as({ access: "read", rootPageId: null })).toBe("view");
    expect(as({ access: "write", rootPageId: null })).toBe("edit");
    expect(as({ access: "write", rootPageId: "b" })).toBe("edit");
    expect(as({ access: "write", rootPageId: "elsewhere" })).toBe("none");
    // A root in the trash closes its whole tree.
    const trashedRoot = rows.map((r) => (r.page_id === "b" ? { ...r, trashed_at: "2026-12-22" } : r));
    expect(decideAccess(trashedRoot, ["c"], { subjectId: ME, email: null }, member("full"), { access: "write", rootPageId: "b" }).get("c")).toBe("none");
    // The member's own access stays the ceiling.
    expect(decideAccess(chain({ restricted: ["b"] }), ["c"], { subjectId: ME, email: null }, member("full"), { access: "write", rootPageId: null }).get("c")).toBe("none");
  });

  test("an unknown role counts as nothing", () => {
    expect(decide(chain({ restricted: ["c"], grants: [["c", ME, "owner"]] }), member("full"))).toBe("none");
  });
});

// ── Every route ─────────────────────────────────────────────────────────

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

/** Restricts a page to the owner, as KS-7's route will (a restriction and the restricter's full grant). */
function restrictToOwner(pageId: string) {
  const id = pageUuid(pageId);
  const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(id) as { org_id: string }).org_id;
  world.database.db
    .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`)
    .run(id, org, OWNER.subjectId);
  world.database.db
    .prepare(
      `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'full', ?, '2026-12-22', '2026-12-22')`,
    )
    .run(crypto.randomUUID(), org, id, OWNER.subjectId, OWNER.subjectId);
}

/** The page handler tables in the router, and their methods: what the route table must cover. */
function routerPageTables(): Map<string, string[]> {
  const source = readFileSync(resolve(__dirname, "../../../apps/pages-worker/src/router.ts"), "utf8");
  const out = new Map<string, string[]>();
  for (const m of source.matchAll(/const (\w+): Partial<Record<Method, (?:PageHandler|PageBlockHandler)>> = \{([^}]*)\}/g)) {
    out.set(m[1]!, [...m[2]!.matchAll(/(GET|POST|PATCH|PUT|DELETE)\s*:/g)].map((x) => x[1]!));
  }
  return out;
}

describe("every page route goes through the access function", () => {
  test("a restricted page answers 404 on every route to a member it was not shared with", async () => {
    const parent = await createPage("Parent");
    const secret = await createPage("Secret", parent);
    const child = await createPage("Child", secret);
    await world.call("POST", `/pages/${secret}/blocks`, { body: { blocks: [{ type: "paragraph", content: "classified" }] } });
    const blockId = (await world.call("GET", `/pages/${secret}/blocks`)).body.data.blocks[0].id as string;
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "Hidden table", parentId: secret } });
    const dbId = db.body.data.page.id as string;
    const database = (await world.call("GET", `/databases/${dbId}`)).body.data.database;
    const row = (await world.call("POST", `/databases/${dbId}/rows`, { body: { title: "R" } })).body.data.page.id as string;
    const automation = await world.call("POST", `/databases/${dbId}/automations`, { body: { name: "A", triggers: [{ type: "row.created" }], actions: [{ type: "emit_event", label: "x" }] } });
    const automationId = automation.body.data.automation.id as string;
    const comment = await world.call("POST", `/pages/${secret}/comments`, { body: { blockId, body: "hm" } });
    const commentId = comment.body.data.comment.id as string;
    const versions = (await world.call("GET", `/pages/${secret}/versions`)).body.data.versions as Array<{ id: string }>;
    expect((await world.call("PUT", `/pages/${secret}/template`)).status).toBe(200);
    restrictToOwner(secret);

    const prop = database.properties[0].id as string;
    const view = database.views[0].id as string;
    // Every handler table and method of the router, with a request for it.
    const covered: Record<string, Array<[string, string, unknown?]>> = {
      PAGE: [["GET", `/pages/${secret}`], ["PATCH", `/pages/${secret}`, { title: "x" }], ["DELETE", `/pages/${secret}`]],
      PAGE_RESTORE: [["POST", `/pages/${secret}/restore`]],
      PAGE_DOC: [["GET", `/pages/${secret}/doc`], ["POST", `/pages/${secret}/doc`, { update: "AAA=" }]],
      PAGE_CONTENT: [["GET", `/pages/${secret}/content`], ["POST", `/pages/${secret}/content`, { markdown: "x" }]],
      PAGE_BLOCKS: [["GET", `/pages/${secret}/blocks`], ["POST", `/pages/${secret}/blocks`, { blocks: [{ type: "paragraph", content: "x" }] }]],
      PAGE_BLOCK: [["PATCH", `/pages/${secret}/blocks/${blockId}`, { block: { type: "paragraph", content: "x" } }], ["DELETE", `/pages/${secret}/blocks/${blockId}`]],
      PAGE_SEED: [["POST", `/pages/${secret}/seed`]],
      PAGE_ACCESS: [["GET", `/pages/${secret}/access`]],
      PAGE_GRANTS: [["PUT", `/pages/${secret}/grants`, { principal: { email: "x@example.com" }, role: "view" }]],
      PAGE_GRANT: [["DELETE", `/pages/${secret}/grants/grt_00000000000000000000000000000001`]],
      PAGE_RESTRICTION: [["PUT", `/pages/${secret}/restriction`], ["DELETE", `/pages/${secret}/restriction`]],
      PAGE_RECLAIM: [["POST", `/pages/${secret}/access/reclaim`]],
      PAGE_EXPORT: [["GET", `/pages/${secret}/export?format=markdown&subtree=1`]],
      PAGE_PUBLIC_LINK: [["GET", `/pages/${secret}/public-link`], ["PUT", `/pages/${secret}/public-link`], ["DELETE", `/pages/${secret}/public-link`]],
      PAGE_VERSIONS: [["GET", `/pages/${secret}/versions`]],
      PAGE_VERSION: [["GET", `/pages/${secret}/versions/${versions[0]?.id ?? "ver_00000000000000000000000000000000"}`]],
      PAGE_VERSION_RESTORE: [["POST", `/pages/${secret}/versions/${versions[0]?.id ?? "ver_00000000000000000000000000000000"}/restore`]],
      PAGE_COMMENTS: [["GET", `/pages/${secret}/comments`], ["POST", `/pages/${secret}/comments`, { blockId, body: "x" }]],
      PAGE_COMMENT: [["PATCH", `/pages/${secret}/comments/${commentId}`, { resolved: true }], ["DELETE", `/pages/${secret}/comments/${commentId}`]],
      PAGE_VALUES: [["PATCH", `/pages/${row}/values`, {}]],
      PAGE_RELATIONS: [
        ["GET", `/pages/${row}/relations/prop_00000000000000000000000000000000`],
        ["PUT", `/pages/${row}/relations/prop_00000000000000000000000000000000`, { targetRowIds: [] }],
        ["POST", `/pages/${row}/relations/prop_00000000000000000000000000000000`, { add: [row] }],
      ],
      PAGE_FILES: [["POST", `/pages/${secret}/files`]],
      PAGE_BACKLINKS: [["GET", `/pages/${secret}/backlinks`]],
      // KE-3: a person's or company's row and what is linked to it.
      PAGE_LINKED: [["GET", `/pages/${row}/linked`]],
      PAGE_SHARE: [["GET", `/pages/${row}/share?teamspace=prj_${"0".repeat(32)}`], ["POST", `/pages/${row}/share`, { teamspaceId: `prj_${"0".repeat(32)}`, fields: [] }]],
      PAGE_MERGE: [["GET", `/pages/${row}/merge/${secret}`], ["POST", `/pages/${row}/merge/${secret}`, {}]],
      PAGE_LINK: [["DELETE", `/pages/${row}/linked/${secret}`]],
      FAVORITE: [["PUT", `/favorites/${secret}`], ["DELETE", `/favorites/${secret}`]],
      // KR-7: marking needs edit on the page, a use read on the template.
      PAGE_TEMPLATE: [["PUT", `/pages/${secret}/template`], ["DELETE", `/pages/${secret}/template`]],
      TEMPLATE_USE: [["POST", `/templates/${secret}/use`, {}]],
      DATABASE: [["GET", `/databases/${dbId}`]],
      DATABASE_PROPERTIES: [["GET", `/databases/${dbId}/properties`], ["POST", `/databases/${dbId}/properties`, { name: "X", type: "text" }]],
      DATABASE_PROPERTY: [["PATCH", `/databases/${dbId}/properties/${prop}`, { name: "Y" }], ["DELETE", `/databases/${dbId}/properties/${prop}`]],
      DATABASE_VIEWS: [["GET", `/databases/${dbId}/views`], ["POST", `/databases/${dbId}/views`, { name: "V", type: "table" }]],
      DATABASE_VIEW: [["PATCH", `/databases/${dbId}/views/${view}`, { name: "W" }], ["DELETE", `/databases/${dbId}/views/${view}`]],
      FORM_LINK: [["PUT", `/databases/${dbId}/views/${view}/form-link`], ["DELETE", `/databases/${dbId}/views/${view}/form-link`]],
      FORM_SUBMISSIONS: [["POST", `/databases/${dbId}/views/${view}/submissions`, { answers: {} }]],
      // KU-4
      DATABASE_AUTOMATIONS: [["GET", `/databases/${dbId}/automations`], ["POST", `/databases/${dbId}/automations`, { name: "A", triggers: [{ type: "row.created" }], actions: [{ type: "emit_event", label: "x" }] }]],
      DATABASE_AUTOMATION: [["PATCH", `/databases/${dbId}/automations/${automationId}`, { name: "B" }], ["DELETE", `/databases/${dbId}/automations/${automationId}`]],
      AUTOMATION_RUNS: [["GET", `/databases/${dbId}/automations/${automationId}/runs`]],
      AUTOMATION_RUN_RETRY: [["POST", `/databases/${dbId}/automations/${automationId}/runs/arn_${"0".repeat(32)}/retry`]],
      DATABASE_ROWS: [["POST", `/databases/${dbId}/rows`, { title: "x" }]],
      DATABASE_QUERY: [["POST", `/databases/${dbId}/query`, {}]],
      DATABASE_AGGREGATE: [["POST", `/databases/${dbId}/aggregate`, { aggregate: { fn: "count" } }]],
    };

    // The table covers every page route of the router, method for method.
    const tables = routerPageTables();
    expect(tables.size).toBeGreaterThan(10);
    for (const [name, methods] of tables) {
      const requests = covered[name];
      expect([name, requests ? "covered" : "missing"]).toEqual([name, "covered"]);
      expect([name, [...new Set(requests!.map((r) => r[0]))].sort()]).toEqual([name, [...methods].sort()]);
    }

    for (const actor of [BUILDER, VIEWER]) {
      for (const [name, requests] of Object.entries(covered)) {
        for (const [method, path, body] of requests) {
          const upload = name === "PAGE_FILES" ? { rawBody: "png", headers: { "content-type": "image/png", "content-length": "3", "x-file-name": "a.png" } } : {};
          const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }), ...upload });
          expect([name, method, path, res.status]).toEqual([name, method, path, 404]);
        }
      }
    }
    // The owner, holding the restriction's full grant, still opens it; the child inherits.
    expect((await world.call("GET", `/pages/${secret}`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${child}`, { actor: BUILDER })).status).toBe(404);
    expect((await world.call("GET", `/pages/${parent}`, { actor: BUILDER })).status).toBe(200);
  });

  test("lists, breadcrumbs, search and backlinks leave a restricted page out", async () => {
    const parent = await createPage("Parent");
    const secret = await createPage("Secret page", parent);
    const below = await createPage("Below", secret);
    const linker = await createPage("Linker");
    await world.call("POST", `/pages/${secret}/blocks`, { body: { blocks: [{ type: "paragraph", content: "narwhal" }] } });
    await world.call("POST", `/pages/${linker}/blocks`, { body: { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: parent } }] }] } });
    await world.call("POST", `/pages/${secret}/blocks`, { body: { blocks: [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: parent } }] }] } });
    // The builder had it in their recents and favourites before.
    await world.call("GET", `/pages/${secret}`, { actor: BUILDER });
    await world.call("PUT", `/favorites/${secret}`, { actor: BUILDER });
    restrictToOwner(secret);

    const ids = (pages: Array<{ id: string }>) => pages.map((p) => p.id);
    const tree = await world.call("GET", `/pages?parent=${parent}`, { actor: BUILDER });
    expect(ids(tree.body.data.pages)).not.toContain(secret);
    expect((await world.call("GET", `/pages?parent=${secret}`, { actor: BUILDER })).status).toBe(404);
    expect(ids((await world.call("GET", `/pages?q=Secret`, { actor: BUILDER })).body.data.pages)).toEqual([]);
    expect(ids((await world.call("GET", `/pages?all=1`, { actor: BUILDER })).body.data.pages)).not.toContain(secret);
    expect((await world.call("GET", "/recents", { actor: BUILDER })).body.data.recents.map((r: { page: { id: string } }) => r.page.id)).not.toContain(secret);
    expect((await world.call("GET", "/favorites", { actor: BUILDER })).body.data.favorites).toEqual([]);
    const found = await world.call("GET", "/search?q=narwhal", { actor: BUILDER });
    expect(found.body.data.results).toEqual([]);
    expect((await world.call("GET", "/search?q=narwhal")).body.data.results).toHaveLength(1);
    const back = await world.call("GET", `/pages/${parent}/backlinks`, { actor: BUILDER });
    expect(ids(back.body.data.pages)).toEqual([linker]);

    // A page below it shared with the builder shows no breadcrumb above it.
    const id = pageUuid(below);
    const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(id) as { org_id: string }).org_id;
    world.database.db
      .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'view', ?, '2026-12-22', '2026-12-22')`)
      .run(crypto.randomUUID(), org, id, BUILDER.subjectId, OWNER.subjectId);
    // Not restricted itself, it still inherits the cut above; the grant opens it.
    const opened = await world.call("GET", `/pages/${below}`, { actor: BUILDER });
    expect(opened.status).toBe(200);
    expect(opened.body.data.breadcrumb).toEqual([]);

    // My tasks, too: a row of a database restricted since leaves it.
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "Hidden tasks" } });
    const dbId = db.body.data.page.id as string;
    const who = (await world.call("POST", `/databases/${dbId}/properties`, { body: { name: "Who", type: "person" } })).body.data.property.id as string;
    await world.call("POST", `/databases/${dbId}/rows`, { body: { title: "Task", values: { [who]: [BUILDER.subjectId] } } });
    expect((await world.call("GET", "/my-tasks", { actor: BUILDER })).body.data.tasks).toHaveLength(1);
    restrictToOwner(dbId);
    expect((await world.call("GET", "/my-tasks", { actor: BUILDER })).body.data.tasks).toEqual([]);

    // The trash, too.
    expect((await world.call("DELETE", `/pages/${secret}`)).status).toBe(200);
    expect(ids((await world.call("GET", "/trash", { actor: BUILDER })).body.data.pages)).not.toContain(secret);
  });
});

function grant(pageId: string, principal: string, role: string) {
  const id = pageUuid(pageId);
  const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(id) as { org_id: string }).org_id;
  world.database.db
    .prepare(`INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '2026-12-22', '2026-12-22')`)
    .run(crypto.randomUUID(), org, id, principal, role, OWNER.subjectId);
}

describe("subtree and move rules (KS-4 review)", () => {
  test("creating under a restricted page needs edit there; a guest with edit there may", async () => {
    const secret = await createPage("Secret");
    restrictToOwner(secret);
    expect((await world.call("POST", "/pages", { actor: BUILDER, body: { title: "x", parentId: secret } })).status).toBe(404);
    // Not even whether it exists: a page that is not there answers the same.
    expect((await world.call("POST", "/pages", { actor: BUILDER, body: { title: "x", parentId: "pg_" + "0".repeat(31) + "1" } })).status).toBe(404);
    grant(secret, BUILDER.subjectId, "edit");
    expect((await world.call("POST", "/pages", { actor: BUILDER, body: { title: "x", parentId: secret } })).status).toBe(201);
  });

  test("moving needs edit where the page lands, and full to cross a restriction", async () => {
    const secret = await createPage("Secret");
    const inside = await createPage("Inside", secret);
    const open = await createPage("Open");
    restrictToOwner(secret);
    grant(inside, BUILDER.subjectId, "edit");
    // Edit on a page inside a restriction does not let it out.
    expect((await world.call("PATCH", `/pages/${inside}`, { actor: BUILDER, body: { parentId: null } })).status).toBe(404);
    expect((await world.call("PATCH", `/pages/${inside}`, { actor: BUILDER, body: { title: "Renamed" } })).status).toBe(200);
    // Nor may a page be moved into a restricted page the mover cannot edit.
    expect((await world.call("PATCH", `/pages/${open}`, { actor: BUILDER, body: { parentId: secret } })).status).toBe(404);
    // The owner, full on it, may take it out.
    expect((await world.call("PATCH", `/pages/${inside}`, { body: { parentId: null } })).status).toBe(200);
    // Moves outside any restriction are as before for a builder.
    const a = await createPage("A");
    expect((await world.call("PATCH", `/pages/${a}`, { actor: BUILDER, body: { parentId: open } })).status).toBe(200);
  });

  test("trash, restore and purge refuse a subtree holding a page the caller cannot reach", async () => {
    const parent = await createPage("Parent");
    const secret = await createPage("Secret", parent);
    restrictToOwner(secret);
    expect((await world.call("DELETE", `/pages/${parent}`, { actor: BUILDER })).status).toBe(409);
    expect((await world.call("GET", `/pages/${secret}`)).body.data.page.trashedAt).toBeNull();
    // The owner may: they reach all of it.
    expect((await world.call("DELETE", `/pages/${parent}`)).status).toBe(200);
    expect((await world.call("POST", `/pages/${parent}/restore`, { actor: BUILDER })).status).toBe(409);
    expect((await world.call("DELETE", `/pages/${parent}?permanent=1`, { actor: BUILDER })).status).toBe(404);
    // An admin-level owner without a grant on a restricted page cannot purge it with its parent.
    world.database.db.prepare(`DELETE FROM kp_page_grants WHERE page_id = ?`).run(pageUuid(secret));
    expect((await world.call("DELETE", `/pages/${parent}?permanent=1`)).status).toBe(409);
    expect(world.database.count("kp_pages", `id = '${pageUuid(secret)}'`)).toBe(1);
  });

  test("a restore that would bring a page out of a restriction to the top needs full on it", async () => {
    const secret = await createPage("Secret");
    const inside = await createPage("Inside", secret);
    restrictToOwner(secret);
    grant(inside, BUILDER.subjectId, "edit");
    expect((await world.call("DELETE", `/pages/${inside}`, { actor: BUILDER })).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${secret}`)).status).toBe(200);
    // Its place is in the trash, so it would come back at the top, outside the restriction.
    expect((await world.call("POST", `/pages/${inside}/restore`, { actor: BUILDER })).status).toBe(409);
    expect((await world.call("GET", `/pages/${inside}`, { actor: VIEWER })).status).toBe(404);
    // The owner, full on it, may.
    expect((await world.call("POST", `/pages/${inside}/restore`)).status).toBe(200);
  });

  test("a page trashed with a hidden enclosing page does not name it", async () => {
    const outer = await createPage("Outer");
    const inner = await createPage("Inner", outer);
    restrictToOwner(outer);
    grant(inner, BUILDER.subjectId, "edit");
    expect((await world.call("DELETE", `/pages/${outer}`)).status).toBe(200);
    const res = await world.call("POST", `/pages/${inner}/restore`, { actor: BUILDER });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).not.toContain(outer);
    expect(JSON.stringify((await world.call("POST", `/pages/${inner}/restore`)).body)).toContain(outer);
  });

  test("writing a row's values says nothing about a row the caller cannot edit", async () => {
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "T" } });
    const dbId = db.body.data.page.id as string;
    restrictToOwner(dbId);
    const row = (await world.call("POST", `/databases/${dbId}/rows`, { body: { title: "R" } })).body.data.page.id as string;
    expect((await world.call("DELETE", `/pages/${row}`)).status).toBe(200);
    // Trashed or not, there or not: 404.
    expect((await world.call("PATCH", `/pages/${row}/values`, { actor: BUILDER, body: {} })).status).toBe(404);
  });
});
