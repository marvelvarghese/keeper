/// <reference types="@cloudflare/workers-types" />
// keeper-release KR-11 (design §12): sign-in history is kept 12 months, and
// nobody is signed out by its deletion. The worker's real cron handler on a
// real SQLite with every migration applied.

import { createSqlExecutor } from "@saas/db/d1";
import { createSignInHistoryRepository, SIGN_IN_HISTORY_TABLES } from "@saas/db/identity";
import worker from "../../../apps/identity-worker/src/index";
import { DELETE_BATCH, DELETE_MAX_BATCHES, deleteOldSignInHistory } from "../../../apps/identity-worker/src/sign-in-history";
import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { BUILDER, ORG, orgPublic } from "./helpers/sso-world";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const USER = "00000000-0000-0000-0000-000000000001";
const NOTHING = { identity_security_events: 0, identity_sessions: 0, identity_login_challenges: 0 };

let world: ScimWorld;
let now: Date;
let logged: string[];
const { log, error } = console;
beforeEach(async () => {
  world = await createScimWorld();
  now = new Date();
  logged = [];
  console.log = (...line: unknown[]) => void logged.push(`log ${line.join(" ")}`);
  console.error = (...line: unknown[]) => void logged.push(`error ${line.join(" ")}`);
});
afterEach(() => {
  Object.assign(console, { log, error });
  world.close();
});

/** That long before now; a negative time is still to come. */
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const event = (id: string, occurredAt: string, type = "session.created") =>
  world.rows(`INSERT INTO identity_security_events (id, event_type, outcome, user_id, ip, user_agent, occurred_at) VALUES (?, ?, 'success', ?, '203.0.113.9', 'Firefox', ?)`, id, type, USER, occurredAt);
