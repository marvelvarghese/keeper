// KG-15: a member's read-only Google Calendar.
//
// The real router, handlers and repository run against node:sqlite with every
// migration applied (as tests/meetings-worker does); Google is a fake `fetch`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GOOGLE_CALENDAR_SCOPE } from "@saas/contracts/calendar";
import type { D1Binding } from "@saas/db/d1";
import { D1ApiAdapter } from "@saas/db/runner";
import type { Env } from "@integrations-worker/env";
import { route } from "@integrations-worker/router";
import { buildGoogleAuthorizeUrl, mapGoogleEvent } from "@integrations-worker/calendar/google";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(__dirname, "../../..", "packages/db/src/migrations");

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_PUBLIC = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
const OTHER_ORG_PUBLIC = "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
const ADA = "usr_00000000000000000000000000000001";
const BEN = "usr_00000000000000000000000000000002";
const MEMBERS: Record<string, string[]> = { [ADA]: [ORG], [BEN]: [ORG] };

// ── node:sqlite as D1 ───────────────────────────────────────

// This package's @types/node predates node:sqlite: the module is loaded by a
// variable specifier and typed by what the test uses.
interface SqliteStatement {
  all(...values: never[]): unknown[];
  get(...values: never[]): unknown;
}
interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}
const SQLITE = "node:sqlite";
const { DatabaseSync } = (await import(SQLITE)) as { DatabaseSync: new (path: string) => DatabaseSync };

function database(): { db: DatabaseSync; binding: D1Binding } {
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

function fetcher(handle: (req: Request) => Promise<Response>): Fetcher {
  return {
    fetch: (input: unknown, init?: RequestInit) => handle(input instanceof Request ? input : new Request(String(input), init)),
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

const membership = fetcher(async (req) => {
  const { subject, orgId } = (await req.json()) as { subject: { id: string }; orgId: string };
  const memberships = (MEMBERS[subject.id] ?? []).includes(orgId)
    ? [{ kind: "role_assignment", role: "builder", scope: { kind: "organization", orgId } }]
    : [];
  return Response.json({ data: { memberships } });
});
const policy = fetcher(async () => Response.json({ data: { allow: false } }));

function env(binding: D1Binding, overrides: Partial<Env> = {}): Env {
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
    ...overrides,
  };
}

function call(e: Env, method: string, path: string, actor: string | null = ADA, subjectType = "user"): Promise<Response> {
  const headers: Record<string, string> = {};
  if (actor) {
    headers["x-actor-subject-id"] = actor;
    headers["x-actor-subject-type"] = subjectType;
  }
  return route(new Request(`https://integrations.internal${path}`, { method, headers }), e);
}

// ── A fake Google ───────────────────────────────────────────

interface GoogleFake {
  calls: { url: string; body: string; auth: string | null }[];
  grant: { scope: string; refresh: boolean; error?: string };
  refresh: "ok" | "revoked";
  events: unknown[];
  eventsStatus: number;
}

function fakeGoogle(): GoogleFake {
  const fake: GoogleFake = {
    calls: [],
    grant: { scope: GOOGLE_CALENDAR_SCOPE, refresh: true },
    refresh: "ok",
    events: [],
    eventsStatus: 200,
  };
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = typeof init?.body === "string" ? init.body : "";
    const headers = new Headers(init?.headers);
    fake.calls.push({ url, body, auth: headers.get("authorization") });
    if (url === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        if (fake.grant.error) return Response.json({ error: fake.grant.error }, { status: 400 });
        return Response.json({
          access_token: "access-1",
          expires_in: 3599,
          scope: fake.grant.scope,
          ...(fake.grant.refresh ? { refresh_token: "refresh-1" } : {}),
        });
      }
      if (fake.refresh === "revoked") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "access-2", expires_in: 3599, scope: GOOGLE_CALENDAR_SCOPE });
    }
    if (url === "https://oauth2.googleapis.com/revoke") return new Response(null, { status: 200 });
    if (url.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events")) {
      if (fake.eventsStatus !== 200) return new Response("{}", { status: fake.eventsStatus });
      return Response.json({ summary: "ada@example.com", items: fake.events });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return fake;
}

