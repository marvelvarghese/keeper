import { dayLanes, defaultSelection, foldLanes, shownSelection } from "@web-console-next/lib/meetings-week";
import { meetingLine, meetingPeople } from "@web-console-next/lib/meetings/meeting-line";

describe("KP-18: overlapping meetings sit side by side", () => {
  it("gives blocks that do not overlap the whole day", () => {
    const lanes = dayLanes([{ key: "a", topPct: 0, heightPct: 10 }, { key: "b", topPct: 20, heightPct: 10 }], 5);
    expect(lanes.get("a")).toEqual({ col: 0, cols: 1 });
    expect(lanes.get("b")).toEqual({ col: 0, cols: 1 });
  });

  it("puts short meetings a minute apart side by side, by their drawn height", () => {
    const lanes = dayLanes([{ key: "a", topPct: 35, heightPct: 0.2 }, { key: "b", topPct: 35.2, heightPct: 0.2 }], 7);
    expect(lanes.get("a")).toEqual({ col: 0, cols: 2 });
    expect(lanes.get("b")).toEqual({ col: 1, cols: 2 });
  });

  it("reuses a lane once it is free, within a chain of overlaps", () => {
    const lanes = dayLanes(
      [
        { key: "a", topPct: 0, heightPct: 20 },
        { key: "b", topPct: 10, heightPct: 20 },
        { key: "c", topPct: 22, heightPct: 5 },
      ],
      5,
    );
    expect(lanes.get("a")).toEqual({ col: 0, cols: 2 });
    expect(lanes.get("b")).toEqual({ col: 1, cols: 2 });
    expect(lanes.get("c")).toEqual({ col: 0, cols: 2 });
  });
});

describe("KP-18: the meeting shown when nothing is chosen", () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 21, h, m);
  const items = [
    { key: "past", day: 0, start: at(9), end: at(10) },
    { key: "now", day: 0, start: at(11), end: at(12) },
    { key: "later", day: 0, start: at(15), end: at(16) },
    { key: "tomorrow", day: 1, start: at(9), end: at(10) },
  ];
  it("is the one on now, else the next today, else none", () => {
    expect(defaultSelection(items, 0, at(11, 30))).toBe("now");
    expect(defaultSelection(items, 0, at(13))).toBe("later");
    expect(defaultSelection(items, 0, at(17))).toBeNull();
    expect(defaultSelection(items, -1, at(11))).toBeNull();
  });

  it("KP-23: keeps a choice in the week shown, and drops one from another week", () => {
    expect(shownSelection("past", items, 0, at(11, 30))).toBe("past");
    expect(shownSelection("last-week", items, 0, at(11, 30))).toBe("now");
    expect(shownSelection("last-week", items, -1, at(11, 30))).toBeNull();
    expect(shownSelection(null, items, 0, at(13))).toBe("later");
  });
});

describe("KP-18: the line under a meeting's title", () => {
  const now = new Date(2026, 11, 21, 16, 0);
  const ev = (attendees: { name: string | null; email: string | null }[]) => ({
    provider: "google" as const,
    eventId: "e",
    title: "Design review",
    startsAt: new Date(2026, 11, 21, 15, 30).toISOString(),
    endsAt: new Date(2026, 11, 21, 16, 15).toISOString(),
    attendees,
  });
  it("says the day, the time and who else was there", () => {
    const m = { calendarEvent: ev([{ name: "Asha", email: "a@x" }, { name: null, email: "tomas@x" }, { name: "Linh", email: "l@x" }, { name: "Me", email: "me@x" }]), startedAt: null, createdAt: now.toISOString() };
    expect(meetingLine(m, now, "ME@x")).toBe("Today, 15:30, with Asha, tomas and Linh");
  });
  it("leaves the people out where they are shown beside it (KZ-21)", () => {
    const m = { calendarEvent: ev([{ name: "Asha", email: "a@x" }, { name: null, email: "tomas@x" }, { name: "Me", email: "me@x" }]), startedAt: null, createdAt: now.toISOString() };
    expect(meetingLine(m, now, "me@x", false)).toBe("Today, 15:30");
    expect(meetingPeople(m, "me@x")).toEqual(["Asha", "tomas"]);
    expect(meetingPeople({ calendarEvent: null })).toEqual([]);
  });
  it("falls back to when it started, with no one named", () => {
    const m = { calendarEvent: null, startedAt: new Date(2026, 11, 20, 9, 5).toISOString(), createdAt: now.toISOString() };
    expect(meetingLine(m, now)).toBe("Yesterday, 09:05");
    const old = { calendarEvent: null, startedAt: new Date(2026, 11, 16, 9, 5).toISOString(), createdAt: now.toISOString() };
    expect(meetingLine(old, now)).toBe("Wed 16 Dec, 09:05");
  });
});

describe("KP-20: a crowded hour folds into +N more", () => {
  const burst = ["a", "b", "c", "d", "e", "f"].map((key, i) => ({ key, topPct: 80 + i * 0.3, heightPct: 0.2 }));
  it("shows two lanes and folds the rest into one chip in the third", () => {
    const { lanes, hidden, more } = foldLanes(burst, 7, 3);
    expect(lanes.get("a")).toEqual({ col: 0, cols: 3 });
    expect(lanes.get("b")).toEqual({ col: 1, cols: 3 });
    expect([...hidden]).toEqual(["c", "d", "e", "f"]);
    expect(more).toEqual([{ firstKey: "c", topPct: 80.6, count: 4 }]);
  });
  it("leaves a run that fits as it is", () => {
    const { lanes, hidden, more } = foldLanes(burst.slice(0, 3), 7, 3);
    expect(lanes.get("c")).toEqual({ col: 2, cols: 3 });
    expect(hidden.size).toBe(0);
    expect(more).toEqual([]);
  });
});
