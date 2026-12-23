// keeper-release KR-20: the projects routes and teamspaces. The worker's
// router on a real SQLite with every migration and the real policy engine.

import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import { D1ApiAdapter } from "@saas/db/runner";
import type { Env } from "@projects-worker/env";
import { route } from "@projects-worker/router";
import { authorize } from "../../../packages/policy-engine/src/index";

interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Array<Record<string, unknown>> };
  close(): void;
}
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const project = (n: number) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`;
const pub = (prefix: string, id: string) => `${prefix}_${id.replace(/-/g, "")}`;
const [PLAIN, OPEN, CLOSED, PRIVATE, THEIRS] = [1, 2, 3, 4, 5].map(project) as [string, string, string, string, string];
type Fact = { kind: "role_assignment"; role: string; scope: { kind: "organization" | "project"; orgId: string; projectId?: string } };
const inOrg = (role: string): Fact => ({ kind: "role_assignment", role, scope: { kind: "organization", orgId: ORG } });
const inProject = (role: string, projectId: string): Fact => ({ kind: "role_assignment", role, scope: { kind: "project", orgId: ORG, projectId } });

const PEOPLE: Record<string, Fact[]> = {
  owner: [inOrg("owner")],
  admin: [inOrg("admin")],
  builder: [inOrg("builder"), inProject("project_admin", THEIRS)],
  viewer: [inOrg("viewer")],
  key: [inOrg("admin")],
};

let db: Sqlite;
let env: Env;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).filter((d) => existsSync(join(MIGRATIONS, d, "up.sql"))).sort()) {
    for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) db.exec(statement);
  }
  type Statement = { bind(...v: unknown[]): Statement; all(): Promise<{ results: unknown[]; success: boolean }>; run(): { results: unknown[]; success: boolean } };
  const prepare = (query: string): Statement => {
    let bound: unknown[] = [];
    const statement: Statement = {
      bind(...values) {
        bound = values;
        return statement;
      },
      run: () => ({ results: db.prepare(query).all(...bound), success: true }),
      all: async () => statement.run(),
    };
    return statement;
  };
  env = {
    PLATFORM_DB: { prepare, batch: async (statements: Statement[]) => statements.map((s) => s.run()) },
    MEMBERSHIP_WORKER: {
      fetch: async (_url: string, init: RequestInit) => Response.json({ data: { memberships: PEOPLE[(JSON.parse(String(init.body)) as { subject: { id: string } }).subject.id] ?? [] } }),
    },
    POLICY_WORKER: { fetch: async (_url: string, init: RequestInit) => Response.json({ data: authorize(JSON.parse(String(init.body)) as AuthorizationRequest) }) },
    BILLING_WORKER: { fetch: async () => Response.json({ data: { allowed: true, orgId: "org_x", entitlementKey: "limit.environments", valueType: "quantity", limitValue: null, source: "plan", subscriptionId: null } }) },
    ENVIRONMENT: "test",
  } as unknown as Env;

  db.exec(`INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES ('${ORG}', 'Acme', 'acme', 'acme')`);
  [PLAIN, OPEN, CLOSED, PRIVATE, THEIRS].forEach((id, i) =>
    db.prepare(`INSERT INTO projects_projects (id, org_id, name, slug, slug_lower, created_at, updated_at) VALUES (?, ?, 'P', ?, ?, ?, ?)`).all(id, ORG, `p${i}`, `p${i}`, `2026-01-0${i + 1}T00:00:00.000Z`, `2026-01-0${i + 1}T00:00:00.000Z`),
  );
  for (const [id, access] of [[OPEN, "open"], [CLOSED, "closed"], [PRIVATE, "private"], [THEIRS, "private"]] as const) {
    db.prepare(
      `INSERT INTO kp_teamspaces (project_id, org_id, name, access, default_role, position, created_by, created_at, updated_at) VALUES (?, ?, 'T', ?, 'project_builder', ?, 'usr_1', '2026-01-01', '2026-01-01')`,
    ).all(id, ORG, access, id);
  }
});
afterEach(() => db.close());

async function call(method: string, path: string, who: string, send?: unknown) {
  const response = await route(
    new Request(`https://projects.internal/v1/organizations/${pub("org", ORG)}/projects${path}`, {
      method,
      headers: { "x-actor-subject-id": who, "x-actor-subject-type": who === "key" ? "service_principal" : "user" },
      ...(send === undefined ? {} : { body: JSON.stringify(send) }),
    }),
    env,
  );
  const body = (await response.json()) as { data: { projects: Array<{ id: string }> }; meta: { cursor: string | null }; error?: { details?: unknown } };
  return { status: response.status, body };
}
const listed = async (who: string) => (await call("GET", "", who)).body.data.projects.map((p) => p.id).sort();
const ids = (...projects: string[]) => projects.map((p) => pub("prj", p)).sort();

