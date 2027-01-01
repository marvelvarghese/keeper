/**
 * The library (KG-23): every page the member can open, as one table. The
 * server sorts, pages and keeps to the member's own pages; this module is the
 * rest — which rows a filter keeps, whose name the Owner column shows, and the
 * selection. Dependency-free.
 */

/** The chips above the table. `mine` is asked of the server; the others filter what it sent. */
export type LibraryFilter = "all" | "pages" | "meetings" | "mine";

export const LIBRARY_FILTERS: ReadonlyArray<{ id: LibraryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "pages", label: "Pages" },
  { id: "meetings", label: "Meetings" },
  { id: "mine", label: "Created by me" },
];

export interface LibraryRowLike {
  id: string;
  title: string;
}

/**
 * The rows a filter keeps. A meeting page is one whose id is in
 * `meetingPageIds` (the workspace's meetings); `text` matches the title,
 * ignoring case.
 */
export function filterLibrary<T extends LibraryRowLike>(
  rows: ReadonlyArray<T>,
  opts: { filter: LibraryFilter; text: string; meetingPageIds: ReadonlySet<string> },
): T[] {
  const needle = opts.text.trim().toLowerCase();
  return rows.filter((row) => {
    if (opts.filter === "pages" && opts.meetingPageIds.has(row.id)) return false;
    if (opts.filter === "meetings" && !opts.meetingPageIds.has(row.id)) return false;
    return needle.length === 0 || row.title.toLowerCase().includes(needle);
  });
}

export interface MemberNameLike {
  subjectId: string;
  displayName?: string | null;
  email?: string | null;
}

/** "You", the member's name, their email, or "Someone" for an id nobody knows. */
export function ownerName(createdBy: string, members: ReadonlyArray<MemberNameLike>, selfId: string | null): string {
  if (selfId && createdBy === selfId) return "You";
  const member = members.find((m) => m.subjectId === createdBy);
  const name = member?.displayName?.trim() || member?.email?.trim();
  return name || "Someone";
}

/** The selection with `id` added, or taken out if it was in. */
export function toggleSelected(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Are all the shown rows selected (and is there at least one)? */
export function allShownSelected(selected: ReadonlySet<string>, shownIds: ReadonlyArray<string>): boolean {
  return shownIds.length > 0 && shownIds.every((id) => selected.has(id));
}

/** Select every shown row, or, when they all are, clear them. */
export function toggleAllShown(selected: ReadonlySet<string>, shownIds: ReadonlyArray<string>): Set<string> {
  const next = new Set(selected);
  if (allShownSelected(selected, shownIds)) shownIds.forEach((id) => next.delete(id));
  else shownIds.forEach((id) => next.add(id));
  return next;
}

/** The table's columns (KL-4). The server orders by title and by last edit; the others are ordered here. */
export type LibraryColumn = "title" | "section" | "owner" | "edited";

export interface LibraryOrder {
  column: LibraryColumn;
  dir: "up" | "down";
}

/** How a column is ordered when it is first chosen: names from A, edits from the newest. */
export const firstDir = (column: LibraryColumn): LibraryOrder["dir"] => (column === "edited" ? "down" : "up");

/** The order after a press on a column's name: turned round when it is that one already. */
export function orderAfter(order: LibraryOrder, column: LibraryColumn): LibraryOrder {
  if (order.column !== column) return { column, dir: firstDir(column) };
  return { column, dir: order.dir === "up" ? "down" : "up" };
}

/** Does the server send the rows in this order? Otherwise it takes every row to put them in it. */
export const isServerOrder = (order: LibraryOrder): boolean => (order.column === "title" || order.column === "edited") && order.dir === firstDir(order.column);

/** The rows in `order`; those that are equal stay as they came. */
export function orderRows<T extends { title: string; updatedAt: string; root: { id: string; title: string }; id: string; createdBy: string }>(
  rows: readonly T[],
  order: LibraryOrder,
  ownerOf: (row: T) => string,
): T[] {
  if (isServerOrder(order)) return [...rows];
  const word = (row: T): string => {
    if (order.column === "title") return row.title;
    if (order.column === "section") return row.root.id === row.id ? "" : row.root.title;
    return order.column === "owner" ? ownerOf(row) : row.updatedAt;
  };
  const by = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  const sign = order.dir === "up" ? 1 : -1;
  return [...rows].sort((a, b) => sign * (order.column === "edited" ? word(a).localeCompare(word(b)) : by.compare(word(a), word(b))));
}

/** "1 page selected", "3 pages selected". */
export function selectionLabel(count: number): string {
  return `${count} ${count === 1 ? "page" : "pages"} selected`;
}

/** The toast after a bulk move: "Moved 3 pages to the trash". */
export function trashedLabel(count: number): string {
  return `Moved ${count} ${count === 1 ? "page" : "pages"} to the trash`;
}
