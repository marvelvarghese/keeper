import { freeGaps, hhmm, planSlots, stripPercent, dayMeetings } from "@web-console-next/lib/day-strip";

// KG-29: the day strip's scheduler. Times are local, as the member sees them.
const t = (h: number, m = 0) => new Date(2026, 11, 16, h, m).toISOString();
const ev = (key: string, from: [number, number], to: [number, number]) => ({ key, title: key, startsAt: t(...from), endsAt: t(...to) });
const todo = (id: string, late = false) => ({ id, text: id, late });

describe("the day strip", () => {
  const now = new Date(2026, 11, 16, 10, 5);

  it("finds the free time from now on, rounded to the quarter hour", () => {
    const gaps = freeGaps([ev("sync", [10, 30], [11, 0]), ev("lunch", [12, 30], [13, 30])], now);
    expect(gaps.map((g) => `${hhmm(g.start)}-${hhmm(g.end)}`)).toEqual(["11:00-12:30", "13:30-18:00"]);
  });

  it("skips gaps too short for a to-do and overlapping events", () => {
    const gaps = freeGaps([ev("a", [10, 30], [11, 0]), ev("b", [10, 45], [11, 30]), ev("c", [11, 45], [17, 50])], now);
    expect(gaps).toEqual([]);
  });

  it("places late to-dos first, each in the earliest gap that fits", () => {
    const slots = planSlots([ev("sync", [10, 30], [11, 0])], [todo("read"), todo("survey", true), todo("reply")], now);
    expect(slots.map((s) => `${s.todoId}@${hhmm(s.start)}`)).toEqual(["survey@11:00", "read@11:30", "reply@12:00"]);
  });

  it("leaves out what does not fit today", () => {
    const late = new Date(2026, 11, 16, 17, 10);
    expect(planSlots([], [todo("a"), todo("b")], late).map((s) => s.todoId)).toEqual(["a"]);
    expect(planSlots([], [todo("a")], new Date(2026, 11, 16, 19, 0))).toEqual([]);
  });

  it("starts at 08:00 before the working day", () => {
    const early = new Date(2026, 11, 16, 6, 40);
    expect(hhmm(planSlots([], [todo("a")], early)[0]!.start)).toBe("08:00");
  });

  it("places times on the strip between 08:00 and 18:00", () => {
    expect(stripPercent(new Date(2026, 11, 16, 13, 0), now)).toBe(50);
    expect(stripPercent(new Date(2026, 11, 16, 7, 0), now)).toBe(0);
    expect(stripPercent(new Date(2026, 11, 16, 20, 0), now)).toBe(100);
  });
});

describe("today's meetings with a line for now (KL-3)", () => {
  const day = (h: number, m = 0) => new Date(2027, 0, 4, h, m);
  const ev = (key: string, h: number, more: { allDay?: boolean; declined?: boolean } = {}) => ({
    key,
    title: key,
    startsAt: day(h).toISOString(),
    endsAt: day(h + 1).toISOString(),
    allDay: false,
    declined: false,
    ...more,
  });
  const events = [ev("late", 16), ev("early", 9), ev("noon", 12), ev("holiday", 0, { allDay: true }), ev("no", 10, { declined: true })];

  it("leaves out whole days and what was declined, in order", () => {
    expect(dayMeetings(events, day(8)).meetings.map((e) => e.key)).toEqual(["early", "noon", "late"]);
  });

  it("puts now before the next one to begin, and last when all have", () => {
    expect([day(8), day(9, 30), day(12), day(18)].map((now) => dayMeetings(events, now).nowAt)).toEqual([0, 1, 2, 3]);
    expect(dayMeetings([], day(9))).toEqual({ meetings: [], nowAt: 0 });
  });
});
