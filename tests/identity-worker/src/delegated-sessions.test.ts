/// <reference types="@cloudflare/workers-types" />
// keeper-automation KU-8: sessions a person makes for their apps, on a real
// schema: every migration applied to SQLite, and the worker's own router.
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { manifest } from "@saas/db/manifest";
import { createAuthService } from "../../../apps/identity-worker/src/services/auth";
import { createIdentityRepository } from "@saas/db/identity";
import { createSqlExecutor } from "@saas/db/d1";
import { route } from "../../../apps/identity-worker/src/router";
import type { Env } from "../../../apps/identity-worker/src/env";

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: crypto.webcrypto });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");
const DAY = 24 * 60 * 60 * 1000;

function d1(db: DatabaseSync): D1Database {
  const statement = (sql: string, params: unknown[] = []): Record<string, unknown> => ({
    bind: (...next: unknown[]) => statement(sql, next),
    all: async () => ({ success: true, results: db.prepare(sql).all(...(params as never[])), meta: {} }),
    run: async () => ({ success: true, results: db.prepare(sql).all(...(params as never[])), meta: {} }),
  });
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (all: Array<{ all: () => Promise<unknown> }>) => Promise.all(all.map((s) => s.all())),
  } as unknown as D1Database;
}

let db: DatabaseSync;
let env: Env;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const m of manifest.migrations) db.exec(readFileSync(resolve(ROOT, m.path), "utf8"));
  env = { PLATFORM_DB: d1(db), ENVIRONMENT: "test" } as unknown as Env;
});
afterEach(() => db.close());

