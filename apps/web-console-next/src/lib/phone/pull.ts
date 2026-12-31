/**
 * The rules of a pull with a finger (keeper-phones KZ-2): when a touch is one,
 * where it takes what it holds, and where that goes when it lets go. Pure.
 */

/** How far a finger goes before it is a pull and no longer a tap. */
const SLOP = 8;
/** Left to the browser at the screen's edges: its own way back starts there. */
export const BROWSER_EDGE = 24;
/** A flick: px a millisecond. */
const FLICK = 0.35;

export type Axis = "sideways" | "along" | null;

/** Null until it has moved enough to tell. */
export function axisOf(dx: number, dy: number): Axis {
  if (Math.hypot(dx, dy) < SLOP) return null;
  return Math.abs(dx) > Math.abs(dy) * 1.15 ? "sideways" : "along";
}

/** How far the page moves aside for the side menu. */
export function menuWidth(screen: number): number {
  return Math.round(Math.min(screen * 0.825, 360));
}

/** Where the page is under the finger: never past the left edge, and past the menu only with resistance. */
export function pulledTo(x: number, width: number): number {
  if (x <= 0) return 0;
  return x > width ? width + (x - width) * 0.25 : x;
}

/** Let go at `x` with `speed` (px/ms, to the right): does the menu open? */
export function opensAt(x: number, speed: number, width: number): boolean {
  if (speed > FLICK) return true;
  if (speed < -FLICK) return false;
  return x > width / 2;
}

export interface Sample {
  t: number;
  x: number;
}

/** The finger's speed over its last moments, px/ms. */
export function speedOf(trail: readonly Sample[], now: number): number {
  const recent = trail.filter((s) => now - s.t <= 100);
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (!first || !last || last.t <= first.t) return 0;
  return (last.x - first.x) / (last.t - first.t);
}
