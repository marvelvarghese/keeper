import { describe, expect, it, vi } from "vitest";
import { Keeper, type PublicMeeting } from "../index.js";

function mockFetch(data: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data, meta: { requestId: "req_1", cursor: null } }, { status: 200 }),
  );
}

function client(fetchImpl: ReturnType<typeof mockFetch>): Keeper {
  return new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetchImpl as unknown as typeof fetch,
  });
}

const ORG = "org_0123456789abcdef0123456789abcdef";

describe("client.integrations.calendar (KG-15)", () => {
  it("lists the caller's connections", async () => {
    const f = mockFetch({ accounts: [], available: ["google"] });
    const res = await client(f).integrations.calendar.accounts(ORG);
    expect(res.available).toEqual(["google"]);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/${ORG}/integrations/calendar`);
    expect(init?.method).toBe("GET");
  });

  it("starts a connection and disconnects one", async () => {
    const f = mockFetch({ authorizeUrl: "https://accounts.google.com/x", expiresAt: "2026-12-16T10:10:00Z" });
    await client(f).integrations.calendar.connect(ORG, "google", { codeChallenge: "c".repeat(43), appOrigin: "https://app.test" });
    expect(f.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/integrations/calendar/google/connect`);
    expect(f.mock.calls[0]![1]?.method).toBe("POST");
    expect(JSON.parse(String(f.mock.calls[0]![1]?.body))).toEqual({ codeChallenge: "c".repeat(43), appOrigin: "https://app.test" });

    const c = mockFetch({ account: { provider: "google", status: "active", accountEmail: null, connectedAt: null } });
    await client(c).integrations.calendar.complete(ORG, "google", { code: "x", state: "s", codeVerifier: "v".repeat(43) });
    expect(c.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/integrations/calendar/google/complete`);

    const d = mockFetch({ disconnected: true });
    await client(d).integrations.calendar.disconnect(ORG, "google");
    expect(d.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/integrations/calendar/google`);
    expect(d.mock.calls[0]![1]?.method).toBe("DELETE");
  });

  it("asks for a window of events as ISO instants", async () => {
    const f = mockFetch({ events: [], problems: [] });
    await client(f).integrations.calendar.events(ORG, {
      from: new Date("2026-12-15T23:00:00Z"),
      to: "2026-12-16T23:00:00.000Z",
    });
    const url = new URL(f.mock.calls[0]![0]);
    expect(url.pathname).toBe(`/v1/organizations/${ORG}/integrations/calendar/events`);
    expect(url.searchParams.get("from")).toBe("2026-12-15T23:00:00.000Z");
    expect(url.searchParams.get("to")).toBe("2026-12-16T23:00:00.000Z");
  });
});

describe("client.meetings.getByCalendarEvent (KG-15)", () => {
  const meeting = (eventId: string): PublicMeeting => ({
    id: "mtg_0123456789abcdef0123456789abcdef",
    pageId: "pg_0123456789abcdef0123456789abcdef",
    title: "Weekly sync",
    state: "idle",
    templateId: null,
    startedAt: null,
    endedAt: null,
    language: null,
    createdBy: "usr_1",
    calendarEvent: { provider: "google", eventId, title: "Weekly sync", startsAt: "x", endsAt: "y", attendees: [] },
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
  });

  it("asks by key and answers only the meeting of that event", async () => {
    const f = mockFetch({ meetings: [meeting("other"), meeting("e1")], nextCursor: null });
    const found = await client(f).meetings.getByCalendarEvent(ORG, "google:e1");
    expect(found?.calendarEvent?.eventId).toBe("e1");
    expect(new URL(f.mock.calls[0]![0]).searchParams.get("calendarEvent")).toBe("google:e1");

    const none = await client(mockFetch({ meetings: [], nextCursor: null })).meetings.getByCalendarEvent(ORG, "google:e1");
    expect(none).toBeNull();
  });
});
