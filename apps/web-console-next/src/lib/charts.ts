// KA-6: Keeper's own chart geometry (risk KA-G: no chart library). Bar,
// line and donut shapes as plain numbers and SVG path strings, and the filter
// that lists the rows behind one group. No React, no DOM: tested in jest.

import type {
  AggregateGroup,
  PropertyFilterCondition,
  PropertyFilterGroup,
  PublicProperty,
  PublicView,
} from "@saas/contracts/databases";

export type ChartType = "bar" | "line" | "donut" | "number";

export interface Size {
  width: number;
  height: number;
}

/** Room for the axis labels around the plot. */
export const PAD = { left: 40, right: 12, top: 12, bottom: 28 };

/** A rounded top for the value axis and its ticks: 1, 2 or 5 times a power of ten. */
export function niceScale(
  max: number,
  ticks = 4,
): { max: number; ticks: number[] } {
  if (!(max > 0)) return { max: 1, ticks: [0, 1] };
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step)
    out.push(Number(v.toPrecision(12)));
  return { max: top, ticks: out };
}

/** Groups in the order the chart draws them. */
export function sortGroups(
  groups: readonly AggregateGroup[],
  by: "value" | "label",
): AggregateGroup[] {
  const copy = [...groups];
  if (by === "label")
    return copy.sort((a, b) =>
      a.key === null
        ? 1
        : b.key === null
          ? -1
          : (a.label || "").localeCompare(b.label || "", undefined, {
              numeric: true,
            }),
    );
  return copy.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
}

