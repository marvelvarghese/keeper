// KA-5: the timeline's window, axis, bars and drags (lib/database-timeline.ts).

import type { PublicRow, PublicView } from "@saas/contracts/databases";
import { barBox, dayAt, dragged, shiftAnchor, spanOf, ticks, timelineWindow, valuesFor, windowFilter, xOf } from "@/lib/database-timeline";

const row = (values: PublicRow["values"]) => ({ values });

describe("the window and its axis", () => {
  test("a month window starts a quarter before the anchor; x and day agree", () => {
    const w = timelineWindow("month", "2026-12-22");
    expect(w).toEqual({ start: "2026-12-08", end: "2027-02-01", days: 56, dayWidth: 28 });
    expect(xOf(w, "2026-12-22")).toBe(14 * 28);
    expect(dayAt(w, 14 * 28 + 5)).toBe("2026-12-22");
    expect(shiftAnchor("month", "2026-12-22", 1)).toBe("2027-02-02");
  });

  test("ticks: Mondays in a month window, month starts in a year window", () => {
    const m = ticks(timelineWindow("month", "2026-12-22"), "month");
    expect(m[0]).toEqual({ day: "2026-12-14", x: 6 * 28, label: "Dec 14" });
    const y = ticks(timelineWindow("year", "2026-12-22"), "year");
    expect(y.map((t) => t.label).slice(0, 3)).toEqual(["Oct", "Nov", "Dec"]);
    expect(y.find((t) => t.day === "2027-01-01")!.label).toBe("Jan 2027");
  });
});

describe("bars", () => {
  test("a span from one date property's range, or two properties", () => {
    expect(spanOf(row({ s: { start: "2026-12-20", end: "2026-12-24" } }), "s", null)).toEqual({ start: "2026-12-20", end: "2026-12-24" });
    expect(spanOf(row({ s: { start: "2026-12-20" }, e: { start: "2026-12-27" } }), "s", "e")).toEqual({ start: "2026-12-20", end: "2026-12-27" });
    expect(spanOf(row({ s: { start: "2026-12-20" }, e: { start: "2026-12-01" } }), "s", "e")).toEqual({ start: "2026-12-20", end: "2026-12-20" });
    expect(spanOf(row({}), "s", null)).toBeNull();
  });

  test("a bar's box, cut at the window's edges, or none outside it", () => {
    const w = timelineWindow("month", "2026-12-22");
    expect(barBox(w, { start: "2026-12-10", end: "2026-12-12" })).toEqual({ left: 56, width: 84, cutLeft: false, cutRight: false });
    expect(barBox(w, { start: "2026-12-01", end: "2026-12-09" })).toEqual({ left: 0, width: 56, cutLeft: true, cutRight: false });
    expect(barBox(w, { start: "2027-03-01", end: "2027-03-02" })).toBeNull();
  });

  test("dragging moves, or moves one edge without crossing the other", () => {
    const s = { start: "2026-12-20", end: "2026-12-24" };
    expect(dragged(s, "move", 3)).toEqual({ start: "2026-12-23", end: "2026-12-27" });
    expect(dragged(s, "start", 2)).toEqual({ start: "2026-12-22", end: "2026-12-24" });
    expect(dragged(s, "start", 9)).toEqual({ start: "2026-12-24", end: "2026-12-24" });
    expect(dragged(s, "end", -9)).toEqual({ start: "2026-12-20", end: "2026-12-20" });
  });

  test("what a drag writes: a range on one property, or two properties; time of day kept", () => {
    expect(valuesFor(row({ s: { start: "2026-12-20" } }), "s", null, { start: "2026-12-21", end: "2026-12-23" })).toEqual({ s: { start: "2026-12-21", end: "2026-12-23" } });
    expect(valuesFor(row({ s: { start: "2026-12-20T09:00", time: true } }), "s", null, { start: "2026-12-21", end: "2026-12-21" })).toEqual({
      s: { start: "2026-12-21T09:00", time: true },
    });
    expect(valuesFor(row({ s: { start: "2026-12-20" }, e: { start: "2026-12-22" } }), "s", "e", { start: "2026-12-21", end: "2026-12-25" })).toEqual({
      s: { start: "2026-12-21" },
      e: { start: "2026-12-25" },
    });
  });

  test("a window asks for its days and 90 before, inside the view's filter", () => {
    const w = timelineWindow("week", "2026-12-22");
    const view = { config: { filter: { and: [{ property: "p", op: "is_not_empty" }] } } } as unknown as PublicView;
    expect(windowFilter(view, "s", w)).toEqual({
      and: [view.config.filter, { property: "s", op: "within", value: { start: "2026-09-18", end: "2027-01-06" } }],
    });
  });
});
