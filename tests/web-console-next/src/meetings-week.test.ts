import {
  needsNotes,
  nowPct,
  shiftWeek,
  startOfWeek,
  statusLine,
  waitingForNotes,
  weekDays,
  weekItems,
  weekLabel,
  weekWindow,
} from "@web-console-next/lib/meetings-week";
import { buildSidebarNav, screenTitle } from "@web-console-next/lib/nav";
import { workspaceMeetingsPath } from "@web-console-next/lib/routes";

// Local times throughout: the week is the reader's.
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const monday = startOfWeek(new Date(2026, 11, 16, 10, 5)); // Wednesday 16 December 2026

function event(key: string, start: string, end: string, extra: Partial<{ allDay: boolean; declined: boolean; attendees: unknown[] }> = {}) {
  return { key, title: key, startsAt: start, endsAt: end, allDay: false, declined: false, attendees: [{}], ...extra };
}

function meeting(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    pageId: `pg_${id}`,
    title: id,
    state: "idle",
    startedAt: null,
    endedAt: null,
    createdAt: at(16, 9),
    notesAt: null,
    calendarEvent: null,
    ...extra,
  } as Parameters<typeof needsNotes>[0];
}

describe("KG-24: the week", () => {
  it("starts on Monday, shows five days, and asks for Monday to Saturday", () => {
    expect(monday.getDay()).toBe(1);
    expect(monday.getDate()).toBe(14);
    expect(weekDays(monday).map((d) => d.getDate())).toEqual([14, 15, 16, 17, 18]);
    const { from, to } = weekWindow(monday);
    expect(from.getDate()).toBe(14);
    expect(to.getDate()).toBe(19);
    expect(startOfWeek(new Date(2026, 11, 20)).getDate()).toBe(14); // Sunday belongs to the week before
    expect(weekLabel(monday)).toBe("14 to 18 December");
    expect(weekLabel(shiftWeek(monday, 2))).toBe("28 December to 1 January");
  });

  it("has all seven days and every hour in a phone's list (KZ-21)", () => {
    expect(weekDays(monday, 7).map((d) => d.getDate())).toEqual([14, 15, 16, 17, 18, 19, 20]);
    expect(weekWindow(monday, 7).to.getDate()).toBe(21);
    expect(weekLabel(monday, 7)).toBe("14 to 20 December");
    const items = weekItems(monday, [event("google:weekend", at(19, 10), at(19, 11)), event("google:night", at(16, 21), at(16, 22)), event("google:next", at(21, 9), at(21, 10))], [], 7);
    expect(items.map((i) => [i.key, i.day])).toEqual([["google:night", 2], ["google:weekend", 5]]);
  });

  it("places events between 08:00 and 18:00 and folds an event's meeting into it", () => {
    const items = weekItems(
      monday,
      [
        event("google:sync", at(16, 10, 30), at(16, 11)),
        event("google:allday", at(16, 0), at(17, 0), { allDay: true }),
        event("google:declined", at(17, 9), at(17, 10), { declined: true }),
        event("google:weekend", at(19, 10), at(19, 11)),
        event("google:early", at(15, 7), at(15, 9)),
        event("google:lunch", at(16, 12, 30), at(16, 13, 30), { attendees: [] }),
      ],
      [
        meeting("m1", { calendarEvent: { provider: "google", eventId: "sync" }, title: "Weekly product sync", state: "ready" }),
        meeting("m2", { startedAt: at(14, 16, 30), endedAt: at(14, 17, 30), state: "ready", notesAt: at(14, 18) }),
      ],
    );
    expect(items.map((i) => [i.key, i.day, i.status])).toEqual([
      ["meeting:m2", 0, "notes"],
      ["google:early", 1, "upcoming"],
      ["google:sync", 2, "needs-notes"],
      ["google:lunch", 2, "personal"],
    ]);
    const sync = items.find((i) => i.key === "google:sync")!;
    expect(sync.title).toBe("Weekly product sync");
    expect(sync.topPct).toBeCloseTo(25);
    expect(sync.heightPct).toBeCloseTo(5);
    const early = items.find((i) => i.key === "google:early")!;
    expect(early.topPct).toBe(0);
    expect(early.heightPct).toBeCloseTo(10);
  });

  it("lists the recorded meetings still without notes, newest first", () => {
    const list = waitingForNotes([
      meeting("a", { state: "ready", startedAt: at(14, 9) }),
      meeting("b", { state: "ready", startedAt: at(15, 9) }),
      meeting("c", { state: "ready", startedAt: at(15, 10), notesAt: at(15, 11) }),
      meeting("d", { state: "transcribing", startedAt: at(16, 9) }),
    ]);
    expect(list.map((m) => m.id)).toEqual(["b", "a"]);
  });

  it("draws the now line only inside the day's hours and words each status", () => {
    expect(nowPct(new Date(2026, 11, 16, 13, 0))).toBeCloseTo(50);
    expect(nowPct(new Date(2026, 11, 16, 7, 59))).toBeNull();
    expect(statusLine({ status: "needs-notes" })).toBe("Recorded, notes not written yet");
    expect(statusLine({ status: "personal" })).toBe("Just you");
  });

  it("is a sidebar link at /w/<slug>/meetings that the top bar calls Meetings", () => {
    expect(workspaceMeetingsPath("acme")).toBe("/w/acme/meetings");
    expect(screenTitle("/w/acme/meetings")).toBe("Meetings");
    expect(buildSidebarNav("acme").places.map((i) => i.id)).toEqual(["home", "meetings", "ask"]);
  });
});