export interface Bar {
  key: string | null;
  label: string;
  value: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bars over the plot; vertical bars grow up, horizontal ones grow right. */
export function barLayout(
  groups: readonly AggregateGroup[],
  size: Size,
  orientation: "vertical" | "horizontal" = "vertical",
): { bars: Bar[]; scale: ReturnType<typeof niceScale> } {
  const scale = niceScale(Math.max(0, ...groups.map((g) => g.value ?? 0)));
  const plotW = size.width - PAD.left - PAD.right;
  const plotH = size.height - PAD.top - PAD.bottom;
  const n = Math.max(groups.length, 1);
  const band = (orientation === "vertical" ? plotW : plotH) / n;
  const thick = Math.max(2, Math.min(band * 0.7, 48));
  const bars = groups.map((g, i) => {
    const value = Math.max(0, g.value ?? 0);
    const len =
      (value / scale.max) * (orientation === "vertical" ? plotH : plotW);
    if (orientation === "vertical") {
      return {
        key: g.key,
        label: g.label,
        value,
        x: PAD.left + i * band + (band - thick) / 2,
        y: PAD.top + plotH - len,
        w: thick,
        h: len,
      };
    }
    return {
      key: g.key,
      label: g.label,
      value,
      x: PAD.left,
      y: PAD.top + i * band + (band - thick) / 2,
      w: len,
      h: thick,
    };
  });
  return { bars, scale };
}

export interface LinePoint {
  key: string | null;
  label: string;
  value: number;
  x: number;
  y: number;
}

/** Points left to right in the groups' order, and the path through them. */
export function lineLayout(
  groups: readonly AggregateGroup[],
  size: Size,
): { points: LinePoint[]; path: string; scale: ReturnType<typeof niceScale> } {
  const scale = niceScale(Math.max(0, ...groups.map((g) => g.value ?? 0)));
  const plotW = size.width - PAD.left - PAD.right;
  const plotH = size.height - PAD.top - PAD.bottom;
  const step = groups.length > 1 ? plotW / (groups.length - 1) : 0;
  const points = groups.map((g, i) => {
    const value = Math.max(0, g.value ?? 0);
    return {
      key: g.key,
      label: g.label,
      value,
      x: round(PAD.left + (groups.length > 1 ? i * step : plotW / 2)),
      y: round(PAD.top + plotH - (value / scale.max) * plotH),
    };
  });
  const path = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`)
    .join(" ");
  return { points, path, scale };
}

export interface Arc {
  key: string | null;
  label: string;
  value: number;
  fraction: number;
  path: string;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function polar(
  cx: number,
  cy: number,
  r: number,
  turn: number,
): [number, number] {
  const a = turn * 2 * Math.PI - Math.PI / 2;
  return [round(cx + r * Math.cos(a)), round(cy + r * Math.sin(a))];
}

/** Donut slices from the top, clockwise; past `maxSlices` the rest are one "Other". */
export function donutArcs(
  groups: readonly AggregateGroup[],
  cx: number,
  cy: number,
  r: number,
  inner: number,
  maxSlices = 8,
): Arc[] {
  const sorted = sortGroups(
    groups.filter((g) => (g.value ?? 0) > 0),
    "value",
  );
  const kept = sorted.slice(0, maxSlices - 1);
  const rest = sorted.slice(maxSlices - 1);
  const slices =
    rest.length > 1
      ? [
          ...kept,
          {
            key: "__other",
            label: "Other",
            value: rest.reduce((n, g) => n + (g.value ?? 0), 0),
            count: 0,
          },
        ]
      : sorted.slice(0, maxSlices);
  const total = slices.reduce((n, g) => n + (g.value ?? 0), 0);
  if (total <= 0) return [];
  let at = 0;
  return slices.map((g) => {
    const fraction = (g.value ?? 0) / total;
    const from = at;
    const to = at + fraction;
    at = to;
    // A whole circle cannot be one arc: draw it as two halves.
    if (fraction >= 0.9999) {
      const path = `M${cx} ${cy - r} A${r} ${r} 0 1 1 ${cx} ${cy + r} A${r} ${r} 0 1 1 ${cx} ${cy - r} M${cx} ${cy - inner} A${inner} ${inner} 0 1 0 ${cx} ${cy + inner} A${inner} ${inner} 0 1 0 ${cx} ${cy - inner} Z`;
      return {
        key: g.key,
        label: g.label,
        value: g.value ?? 0,
        fraction,
        path,
      };
    }
    const large = fraction > 0.5 ? 1 : 0;
    const [x0, y0] = polar(cx, cy, r, from);
    const [x1, y1] = polar(cx, cy, r, to);
    const [x2, y2] = polar(cx, cy, inner, to);
    const [x3, y3] = polar(cx, cy, inner, from);
    const path = `M${x0} ${y0} A${r} ${r} 0 ${large} 1 ${x1} ${y1} L${x2} ${y2} A${inner} ${inner} 0 ${large} 0 ${x3} ${y3} Z`;
    return { key: g.key, label: g.label, value: g.value ?? 0, fraction, path };
  });
}

/** A number as a chart writes it: whole, or to two places; thousands as k. */
export function formatNumber(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 10_000) return `${Number((n / 1000).toFixed(1))}k`;
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

function monthEnd(key: string): string {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m!, 0));
  return d.toISOString().slice(0, 10);
}

/**
 * The condition that lists one group's rows: the view's filter and the
 * group's value (by the property's type), or none for "Without access".
 */
export function groupFilter(
  view: Pick<PublicView, "config">,
  property: Pick<PublicProperty, "id" | "type" | "config"> | null,
  groupBy: string | null,
  key: string | null,
  label: string,
  dateUnit: "day" | "week" | "month" | "year" = "month",
): PropertyFilterGroup | null {
  if (!groupBy) return view.config.filter ?? null;
  let c: PropertyFilterCondition | null;
  if (key === null)
    c =
      label === "Without access" ? null : { property: groupBy, op: "is_empty" };
  else if (groupBy === "title")
    c = { property: "title", op: "equals", value: key };
  else if (groupBy === "created_by")
    c = { property: "created_by", op: "is", value: key };
  else if (!property) c = null;
  else {
    const t =
      property.type === "rollup" || property.type === "formula"
        ? (property.config.resultType ?? "text")
        : property.type;
    if (t === "select" || t === "status")
      c = { property: groupBy, op: "is", value: key };
    else if (t === "checkbox" || t === "boolean")
      c = { property: groupBy, op: "is", value: key === "true" };
    else if (
      t === "multi_select" ||
      t === "person" ||
      t === "files" ||
      t === "relation" ||
      t === "list"
    )
      c = { property: groupBy, op: "contains", value: key };
    else if (t === "number")
      c = { property: groupBy, op: "=", value: Number(key) };
    else if (t === "date") {
      if (dateUnit === "day") c = { property: groupBy, op: "on", value: key };
      else if (dateUnit === "month")
        c = {
          property: groupBy,
          op: "within",
          value: { start: `${key}-01`, end: monthEnd(key) },
        };
      else if (dateUnit === "year")
        c = {
          property: groupBy,
          op: "within",
          value: { start: `${key}-01-01`, end: `${key}-12-31` },
        };
      else c = null;
    } else c = { property: groupBy, op: "equals", value: key };
  }
  if (!c) return null;
  return view.config.filter ? { and: [view.config.filter, c] } : { and: [c] };
}
