// KA-6: the chart geometry (lib/charts.ts): scales, bars, lines, donuts, and
// the filter behind a clicked group.

import type { AggregateGroup, PublicView } from "@saas/contracts/databases";
import { PAD, barLayout, donutArcs, formatNumber, groupFilter, lineLayout, niceScale, sortGroups } from "@/lib/charts";

const g = (label: string, value: number | null, key: string | null = label): AggregateGroup => ({ key, label, value, count: value ?? 0 });
const SIZE = { width: 640, height: 320 };

test("niceScale rounds up to 1, 2 or 5 of a power of ten", () => {
  expect(niceScale(37)).toEqual({ max: 40, ticks: [0, 10, 20, 30, 40] });
  expect(niceScale(0.7)).toEqual({ max: 0.8, ticks: [0, 0.2, 0.4, 0.6, 0.8] });
  expect(niceScale(0)).toEqual({ max: 1, ticks: [0, 1] });
  expect(niceScale(5000).max).toBe(6000);
});

test("groups sort by value, or by label with the empty group last", () => {
  const groups = [g("b", 1), g("", 5, null), g("a", 3), g("10", 2), g("9", 2)];
  expect(sortGroups(groups, "value").map((x) => x.label)).toEqual(["", "a", "10", "9", "b"]);
  expect(sortGroups(groups, "label").map((x) => x.label)).toEqual(["9", "10", "a", "b", ""]);
});

test("vertical bars stand on the axis, scaled to the nice max; horizontal ones grow right", () => {
  const { bars, scale } = barLayout([g("Done", 30), g("Todo", 15)], SIZE);
  expect(scale.max).toBe(30);
  const plotH = SIZE.height - PAD.top - PAD.bottom;
  expect(bars[0]!.h).toBeCloseTo(plotH);
  expect(bars[1]!.h).toBeCloseTo(plotH / 2);
  expect(bars[0]!.y + bars[0]!.h).toBeCloseTo(PAD.top + plotH);
  expect(bars[0]!.w).toBe(48);
  const h = barLayout([g("Done", 30)], SIZE, "horizontal").bars[0]!;
  expect(h.x).toBe(PAD.left);
  expect(h.w).toBeCloseTo(SIZE.width - PAD.left - PAD.right);
});

test("a line runs left to right through each group", () => {
  const { points, path } = lineLayout([g("2026-10", 0), g("2026-11", 10), g("2026-12", 20)], SIZE);
  expect(points.map((p) => p.x)).toEqual([PAD.left, PAD.left + 294, PAD.left + 588]);
  expect(points[0]!.y).toBe(SIZE.height - PAD.bottom);
  expect(points[2]!.y).toBe(PAD.top);
  expect(path).toBe(`M${points[0]!.x} ${points[0]!.y} L${points[1]!.x} ${points[1]!.y} L${points[2]!.x} ${points[2]!.y}`);
});

test("donut slices add up to the circle; past eight the rest are Other", () => {
  const arcs = donutArcs([g("a", 1), g("b", 3)], 100, 100, 80, 50);
  expect(arcs.map((a) => [a.label, a.fraction])).toEqual([
    ["b", 0.75],
    ["a", 0.25],
  ]);
  expect(arcs[0]!.path.startsWith("M100 20 A80 80 0 1 1")).toBe(true);
  const many = donutArcs(Array.from({ length: 12 }, (_, i) => g(`g${i}`, 12 - i)), 0, 0, 10, 5);
  expect(many).toHaveLength(8);
  expect(many[7]!.label).toBe("Other");
  expect(many.reduce((n, a) => n + a.fraction, 0)).toBeCloseTo(1);
  expect(donutArcs([g("only", 5)], 0, 0, 10, 5)[0]!.fraction).toBe(1);
  expect(donutArcs([g("none", 0)], 0, 0, 10, 5)).toEqual([]);
});

test("numbers are short", () => {
  expect([formatNumber(3), formatNumber(2.345), formatNumber(12_345), formatNumber(null)]).toEqual(["3", "2.35", "12.3k", "—"]);
});

test("the rows behind a group: by its value, inside the view's filter", () => {
  const view = { config: { filter: { and: [{ property: "p_x", op: "is_not_empty" }] } } } as unknown as Pick<PublicView, "config">;
  const status = { id: "p_s", type: "status" as const, config: {} };
  expect(groupFilter(view, status, "p_s", "opt_1", "Done")).toEqual({ and: [view.config.filter, { property: "p_s", op: "is", value: "opt_1" }] });
  expect(groupFilter(view, status, "p_s", null, "")).toEqual({ and: [view.config.filter, { property: "p_s", op: "is_empty" }] });
  expect(groupFilter(view, status, "p_s", null, "Without access")).toBeNull();
  const due = { id: "p_d", type: "date" as const, config: {} };
  expect(groupFilter({ config: {} }, due, "p_d", "2026-02", "2026-02")).toEqual({ and: [{ property: "p_d", op: "within", value: { start: "2026-02-01", end: "2026-02-28" } }] });
  expect(groupFilter({ config: {} }, { id: "c", type: "checkbox" as const, config: {} }, "c", "false", "Unchecked")).toEqual({ and: [{ property: "c", op: "is", value: false }] });
  expect(groupFilter({ config: {} }, { id: "r", type: "relation" as const, config: {} }, "r", "pg_1", "A")).toEqual({ and: [{ property: "r", op: "contains", value: "pg_1" }] });
});
