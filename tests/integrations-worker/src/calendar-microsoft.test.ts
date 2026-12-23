// KG-16: a member's read-only Microsoft 365 calendar, through the same flow
// as Google's. Microsoft (sign-in and Graph) is a fake `fetch`.

import { MICROSOFT_CALENDAR_SCOPE } from "@saas/contracts/calendar";
import { createCalendarAccountsRepository } from "@saas/db/integrations";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import type { Env } from "@integrations-worker/env";
import {
  buildMicrosoftAuthorizeUrl,
  grantsCalendarsRead,
  mapMicrosoftEvent,
  type GraphEvent,
} from "@integrations-worker/calendar/microsoft";
import { ADA, BEN, ORG_PUBLIC, VERIFIER, call, challengeOf, database, env, type DatabaseSync } from "./calendar-harness.js";

const BASE = `/v1/organizations/${ORG_PUBLIC}/integrations/calendar`;
const TOKEN = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const DAY = `${BASE}/events?from=2026-12-16T00:00:00Z&to=2026-12-17T00:00:00Z`;

interface MicrosoftFake {
  calls: { url: string; form: URLSearchParams; headers: Headers }[];
  /** Null: the token answer names no scope. */
  scope: string | null;
  refreshToken: boolean;
  /** An OAuth error for the refresh, or null to answer a new pair. */
  refreshError: string | null;
  /** Runs while a refresh is in flight. */
  duringRefresh: (() => void) | null;
  events: GraphEvent[];
  eventsStatus: number;
  /** Graph's `error.code` beside a status that is not 200. */
  eventsError: string | null;
  /** Later pages, by the path and query of their `@odata.nextLink`. */
  pages: Record<string, { value: GraphEvent[]; "@odata.nextLink"?: string }>;
  nextLink: string | null;
  owner: string | null;
  ownerStatus: number;
}

