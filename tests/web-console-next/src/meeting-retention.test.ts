import { daysOf, deletesLine, deletesSooner, KEEP, keptFor, RETENTION_OPTIONS } from "@web-console-next/lib/meetings/retention";

// KV-6: how long transcripts are kept, in words.

describe("retention", () => {
  it("offers never, and 1 to 365 days", () => {
    expect(RETENTION_OPTIONS.map((o) => daysOf(o.value))).toEqual([null, 1, 7, 30, 90, 365]);
    expect(RETENTION_OPTIONS[0]).toEqual({ value: KEEP, label: "Keep them" });
    expect([keptFor(1), keptFor(7), keptFor(365)]).toEqual(["After 1 day", "After 7 days", "After a year"]);
  });

  it("asks only before it deletes sooner", () => {
    expect(deletesSooner(null, 7)).toBe(true);
    expect(deletesSooner(30, 7)).toBe(true);
    expect(deletesSooner(7, 30)).toBe(false);
    expect(deletesSooner(7, null)).toBe(false);
    expect(deletesSooner(7, 7)).toBe(false);
  });

  it("says when a transcript goes", () => {
    const now = Date.parse("2026-12-22T10:00:00Z");
    expect(deletesLine("2026-12-29T10:00:00Z", now, "en-GB")).toBe("This transcript will be deleted on 29/12/2026.");
    expect(deletesLine("2026-12-22T09:59:00Z", now)).toBe("This transcript is about to be deleted.");
    expect(deletesLine(null, now)).toBeNull();
    expect(deletesLine(undefined, now)).toBeNull();
  });
});