const session = (id: string, createdAt: string, expiresAt: string, over: { revokedAt?: string; label?: string } = {}) =>
  world.rows(`INSERT INTO identity_sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at, revoked_at, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, USER, `hash-${id}`, expiresAt, createdAt, createdAt, over.revokedAt ?? null, over.label ?? null);
const code = (id: string, createdAt: string, expiresAt: string) =>
  world.rows(`INSERT INTO identity_login_challenges (id, user_id, method, code_hash, expires_at, created_at) VALUES (?, ?, 'email_code', 'hash', ?, ?)`, id, USER, expiresAt, createdAt);
const ids = (table: string) => world.rows(`SELECT id FROM ${table} WHERE id LIKE 't-%' ORDER BY id`).map((r) => r.id);
const run = () => deleteOldSignInHistory(world.env, now);
const cron = () => worker.scheduled({ scheduledTime: now.getTime(), cron: "43 3 * * *", noRetry() {} } as unknown as ScheduledController, world.env, {} as ExecutionContext);

describe("what is deleted", () => {
  it("security events of any type from over 365 days ago, and no others", async () => {
    event("t-364-days", ago(364 * DAY));
    event("t-365-days", ago(365 * DAY));
    event("t-over-365", ago(365 * DAY + 1));
    event("t-366-days", ago(366 * DAY));
    event("t-key", ago(366 * DAY), "api_key.created");
    event("t-failed", ago(700 * DAY), "login.failed");
    expect(await run()).toEqual({ deleted: { ...NOTHING, identity_security_events: 4 }, failed: [] });
    expect(ids("identity_security_events")).toEqual(["t-364-days", "t-365-days"]);
  });

  it("sessions that are both that old and expired", async () => {
    session("t-old-expired", ago(366 * DAY), ago(336 * DAY));
    session("t-old-just-expired", ago(366 * DAY), ago(1));
    session("t-old-revoked-expired", ago(366 * DAY), ago(336 * DAY), { revokedAt: ago(350 * DAY) });
    session("t-old-app-expired", ago(800 * DAY), ago(700 * DAY), { label: "Web clipper" });
    session("t-old-revoked-unexpired", ago(366 * DAY), ago(-DAY), { revokedAt: ago(350 * DAY) });
    session("t-old-expires-now", ago(366 * DAY), ago(0));
    session("t-old-works", ago(366 * DAY), ago(-MINUTE));
    session("t-old-app-works", ago(800 * DAY), ago(-DAY), { label: "Web clipper" });
    session("t-364-expired", ago(364 * DAY), ago(334 * DAY));
    session("t-365-expired", ago(365 * DAY), ago(335 * DAY));
    session("t-new-expired", ago(31 * DAY), ago(DAY));
    expect(await run()).toEqual({ deleted: { ...NOTHING, identity_sessions: 4 }, failed: [] });
    expect(ids("identity_sessions")).toEqual(["t-364-expired", "t-365-expired", "t-new-expired", "t-old-app-works", "t-old-expires-now", "t-old-revoked-unexpired", "t-old-works"]);
  });

  it("sign-in codes that are both that old and expired", async () => {
    code("t-old-expired", ago(366 * DAY), ago(366 * DAY - 10 * MINUTE));
    code("t-old-works", ago(366 * DAY), ago(-MINUTE));
    code("t-old-expires-now", ago(366 * DAY), ago(0));
    code("t-365-expired", ago(365 * DAY), ago(365 * DAY - 10 * MINUTE));
    code("t-364-expired", ago(364 * DAY), ago(364 * DAY - 10 * MINUTE));
    code("t-new", ago(0), ago(-10 * MINUTE));
    expect(await run()).toEqual({ deleted: { ...NOTHING, identity_login_challenges: 1 }, failed: [] });
    expect(ids("identity_login_challenges")).toEqual(["t-364-expired", "t-365-expired", "t-new", "t-old-expires-now", "t-old-works"]);
  });
});

describe("what stays", () => {
  it("every other table, however old, and somebody whose sign-in is old but still works", async () => {
    const key = await world.call("POST", `/v1/organizations/${orgPublic(ORG)}/api-keys`, world.owner, { label: "Key", role: "admin" });
    expect(key.status).toBe(201);
    world.rows(`UPDATE identity_users SET created_at = ?, updated_at = ?`, ago(800 * DAY), ago(800 * DAY));
    world.rows(`UPDATE identity_api_keys SET created_at = ?, expires_at = ?`, ago(800 * DAY), ago(400 * DAY));
    world.rows(`UPDATE identity_service_principals SET created_at = ?`, ago(800 * DAY));
    world.rows(`UPDATE events_event_log SET occurred_at = ?`, ago(800 * DAY));
    world.rows(`UPDATE events_audit_entries SET occurred_at = ?`, ago(800 * DAY));
    const bea = await world.signIn(EMAIL[BUILDER]!);
    world.rows(`UPDATE identity_sessions SET created_at = ?, last_seen_at = ?`, ago(400 * DAY), ago(400 * DAY));
    world.rows(`UPDATE identity_security_events SET occurred_at = ?`, ago(400 * DAY));
    world.rows(`UPDATE identity_login_challenges SET created_at = ?, expires_at = ?`, ago(400 * DAY), ago(400 * DAY));

    const cleared = ["identity_security_events", "identity_login_challenges"];
    const tables = world.rows(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).map((r) => String(r.name));
    const kept = () => Object.fromEntries(tables.filter((t) => !cleared.includes(t)).map((t) => [t, world.rows(`SELECT * FROM "${t}"`)]));
    const before = kept();
    for (const table of ["identity_users", "identity_api_keys", "identity_service_principals", "identity_sessions", "events_event_log", "events_audit_entries"]) expect([table, before[table]!.length > 0]).toEqual([table, true]);

    const { deleted, failed } = await run();
    expect(failed).toEqual([]);
    expect(deleted.identity_sessions).toBe(0);
    expect(deleted.identity_security_events).toBeGreaterThan(0);
    expect(deleted.identity_login_challenges).toBeGreaterThan(0);
    expect(kept()).toEqual(before);
    for (const table of cleared) expect(world.rows(`SELECT * FROM ${table}`)).toEqual([]);
    for (const token of [world.owner, bea]) expect((await world.call("GET", "/v1/auth/session", token)).status).toBe(200);
  });
});

describe("a run", () => {
  const many = (count: number, createdDaysAgo: number) =>
    world.rows(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO identity_security_events (id, event_type, outcome, occurred_at) SELECT 'n-' || ? || '-' || i, 'session.created', 'success', ? FROM n`,
      count, createdDaysAgo, ago(createdDaysAgo * DAY),
    );
  const left = () => world.rows(`SELECT count(*) AS n FROM identity_security_events WHERE id LIKE 'n-%' OR id LIKE 't-%'`)[0]!.n;

  it("stops at its limit, the oldest gone first, and the next one takes the rest", async () => {
    const most = DELETE_BATCH * DELETE_MAX_BATCHES;
    expect(most).toBe(20_000);
    many(5, 366);
    many(most, 500);
    session("t-old", ago(366 * DAY), ago(336 * DAY));
    expect((await run()).deleted).toEqual({ ...NOTHING, identity_security_events: most, identity_sessions: 1 });
    expect(world.rows(`SELECT DISTINCT occurred_at FROM identity_security_events WHERE id LIKE 'n-%'`)).toEqual([{ occurred_at: ago(366 * DAY) }]);
    expect((await run()).deleted).toEqual({ ...NOTHING, identity_security_events: 5 });
    expect(left()).toBe(0);
  });

  it("goes on past a full batch", async () => {
    many(DELETE_BATCH + 1, 400);
    expect((await run()).deleted.identity_security_events).toBe(DELETE_BATCH + 1);
  });

  it("takes the oldest first and no more than its limit, from every table", async () => {
    const repo = createSignInHistoryRepository(createSqlExecutor(world.env.PLATFORM_DB!));
    const batch = { before: new Date(now.getTime() - 365 * DAY), now, limit: 2 };
    for (const [id, days] of [["t-b", 500], ["t-d", 366], ["t-a", 600], ["t-c", 400]] as const) {
      event(id, ago(days * DAY));
      session(id, ago(days * DAY), ago((days - 30) * DAY));
      code(id, ago(days * DAY), ago(days * DAY - 10 * MINUTE));
    }
    for (const table of SIGN_IN_HISTORY_TABLES) {
      expect(await repo.deleteBatch(table, batch)).toEqual({ ok: true, value: 2 });
      expect(ids(table)).toEqual(["t-c", "t-d"]);
    }
  });

  it("counts what went before a table failed", async () => {
    many(DELETE_BATCH + 1, 400);
    let deletes = 0;
    world.breakSql = { test: (sql: string) => sql.includes("DELETE FROM identity_security_events") && ++deletes === 2 } as unknown as RegExp;
    expect(await run()).toEqual({ deleted: { ...NOTHING, identity_security_events: DELETE_BATCH }, failed: ["identity_security_events"] });
    expect(left()).toBe(1);
  });

  it("goes on with the other tables when one fails, whichever it is", async () => {
    const tables = ["identity_security_events", "identity_sessions", "identity_login_challenges"] as const;
    for (const broken of tables) {
      event("t-1", ago(366 * DAY));
      session("t-1", ago(366 * DAY), ago(336 * DAY));
      code("t-1", ago(366 * DAY), ago(366 * DAY));
      world.breakSql = new RegExp(`DELETE FROM ${broken}`);
      logged.length = 0;
      await expect(cron()).rejects.toThrow("could not be deleted");
      world.breakSql = null;
      expect(logged).toEqual([`error ${JSON.stringify({ level: "error", msg: "identity.sign_in_history", deleted: { ...NOTHING, ...Object.fromEntries(tables.filter((t) => t !== broken).map((t) => [t, 1])) }, failed: [broken] })}`]);
      expect(ids(broken)).toEqual(["t-1"]);
      expect((await run()).deleted).toEqual({ ...NOTHING, [broken]: 1 });
    }
  });

  it("writes its counts and nothing about anyone, also when nothing was old enough", async () => {
    await cron();
    event("t-1", ago(366 * DAY));
    await cron();
    expect(logged).toEqual([
      `log ${JSON.stringify({ level: "info", msg: "identity.sign_in_history", deleted: NOTHING, failed: [] })}`,
      `log ${JSON.stringify({ level: "info", msg: "identity.sign_in_history", deleted: { ...NOTHING, identity_security_events: 1 }, failed: [] })}`,
    ]);
  });

  it("fails loudly without a database", async () => {
    await expect(deleteOldSignInHistory({ ENVIRONMENT: "test" } as never, now)).rejects.toThrow("PLATFORM_DB");
  });
});