async function signIn(email: string): Promise<string> {
  const auth = createAuthService({ repo: createIdentityRepository(createSqlExecutor(env.PLATFORM_DB!)), now: () => new Date() });
  const start = await auth.startLogin(email);
  if ("error" in start) throw new Error(start.message);
  const done = await auth.completeLogin(start.challengeId, start.rawCode);
  if ("error" in done) throw new Error(done.message);
  return done.token;
}
async function call(method: string, path: string, token: string | null, body?: unknown) {
  const res = await route(
    new Request(`https://identity.internal${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}
const delegate = (token: string | null, label: unknown = "Web clipper") => call("POST", "/v1/auth/sessions/delegate", token, { label });
const sql = (text: string) => db.prepare(text).all() as Array<Record<string, unknown>>;

it("a signed-in person makes one: labelled, 90 days, its token in that answer only", async () => {
  const me = await signIn("ada@example.com");
  const made = await delegate(me, "  Web clipper ");
  expect(made.status).toBe(201);
  expect(made.headers.get("cache-control")).toBe("no-store");
  const { token, session } = made.body.data;
  expect(token).toMatch(/^sps_ses_[0-9a-f]{32}\.[0-9a-f]{64}$/);
  expect(session.label).toBe("Web clipper");
  expect(Date.parse(session.expiresAt) - Date.parse(session.createdAt)).toBe(90 * DAY);

  // It is the same person, and says what it is.
  const who = await call("GET", "/v1/auth/resolve", token);
  expect(who.body.data).toMatchObject({ actor: { actorType: "user", email: "ada@example.com" }, session: { id: session.id, delegated: true } });
  expect((await call("GET", "/v1/auth/resolve", me)).body.data.session).not.toHaveProperty("delegated");

  const listed = await call("GET", "/v1/auth/sessions", me);
  expect(listed.body.data.sessions).toEqual([session]);
  // Neither the list nor the database holds the token.
  const secret = token.split(".")[1];
  expect(JSON.stringify([listed.body, sql("SELECT * FROM identity_sessions"), sql("SELECT * FROM identity_security_events")])).not.toContain(secret);
  expect(sql("SELECT metadata FROM identity_security_events WHERE event_type = 'session.delegated'")).toHaveLength(1);
});

it("a delegated session makes none, sees none, ends none, and changes no profile", async () => {
  const me = await signIn("ada@example.com");
  const { token, session } = (await delegate(me)).body.data;
  expect((await delegate(token)).status).toBe(403);
  expect((await call("GET", "/v1/auth/sessions", token)).status).toBe(403);
  expect((await call("DELETE", `/v1/auth/sessions/${session.id}`, token)).status).toBe(403);
  expect((await call("PATCH", "/v1/auth/profile", token, { displayName: "Eve" })).status).toBe(403);
  expect((await call("GET", "/v1/auth/security-events", token)).status).toBe(403);
  expect(sql("SELECT id FROM identity_sessions")).toHaveLength(2);
  // It can sign itself out, and the person's own session stays.
  expect((await call("POST", "/v1/auth/logout", token)).status).toBe(200);
  expect((await call("GET", "/v1/auth/resolve", token)).status).toBe(401);
  expect((await call("GET", "/v1/auth/resolve", me)).status).toBe(200);
});

it("revoking ends it, once, and only the person's own", async () => {
  const me = await signIn("ada@example.com");
  const other = await signIn("bob@example.com");
  const { token, session } = (await delegate(me)).body.data;
  const mine = (await call("GET", "/v1/auth/session", me)).body.data.session.id;
  expect((await call("DELETE", `/v1/auth/sessions/${session.id}`, other)).status).toBe(404);
  // A sign-in is not a connected app.
  expect((await call("DELETE", `/v1/auth/sessions/${mine}`, me)).status).toBe(404);
  for (const id of ["ses_x", "delegate", `ses_${"0".repeat(32)}`]) expect([404, 405]).toContain((await call("DELETE", `/v1/auth/sessions/${id}`, me)).status);
  expect((await call("GET", "/v1/auth/resolve", token)).status).toBe(200);

  expect((await call("DELETE", `/v1/auth/sessions/${session.id}`, me)).status).toBe(200);
  expect((await call("GET", "/v1/auth/resolve", token)).status).toBe(401);
  expect((await call("DELETE", `/v1/auth/sessions/${session.id}`, me)).status).toBe(404);
  expect((await call("GET", "/v1/auth/sessions", me)).body.data.sessions).toEqual([]);
  expect((await call("GET", "/v1/auth/sessions", other)).body.data.sessions).toEqual([]);
});

it("needs a sign-in and a label", async () => {
  const me = await signIn("ada@example.com");
  for (const token of [null, "sps_ses_x", "kpr_live_key"]) expect((await delegate(token)).status).toBe(401);
  for (const label of ["", "  ", "x".repeat(61), 7, undefined]) expect((await call("POST", "/v1/auth/sessions/delegate", me, { label })).status).toBe(422);
  expect((await call("GET", "/v1/auth/sessions/delegate", me)).status).toBe(405);
});

it("remembers when it was last used, not on every request", async () => {
  const me = await signIn("ada@example.com");
  const { token } = (await delegate(me)).body.data;
  const seen = () => sql("SELECT last_seen_at FROM identity_sessions WHERE label IS NOT NULL")[0]!.last_seen_at as string;
  const made = seen();
  await call("GET", "/v1/auth/resolve", token);
  expect(seen()).toBe(made);
  db.exec("UPDATE identity_sessions SET last_seen_at = '2026-01-01T00:00:00.000Z'");
  await call("GET", "/v1/auth/resolve", token);
  expect(Date.now() - Date.parse(seen())).toBeLessThan(60_000);
  // A sign-in's is left as it was.
  await call("GET", "/v1/auth/resolve", me);
  expect(sql("SELECT last_seen_at FROM identity_sessions WHERE label IS NULL")[0]!.last_seen_at).toBe("2026-01-01T00:00:00.000Z");
});

it("ends by itself after 90 days", async () => {
  const me = await signIn("ada@example.com");
  const { token } = (await delegate(me)).body.data;
  db.exec("UPDATE identity_sessions SET expires_at = '2026-01-01T00:00:00.000Z' WHERE label IS NOT NULL");
  expect((await call("GET", "/v1/auth/resolve", token)).status).toBe(401);
  expect((await call("GET", "/v1/auth/sessions", me)).body.data.sessions).toEqual([]);
});