/** Google answers too, so both can be connected at once. */
function fakeMicrosoft(): MicrosoftFake {
  let refreshes = 0;
  const fake: MicrosoftFake = {
    calls: [],
    scope: `openid profile ${MICROSOFT_CALENDAR_SCOPE}`,
    refreshToken: true,
    refreshError: null,
    duringRefresh: null,
    events: [],
    eventsStatus: 200,
    eventsError: null,
    pages: {},
    nextLink: null,
    owner: "ada@contoso.test",
    ownerStatus: 200,
  };
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    fake.calls.push({ url, form, headers: new Headers(init?.headers) });
    if (url === TOKEN) {
      if (form.get("grant_type") === "authorization_code") {
        return Response.json({
          access_token: "ms-access-0",
          expires_in: 3599,
          ...(fake.scope === null ? {} : { scope: fake.scope }),
          ...(fake.refreshToken ? { refresh_token: "ms-refresh-0" } : {}),
        });
      }
      fake.duringRefresh?.();
      if (fake.refreshError) return Response.json({ error: fake.refreshError }, { status: 400 });
      refreshes += 1;
      return Response.json({
        access_token: `ms-access-${refreshes}`,
        refresh_token: `ms-refresh-${refreshes}`,
        expires_in: 3599,
        scope: fake.scope,
      });
    }
    if (fake.pages[url]) return Response.json(fake.pages[url]);
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendarView?")) {
      if (fake.eventsStatus !== 200) {
        return Response.json({ error: fake.eventsError ? { code: fake.eventsError } : {} }, { status: fake.eventsStatus });
      }
      return Response.json({ value: fake.events, ...(fake.nextLink ? { "@odata.nextLink": fake.nextLink } : {}) });
    }
    if (url.startsWith("https://graph.microsoft.com/v1.0/me/calendar?")) {
      if (fake.ownerStatus !== 200) return new Response("{}", { status: fake.ownerStatus });
      return Response.json({ owner: { name: "Ada", address: fake.owner } });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({
        access_token: "g-access",
        refresh_token: "g-refresh",
        expires_in: 3599,
        scope: "https://www.googleapis.com/auth/calendar.events.readonly",
      });
    }
    if (url.startsWith("https://www.googleapis.com/calendar/v3/")) {
      return Response.json({
        summary: "ada@gmail.test",
        items: [{ id: "g1", summary: "Google one", start: { dateTime: "2026-12-16T09:00:00Z" }, end: { dateTime: "2026-12-16T09:30:00Z" } }],
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return fake;
}

const SYNC: GraphEvent = {
  id: "AAkALgAA=",
  subject: "Weekly sync",
  start: { dateTime: "2026-12-16T09:30:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-12-16T10:00:00.0000000", timeZone: "UTC" },
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  organizer: { emailAddress: { name: "Jonah", address: "jonah@contoso.test" } },
  attendees: [
    { type: "required", status: { response: "none" }, emailAddress: { name: "Ada", address: "Ada@Contoso.test" } },
    { type: "optional", status: { response: "tentativelyAccepted" }, emailAddress: { name: "priya@x.test", address: "priya@x.test" } },
    { type: "resource", status: { response: "accepted" }, emailAddress: { name: "Room 1", address: "room1@contoso.test" } },
  ],
  responseStatus: { response: "accepted" },
  showAs: "busy",
  location: { displayName: "Room 1" },
  onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/1" },
};

describe("KG-16 Microsoft 365", () => {
  let db: DatabaseSync;
  let binding: D1Binding;
  let e: Env;
  let ms: MicrosoftFake;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    const made = database();
    db = made.db;
    binding = made.binding;
    e = env(binding, { MICROSOFT_CALENDAR_CLIENT_ID: "ms-client", MICROSOFT_CALENDAR_CLIENT_SECRET: "ms-secret" });
    ms = fakeMicrosoft();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    db.close();
  });

  async function start(provider = "microsoft", actor = ADA): Promise<string> {
    const res = await call(e, "POST", `${BASE}/${provider}/connect`, actor, "user", {
      codeChallenge: await challengeOf(VERIFIER),
      appOrigin: "https://app.example.test",
    });
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as { data: { authorizeUrl: string } };
    return new URL(data.authorizeUrl).searchParams.get("state")!;
  }
  function complete(state: string, provider = "microsoft", actor = ADA): Promise<Response> {
    return call(e, "POST", `${BASE}/${provider}/complete`, actor, "user", { code: "the-code", state, codeVerifier: VERIFIER });
  }
  async function connect(provider = "microsoft", actor = ADA): Promise<void> {
    expect((await complete(await start(provider, actor), provider, actor)).status).toBe(200);
  }
  const row = () =>
    db.prepare("SELECT * FROM integrations_calendar_accounts WHERE provider = 'microsoft'").get() as Record<string, string | null>;
  const expire = () => db.exec("UPDATE integrations_calendar_accounts SET access_expires_at = '2000-01-01T00:00:00.000Z'");
  const graph = () => ms.calls.filter((c) => c.url.includes("/me/calendarView?"));
  const refreshes = () => ms.calls.filter((c) => c.form.get("grant_type") === "refresh_token");
  async function day(): Promise<{ events: { key: string }[]; problems: unknown[] }> {
    const res = await call(e, "GET", DAY);
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { events: { key: string }[]; problems: unknown[] } }).data;
  }

  it("asks Microsoft for Calendars.Read and nothing broader, with PKCE", () => {
    const url = new URL(buildMicrosoftAuthorizeUrl({ clientId: "c", redirectUri: "https://x/cb" }, "s", "ch"));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    // offline_access is no permission on data: it is what yields a refresh token.
    expect(url.searchParams.get("scope")).toBe("offline_access https://graph.microsoft.com/Calendars.Read");
    expect(url.searchParams.get("response_mode")).toBe("query");
    expect(url.searchParams.get("code_challenge")).toBe("ch");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("stays hidden, with a clear message, until the client id and secret are both set", async () => {
    for (const missing of ["MICROSOFT_CALENDAR_CLIENT_ID", "MICROSOFT_CALENDAR_CLIENT_SECRET"] as const) {
      e = env(binding, { MICROSOFT_CALENDAR_CLIENT_ID: "ms-client", MICROSOFT_CALENDAR_CLIENT_SECRET: "ms-secret", [missing]: "" });
      const listed = (await (await call(e, "GET", BASE)).json()) as { data: { available: string[] } };
      expect(listed.data.available).toEqual(["google"]);
      const res = await call(e, "POST", `${BASE}/microsoft/connect`, ADA, "user", {
        codeChallenge: await challengeOf(VERIFIER),
        appOrigin: "https://app.example.test",
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/not set up/);
      const back = await call(e, "GET", "/ingress/calendar/microsoft/callback?code=c&state=s", null);
      expect(back.status).toBe(400);
      expect(await back.text()).toContain("not set up");
    }
  });

  it("works with Microsoft alone set up", async () => {
    delete e.GOOGLE_CALENDAR_CLIENT_SECRET;
    await connect();
    ms.events = [SYNC];
    expect((await day()).events).toHaveLength(1);
    const listed = (await (await call(e, "GET", BASE)).json()) as { data: { available: string[] } };
    expect(listed.data.available).toEqual(["microsoft"]);
  });

  it("connects: both tokens encrypted, the address read from the calendar", async () => {
    const state = await start();
    const back = await call(e, "GET", `/ingress/calendar/microsoft/callback?code=c1&state=${encodeURIComponent(state)}`, null);
    expect(back.status).toBe(302);
    const fragment = new URLSearchParams(new URL(back.headers.get("location")!).hash.slice(1));
    expect(fragment.get("provider")).toBe("microsoft");
    expect(ms.calls).toHaveLength(0);

    const done = await complete(state);
    const answered = await done.text();
    expect(JSON.parse(answered)).toMatchObject({ data: { account: { provider: "microsoft", status: "active", accountEmail: "ada@contoso.test" } } });
    expect(answered).not.toContain("ms-");

    const form = ms.calls.find((c) => c.url === TOKEN)!.form;
    expect(form.get("redirect_uri")).toBe("https://api.example.test/ingress/calendar/microsoft/callback");
    expect(form.get("code_verifier")).toBe(VERIFIER);
    expect(form.get("client_secret")).toBe("ms-secret");
    const stored = row();
    for (const column of ["refresh_token_ciphertext", "access_token_ciphertext"]) {
      expect(stored[column]).not.toContain("ms-");
      expect(JSON.parse(stored[column]!)).toMatchObject({ alg: "AES-256-GCM", v: 1 });
    }
  });

  it("a state from one provider completes nothing at the other", async () => {
    const google = await start("google");
    expect((await call(e, "GET", `/ingress/calendar/microsoft/callback?code=c&state=${encodeURIComponent(google)}`, null)).status).toBe(400);
    expect((await complete(google, "microsoft")).status).toBe(404);
    const microsoft = await start();
    expect((await complete(microsoft, "google")).status).toBe(404);
    // Someone else's state neither, and each still works for its owner.
    expect((await complete(microsoft, "microsoft", BEN)).status).toBe(404);
    expect(ms.calls).toHaveLength(0);
    expect((await complete(microsoft)).status).toBe(200);
  });

  it("keeps nothing for a grant without Calendars.Read or without a refresh token", async () => {
    ms.scope = "openid https://graph.microsoft.com/User.Read";
    expect((await complete(await start())).status).toBe(422);
    ms.scope = MICROSOFT_CALENDAR_SCOPE;
    ms.refreshToken = false;
    expect((await complete(await start())).status).toBe(422);
    expect(db.prepare("SELECT COUNT(*) AS n FROM integrations_calendar_accounts").get()).toEqual({ n: 0 });
    expect(grantsCalendarsRead(["calendars.read"])).toBe(true);
    expect(grantsCalendarsRead(["https://evil.example/Calendars.Read"])).toBe(false);
  });

  it("lists Microsoft events beside Google ones, in start order, in UTC", async () => {
    await connect("google");
    await connect();
    ms.events = [SYNC];
    const { events, problems } = await day();
    expect(problems).toEqual([]);
    expect(events.map((x) => x.key)).toEqual(["google:g1", "microsoft:AAkALgAA="]);
    expect(events[1]).toMatchObject({
      title: "Weekly sync",
      startsAt: "2026-12-16T09:30:00.000Z",
      endsAt: "2026-12-16T10:00:00.000Z",
      conferenceUrl: "https://teams.microsoft.com/l/meetup-join/1",
      declined: false,
      attendees: [
        { name: "Jonah", email: "jonah@contoso.test", self: false, organizer: true, response: "accepted" },
        { name: "Ada", email: "Ada@Contoso.test", self: true, organizer: false, response: "accepted" },
        { name: null, email: "priya@x.test", self: false, organizer: false, response: "tentative" },
      ],
    });
    const asked = graph()[0]!;
    expect(asked.headers.get("authorization")).toBe("Bearer ms-access-0");
    expect(asked.headers.get("prefer")).toContain('outlook.timezone="UTC"');
    expect(asked.headers.get("prefer")).toContain('IdType="ImmutableId"');
    expect(new URL(asked.url).searchParams.get("startDateTime")).toBe("2026-12-16T00:00:00.000Z");
  });

  it("one provider failing does not hide the other's events", async () => {
    await connect("google");
    await connect();
    ms.eventsStatus = 503;
    const { events, problems } = await day();
    expect(events.map((x) => x.key)).toEqual(["google:g1"]);
    expect(problems).toEqual([{ provider: "microsoft", reason: "unavailable" }]);
  });

  it("stores the new refresh token each refresh answers, encrypted, and uses it next time", async () => {
    await connect();
    const before = row().refresh_token_ciphertext;
    expire();
    await day();
    expect(refreshes().at(-1)!.form.get("refresh_token")).toBe("ms-refresh-0");
    expect(row().refresh_token_ciphertext).not.toBe(before);
    expect(row().refresh_token_ciphertext).not.toContain("ms-refresh");
    expect(graph().at(-1)!.headers.get("authorization")).toBe("Bearer ms-access-1");
    expire();
    await day();
    expect(refreshes().at(-1)!.form.get("refresh_token")).toBe("ms-refresh-1");
  });

  it("a refresh that ends after a reconnect does not put the old account's tokens back", async () => {
    await connect();
    expire();
    const repo = createCalendarAccountsRepository(createSqlExecutor(binding as never));
    const id = row().id!;
    let swapped: Promise<unknown> = Promise.resolve();
    ms.duringRefresh = () => {
      ms.duringRefresh = null;
      swapped = repo.activate(id, {
        accountEmail: "other@contoso.test",
        refreshTokenCiphertext: "new-refresh",
        accessTokenCiphertext: "new-access",
        accessExpiresAt: new Date("2030-01-01T00:00:00Z"),
      });
    };
    await day();
    await swapped;
    expect(row()).toMatchObject({ account_email: "other@contoso.test", refresh_token_ciphertext: "new-refresh", access_token_ciphertext: "new-access" });
  });

  it("asks to reconnect when Microsoft wants the member again, not when it is only failing", async () => {
    await connect();
    for (const [error, reason] of [
      ["invalid_grant", "reconnect"],
      ["interaction_required", "reconnect"],
      ["invalid_client", "unavailable"],
      ["temporarily_unavailable", "unavailable"],
    ]) {
      ms.refreshError = error!;
      expire();
      expect((await day()).problems).toEqual([{ provider: "microsoft", reason }]);
    }
  });

  it("treats throttling as passing, and tries a refused token once more after a refresh", async () => {
    await connect();
    ms.eventsStatus = 429;
    expect((await day()).problems).toEqual([{ provider: "microsoft", reason: "unavailable" }]);
    expect(refreshes()).toHaveLength(0);
    ms.eventsStatus = 401;
    expect((await day()).problems).toEqual([{ provider: "microsoft", reason: "reconnect" }]);
    expect(refreshes()).toHaveLength(1);
  });

  // ── The review's findings ──

  it("refuses an account with no calendar Keeper can read, and keeps nothing of it", async () => {
    for (const status of [403, 404]) {
      ms.ownerStatus = status;
      const res = await complete(await start());
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("calendar_unreadable");
      expect(db.prepare("SELECT COUNT(*) AS n FROM integrations_calendar_accounts").get()).toEqual({ n: 0 });
    }
    // A passing failure is no reason to refuse: the address is only for display.
    ms.ownerStatus = 503;
    await connect();
    expect(row()).toMatchObject({ status: "active", account_email: null });
    // A failed reconnect leaves the connection that works.
    const before = row().refresh_token_ciphertext;
    ms.ownerStatus = 404;
    expect((await complete(await start())).status).toBe(422);
    expect(row()).toMatchObject({ status: "active", refresh_token_ciphertext: before });
  });

  it("asks to reconnect on a 403 only where connecting again can help, and never refreshes for one", async () => {
    await connect();
    ms.eventsStatus = 403;
    for (const [code, reason] of [
      ["ErrorAccessDenied", "reconnect"],
      ["MailboxNotEnabledForRESTAPI", "unavailable"],
      [null, "unavailable"],
    ] as const) {
      ms.eventsError = code;
      expect((await day()).problems).toEqual([{ provider: "microsoft", reason }]);
    }
    expect(refreshes()).toHaveLength(0);
    expect(graph()).toHaveLength(3);
  });

  it("follows Graph's pages, with the same headers, and says when it stopped before the end", async () => {
    await connect();
    const page = (n: number) => `https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=${n}`;
    ms.events = [];
    ms.nextLink = page(2);
    ms.pages[page(2)] = { value: [SYNC] };
    expect(await day()).toMatchObject({ events: [{ key: "microsoft:AAkALgAA=" }], problems: [] });
    const second = ms.calls.find((c) => c.url === page(2))!;
    expect(second.headers.get("authorization")).toBe("Bearer ms-access-0");
    expect(second.headers.get("prefer")).toContain('IdType="ImmutableId"');

    ms.pages[page(2)] = { value: [SYNC], "@odata.nextLink": page(3) };
    ms.pages[page(3)] = { value: [], "@odata.nextLink": page(4) };
    const cut = await day();
    expect(cut.events).toHaveLength(1);
    expect(cut.problems).toEqual([{ provider: "microsoft", reason: "partial" }]);
    expect(ms.calls.some((c) => c.url === page(4))).toBe(false);
  });

  it("never sends the member's token to a next page that is not Graph's calendar view", async () => {
    await connect();
    ms.events = [SYNC];
    for (const link of [
      "https://evil.example/v1.0/me/calendarView?x",
      "https://graph.microsoft.com.evil.example/v1.0/me/calendarView?x",
      "https://graph.microsoft.com@evil.example/v1.0/me/calendarView?x",
      "http://graph.microsoft.com/v1.0/me/calendarView?x",
      "nonsense",
    ]) {
      ms.nextLink = link;
      const { events, problems } = await day();
      expect(events).toHaveLength(1);
      expect(problems).toEqual([{ provider: "microsoft", reason: "partial" }]);
      expect(ms.calls.some((c) => c.url === link)).toBe(false);
    }
  });

  it("takes a token answer that names no scope as the scopes asked for, and an empty one as a refusal", async () => {
    ms.scope = null;
    await connect();
    ms.scope = "";
    expect((await complete(await start("microsoft", BEN), "microsoft", BEN)).status).toBe(422);
  });

  it("accepts a long authorization code", async () => {
    const state = await start();
    const res = await call(e, "POST", `${BASE}/microsoft/complete`, ADA, "user", { code: "c".repeat(3500), state, codeVerifier: VERIFIER });
    expect(res.status).toBe(200);
  });

  it("logs the provider and the OAuth error of a failed refresh, and nothing else", async () => {
    await connect();
    const logged: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void logged.push(line);
    try {
      ms.refreshError = "invalid_client";
      expire();
      await day();
      ms.refreshError = "AADSTS7000222: secret ms-refresh-0 expired";
      await day();
    } finally {
      console.warn = warn;
    }
    expect(logged.map((l) => JSON.parse(l) as unknown)).toEqual([
      { level: "warn", msg: "calendar.token.failed", provider: "microsoft", error: "invalid_client" },
      { level: "warn", msg: "calendar.token.failed", provider: "microsoft", error: "unknown" },
    ]);
  });

  it("a connected calendar whose provider is no longer set up is a problem, not an empty day", async () => {
    await connect();
    delete e.MICROSOFT_CALENDAR_CLIENT_SECRET;
    expect((await day()).problems).toEqual([{ provider: "microsoft", reason: "unavailable" }]);
  });

  it("disconnecting deletes the tokens of that provider only, and only the member's own", async () => {
    await connect("google");
    await connect();
    await connect("microsoft", BEN);
    ms.calls.length = 0;
    const res = await call(e, "DELETE", `${BASE}/microsoft`);
    expect(((await res.json()) as { data: { disconnected: boolean } }).data.disconnected).toBe(true);
    expect(ms.calls).toHaveLength(0);
    expect(db.prepare("SELECT subject_id, provider FROM integrations_calendar_accounts ORDER BY provider").all()).toEqual([
      { subject_id: ADA, provider: "google" },
      { subject_id: BEN, provider: "microsoft" },
    ]);
  });
});

describe("mapMicrosoftEvent", () => {
  const map = (over: Partial<GraphEvent>, me: string | null = "ada@contoso.test") => mapMicrosoftEvent({ ...SYNC, ...over }, me);

  it("says which series it is one of (KX-5)", () => {
    expect(map({ seriesMasterId: "weekly" })?.seriesId).toBe("weekly");
    expect(map({ seriesMasterId: null })?.seriesId).toBeNull();
  });

  it("skips cancelled events, statuses with nobody invited, and times it cannot read", () => {
    expect(map({ isCancelled: true })).toBeNull();
    expect(map({ attendees: [], showAs: "oof" })).toBeNull();
    expect(map({ attendees: [], showAs: "workingElsewhere" })).toBeNull();
    expect(map({ showAs: "oof" })).not.toBeNull();
    expect(map({ start: { dateTime: "2026-12-16T09:30:00.0000000", timeZone: "Pacific Standard Time" } })).toBeNull();
    expect(map({ start: { dateTime: "soon", timeZone: "UTC" } })).toBeNull();
  });

  it("reads all-day and declined events, and an event the member runs", () => {
    expect(
      map({
        isAllDay: true,
        subject: " ",
        start: { dateTime: "2026-12-16T00:00:00.0000000", timeZone: "UTC" },
        end: { dateTime: "2026-12-17T00:00:00.0000000", timeZone: "UTC" },
      }),
    ).toMatchObject({ allDay: true, title: "Untitled event", startsAt: "2026-12-16T00:00:00.000Z", endsAt: "2026-12-17T00:00:00.000Z" });
    const declined = map({ responseStatus: { response: "declined" } })!;
    expect(declined.declined).toBe(true);
    expect(declined.attendees.find((a) => a.self)?.response).toBe("declined");
    // Run under an alias: the organizer is still the member.
    const mine = map({ isOrganizer: true, organizer: { emailAddress: { name: "Ada", address: "ada.l@contoso.test" } }, attendees: [SYNC.attendees![1]!] })!;
    expect(mine.attendees.filter((a) => a.self).map((a) => a.email)).toEqual(["ada.l@contoso.test"]);
    // A block of one's own has no attendees, so it is not taken for a meeting.
    expect(map({ isOrganizer: true, attendees: [] })!.attendees).toEqual([]);
  });

  it("offers Join only on a video host, wherever the link is written", () => {
    const text = (content: string) => map({ onlineMeeting: null, location: null, body: { content } })!.conferenceUrl;
    expect(text("Join: https://us02web.zoom.us/j/123?pwd=a.")).toBe("https://us02web.zoom.us/j/123?pwd=a");
    expect(text("Join: https://evil.example/zoom.us/j/1")).toBeNull();
    expect(map({ onlineMeeting: { joinUrl: "https://teams.microsoft.com.evil.example/x" } })!.conferenceUrl).toBeNull();
    expect(map({ onlineMeeting: { joinUrl: "javascript:alert(1)" } })!.conferenceUrl).toBeNull();
  });
});