/** Connect, then follow Google back to the callback with `code`. */
async function connectAs(e: Env, actor = ADA, query = "code=the-code"): Promise<Response> {
  const started = await call(e, "POST", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google/connect`, actor);
  expect(started.status).toBe(201);
  const { data } = (await started.json()) as { data: { authorizeUrl: string } };
  const state = new URL(data.authorizeUrl).searchParams.get("state")!;
  return call(e, "GET", `/ingress/calendar/google/callback?${query}&state=${encodeURIComponent(state)}`, null);
}

// ── Tests ───────────────────────────────────────────────────

describe("KG-15 Google Calendar", () => {
  let db: DatabaseSync;
  let e: Env;
  let google: GoogleFake;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    const made = database();
    db = made.db;
    e = env(made.binding);
    google = fakeGoogle();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    db.close();
  });

  it("asks Google for the read-only events scope and nothing else, with offline access", () => {
    const url = new URL(buildGoogleAuthorizeUrl({ clientId: "c", redirectUri: "https://x/cb" }, "s"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events.readonly");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("include_granted_scopes")).toBe("false");
  });

  it("connects: the refresh token is stored encrypted, never in plain text", async () => {
    const res = await connectAs(e);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Calendar connected");

    const row = db.prepare("SELECT * FROM integrations_calendar_accounts").get() as Record<string, string | null>;
    expect(row.status).toBe("active");
    expect(row.subject_id).toBe(ADA);
    expect(row.account_email).toBe("ada@example.com");
    expect(row.state_nonce_hash).toBeNull();
    expect(row.refresh_token_ciphertext).not.toContain("refresh-1");
    expect(JSON.parse(row.refresh_token_ciphertext!)).toMatchObject({ alg: "AES-256-GCM", v: 1 });
    expect(row.access_token_ciphertext).not.toContain("access-1");

    const token = google.calls.find((c) => c.url === "https://oauth2.googleapis.com/token")!;
    expect(new URLSearchParams(token.body).get("redirect_uri")).toBe(
      "https://api.example.test/ingress/calendar/google/callback",
    );

    const listed = await call(e, "GET", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar`);
    const body = (await listed.json()) as { data: { accounts: unknown[]; available: string[] } };
    expect(body.data.available).toEqual(["google"]);
    expect(body.data.accounts).toEqual([
      { provider: "google", status: "active", accountEmail: "ada@example.com", connectedAt: expect.any(String) },
    ]);
    expect(JSON.stringify(body)).not.toContain("refresh");
  });

  it("uses the state once: a replayed callback connects nothing", async () => {
    const started = await call(e, "POST", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google/connect`);
    const { data } = (await started.json()) as { data: { authorizeUrl: string } };
    const state = encodeURIComponent(new URL(data.authorizeUrl).searchParams.get("state")!);
    expect((await call(e, "GET", `/ingress/calendar/google/callback?code=a&state=${state}`, null)).status).toBe(200);
    const again = await call(e, "GET", `/ingress/calendar/google/callback?code=b&state=${state}`, null);
    expect(again.status).toBe(400);
    expect(google.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(1);
  });

  it("refuses a tampered or missing state", async () => {
    const res = await call(e, "GET", "/ingress/calendar/google/callback?code=a&state=forged.sig", null);
    expect(res.status).toBe(400);
    expect((await call(e, "GET", "/ingress/calendar/google/callback?code=a", null)).status).toBe(400);
    expect(google.calls).toHaveLength(0);
  });

  it("drops the pending connection when the member says no at Google", async () => {
    const res = await connectAs(e, ADA, "error=access_denied");
    expect(res.status).toBe(400);
    expect(db.prepare("SELECT COUNT(*) AS n FROM integrations_calendar_accounts").get()).toEqual({ n: 0 });
  });

  it("refuses a grant without the events scope, and revokes it", async () => {
    google.grant.scope = "openid";
    const res = await connectAs(e);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("needs permission to see your calendar events");
    expect(google.calls.some((c) => c.url.endsWith("/revoke"))).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM integrations_calendar_accounts").get()).toEqual({ n: 0 });
  });

  it("only lets a member of the workspace connect, and only a person", async () => {
    const outsider = "usr_00000000000000000000000000000009";
    const path = `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google/connect`;
    expect((await call(e, "POST", path, outsider)).status).toBe(404);
    expect((await call(e, "POST", path, "agt_1", "agent")).status).toBe(404);
    expect((await call(e, "POST", `/v1/organizations/${OTHER_ORG_PUBLIC}/integrations/calendar/google/connect`)).status).toBe(404);
    expect((await call(e, "POST", path, null)).status).toBe(401);
  });

  it("answers 503 and lists nothing available when Google is not set up", async () => {
    const bare = env(database().binding);
    delete bare.GOOGLE_CALENDAR_CLIENT_SECRET;
    expect((await call(bare, "POST", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google/connect`)).status).toBe(503);
    const listed = await call(bare, "GET", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar`);
    expect(((await listed.json()) as { data: { available: string[] } }).data.available).toEqual([]);
  });

  it("does not connect Microsoft yet (KG-16)", async () => {
    expect((await call(e, "POST", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/microsoft/connect`)).status).toBe(404);
    expect((await call(e, "POST", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/outlook/connect`)).status).toBe(404);
  });

  it("lists events with the cached token, and keeps members apart", async () => {
    await connectAs(e);
    google.events = [
      {
        id: "e1",
        summary: "Weekly sync",
        start: { dateTime: "2026-12-16T10:30:00+01:00" },
        end: { dateTime: "2026-12-16T11:00:00+01:00" },
        hangoutLink: "https://meet.google.com/abc-defg-hij",
        attendees: [
          { email: "ada@example.com", self: true, responseStatus: "accepted" },
          { email: "jonah@example.com", displayName: "Jonah", responseStatus: "needsAction" },
          { email: "room@resource.calendar.google.com", resource: true },
        ],
      },
    ];
    const res = await call(
      e,
      "GET",
      `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/events?from=2026-12-15T23:00:00Z&to=2026-12-16T23:00:00Z`,
    );
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { events: Record<string, unknown>[]; problems: unknown[] } };
    expect(data.problems).toEqual([]);
    expect(data.events).toEqual([
      expect.objectContaining({
        key: "google:e1",
        title: "Weekly sync",
        startsAt: "2026-12-16T09:30:00.000Z",
        conferenceUrl: "https://meet.google.com/abc-defg-hij",
        attendees: [
          { name: null, email: "ada@example.com", self: true, organizer: false, response: "accepted" },
          { name: "Jonah", email: "jonah@example.com", self: false, organizer: false, response: "needs_action" },
        ],
      }),
    ]);
    const list = google.calls.filter((c) => c.url.includes("/events?")).at(-1)!;
    expect(list.auth).toBe("Bearer access-1");
    expect(new URL(list.url).searchParams.get("singleEvents")).toBe("true");

    // Ben has no calendar: he sees none of Ada's.
    const ben = await call(e, "GET", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/events?from=2026-12-15T23:00:00Z&to=2026-12-16T23:00:00Z`, BEN);
    expect(((await ben.json()) as { data: { events: unknown[] } }).data.events).toEqual([]);
  });

  it("refreshes an expired token, and asks to reconnect when Google revoked it", async () => {
    await connectAs(e);
    db.exec("UPDATE integrations_calendar_accounts SET access_expires_at = '2000-01-01T00:00:00.000Z'");
    const path = `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/events?from=2026-12-16T00:00:00Z&to=2026-12-17T00:00:00Z`;
    expect((await call(e, "GET", path)).status).toBe(200);
    expect(google.calls.filter((c) => c.url.includes("/events?")).at(-1)!.auth).toBe("Bearer access-2");

    db.exec("UPDATE integrations_calendar_accounts SET access_expires_at = '2000-01-01T00:00:00.000Z'");
    google.refresh = "revoked";
    const res = await call(e, "GET", path);
    expect(((await res.json()) as { data: { problems: unknown[] } }).data.problems).toEqual([
      { provider: "google", reason: "reconnect" },
    ]);
  });

  it("refuses a window that is backwards, malformed or longer than eight days", async () => {
    const base = `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/events`;
    expect((await call(e, "GET", `${base}?from=2026-12-16T00:00:00Z&to=2026-12-15T00:00:00Z`)).status).toBe(422);
    expect((await call(e, "GET", `${base}?from=nope&to=2026-12-15T00:00:00Z`)).status).toBe(422);
    expect((await call(e, "GET", `${base}?from=2026-12-01T00:00:00Z&to=2026-12-15T00:00:00Z`)).status).toBe(422);
  });

  it("disconnects: revokes at Google and deletes the stored token", async () => {
    await connectAs(e);
    const res = await call(e, "DELETE", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { disconnected: boolean } }).data.disconnected).toBe(true);
    const revoke = google.calls.find((c) => c.url.endsWith("/revoke"))!;
    expect(new URLSearchParams(revoke.body).get("token")).toBe("refresh-1");
    expect(db.prepare("SELECT COUNT(*) AS n FROM integrations_calendar_accounts").get()).toEqual({ n: 0 });
  });
});

