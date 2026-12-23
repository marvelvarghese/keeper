// KG-15: the app's calendar rules — Today's list, the Attendees line, and
// when "Weekly sync is starting. Take notes and record?" is asked.

import type { CalendarEvent } from "@saas/contracts/calendar";
import {
  askHeadline,
  createPkce,
  readConnectedFragment,
  rememberConnect,
  takeConnect,
  attendeeSummary,
  attendeesLine,
  dayWindow,
  disconnectNote,
  dismissEvent,
  eventPhase,
  eventToAskAbout,
  isMeetingLike,
  meetingCalendarEvent,
  meetingTitleFor,
  readDismissed,
  refusalMessage,
  problemMessage,
  requestRecordOnOpen,
  takeRecordOnOpen,
  todaysMeetings,
} from "@/lib/calendar";

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const id = overrides.id ?? "e1";
  return {
    provider: "google",
    id,
    key: `google:${id}`,
    title: "Weekly sync",
    startsAt: "2026-12-16T10:30:00.000Z",
    endsAt: "2026-12-16T11:00:00.000Z",
    allDay: false,
    attendees: [
      { name: "Ada", email: "ada@x.test", self: true, organizer: true, response: "accepted" },
      { name: "Jonah", email: "jonah@x.test", self: false, organizer: false, response: "accepted" },
      { name: null, email: "priya@x.test", self: false, organizer: false, response: "needs_action" },
    ],
    conferenceUrl: "https://meet.google.com/abc",
    location: null,
    declined: false,
    ...overrides,
  };
}

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const at = (iso: string) => new Date(iso);

describe("Today's list", () => {
  it("covers the reader's own day", () => {
    const { from, to } = dayWindow(new Date(2026, 11, 16, 15, 4));
    expect(from).toEqual(new Date(2026, 11, 16));
    expect(to).toEqual(new Date(2026, 11, 17));
  });

  it("leaves out all-day and declined events, soonest first", () => {
    const list = todaysMeetings([
      event({ id: "late", startsAt: "2026-12-16T15:00:00.000Z" }),
      event({ id: "allday", allDay: true }),
      event({ id: "no", declined: true }),
      event({ id: "early", startsAt: "2026-12-16T08:00:00.000Z" }),
    ]);
    expect(list.map((e) => e.id)).toEqual(["early", "late"]);
  });

  it("tells past, now, soon and later apart", () => {
    const e = event();
    expect(eventPhase(e, at("2026-12-16T11:00:00Z"))).toBe("past");
    expect(eventPhase(e, at("2026-12-16T10:31:00Z"))).toBe("now");
    expect(eventPhase(e, at("2026-12-16T10:20:00Z"))).toBe("soon");
    expect(eventPhase(e, at("2026-12-16T09:00:00Z"))).toBe("later");
  });

  it("names the other people, briefly", () => {
    expect(attendeeSummary(event())).toBe("Jonah and priya@x.test");
    expect(attendeeSummary(event({ attendees: [] }))).toBe("Just you");
    const many = event({
      attendees: ["A", "B", "C", "D", "E"].map((name) => ({ name, email: null, self: false, organizer: false, response: "accepted" as const })),
    });
    expect(attendeeSummary(many)).toBe("A, B and 3 others");
  });
});

describe("Take notes", () => {
  it("titles the page from the event and writes everyone invited on its first line", () => {
    expect(meetingTitleFor(event())).toBe("Weekly sync");
    expect(meetingTitleFor(event({ title: "  " }))).toBe("Untitled event");
    expect(meetingTitleFor(event({ title: "x".repeat(600) }))).toHaveLength(500);
    expect(attendeesLine(event())).toBe("Attendees: Ada, Jonah, priya@x.test");
    expect(attendeesLine(event({ attendees: [] }))).toBeNull();
  });

  it("tells the server the event, with names and addresses only", () => {
    expect(meetingCalendarEvent(event())).toEqual({
      provider: "google",
      eventId: "e1",
      title: "Weekly sync",
      startsAt: "2026-12-16T10:30:00.000Z",
      endsAt: "2026-12-16T11:00:00.000Z",
      attendees: [
        { name: "Ada", email: "ada@x.test" },
        { name: "Jonah", email: "jonah@x.test" },
        { name: null, email: "priya@x.test" },
      ],
      ownAddress: "ada@x.test",
      day: "2026-12-16",
    });
  });

  it("asks a page to record when it opens, once", () => {
    const store = memoryStore();
    expect(takeRecordOnOpen("pg_1", store)).toBe(false);
    requestRecordOnOpen("pg_1", store);
    expect(takeRecordOnOpen("pg_2", store)).toBe(false);
    expect(takeRecordOnOpen("pg_1", store)).toBe(true);
    expect(takeRecordOnOpen("pg_1", store)).toBe(false);
  });
});

