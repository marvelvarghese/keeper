import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { createIdentityRepository } from "@saas/db/identity";
import { createMembershipRepository } from "@saas/db/membership";
import { createProjectsRepository } from "@saas/db/projects";
import { createMeteringRepository } from "@saas/db/metering";
import { createWebhookRepository } from "@saas/db/webhooks";
import { createEventsRepository } from "@saas/db/events";
import { asUuid } from "@saas/db";
import { D1ApiAdapter } from "@saas/db/runner";

// The runner's own statement splitter — the same one that will feed D1 over
// the REST API — so this suite exercises the production path, not a copy.
const splitStatements = D1ApiAdapter.splitStatements;

// The migrations and the repositories are checked against a REAL SQLite engine
// here, not a mock. Every other repository suite in this package stubs the
// executor and asserts the SQL text — necessary, but blind to whether SQLite
// would accept that text. This suite closes that gap: D1 is SQLite, so a
// statement `node:sqlite` parses and runs is a statement D1 runs.

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

function migrationDirs(): string[] {
  return readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
}

/** A D1 binding backed by an in-memory SQLite database. */
function d1Over(db: DatabaseSync): D1Binding {
  return {
    prepare(query: string) {
      let bound: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bound = values;
          return statement;
        },
        all<T>() {
          const prepared = db.prepare(query);
          const rows = prepared.all(...(bound as never[])) as T[];
          return Promise.resolve({ results: rows, success: true });
        },
      };
      return statement;
    },
    // D1's batch is one implicit transaction: every statement applies or none
    // does. Mirrored with a real SQLite transaction, so the suite proves the
    // rollback rather than assuming it.
    async batch(statements: Array<{ all(): Promise<unknown> }>) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Binding;
}

function migratedDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const dir of migrationDirs()) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    for (const statement of splitStatements(sql)) db.exec(statement);
  }
  return db;
}

describe("migrations against a real SQLite engine", () => {
  it("apply cleanly in manifest order", () => {
    expect(() => migratedDatabase()).not.toThrow();
  });

  it("are idempotent — a second application changes nothing", () => {
    const db = migratedDatabase();
    for (const dir of migrationDirs()) {
      const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
      for (const statement of splitStatements(sql)) {
        try {
          db.exec(statement);
        } catch (err) {
          // SQLite has no `ADD COLUMN IF NOT EXISTS`; the runner's applied
          // ledger is what stops a column add from running twice. Every other
          // statement must be re-runnable on its own.
          expect(String(err)).toMatch(/duplicate column name/i);
        }
      }
    }
    db.close();
  });

  it("create every table the repositories address, with no schema prefixes left", () => {
    const db = migratedDatabase();
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((r) => r.name);

    expect(tables).toContain("identity_users");
    expect(tables).toContain("membership_organizations");
    expect(tables).toContain("_migrations_applied");
    // A dot in a table name would mean a Postgres schema survived the port.
    for (const name of tables) expect(name).not.toContain(".");
    db.close();
  });

  it("default timestamps to a parseable ISO-8601 instant", () => {
    // Postgres `now()` became a strftime format string; if that format were
    // wrong, `new Date(row.created_at)` in every row mapper would yield
    // Invalid Date — silently, and only at runtime.
    const db = migratedDatabase();
    db.exec(
      `INSERT INTO identity_users (id, email, email_lower) VALUES ('u1', 'a@b.c', 'a@b.c')`,
    );
    const row = db.prepare("SELECT created_at FROM identity_users").get() as {
      created_at: string;
    };
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Number.isNaN(new Date(row.created_at).getTime())).toBe(false);
    db.close();
  });
});

