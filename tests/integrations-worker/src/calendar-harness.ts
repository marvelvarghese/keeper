// The world the calendar suites share (KG-15, KG-16): the real router,
// handlers and repository on node:sqlite with every migration applied; the
// provider is each suite's own fake `fetch`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { D1Binding } from "@saas/db/d1";
import { D1ApiAdapter } from "@saas/db/runner";
import type { Env } from "@integrations-worker/env";
import { route } from "@integrations-worker/router";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(__dirname, "../../..", "packages/db/src/migrations");

export const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ORG_PUBLIC = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
export const OTHER_ORG_PUBLIC = "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
export const ADA = "usr_00000000000000000000000000000001";
export const BEN = "usr_00000000000000000000000000000002";
export const MEMBERS: Record<string, string[]> = { [ADA]: [ORG], [BEN]: [ORG] };

// ── node:sqlite as D1 ───────────────────────────────────────

// This package's @types/node predates node:sqlite: the module is loaded by a
// variable specifier and typed by what the test uses.
interface SqliteStatement {
  all(...values: never[]): unknown[];
  get(...values: never[]): unknown;
}
export interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}
const SQLITE = "node:sqlite";
export const { DatabaseSync } = (await import(SQLITE)) as { DatabaseSync: new (path: string) => DatabaseSync };

export function database(): { db: DatabaseSync; binding: D1Binding } {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).filter((d) => existsSync(join(MIGRATIONS, d, "up.sql"))).sort()) {
    for (const s of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) db.exec(s);
  }
  const binding = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bound = values;
          return statement;
        },
        all() {
          try {
            return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])), success: true });
          } catch (err) {
            return Promise.reject(err);
          }
        },
      };
      return statement;
    },
  } as unknown as D1Binding;
  return { db, binding };
}

export function fetcher(handle: (req: Request) => Promise<Response>): Fetcher {
  return {
    fetch: (input: unknown, init?: RequestInit) => handle(input instanceof Request ? input : new Request(String(input), init)),
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

export const membership = fetcher(async (req) => {
  const { subject, orgId } = (await req.json()) as { subject: { id: string }; orgId: string };
  const memberships = (MEMBERS[subject.id] ?? []).includes(orgId)
    ? [{ kind: "role_assignment", role: "builder", scope: { kind: "organization", orgId } }]
    : [];
  return Response.json({ data: { memberships } });
});
export const policy = fetcher(async () => Response.json({ data: { allow: false } }));

export function env(binding: D1Binding, overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "test",
    PLATFORM_DB: binding as unknown as D1Database,
    MEMBERSHIP_WORKER: membership,
    POLICY_WORKER: policy,
    SECRET_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
    INTEGRATIONS_STATE_SECRET: "state-secret-for-tests",
    GOOGLE_CALENDAR_CLIENT_ID: "client-id.apps.googleusercontent.com",
    GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret",
    CALENDAR_OAUTH_REDIRECT_BASE_URL: "https://api.example.test",
    CALENDAR_APP_ORIGINS: "https://app.example.test,https://other.example.test",
    ...overrides,
  };
}

export function call(
  e: Env,
  method: string,
  path: string,
  actor: string | null = ADA,
  subjectType = "user",
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (actor) {
    headers["x-actor-subject-id"] = actor;
    headers["x-actor-subject-type"] = subjectType;
  }
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return route(new Request(`https://integrations.internal${path}`, init), e);
}

export const VERIFIER = "v".repeat(20) + "erifier-for-the-tests-1234567";
export async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
