/**
 * The order rows are shown in (keeper-desktop KL-2): a view on the main card
 * says it, and a row in the second card steps through it. Dependency-free.
 */

const shown = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

/** `view` is whoever shows the rows; null takes its order back. */
export function sayRowOrder(view: string, ids: readonly string[] | null): void {
  const before = shown.get(view);
  if (ids === null ? !before : before && before.length === ids.length && before.every((id, i) => id === ids[i])) return;
  if (ids === null) shown.delete(view);
  else shown.set(view, ids);
  listeners.forEach((l) => l());
}

export function onRowOrder(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The first view on screen that shows `rowId`, in its order; the same array until it changes. */
export function rowOrderWith(rowId: string): readonly string[] | null {
  for (const ids of shown.values()) if (ids.includes(rowId)) return ids;
  return null;
}

export interface RowSteps {
  before: string | null;
  after: string | null;
  /** From 1. */
  at: number;
  of: number;
}

/** The rows before and after one; null where there is nothing to step through. */
export function rowSteps(ids: readonly string[] | null, rowId: string): RowSteps | null {
  const i = ids?.indexOf(rowId) ?? -1;
  if (!ids || i < 0 || ids.length < 2) return null;
  return { before: ids[i - 1] ?? null, after: ids[i + 1] ?? null, at: i + 1, of: ids.length };
}
