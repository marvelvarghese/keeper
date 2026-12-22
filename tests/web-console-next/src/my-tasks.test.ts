// KD-11: Home's My tasks due dates (lib/my-tasks.ts).

import { dueLabel, isOverdue } from "@/lib/my-tasks";

const now = new Date(2026, 11, 22, 15, 0); // Tuesday 22 December 2026, afternoon

describe("due dates", () => {
  it("is overdue only before today, by its end date when it has one", () => {
    expect(isOverdue({ start: "2026-12-21" }, now)).toBe(true);
    expect(isOverdue({ start: "2026-12-22" }, now)).toBe(false);
    expect(isOverdue({ start: "2026-12-20", end: "2026-12-23" }, now)).toBe(false);
    expect(isOverdue({ start: "2026-12-21T09:00:00.000Z", time: true }, now)).toBe(true);
    expect(isOverdue(null, now)).toBe(false);
  });
  it("words near days, then the date, with the year only when it is another", () => {
    expect(dueLabel({ start: "2026-12-22" }, now)).toBe("Today");
    expect(dueLabel({ start: "2026-12-23" }, now)).toBe("Tomorrow");
    expect(dueLabel({ start: "2026-12-21" }, now)).toBe("Yesterday");
    expect(dueLabel({ start: "2026-12-30" }, now)).toBe("Dec 30");
    expect(dueLabel({ start: "2027-01-05" }, now)).toBe("Jan 5, 2027");
    expect(dueLabel(null, now)).toBe("");
  });
});