describe("repositories against a real SQLite engine", () => {
  let db: DatabaseSync;
  let executor: ReturnType<typeof createSqlExecutor>;

  beforeEach(() => {
    db = migratedDatabase();
    executor = createSqlExecutor(d1Over(db));
  });

  afterEach(() => {
    db.close();
  });

  it("round-trips a user through create and read", async () => {
    const repo = createIdentityRepository(executor);
    const created = await repo.createUser({
      id: "11111111-1111-4111-8111-111111111111",
      email: "Ada@Example.com",
      emailLower: "ada@example.com",
      displayName: "Ada",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.email).toBe("Ada@Example.com");
    expect(created.value.createdAt.toISOString()).toBe("2026-01-01T00:00:00.000Z");

    const found = await repo.getUserByEmail("ada@example.com");
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value.id).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("maps a real unique-constraint failure to a conflict result", async () => {
    // The dialect's own error, raised by the engine — not a hand-written
    // fixture. This is what makes isUniqueViolation's pattern trustworthy.
    const repo = createIdentityRepository(executor);
    const input = {
      id: "22222222-2222-4222-8222-222222222222",
      email: "dup@example.com",
      emailLower: "dup@example.com",
      displayName: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    expect((await repo.createUser(input)).ok).toBe(true);

    const again = await repo.createUser({
      ...input,
      id: "33333333-3333-4333-8333-333333333333",
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.kind).toBe("conflict");
  });

  it("round-trips an organization and its slug lookup", async () => {
    const repo = createMembershipRepository(executor);
    const created = await repo.createOrganization({
      id: "44444444-4444-4444-8444-444444444444",
      name: "Acme",
      slug: "acme",
      slugLower: "acme",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(created.ok).toBe(true);

    const bySlug = await repo.getOrganizationBySlug("acme");
    expect(bySlug.ok).toBe(true);
    if (bySlug.ok) expect(bySlug.value.name).toBe("Acme");
  });

  it("counts through the un-cast COUNT(*) the port left behind", async () => {
    // `COUNT(*)::bigint` was a Postgres cast; SQLite rejects it. This asserts
    // the replacement still returns a usable number through the mapper — the
    // value quota enforcement reads before allowing another project.
    const orgId = asUuid("55555555-5555-4555-8555-555555555555");
    const projects = createProjectsRepository(executor);

    const empty = await projects.countActiveProjects(orgId);
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.value).toBe(0);

    const created = await projects.createProject({
      id: asUuid("66666666-6666-4666-8666-666666666666"),
      orgId,
      name: "First",
      slug: "first",
      slugLower: "first",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(created.ok).toBe(true);

    const counted = await projects.countActiveProjects(orgId);
    expect(counted.ok).toBe(true);
    if (counted.ok) expect(counted.value).toBe(1);
  });
});

// The three queries the port rewrote most, run for real. Each replaced a
// Postgres construct SQLite does not have (date_trunc, md5, INTERVAL, a
// timestamptz cast), and each is a place where a mock executor would happily
// assert the text of SQL that the engine rejects.
describe("the rewritten queries, against a real SQLite engine", () => {
  let db: DatabaseSync;
  let executor: ReturnType<typeof createSqlExecutor>;

  beforeEach(() => {
    db = migratedDatabase();
    executor = createSqlExecutor(d1Over(db));
  });

  afterEach(() => {
    db.close();
  });

  it("materializes usage rollups: strftime buckets, a key-derived id, and an upsert", async () => {
    const repo = createMeteringRepository(executor);
    const orgId = "org-roll";

    // Two records in the same hour, one in the next: the aggregation must fold
    // the first two together and keep the third separate.
    const at = async (iso: string, key: string, quantity: number) => {
      const r = await repo.recordUsage({
        id: `usage-${key}`,
        orgId,
        metric: "api_requests",
        quantity,
        idempotencyKey: key,
        recordedAt: new Date(iso),
      });
      expect(r.ok).toBe(true);
    };
    await at("2026-03-15T11:10:00.000Z", "a", 3);
    await at("2026-03-15T11:50:00.000Z", "b", 4);
    await at("2026-03-15T12:05:00.000Z", "c", 5);

    const first = await repo.materializeUsageRollups({
      bucketType: "hour",
      start: new Date("2026-03-15T11:00:00.000Z"),
      end: new Date("2026-03-15T13:00:00.000Z"),
    });
    expect(first.ok).toBe(true);

    const rows = db
      .prepare(
        "SELECT bucket_start, quantity, record_count FROM metering_usage_rollups ORDER BY bucket_start",
      )
      .all() as { bucket_start: string; quantity: number; record_count: number }[];
    expect(rows).toEqual([
      { bucket_start: "2026-03-15T11:00:00.000Z", quantity: 7, record_count: 2 },
      { bucket_start: "2026-03-15T12:00:00.000Z", quantity: 5, record_count: 1 },
    ]);

    // Re-materializing the same window must UPDATE, never duplicate — the
    // ON CONFLICT target has to match the unique index expression for expression.
    const again = await repo.materializeUsageRollups({
      bucketType: "hour",
      start: new Date("2026-03-15T11:00:00.000Z"),
      end: new Date("2026-03-15T13:00:00.000Z"),
    });
    expect(again.ok).toBe(true);
    const count = db.prepare("SELECT COUNT(*) AS n FROM metering_usage_rollups").get() as {
      n: number;
    };
    expect(count.n).toBe(2);
  });

  it("rotates a webhook secret with a grace window computed by strftime", async () => {
    const repo = createWebhookRepository(executor);
    const orgId = asUuid("77777777-7777-4777-8777-777777777777");
    const endpointId = "wep_rotate";

    const created = await repo.createEndpoint({
      id: endpointId,
      orgId,
      url: "https://example.test/hook",
      secretCiphertext: "envelope-v1",
    });
    expect(created.ok).toBe(true);

    const rotated = await repo.rotateEndpointSecret(orgId, endpointId, {
      secretCiphertext: "envelope-v2",
      gracePeriodSeconds: 3600,
    });
    expect(rotated.ok).toBe(true);

    const row = db
      .prepare(
        `SELECT previous_secret_ciphertext, previous_secret_version, previous_secret_expires_at
         FROM webhooks_webhook_endpoints WHERE id = ?`,
      )
      .get(endpointId) as {
      previous_secret_ciphertext: string;
      previous_secret_version: number;
      previous_secret_expires_at: string;
    };
    expect(row.previous_secret_ciphertext).toBe("envelope-v1");
    expect(row.previous_secret_version).toBe(1);
    // The INTERVAL literal became a strftime modifier; if the modifier were
    // malformed SQLite returns NULL rather than failing, so assert the shape.
    expect(row.previous_secret_expires_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
    expect(new Date(row.previous_secret_expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  it("counts a delivery failure streak past the epoch fallback", async () => {
    // The fallback used a `'1970-01-01'::timestamptz` cast; with no prior
    // success the whole count depends on it comparing sanely against the
    // ISO-8601 text the rest of the schema stores.
    const repo = createWebhookRepository(executor);
    const orgId = asUuid("88888888-8888-4888-8888-888888888888");
    const streak = await repo.countConsecutiveEndpointFailures(orgId, "wep_none");
    expect(streak.ok).toBe(true);
    if (streak.ok) expect(streak.value).toBe(0);
  });

  it("KU-3: matches page.* and *, and gives a project's subscription that project's events only", async () => {
    const repo = createWebhookRepository(executor);
    const orgId = asUuid("99999999-9999-4999-8999-999999999999");
    const project = asUuid("99999999-9999-4999-8999-000000000001");
    await repo.createEndpoint({ id: "wep_match", orgId, url: "https://example.com/hook" });
    const add = (id: string, eventType: string, projectId?: typeof project) =>
      repo.createSubscription({ id, orgId, endpointId: "wep_match", eventType, ...(projectId ? { projectId } : {}) });
    for (const [id, type] of [["s_exact", "page.created"], ["s_area", "page.*"], ["s_all", "*"], ["s_other", "comment.*"]] as const) {
      expect((await add(id, type)).ok).toBe(true);
    }
    expect((await add("s_project", "project.*", project)).ok).toBe(true);
    const ids = async (type: string, projectId?: string) => {
      const r = await repo.findMatchingSubscriptions(orgId, type, projectId);
      return r.ok ? r.value.map((s) => s.id).sort() : r;
    };
    expect(await ids("page.created")).toEqual(["s_all", "s_area", "s_exact"]);
    expect(await ids("page.access.reclaimed")).toEqual(["s_all", "s_area"]);
    expect(await ids("pages.created")).toEqual(["s_all"]);
    expect(await ids("project.updated")).toEqual(["s_all"]);
    expect(await ids("project.updated", project)).toEqual(["s_all", "s_project"]);
  });
});

// The three writes a first sign-in and a first invite make. Each was ported
// from Postgres as one statement built on data-modifying CTEs (`WITH x AS
// (INSERT … RETURNING *)`) and `row_to_json`, neither of which SQLite has, so
// on D1 every one of them failed: onboarding answered "Failed to create
// organization" for every product built from this baseline. The stubbed-
// executor suites asserted the SQL text and could not see it.
describe("the writes onboarding makes, against a real SQLite engine", () => {
  let db: DatabaseSync;
  let executor: ReturnType<typeof createSqlExecutor>;
  const at = new Date("2026-01-01T00:00:00.000Z");
  const orgId = asUuid("55555555-5555-4555-8555-555555555555");

  beforeEach(() => {
    db = migratedDatabase();
    executor = createSqlExecutor(d1Over(db));
  });

  afterEach(() => {
    db.close();
  });

  function bootstrapInput(id: string, slug: string, memberId: string, roleId: string) {
    const org = asUuid(id);
    return {
      org: { id: org, name: slug, slug, slugLower: slug, createdAt: at },
      member: { id: memberId, orgId: org, subjectId: "usr_owner", subjectType: "user", createdAt: at },
      roleAssignment: {
        id: roleId, orgId: org, subjectId: "usr_owner", subjectType: "user",
        role: "owner", scopeKind: "organization", scopeRef: null, createdAt: at,
      },
    };
  }

  function count(table: string): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  }

  it("bootstraps an organization with its owner member and role", async () => {
    const repo = createMembershipRepository(executor);
    const result = await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.org.slug).toBe("acme");
    expect(result.value.org.createdAt.toISOString()).toBe(at.toISOString());
    expect(result.value.member.subjectId).toBe("usr_owner");
    expect(result.value.roleAssignment.role).toBe("owner");
    expect(count("membership_organization_members")).toBe(1);
    expect(count("membership_role_assignments")).toBe(1);
  });

  it("answers a taken slug with a conflict and leaves no orphan member or role", async () => {
    const repo = createMembershipRepository(executor);
    const first = await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    );
    expect(first.ok).toBe(true);

    const again = await repo.bootstrapOrganization(
      bootstrapInput("88888888-8888-4888-8888-888888888888", "acme", "99999999-9999-4999-8999-999999999999", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    );
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.kind).toBe("conflict");
    expect(count("membership_organizations")).toBe(1);
    expect(count("membership_organization_members")).toBe(1);
    expect(count("membership_role_assignments")).toBe(1);
  });

  it("appends an event and its audit entry together", async () => {
    const repo = createEventsRepository(executor);
    const result = await repo.appendEventWithAudit({
      event: {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        type: "organization.created", version: 1, source: "membership-worker", occurredAt: at,
        actorType: "user", actorId: "usr_owner", orgId,
        subjectKind: "organization", subjectId: orgId, subjectName: "acme",
        requestId: "req_test", payload: { name: "acme" },
      },
      audit: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", category: "membership", description: "Organization created" },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.event.type).toBe("organization.created");
    expect(result.value.event.payload).toEqual({ name: "acme" });
    expect(result.value.audit.eventId).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    expect(result.value.audit.category).toBe("membership");
    expect(count("events_event_log")).toBe(1);
    expect(count("events_audit_entries")).toBe(1);

    const replay = await repo.appendEventWithAudit({
      event: {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        type: "organization.created", version: 1, source: "membership-worker", occurredAt: at,
        actorType: "user", actorId: "usr_owner", orgId,
        subjectKind: "organization", subjectId: orgId, requestId: "req_test", payload: {},
      },
      audit: { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
    });
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.error.kind).toBe("conflict");
    expect(count("events_audit_entries")).toBe(1);
  });

  it("accepts an invitation into a member and its role, once", async () => {
    const repo = createMembershipRepository(executor);
    expect((await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    )).ok).toBe(true);
    const invited = await repo.createInvitation({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", orgId, email: "Bo@Example.com", emailLower: "bo@example.com",
      role: "builder", tokenHash: "hash-1", invitedBy: "usr_owner",
      expiresAt: new Date("2026-02-01T00:00:00.000Z"), createdAt: at,
    });
    expect(invited.ok).toBe(true);

    const input = {
      tokenHash: "hash-1", orgId, emailLower: "bo@example.com",
      memberId: "ffffffff-ffff-4fff-8fff-ffffffffffff", roleAssignmentId: "12121212-1212-4212-8212-121212121212",
      subjectId: "usr_bo", subjectType: "user", acceptedAt: new Date("2026-01-02T00:00:00.000Z"),
    };
    const accepted = await repo.acceptInvitation(input);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.value.invitation.status).toBe("accepted");
    expect(accepted.value.member.subjectId).toBe("usr_bo");
    expect(accepted.value.roleAssignment.role).toBe("builder");
    expect(count("membership_organization_members")).toBe(2);

    const twice = await repo.acceptInvitation({
      ...input, memberId: "13131313-1313-4313-8313-131313131313", roleAssignmentId: "14141414-1414-4414-8414-141414141414",
    });
    expect(twice.ok).toBe(false);
    expect(count("membership_organization_members")).toBe(2);
    expect(count("membership_role_assignments")).toBe(2);
  });

  // KP-6: the reads and the one write the workspace basics added.

  it("renames an organization and leaves its slug alone", async () => {
    const repo = createMembershipRepository(executor);
    expect((await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    )).ok).toBe(true);

    const later = new Date("2026-01-03T00:00:00.000Z");
    const renamed = await repo.updateOrganizationName(orgId, "Acme & Sons", later);
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.value.name).toBe("Acme & Sons");
    expect(renamed.value.slug).toBe("acme");
    expect(renamed.value.updatedAt.toISOString()).toBe(later.toISOString());
    expect(renamed.value.createdAt.toISOString()).toBe(at.toISOString());

    const missing = await repo.updateOrganizationName(asUuid("88888888-8888-4888-8888-888888888888"), "x", later);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.kind).toBe("not_found");
  });

  it("reads one subject's organization-wide roles across organizations", async () => {
    const repo = createMembershipRepository(executor);
    const other = asUuid("88888888-8888-4888-8888-888888888888");
    const third = asUuid("abababab-abab-4bab-8bab-abababababab");
    expect((await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    )).ok).toBe(true);
    expect((await repo.bootstrapOrganization(
      bootstrapInput(other, "beta", "99999999-9999-4999-8999-999999999999", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    )).ok).toBe(true);
    // A project-scoped role and a revoked one are not "the role in the organization".
    expect((await repo.createRoleAssignment({
      id: "15151515-1515-4515-8515-151515151515", orgId: other, subjectId: "usr_owner", subjectType: "user",
      role: "project_admin", scopeKind: "project", scopeRef: "prj_1", createdAt: at,
    })).ok).toBe(true);
    expect((await repo.revokeRoleAssignment(other, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", at)).ok).toBe(true);

    const roles = await repo.listOrganizationRolesForSubject("usr_owner", [orgId, other, third]);
    expect(roles.ok).toBe(true);
    if (!roles.ok) return;
    expect(roles.value.get(orgId)?.map((r) => r.role)).toEqual(["owner"]);
    expect(roles.value.get(other)).toEqual([]);
    expect(roles.value.get(third)).toEqual([]);

    const nobody = await repo.listOrganizationRolesForSubject("usr_stranger", [orgId]);
    expect(nobody.ok).toBe(true);
    if (nobody.ok) expect(nobody.value.get(orgId)).toEqual([]);
  });

  it("finds a subject's active member row, and not a removed one", async () => {
    const repo = createMembershipRepository(executor);
    expect((await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    )).ok).toBe(true);

    const found = await repo.getActiveMemberBySubject(orgId, "usr_owner");
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value.id).toBe("66666666-6666-4666-8666-666666666666");

    expect((await repo.removeMember(orgId, "66666666-6666-4666-8666-666666666666", at)).ok).toBe(true);
    const gone = await repo.getActiveMemberBySubject(orgId, "usr_owner");
    expect(gone.ok).toBe(false);
    if (!gone.ok) expect(gone.error.kind).toBe("not_found");
  });

  it("finds an invitation by its token hash in any state", async () => {
    const repo = createMembershipRepository(executor);
    expect((await repo.bootstrapOrganization(
      bootstrapInput(orgId, "acme", "66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"),
    )).ok).toBe(true);
    expect((await repo.createInvitation({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", orgId, email: "Bo@Example.com", emailLower: "bo@example.com",
      role: "builder", tokenHash: "hash-1", invitedBy: "usr_owner",
      expiresAt: new Date("2026-02-01T00:00:00.000Z"), createdAt: at,
    })).ok).toBe(true);

    const pending = await repo.findInvitationByTokenHash("hash-1");
    expect(pending.ok).toBe(true);
    if (pending.ok) expect(pending.value.status).toBe("pending");

    expect((await repo.revokeInvitation(orgId, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", at)).ok).toBe(true);
    // getInvitationByTokenHash folds the state into an error; this one returns the row.
    const revoked = await repo.findInvitationByTokenHash("hash-1");
    expect(revoked.ok).toBe(true);
    if (revoked.ok) {
      expect(revoked.value.status).toBe("revoked");
      expect(revoked.value.revokedAt).not.toBeNull();
    }
    // The row never carries the hash it was found by.
    if (revoked.ok) expect(JSON.stringify(revoked.value)).not.toContain("hash-1");

    const unknown = await repo.findInvitationByTokenHash("hash-2");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.kind).toBe("not_found");
  });

  it("reads several users by id in one query", async () => {
    const repo = createIdentityRepository(executor);
    const ada = "11111111-1111-4111-8111-111111111111";
    const bo = "22222222-2222-4222-8222-222222222222";
    expect((await repo.createUser({ id: ada, email: "Ada@Example.com", emailLower: "ada@example.com", displayName: "Ada", createdAt: at })).ok).toBe(true);
    expect((await repo.createUser({ id: bo, email: "bo@example.com", emailLower: "bo@example.com", displayName: null, createdAt: at })).ok).toBe(true);

    const users = await repo.getUsersByIds([bo, "33333333-3333-4333-8333-333333333333", ada]);
    expect(users.ok).toBe(true);
    if (!users.ok) return;
    expect(users.value.map((u) => u.id).sort()).toEqual([ada, bo]);
    expect(users.value.find((u) => u.id === ada)?.displayName).toBe("Ada");
    expect(users.value.find((u) => u.id === bo)?.displayName).toBeNull();

    const none = await repo.getUsersByIds([]);
    expect(none.ok).toBe(true);
    if (none.ok) expect(none.value).toEqual([]);
  });
});

// D1 refuses a statement binding more than 100 parameters; node:sqlite allows
// far more, so the binding below enforces D1's limit and records the count of
// every statement. A page of 100 workspaces plus the subject is 101.
describe("IN-list reads stay under D1's 100-parameter limit", () => {
  const D1_LIMIT = 100;
  let db: DatabaseSync;
  let executor: ReturnType<typeof createSqlExecutor>;
  let bindCounts: number[];
  const at = new Date("2026-01-01T00:00:00.000Z");

  function d1WithLimit(inner: D1Binding): D1Binding {
    return {
      prepare(query: string) {
        const statement = inner.prepare(query);
        const wrapped = {
          bind(...values: unknown[]) {
            bindCounts.push(values.length);
            if (values.length > D1_LIMIT) throw new Error("D1_ERROR: too many SQL variables");
            statement.bind(...values);
            return wrapped;
          },
          all<T>() {
            return statement.all<T>();
          },
        };
        return wrapped;
      },
      batch: (statements: Parameters<NonNullable<D1Binding["batch"]>>[0]) => inner.batch!(statements),
    } as unknown as D1Binding;
  }

  const id = (n: number, tag: string) =>
    `${n.toString(16).padStart(8, "0")}-${tag}-4000-8000-000000000000`;
  const ids = (tag: string) => Array.from({ length: 250 }, (_, n) => id(n + 1, tag));

  beforeEach(() => {
    db = migratedDatabase();
    bindCounts = [];
    executor = createSqlExecutor(d1WithLimit(d1Over(db)));
  });

  afterEach(() => {
    db.close();
  });

  it("reads one subject's roles across 250 organizations", async () => {
    const repo = createMembershipRepository(executor);
    const orgIds = ids("0001");
    for (const [n, org] of orgIds.entries()) {
      const result = await repo.bootstrapOrganization({
        org: { id: asUuid(org), name: `w${String(n)}`, slug: `w${String(n)}`, slugLower: `w${String(n)}`, createdAt: at },
        member: { id: id(n + 1, "0002"), orgId: asUuid(org), subjectId: "usr_owner", subjectType: "user", createdAt: at },
        roleAssignment: {
          id: id(n + 1, "0003"), orgId: asUuid(org), subjectId: "usr_owner", subjectType: "user",
          role: "owner", scopeKind: "organization", scopeRef: null, createdAt: at,
        },
      });
      expect(result.ok).toBe(true);
    }
    bindCounts = [];

    const roles = await repo.listOrganizationRolesForSubject("usr_owner", orgIds.map((o) => asUuid(o)));
    expect(roles.ok).toBe(true);
    if (!roles.ok) return;
    expect(roles.value.size).toBe(250);
    for (const org of orgIds) expect(roles.value.get(asUuid(org))?.map((r) => r.role)).toEqual(["owner"]);
    expect(bindCounts.length).toBeGreaterThan(1);
    expect(Math.max(...bindCounts)).toBeLessThanOrEqual(D1_LIMIT);
  });

  it("reads 250 subjects' role assignments in one organization", async () => {
    const repo = createMembershipRepository(executor);
    const orgId = asUuid(id(1, "0001"));
    expect((await repo.bootstrapOrganization({
      org: { id: orgId, name: "acme", slug: "acme", slugLower: "acme", createdAt: at },
      member: { id: id(1, "0002"), orgId, subjectId: "usr_owner", subjectType: "user", createdAt: at },
      roleAssignment: {
        id: id(1, "0003"), orgId, subjectId: "usr_owner", subjectType: "user",
        role: "owner", scopeKind: "organization", scopeRef: null, createdAt: at,
      },
    })).ok).toBe(true);
    const subjects = Array.from({ length: 250 }, (_, n) => `usr_${String(n)}`);
    for (const [n, subjectId] of subjects.entries()) {
      expect((await repo.createRoleAssignment({
        id: id(n + 1, "0004"), orgId, subjectId, subjectType: "user",
        role: "builder", scopeKind: "organization", scopeRef: null, createdAt: at,
      })).ok).toBe(true);
    }
    bindCounts = [];

    const result = await repo.listRoleAssignmentsForSubjects!(orgId, subjects);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.size).toBe(250);
    for (const subjectId of subjects) {
      expect(result.value.get(subjectId)?.map((r) => r.role)).toEqual(["builder"]);
    }
    expect(bindCounts.length).toBeGreaterThan(1);
    expect(Math.max(...bindCounts)).toBeLessThanOrEqual(D1_LIMIT);
  });

  it("reads 250 users by id", async () => {
    const repo = createIdentityRepository(executor);
    const userIds = ids("0005");
    for (const [n, userId] of userIds.entries()) {
      expect((await repo.createUser({
        id: userId, email: `u${String(n)}@example.com`, emailLower: `u${String(n)}@example.com`,
        displayName: null, createdAt: at,
      })).ok).toBe(true);
    }
    bindCounts = [];

    // A duplicate id does not return its row twice.
    const users = await repo.getUsersByIds([...userIds, userIds[0]!]);
    expect(users.ok).toBe(true);
    if (!users.ok) return;
    expect(users.value.map((u) => u.id).sort()).toEqual([...userIds].sort());
    expect(bindCounts.length).toBeGreaterThan(1);
    expect(Math.max(...bindCounts)).toBeLessThanOrEqual(D1_LIMIT);
  });
});
