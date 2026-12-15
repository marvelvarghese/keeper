import { daysLeft, daysLeftLabel, filterByKind } from "@web-console-next/lib/search-kinds";

// KG-30: quick find's Pages and Meetings filters, and days left in the trash.

describe("search kinds", () => {
  const results = [
    { id: "a", kind: "page" as const },
    { id: "m", kind: "meeting" as const },
  ];
  it("keeps everything for All and one kind otherwise", () => {
    expect(filterByKind(results, "all").map((r) => r.id)).toEqual(["a", "m"]);
    expect(filterByKind(results, "pages").map((r) => r.id)).toEqual(["a"]);
    expect(filterByKind(results, "meetings").map((r) => r.id)).toEqual(["m"]);
  });
});

describe("days left in the trash", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  it("counts whole days up to the purge", () => {
    expect(daysLeft("2026-12-16T11:00:00Z", now, 30)).toBe(30);
    expect(daysLeft("2026-11-16T13:00:00Z", now, 30)).toBe(1);
    expect(daysLeft("2026-11-01T00:00:00Z", now, 30)).toBe(0);
  });
  it("says it plainly", () => {
    expect(daysLeftLabel(29)).toBe("29 days left");
    expect(daysLeftLabel(1)).toBe("1 day left");
    expect(daysLeftLabel(0)).toBe("Deleted today");
  });
});
