/**
 * One spring for what a finger can hold (keeper-phones KZ-2): it takes over the
 * finger's speed and can be caught again. `response` in seconds and `damping`
 * (1: no bounce) mean what SwiftUI's spring means by them. Pure, for the tests.
 */
export interface Spring {
  response: number;
  damping: number;
}

export const MENU_SPRING: Spring = { response: 0.42, damping: 0.88 };
export const ROW_SPRING: Spring = { response: 0.3, damping: 0.8 };

export interface Motion {
  /** Where it is, in px. */
  x: number;
  /** How fast it goes, in px a second. */
  v: number;
}

/** The longest frame taken at its word: a tab that was away does not jump. */
const MAX_FRAME = 0.048;
const STEP = 0.004;

export function stepSpring(from: Motion, to: number, { response, damping }: Spring, seconds: number): Motion {
  const w = (2 * Math.PI) / response;
  let { x, v } = from;
  for (let left = Math.min(MAX_FRAME, Math.max(0, seconds)); left > 0; left -= STEP) {
    const h = Math.min(STEP, left);
    v += (-w * w * (x - to) - 2 * damping * w * v) * h;
    x += v * h;
  }
  return { x, v };
}

export function atRest({ x, v }: Motion, to: number): boolean {
  return Math.abs(x - to) < 0.4 && Math.abs(v) < 8;
}

/** Runs a spring on animation frames. Returns what stops it where it is. */
export function runSpring(from: Motion, to: number, spring: Spring, onMove: (x: number) => void, onRest: () => void): () => void {
  let at = from;
  let last = performance.now();
  let frame = requestAnimationFrame(function tick(now: number) {
    at = stepSpring(at, to, spring, (now - last) / 1000);
    last = now;
    if (atRest(at, to)) {
      onMove(to);
      onRest();
      return;
    }
    onMove(at.x);
    frame = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(frame);
}

export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
