/** The headings at the edge of a long page (keeper-phones KZ-3). Pure, for the tests. */

export interface PageHeading {
  level: number;
  text: string;
}

/** Fewer than this many and the page has no lines at its edge. */
export const FEWEST = 3;

/** The least a line may take, in px, so that a thumb can tell two apart. */
export const LINE_MIN = 9;
export const LINE_MAX = 20;

/**
 * Which headings get a line, in `room` px: all, or without the smaller ones
 * when they would lie too close. Fewer than three left: as many as there are.
 */
export function headingsShown<T extends PageHeading>(all: readonly T[], room: number): T[] {
  if (all.length < FEWEST) return [];
  const fits = (list: readonly T[]) => list.length * LINE_MIN <= room;
  for (const deepest of [6, 2, 1]) {
    const list = all.filter((h) => h.level <= deepest);
    if (list.length < FEWEST) break;
    if (fits(list)) return list;
  }
  // Too many even so: every second one, or third.
  const top = all.filter((h) => h.level <= 2);
  const list = top.length >= FEWEST ? top : [...all];
  const every = Math.ceil(list.length / Math.max(FEWEST, Math.floor(room / LINE_MIN)));
  return list.filter((_, i) => i % every === 0);
}

/** The height of one line, in px. */
export function lineHeight(count: number, room: number): number {
  return Math.max(LINE_MIN, Math.min(LINE_MAX, Math.floor(room / Math.max(1, count))));
}

/** Which line is at `y`, on lines from `top` and `height` high in all. */
export function lineAt(y: number, top: number, height: number, count: number): number {
  if (count === 0 || height <= 0) return -1;
  return Math.max(0, Math.min(count - 1, Math.floor(((y - top) / height) * count)));
}

/** The one being read: the last to have passed `line`; before the first, the first. */
export function headingRead(tops: readonly number[], line: number): number {
  let at = 0;
  for (let i = 0; i < tops.length; i++) if (tops[i]! <= line) at = i;
  return tops.length === 0 ? -1 : at;
}