describe("The ask", () => {
  const none = () => false;

  it("asks from two minutes before the start until ten minutes in", () => {
    const e = event();
    expect(eventToAskAbout([e], at("2026-12-16T10:27:00Z"), new Set(), none)).toBeNull();
    expect(eventToAskAbout([e], at("2026-12-16T10:28:30Z"), new Set(), none)?.id).toBe("e1");
    expect(eventToAskAbout([e], at("2026-12-16T10:39:00Z"), new Set(), none)?.id).toBe("e1");
    expect(eventToAskAbout([e], at("2026-12-16T10:41:00Z"), new Set(), none)).toBeNull();
  });

  it("never asks past the end of a short meeting", () => {
    const short = event({ endsAt: "2026-12-16T10:35:00.000Z" });
    expect(eventToAskAbout([short], at("2026-12-16T10:36:00Z"), new Set(), none)).toBeNull();
  });

  it("does not ask about what is not a meeting, was dismissed, or already has notes", () => {
    const now = at("2026-12-16T10:31:00Z");
    const alone = event({ attendees: [{ name: "Ada", email: null, self: true, organizer: true, response: "accepted" }], conferenceUrl: null });
    expect(isMeetingLike(alone)).toBe(false);
    expect(eventToAskAbout([alone], now, new Set(), none)).toBeNull();
    expect(eventToAskAbout([event({ declined: true })], now, new Set(), none)).toBeNull();
    expect(eventToAskAbout([event()], now, new Set(["google:e1"]), none)).toBeNull();
    expect(eventToAskAbout([event()], now, new Set(), (k) => k === "google:e1")).toBeNull();
    // A call link alone makes it a meeting.
    expect(isMeetingLike({ ...alone, conferenceUrl: "https://zoom.us/j/1" })).toBe(true);
  });

  it("asks about the earliest of two overlapping meetings", () => {
    const a = event({ id: "a", startsAt: "2026-12-16T10:30:00.000Z" });
    const b = event({ id: "b", startsAt: "2026-12-16T10:29:00.000Z" });
    expect(eventToAskAbout([a, b], at("2026-12-16T10:31:00Z"), new Set(), none)?.id).toBe("b");
  });

  it("says whether it is starting or started", () => {
    expect(askHeadline(event(), at("2026-12-16T10:29:30Z"))).toBe("Weekly sync is starting");
    expect(askHeadline(event(), at("2026-12-16T10:31:10Z"))).toBe("Weekly sync started a minute ago");
    expect(askHeadline(event(), at("2026-12-16T10:34:00Z"))).toBe("Weekly sync started 4 minutes ago");
  });

  it("remembers a dismissal for a day", () => {
    const store = memoryStore();
    dismissEvent("google:e1", at("2026-12-16T10:31:00Z"), store);
    expect(readDismissed(at("2026-12-16T18:00:00Z"), store).has("google:e1")).toBe(true);
    expect(readDismissed(at("2026-12-17T11:00:00Z"), store).has("google:e1")).toBe(false);
  });
});

describe("Connecting", () => {
  it("makes a PKCE verifier and its S256 challenge", async () => {
    const { verifier, challenge } = await createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    expect(challenge).toBe(btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  });

  it("keeps the started connect once, for ten minutes", () => {
    const store = memoryStore();
    rememberConnect({ orgId: "org_1", provider: "google", verifier: "v" }, at("2026-12-16T10:00:00Z"), store);
    expect(takeConnect(at("2026-12-16T10:05:00Z"), store)?.verifier).toBe("v");
    expect(takeConnect(at("2026-12-16T10:05:00Z"), store)).toBeNull();
    rememberConnect({ orgId: "org_1", provider: "google", verifier: "v" }, at("2026-12-16T10:00:00Z"), store);
    expect(takeConnect(at("2026-12-16T10:11:00Z"), store)).toBeNull();
  });

  it("reads what Google's redirect put in the fragment", () => {
    expect(readConnectedFragment("#provider=google&state=s.t&code=c")).toEqual({ provider: "google", state: "s.t", code: "c", error: null });
    expect(readConnectedFragment("#provider=google&state=s&error=access_denied")?.error).toBe("access_denied");
    expect(readConnectedFragment("#code=c")).toBeNull();
  });
});

describe("KG-16 Microsoft 365 beside Google", () => {
  it("says what disconnecting does not do at Microsoft, and that an administrator may have to approve", () => {
    expect(disconnectNote("microsoft")).toContain("Microsoft account");
    expect(disconnectNote("google")).not.toContain("Microsoft");
    expect(refusalMessage("microsoft")).toContain("administrator");
    expect(refusalMessage("google")).not.toContain("administrator");
  });

  it("tells a calendar that failed from one that needs reconnecting", () => {
    expect(problemMessage({ provider: "microsoft", reason: "unavailable" })).toBe("Keeper can't read Microsoft 365 right now. It will try again.");
    expect(problemMessage({ provider: "google", reason: "reconnect" })).toBe("Keeper can't read Google Calendar any more.");
    expect(problemMessage({ provider: "microsoft", reason: "partial" })).toContain("more events");
  });

  it("lists both providers' events in one day, in start order", () => {
    const microsoft = { ...event({ id: "m1" }), provider: "microsoft" as const, key: "microsoft:m1", startsAt: "2026-12-16T08:00:00.000Z" };
    expect(todaysMeetings([event(), microsoft]).map((e) => e.key)).toEqual(["microsoft:m1", "google:e1"]);
  });
});
