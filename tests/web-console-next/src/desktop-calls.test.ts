// KG-20: the desktop app's call prompt — its address in and out, and which
// calendar meeting a noticed call most likely is.

import type { CalendarEvent } from "@saas/contracts/calendar";
import { eventForCall } from "@/lib/calendar";
import { CALL_PROMPT_DONE_PATH, CALL_PROMPT_PATH, callPromptDone, readCallPrompt } from "@/lib/desktop";

function event(id: string, startsAt: string, endsAt: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    provider: "google",
    id,
    key: `google:${id}`,
    title: id,
    startsAt,
    endsAt,
    allDay: false,
    attendees: [
      { name: "Ada", email: null, self: true, organizer: true, response: "accepted" },
      { name: "Jonah", email: null, self: false, organizer: false, response: "accepted" },
    ],
    conferenceUrl: null,
    location: null,
    declined: false,
    ...overrides,
  };
}

describe("the prompt's address", () => {
  it("is the shell's (src-tauri/src/call_watch.rs)", () => {
    expect(CALL_PROMPT_PATH).toBe("/desktop/call");
    expect(CALL_PROMPT_DONE_PATH).toBe("/desktop/call/done");
  });

  it("reads the app and the auto flag, bounded", () => {
    expect(readCallPrompt("?app=Zoom&auto=0")).toEqual({ app: "Zoom", auto: false });
    expect(readCallPrompt("?app=a+call+in+Chrome&auto=1")).toEqual({ app: "a call in Chrome", auto: true });
    expect(readCallPrompt("")).toEqual({ app: "A call", auto: false });
    expect(readCallPrompt(`?app=${"x".repeat(200)}`).app).toHaveLength(80);
  });

  it("answers as the shell expects", () => {
    expect(callPromptDone({ action: "record", event: "google:abc_1" })).toBe("/desktop/call/done?action=record&event=google%3Aabc_1");
    expect(callPromptDone({ action: "record", event: null })).toBe("/desktop/call/done?action=record");
    expect(callPromptDone({ action: "dismiss" })).toBe("/desktop/call/done?action=dismiss");
  });
});

describe("which meeting the call is", () => {
  const now = new Date("2026-12-16T10:32:00Z");

  it("picks the meeting on now, the latest started first", () => {
    const sync = event("sync", "2026-12-16T10:30:00Z", "2026-12-16T11:00:00Z");
    const long = event("workshop", "2026-12-16T09:00:00Z", "2026-12-16T12:00:00Z");
    const past = event("standup", "2026-12-16T09:15:00Z", "2026-12-16T09:30:00Z");
    expect(eventForCall([long, past, sync], now)?.id).toBe("sync");
  });

  it("counts a meeting from five minutes before it starts", () => {
    const soon = event("soon", "2026-12-16T10:36:00Z", "2026-12-16T11:00:00Z");
    expect(eventForCall([soon], now)?.id).toBe("soon");
    const later = event("later", "2026-12-16T10:40:00Z", "2026-12-16T11:00:00Z");
    expect(eventForCall([later], now)).toBeNull();
  });

  it("leaves out declined, all-day and solo events", () => {
    const declined = event("no", "2026-12-16T10:30:00Z", "2026-12-16T11:00:00Z", { declined: true });
    const allDay = event("day", "2026-12-16T00:00:00Z", "2026-12-17T00:00:00Z", { allDay: true });
    const solo = event("focus", "2026-12-16T10:00:00Z", "2026-12-16T11:00:00Z", {
      attendees: [{ name: "Ada", email: null, self: true, organizer: true, response: "accepted" }],
    });
    expect(eventForCall([declined, allDay, solo], now)).toBeNull();
  });
});