it("lists the private teamspaces a person is in, and all of them for who manages them", async () => {
  for (const who of ["owner", "admin"]) expect(await listed(who)).toEqual(ids(PLAIN, OPEN, CLOSED, PRIVATE, THEIRS));
  expect(await listed("builder")).toEqual(ids(PLAIN, OPEN, CLOSED, THEIRS));
  for (const who of ["viewer", "key"]) expect(await listed(who)).toEqual(ids(PLAIN, OPEN, CLOSED));
});

it("fills its pages with what is listed", async () => {
  const first = await call("GET", "?limit=2", "viewer");
  expect(first.body.data.projects.map((p) => p.id)).toEqual([pub("prj", CLOSED), pub("prj", OPEN)]);
  const second = await call("GET", `?limit=2&cursor=${encodeURIComponent(first.body.meta.cursor!)}`, "viewer");
  expect(second.body.data.projects.map((p) => p.id)).toEqual([pub("prj", PLAIN)]);
  expect(second.body.meta.cursor).toBeNull();
});

it("answers for one project as the list does", async () => {
  const status = async (id: string, who: string) => (await call("GET", `/${pub("prj", id)}`, who)).status;
  expect([await status(PRIVATE, "owner"), await status(THEIRS, "builder"), await status(CLOSED, "viewer"), await status(PLAIN, "viewer")]).toEqual([200, 200, 200, 200]);
  expect([await status(PRIVATE, "builder"), await status(PRIVATE, "viewer"), await status(project(9), "viewer")]).toEqual([404, 404, 404]);
});

it("archives a project, and leaves a teamspace to its own route", async () => {
  const state = (id: string) => db.prepare(`SELECT status FROM projects_projects WHERE id = ?`).all(id)[0]!.status;
  const archive = (id: string, who: string) => call("DELETE", `/${pub("prj", id)}`, who);
  for (const [id, who] of [[OPEN, "owner"], [PRIVATE, "admin"], [THEIRS, "builder"], [OPEN, "key"]] as const) {
    const res = await archive(id, who);
    expect([res.status, res.body.error?.details]).toEqual([409, { reason: "teamspace" }]);
    expect(state(id)).toBe("active");
  }
  expect((await archive(PRIVATE, "key")).status).toBe(404);
  expect((await archive(PLAIN, "owner")).status).toBe(200);
  expect(state(PLAIN)).toBe("archived");
});

it("answers about a project's environments as about the project", async () => {
  const ENV = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  db.prepare(`INSERT INTO projects_environments (id, org_id, project_id, name, slug, slug_lower) VALUES (?, ?, ?, 'E', 'e', 'e')`).all(ENV, ORG, PRIVATE);
  const at = `/${pub("prj", PRIVATE)}/environments`;
  for (const who of ["viewer", "builder"]) expect([(await call("GET", at, who)).status, (await call("GET", `${at}/${pub("env", ENV)}`, who)).status]).toEqual([404, 404]);
  expect((await call("POST", at, "builder", { name: "New", slug: "new" })).status).toBe(404);
  expect((await call("DELETE", `${at}/${pub("env", ENV)}`, "key")).status).toBe(404);
  expect(db.prepare(`SELECT COUNT(*) AS n FROM projects_environments WHERE status = 'active'`).all()[0]!.n).toBe(1);
  expect([(await call("GET", at, "owner")).status, (await call("GET", `${at}/${pub("env", ENV)}`, "owner")).status]).toEqual([200, 200]);
  expect((await call("POST", `/${pub("prj", THEIRS)}/environments`, "builder", { name: "New", slug: "new" })).status).toBe(201);
  expect((await call("GET", `/${pub("prj", PLAIN)}/environments`, "viewer")).status).toBe(200);
});
