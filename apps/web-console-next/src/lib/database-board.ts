// KD-7: a board's columns and what a drag does. Plain functions, no React.

import type { PropertyValue, PublicProperty, PublicRow, PublicView, SelectOption } from "@saas/contracts/databases";

/** The id of the column for rows with no value. */
export const NO_VALUE = "__none__";

export interface BoardColumn {
  /** An option id, or NO_VALUE. */
  id: string;
  option: SelectOption | null;
  rows: PublicRow[];
}

/** Properties a board can group by: select and status. */
export function groupableProperties(properties: readonly PublicProperty[]): PublicProperty[] {
  return properties.filter((p) => p.type === "select" || p.type === "status");
}

/** The view's group property, else the first status, else the first select. */
export function groupProperty(properties: readonly PublicProperty[], view: PublicView): PublicProperty | undefined {
  const groupable = groupableProperties(properties);
  return (
    groupable.find((p) => p.id === view.config.groupBy) ??
    groupable.find((p) => p.type === "status") ??
    groupable[0]
  );
}

/**
 * A column per option in option order, then "No value", each holding its
 * rows in the order given. An option since removed counts as no value.
 * `hideEmpty` drops columns with no rows (never the one a drag is over).
 */
export function boardColumns(
  property: PublicProperty,
  rows: readonly PublicRow[],
  hideEmpty = false,
): BoardColumn[] {
  const options = property.config.options ?? [];
  const columns = new Map<string, BoardColumn>(options.map((o) => [o.id, { id: o.id, option: o, rows: [] }]));
  const none: BoardColumn = { id: NO_VALUE, option: null, rows: [] };
  for (const row of rows) {
    const v = row.values[property.id];
    const column = typeof v === "string" ? columns.get(v) : undefined;
    (column ?? none).rows.push(row);
  }
  const all = [...columns.values(), none];
  return hideEmpty ? all.filter((c) => c.rows.length > 0) : all;
}

/** The value a row takes in a column. */
export function columnValue(columnId: string): PropertyValue {
  return columnId === NO_VALUE ? null : columnId;
}

/**
 * Where a card dropped at `index` in a column lands among the column's other
 * rows: after the row above it, or before the row below it when it goes
 * first. Null when the column has no other rows.
 */
export function dropAnchor(
  columnRows: readonly PublicRow[],
  rowId: string,
  index: number,
): { afterId: string } | { beforeId: string } | null {
  const others = columnRows.filter((r) => r.id !== rowId);
  if (others.length === 0) return null;
  const at = Math.max(0, Math.min(index, others.length));
  if (at === 0) return { beforeId: others[0]!.id };
  return { afterId: others[at - 1]!.id };
}

/** The rows with one moved to `index` of its column's order, for the optimistic view. */
export function reorderRows(rows: readonly PublicRow[], rowId: string, anchor: { afterId: string } | { beforeId: string }): PublicRow[] {
  const moving = rows.find((r) => r.id === rowId);
  if (!moving) return [...rows];
  const rest = rows.filter((r) => r.id !== rowId);
  const anchorId = "afterId" in anchor ? anchor.afterId : anchor.beforeId;
  const at = rest.findIndex((r) => r.id === anchorId);
  if (at < 0) return [...rows];
  rest.splice("afterId" in anchor ? at + 1 : at, 0, moving);
  return rest;
}

/** Up to three properties a card shows: the view's visible ones, not the group, not empty. */
export function cardProperties(
  properties: readonly PublicProperty[],
  visible: readonly string[] | undefined,
  groupId: string | undefined,
  row: PublicRow,
): PublicProperty[] {
  const order = visible ? visible.map((id) => properties.find((p) => p.id === id)).filter((p): p is PublicProperty => !!p) : properties;
  return order
    .filter((p) => p.id !== groupId)
    .filter((p) => {
      const v = row.values[p.id];
      return v !== undefined && v !== null && v !== false && v !== "" && !(Array.isArray(v) && v.length === 0);
    })
    .slice(0, 3);
}
