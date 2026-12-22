import { dateFromQuery, formatMentionDate, isoDay, newReminderId } from "@/lib/date-mention";

// A Tuesday.
const NOW = new Date(2026, 11, 22, 10, 0, 0);

describe("lib/date-mention (KB-7)", () => {
  it.each([
    ["today", "2026-12-22"],
    ["Tomorrow", "2026-12-23"],
    ["yesterday", "2026-12-21"],
    ["friday", "2026-12-25"],
    ["fri", "2026-12-25"],
    ["tuesday", "2026-12-29"],
    ["next friday", "2027-01-01"],
    ["2026-12-31", "2026-12-31"],
    ["1/5", "2026-01-05"],
  ])("%s → %s", (q, day) => {
    expect(dateFromQuery(q, NOW)).toBe(day);
  });

  it.each(["", "someday", "2026-02-30", "13/1", "fridays are fun"])("%j names no date", (q) => {
    expect(dateFromQuery(q, NOW)).toBeNull();
  });

  it("reads relatively within the week, and as a date beyond", () => {
    expect(formatMentionDate("2026-12-22", false, NOW, "en-US")).toBe("Today");
    expect(formatMentionDate("2026-12-23", false, NOW, "en-US")).toBe("Tomorrow");
    expect(formatMentionDate("2026-12-25", false, NOW, "en-US")).toBe("Friday");
    expect(formatMentionDate("2027-01-15", false, NOW, "en-US")).toBe("Jan 15, 2027");
    expect(formatMentionDate("2026-12-31", false, NOW, "en-US")).toBe("Dec 31");
    expect(formatMentionDate(new Date(2026, 11, 25, 15, 0).toISOString(), true, NOW, "en-US")).toBe("Friday, 3:00 PM");
    expect(formatMentionDate("not a date", false, NOW)).toBe("not a date");
  });

  it("makes reminder ids of the right shape", () => {
    expect(newReminderId()).toMatch(/^rem_[0-9a-f]{32}$/);
    expect(isoDay(NOW)).toBe("2026-12-22");
  });
});
