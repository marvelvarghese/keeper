/**
 * The page tree as data: sibling order, the optimistic edits the sidebar makes
 * before the server answers, where a drop lands, and the rows a keyboard walks.
 * Dependency-free, so it is unit-tested in tests/web-console-next.
 *
 * A level of the tree is a list of `PublicPage` (one parent's children). The
 * server orders siblings by `position`, a fractional index compared as plain
 * byte-order strings; nothing here invents positions. An optimistic move puts
 * the page where it will land, and the server's answer brings its position.
 */

import type { PublicPage } from "@saas/contracts/pages";

/** Byte-order comparison, as the server orders `position` (not localeCompare). */
export function comparePosition(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortSiblings<T extends Pick<PublicPage, "position">>(pages: readonly T[]): T[] {
  return [...pages].sort((a, b) => comparePosition(a.position, b.position));
}

/** Where a page goes among its new siblings. */
export interface Placement {
  afterId?: string;
  beforeId?: string;
}

/**
 * Put `page` into `list` (removing any earlier copy): right after `afterId`,
 * right before `beforeId`, else at the end. An anchor that is not in the list
 * falls back to the end.
 */
export function insertSibling(list: readonly PublicPage[], page: PublicPage, at: Placement = {}): PublicPage[] {
  const rest = list.filter((p) => p.id !== page.id);
  let index = rest.length;
  if (at.afterId !== undefined) {
    const i = rest.findIndex((p) => p.id === at.afterId);
    if (i >= 0) index = i + 1;
  } else if (at.beforeId !== undefined) {
    const i = rest.findIndex((p) => p.id === at.beforeId);
    if (i >= 0) index = i;
  }
  return [...rest.slice(0, index), page, ...rest.slice(index)];
}

export function removeFromList(list: readonly PublicPage[], id: string): PublicPage[] {
  return list.filter((p) => p.id !== id);
}

export function patchInList(list: readonly PublicPage[], id: string, patch: Partial<PublicPage>): PublicPage[] {
  let changed = false;
  const next = list.map((p) => {
    if (p.id !== id) return p;
    changed = true;
    return { ...p, ...patch };
  });
  return changed ? next : (list as PublicPage[]);
}

/**
 * Replace a page with the server's copy and keep the list in server order:
 * the answer carries the position the server chose.
 */
export function settleInList(list: readonly PublicPage[], page: PublicPage): PublicPage[] {
  if (!list.some((p) => p.id === page.id)) return list as PublicPage[];
  return sortSiblings(list.map((p) => (p.id === page.id ? page : p)));
}

// --- Drag and drop -----------------------------------------------------------

/** The part of a row the pointer is over: the line above, the row, the line below. */
export type DropZone = "before" | "inside" | "after";

/**
 * Which zone a pointer `offsetY` pixels into a row of `height` is in: the top
 * quarter is "before", the bottom quarter "after", the middle "inside".
 * `expandedWithChildren`: a row whose children show under it has no "after"
 * (that gap belongs to its first child), so its bottom is "inside" too.
 */
export function dropZoneAt(offsetY: number, height: number, expandedWithChildren = false): DropZone {
  const edge = Math.max(4, height * 0.25);
  if (offsetY < edge) return "before";
  if (offsetY > height - edge && !expandedWithChildren) return "after";
  return "inside";
}

/** A move as the `update` route takes it. */
export interface MoveIntent {
  id: string;
  parentId: string | null;
  /** KT-3: the section whose top level it goes to (null: the workspace's own); absent when it stays in its section or takes its parent's. */
  teamspaceId?: string | null;
  afterId?: string;
  beforeId?: string;
}

/**
 * Turn "drop `draggedId` in `zone` of `target`" into a move, or null when the
 * drop would change nothing or cannot be right (onto itself, into its own
 * subtree as far as `isDescendant` knows; the server refuses any cycle it
 * missed with `page_cycle`).
 *
 *   siblings      the target's siblings in order (its parent's children)
 *   isDescendant  (a, b) → is b inside a's subtree?
 */
export function resolveDrop(args: {
  draggedId: string;
  dragged: Pick<PublicPage, "id" | "parentId" | "teamspaceId"> | null;
  target: Pick<PublicPage, "id" | "parentId" | "teamspaceId">;
  zone: DropZone;
  siblings: readonly Pick<PublicPage, "id">[];
  isDescendant?: (ancestorId: string, id: string) => boolean;
}): MoveIntent | null {
  const { draggedId, dragged, target, zone, siblings } = args;
  if (draggedId === target.id) return null;
  if (args.isDescendant?.(draggedId, target.id)) return null;

  // "inside" appends to the target's children (for a page that is already a
  // child, that moves it to the end).
  if (zone === "inside") return { id: draggedId, parentId: target.id };

  const parentId = target.parentId;
  const index = siblings.findIndex((s) => s.id === target.id);
  // At the top level a drop beside a page of another section moves there (KT-3).
  const section = target.teamspaceId ?? null;
  const crosses = parentId === null && dragged !== null && (dragged.teamspaceId ?? null) !== section;
  const to = { id: draggedId, parentId, ...(crosses ? { teamspaceId: section } : {}) };
  if (dragged && dragged.parentId === parentId && !crosses && index >= 0) {
    // Same level: dropping right next to where it already is changes nothing.
    const neighbour = zone === "before" ? siblings[index - 1] : siblings[index + 1];
    if (neighbour?.id === draggedId) return null;
  }
  return zone === "before"
    ? { ...to, beforeId: target.id }
    : { ...to, afterId: target.id };
}

// --- The visible rows, for the keyboard -------------------------------------

export interface VisibleRow {
  page: PublicPage;
  depth: number;
}

/**
 * The rows on screen, top to bottom: each level's pages, and under an expanded
 * one its children when they are loaded.
 */
export function flattenVisible(
  root: readonly PublicPage[],
  childrenOf: (id: string) => readonly PublicPage[] | undefined,
  expanded: ReadonlySet<string>,
): VisibleRow[] {
  const out: VisibleRow[] = [];
  const walk = (list: readonly PublicPage[], depth: number) => {
    for (const page of list) {
      out.push({ page, depth });
      if (expanded.has(page.id)) {
        const children = childrenOf(page.id);
        if (children) walk(children, depth + 1);
      }
    }
  };
  walk(root, 0);
  return out;
}

// --- Remembered expansion, per workspace ------------------------------------

export function treeStateKey(storagePrefix: string, orgId: string): string {
  return `${storagePrefix}.tree.${orgId}`;
}

/** At most this many expanded pages are remembered; the newest win. */
export const MAX_REMEMBERED_EXPANDED = 500;

export function parseExpanded(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length < 100));
  } catch {
    return new Set();
  }
}

export function serializeExpanded(expanded: ReadonlySet<string>): string {
  const ids = [...expanded];
  return JSON.stringify(ids.slice(Math.max(0, ids.length - MAX_REMEMBERED_EXPANDED)));
}

/** "Untitled" for a page with no title, as everywhere a page is named. */
export function pageTitle(page: { title: string } | null | undefined): string {
  const t = page?.title.trim() ?? "";
  return t === "" ? "Untitled" : t;
}
