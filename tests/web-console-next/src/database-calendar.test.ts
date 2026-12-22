// KD-8: the calendar's month grid, bars and month query (lib/database-calendar.ts).

import type { PublicProperty, PublicRow, PublicView } from "@saas/contracts/databases";
import {
  addDays,
  dateProperty,
  daysBetween,
  gridRange,
  monthFilter,
  monthGrid,
  monthTitle,
  movedDate,
  noDateFilter,
  shiftMonth,
  weekSegments,
} from "@/lib/database-calendar";

function prop(id: string, type: PublicProperty["type"]): PublicProperty {
  return { id, databaseId: "pg_db", name: id, type, config: {}, position: "a" };
}
function row(id: string, start?: string, end?: string): PublicRow {
  const values: PublicRow["values"] = start ? { prop_d: end ? { start, end } : { start } } : {};
  return { id, title: id, icon: null, createdAt: "", createdBy: "usr_a", updatedAt: "", position: id, values };
}
function view(config: PublicView["config"] = {}): PublicView {
  return { id: "view_c", databaseId: "pg_db", name: "Calendar", type: "calendar", config, position: "a0" };
}

describe("days", () => {
  it("adds and counts days across month and year ends", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysBetween("2026-12-22", "2027-01-05")).toBe(14);
  });
  it("keeps the date across a daylight-saving change", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
  });
  it("moves between months", () => {
    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
    expect(monthTitle(2026, 11)).toBe("December 2026");
  });
});

describe("the month grid", () => {
  it("holds whole weeks from Monday, the 1st's week to the last day's", () => {
    const grid = monthGrid(2026, 11); // December 2026 starts on a Tuesday
    expect(grid[0]![0]).toBe("2026-11-30");
    expect(grid[0]![1]).toBe("2026-12-01");
    expect(grid.length).toBe(5);
    expect(gridRange(grid)).toEqual({ start: "2026-11-30", end: "2027-01-03" });
    expect(grid.every((w) => w.length === 7)).toBe(true);
  });
  it("is six weeks when the month needs them", () => {
    expect(monthGrid(2026, 7).length).toBe(6); // August 2026 starts on a Saturday, 31 days
  });
  it("is four weeks for a February that fits", () => {
    expect(monthGrid(2027, 1).length).toBe(4); // February 2027 starts on a Monday
  });
});

describe("the month's query", () => {
  it("asks only for the grid's days, with the view's own filter", () => {
    const range = { start: "2026-11-30", end: "2027-01-03" };
    expect(monthFilter(view(), "prop_d", range)).toEqual({ and: [{ property: "prop_d", op: "within", value: range }] });
    const own = { and: [{ property: "prop_s", op: "is_empty" }] };
    expect(monthFilter(view({ filter: own }), "prop_d", range)).toEqual({ and: [own, { property: "prop_d", op: "within", value: range }] });
    expect(noDateFilter(view(), "prop_d")).toEqual({ and: [{ property: "prop_d", op: "is_empty" }] });
  });
  it("shows by the view's date property, else the first", () => {
    const props = [prop("prop_x", "text"), prop("prop_d", "date"), prop("prop_e", "date")];
    expect(dateProperty(props, view())?.id).toBe("prop_d");
    expect(dateProperty(props, view({ dateProperty: "prop_e" }))?.id).toBe("prop_e");
    expect(dateProperty([prop("prop_x", "text")], view())).toBeUndefined();
  });
});

describe("bars", () => {
  const grid = monthGrid(2026, 11);
  it("sits a row on its start date", () => {
    const weeks = weekSegments(grid, [row("a", "2026-12-02"), row("none")], "prop_d");
    expect(weeks[0]).toEqual([{ row: expect.objectContaining({ id: "a" }), col: 2, span: 1, continuesLeft: false, continuesRight: false, lane: 0 }]);
    expect(weeks.slice(1).every((w) => w.length === 0)).toBe(true);
  });
  it("spans to the end date and is cut at the week's edges", () => {
    const weeks = weekSegments(grid, [row("a", "2026-12-04", "2026-12-09")], "prop_d");
    expect(weeks[0]![0]).toMatchObject({ col: 4, span: 3, continuesLeft: false, continuesRight: true });
    expect(weeks[1]![0]).toMatchObject({ col: 0, span: 3, continuesLeft: true, continuesRight: false });
  });
  it("lays overlapping rows in separate lanes, longer first", () => {
    const weeks = weekSegments(grid, [row("short", "2026-12-08"), row("long", "2026-12-08", "2026-12-10"), row("later", "2026-12-11")], "prop_d");
    const byId = Object.fromEntries(weeks[1]!.map((s) => [s.row.id, s.lane]));
    expect(byId).toEqual({ long: 0, short: 1, later: 0 });
  });
  it("treats an end before the start as one day", () => {
    expect(weekSegments(grid, [row("a", "2026-12-09", "2026-12-01")], "prop_d")[1]![0]).toMatchObject({ col: 2, span: 1 });
  });
});

describe("moving a row", () => {
  it("keeps its length and time of day", () => {
    expect(movedDate({ start: "2026-12-02", end: "2026-12-04" }, "2026-12-30")).toEqual({ start: "2026-12-30", end: "2027-01-01" });
    expect(movedDate({ start: "2026-12-02T09:30:00.000Z", time: true }, "2026-12-05")).toEqual({ start: "2026-12-05T09:30:00.000Z", time: true });
    expect(movedDate(undefined, "2026-12-05")).toEqual({ start: "2026-12-05" });
  });
});