describe("mapGoogleEvent", () => {
  const base = { id: "x", start: { dateTime: "2026-12-16T09:00:00Z" }, end: { dateTime: "2026-12-16T09:30:00Z" } };

  it("skips cancelled events and what is not a meeting", () => {
    expect(mapGoogleEvent({ ...base, status: "cancelled" })).toBeNull();
    expect(mapGoogleEvent({ ...base, eventType: "outOfOffice" })).toBeNull();
    expect(mapGoogleEvent({ ...base, eventType: "focusTime" })).toBeNull();
    expect(mapGoogleEvent({ ...base, eventType: "workingLocation" })).toBeNull();
  });

  it("reads all-day events, declined ones, and a Zoom link in the location", () => {
    const allDay = mapGoogleEvent({ id: "d", start: { date: "2026-12-16" }, end: { date: "2026-12-17" } })!;
    expect(allDay).toMatchObject({ allDay: true, startsAt: "2026-12-16T00:00:00.000Z", title: "Untitled event" });

    const declined = mapGoogleEvent({ ...base, attendees: [{ email: "me@x", self: true, responseStatus: "declined" }] })!;
    expect(declined.declined).toBe(true);

    const zoom = mapGoogleEvent({ ...base, location: "Zoom: https://us02web.zoom.us/j/123456789?pwd=abc" })!;
    expect(zoom.conferenceUrl).toBe("https://us02web.zoom.us/j/123456789?pwd=abc");

    const video = mapGoogleEvent({
      ...base,
      conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+1" }, { entryPointType: "video", uri: "https://teams.microsoft.com/l/meetup-join/1" }] },
    })!;
    expect(video.conferenceUrl).toBe("https://teams.microsoft.com/l/meetup-join/1");
  });
});
