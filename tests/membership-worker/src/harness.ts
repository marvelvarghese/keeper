// The worker's real router and repositories on a real SQLite (node:sqlite,
// the engine family D1 is), every migration applied, as tests/pages-worker
// does. What the teamspace and group routes promise (an owner always left, one
// role a person) lives in their SQL, so a fake repository would not test it.
// policy-worker is the real policy engine.

import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import type { D1Binding } from "@saas/db/d1";
import { D1ApiAdapter } from "@saas/db/runner";
import type { Env } from "@membership-worker/env";
import { route } from "@membership-worker/router";
import { authorize } from "../../../packages/policy-engine/src/index";

/** The part of node:sqlite used here (this suite's @types/node predates it). */
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Array<Record<string, unknown>> };
  close(): void;
}
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");

export const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ORG_PUBLIC = `org_${ORG.replace(/-/g, "")}`;
export const OTHER_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const OTHER_ORG_PUBLIC = `org_${OTHER_ORG.replace(/-/g, "")}`;
export const TEAM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
export const TEAM_PUBLIC = `prj_${TEAM.replace(/-/g, "")}`;

export const usr = (n: number) => `usr_${String(n).padStart(32, "0")}`;
export const sp = (n: number) => `sp_${String(n).padStart(32, "0")}`;
export const OWNER = usr(1);
export const ADMIN = usr(2);
export const BUILDER = usr(3);
export const VIEWER = usr(4);
export const OTHER = usr(5);
export const OUTSIDER = usr(9);

export interface World {
  env: Env;
  db: Sqlite;
  rows(sql: string, ...values: unknown[]): Array<Record<string, unknown>>;
  /** An active member with an organization role. */
  join(subjectId: string, role: string, org?: string): void;
  /** A project role written straight to the table, as pages-worker's creation leaves it. */
  give(subjectId: string, role: string, project?: string, org?: string): void;
  call(method: string, path: string, options?: { actor?: string | null; body?: unknown; org?: string; headers?: Record<string, string> }): Promise<{ status: number; body: Json }>;
  internal(path: string, body: unknown, caller?: string | null, method?: string): Promise<{ status: number; body: Json }>;
  close(): void;
}

// Loose on purpose: each test narrows to the route it asserts on.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = { data?: any; error?: { code: string; message: string; details: any } };

export function createWorld(): World {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).filter((d) => existsSync(join(MIGRATIONS, d, "up.sql"))).sort()) {
    for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) db.exec(statement);
  }
  type Statement = { bind(...v: unknown[]): Statement; all(): Promise<{ results: unknown[]; success: boolean }>; run(): { results: unknown[]; success: boolean } };
  const binding = {
    prepare(query: string): Statement {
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
    },
    async batch(statements: Statement[]) {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.run());
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Binding;

  const env = {
    PLATFORM_DB: binding,
    ENVIRONMENT: "test",
    POLICY_WORKER: {
      fetch: async (_url: string, init?: RequestInit) =>
        Response.json({ data: authorize(JSON.parse(String(init?.body)) as AuthorizationRequest), meta: { requestId: "req_test", cursor: null } }),
    },
  } as unknown as Env;

  const rows = (sql: string, ...values: unknown[]) => db.prepare(sql).all(...values).map((r) => ({ ...r }));
  const type = (subjectId: string) => (subjectId.startsWith("sp_") ? "service_principal" : "user");
  const send = async (request: Request) => {
    const response = await route(request, env);
    return { status: response.status, body: (await response.json()) as Json };
  };

  return {
    env,
    db,
    rows,
    join(subjectId, role, org = ORG) {
      if (type(subjectId) === "user") {
        rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user')`, crypto.randomUUID(), org, subjectId);
      }
      rows(
        `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, ?, ?, 'organization')`,
        crypto.randomUUID(), org, subjectId, type(subjectId), role,
      );
    },
    give(subjectId, role, project = TEAM, org = ORG) {
      rows(
        `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref) VALUES (?, ?, ?, ?, ?, 'project', ?)`,
        crypto.randomUUID(), org, subjectId, type(subjectId), role, project,
      );
    },
    call(method, path, options = {}) {
      const actor = options.actor === undefined ? OWNER : options.actor;
      const headers: Record<string, string> = { "x-request-id": "req_test", "content-type": "application/json", ...options.headers };
      if (actor) Object.assign(headers, { "x-actor-subject-id": actor, "x-actor-subject-type": type(actor) });
      return send(
        new Request(`https://membership.internal/v1/organizations/${options.org ?? ORG_PUBLIC}${path}`, {
          method,
          headers,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        }),
      );
    },
    internal(path, body, caller = "pages-worker", method = "PUT") {
      return send(
        new Request(`https://membership.internal/v1/internal/membership/${path}`, {
          method,
          headers: { "x-request-id": "req_test", "content-type": "application/json", ...(caller ? { "x-internal-caller": caller } : {}) },
          body: JSON.stringify(body),
        }),
      );
    },
    close: () => db.close(),
  };
}
