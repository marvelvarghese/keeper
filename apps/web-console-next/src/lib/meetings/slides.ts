/**
 * Which moments of a shared tab or window are slides (keeper-capture KY-1):
 * every 5 seconds the picture is drawn small and grey, and compared with the
 * one before and with the last one kept. One that changed and is still there 5
 * seconds later is kept: this skips animations, scrolling and talking heads.
 * Pure TypeScript, no DOM: slide-capture.ts draws, this decides.
 */

import type { PublicSnapshot, TranscriptSegment } from "@saas/contracts/meetings";

export const SAMPLE_EVERY_MS = 5_000;

/** The small picture: a cell is about 20 pixels of a 1920 wide one, more than the pointer covers. */
export const THUMB_WIDTH = 96;
export const THUMB_HEIGHT = 54;
const CELLS = THUMB_WIDTH * THUMB_HEIGHT;

/** A cell has changed when its grey differs by more than this, of 255. */
const CELL_CHANGED = 10;
/** The picture is still while fewer of its cells change: a pointer, a caret, a clock. */
const STILL_SHARE = 0.005;
/** It is another slide once this many differ from the last one kept: more than one line of text. */
const OTHER_SHARE = 0.02;
/** A cell that changed in this many of the last comparisons is a face or a film, and is left out. */
const BUSY_TIMES = 3;
const BUSY_OF = 4;
/** With this much of the picture moving there is no slide in it. */
const BUSY_MOST = 0.5;
/** Greys closer together than this are an empty picture: a black window, a page not drawn yet. */
const EMPTY_RANGE = 8;

/** The greys of an RGBA picture, one for each pixel. */
export function toGrey(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  const grey = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < grey.length; i += 1) grey[i] = Math.round(0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!);
  return grey;
}

/** 256 bits, in hex: whether each of 16 × 16 parts of the small picture is lighter than the part to its left. */
export function hashOf(grey: Uint8Array): string {
  const parts = (column: number, row: number) => {
    const [x0, x1] = [Math.floor((column * THUMB_WIDTH) / 17), Math.floor(((column + 1) * THUMB_WIDTH) / 17)];
    const [y0, y1] = [Math.floor((row * THUMB_HEIGHT) / 16), Math.floor(((row + 1) * THUMB_HEIGHT) / 16)];
    let sum = 0;
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) sum += grey[y * THUMB_WIDTH + x]!;
    return sum / ((x1 - x0) * (y1 - y0));
  };
  let hex = "";
  for (let row = 0; row < 16; row += 1) {
    for (let start = 0; start < 16; start += 4) {
      let nibble = 0;
      for (let i = start; i < start + 4; i += 1) nibble = (nibble << 1) | (parts(i + 1, row) > parts(i, row) ? 1 : 0);
      hex += nibble.toString(16);
    }
  }
  return hex;
}

function isEmpty(grey: Uint8Array): boolean {
  let [low, high] = [255, 0];
  for (const v of grey) {
    if (v < low) low = v;
    if (v > high) high = v;
  }
  return high - low < EMPTY_RANGE;
}

export class SlideWatcher {
  private last: Uint8Array | null = null;
  /** When what is on screen now was first seen. */
  private since = 0;
  private kept: Uint8Array | null = null;
  /** Since when it differs from the last one kept: a slide built up slowly is of the moment it became another. */
  private otherSince: number | null = null;
  /** Which cells changed in each of the last comparisons. */
  private changes: Uint8Array[] = [];

  /**
   * One sample, at a moment of the recording. The moment it came on screen
   * when this picture is one to keep, else null.
   */
  sample(grey: Uint8Array, atMs: number): number | null {
    const before = this.last;
    this.last = grey;
    if (!before) {
      this.since = atMs;
      return null;
    }
    const changed = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i += 1) changed[i] = Math.abs(grey[i]! - before[i]!) > CELL_CHANGED ? 1 : 0;
    this.changes.push(changed);
    if (this.changes.length > BUSY_OF) this.changes.shift();

    let [busy, moved, other] = [0, 0, 0];
    for (let i = 0; i < CELLS; i += 1) {
      let times = 0;
      for (const c of this.changes) times += c[i]!;
      if (times >= BUSY_TIMES) {
        busy += 1;
        continue;
      }
      moved += changed[i]!;
      if (this.kept && Math.abs(grey[i]! - this.kept[i]!) > CELL_CHANGED) other += 1;
    }
    if (this.kept && other <= CELLS * OTHER_SHARE) this.otherSince = null;
    else this.otherSince ??= atMs;
    if (moved > CELLS * STILL_SHARE) {
      this.since = atMs;
      return null;
    }
    if (busy > CELLS * BUSY_MOST || isEmpty(grey)) return null;
    if (this.kept && this.otherSince === null) return null;
    const first = this.kept === null;
    const shownAt = first ? this.since : Math.max(this.since, this.otherSince ?? 0);
    this.kept = grey;
    this.otherSince = null;
    return shownAt;
  }
}

// --- What may be looked at ------------------------------------------------------

/** What a share shows, from its track's settings. `unknown`: this browser does not say, so nothing is taken. */
export type SharedSurface = "browser" | "window" | "monitor" | "unknown";

export function surfaceOf(settings: { displaySurface?: string } | undefined): SharedSurface {
  const surface = settings?.displaySurface;
  return surface === "browser" || surface === "window" || surface === "monitor" ? surface : "unknown";
}

/** Only one tab or one window: a whole screen may show anything. */
export function maySample(surface: SharedSurface): boolean {
  return surface === "browser" || surface === "window";
}

/** The size a picture is kept at: no side longer than `most`, and never made larger. */
export function fitWithin(width: number, height: number, most: number): { width: number; height: number } {
  const scale = Math.min(1, most / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// --- What is said of it ---------------------------------------------------------

export type SlidesState =
  /** Not asked for. */
  | { kind: "off" }
  /** `looking` (KY-3): the call's window is not on screen now. */
  | { kind: "on"; kept: number; looking?: boolean }
  /** Turned on, and nothing is kept: why. */
  | { kind: "none"; why: "screen" | "unknown" | "unreadable" | "not_shared" | "workspace" | "ended" | "full" | "turned_off" | "refused" | "no_window_access"; kept: number };

export function slidesLine(state: SlidesState): string | null {
  const kept = state.kind === "off" || state.kept === 0 ? "" : state.kept === 1 ? " 1 slide kept." : ` ${state.kept} slides kept.`;
  if (state.kind === "off") return null;
  if (state.kind === "on" && state.looking) return `Slides are on: looking for the call's window.${kept}`;
  if (state.kind === "on") return state.kept === 0 ? "Keeping slides" : state.kept === 1 ? "Keeping slides, 1 so far" : `Keeping slides, ${state.kept} so far`;
  switch (state.why) {
    case "screen":
      return `No slides: a whole screen is shared, and may show anything. Share a tab or a window.${kept}`;
    case "unknown":
      return `No slides: this browser doesn't say what is shared.${kept}`;
    case "unreadable":
      return `No slides: this browser can't read the picture of what is shared.${kept}`;
    case "not_shared":
      return "No slides: nothing was shared.";
    case "workspace":
      return `Your workspace has turned slides off.${kept}`;
    case "ended":
      return `Sharing stopped, and slides with it.${kept}`;
    case "full":
      return `A meeting keeps 100 slides at most.${kept}`;
    case "refused":
      return `Slides can't be kept for this meeting.${kept}`;
    case "no_window_access":
      return `No slides: this computer can't show Memorize the call's window.${kept}`;
    case "turned_off":
      return `Slides are off for this meeting.${kept}`;
  }
}

// --- Beside the transcript --------------------------------------------------------

export type PanelRow = { kind: "segment"; segment: TranscriptSegment } | { kind: "slide"; slide: PublicSnapshot };

/**
 * The transcript with each slide before what was said once it was on screen.
 * While more of the transcript is to load, slides past what is here wait for it.
 */
export function withSlides(segments: readonly TranscriptSegment[], slides: readonly PublicSnapshot[], hasMore: boolean): PanelRow[] {
  const rows: PanelRow[] = [];
  let next = 0;
  for (const segment of segments) {
    while (next < slides.length && slides[next]!.atMs <= segment.startMs) rows.push({ kind: "slide", slide: slides[next++]! });
    rows.push({ kind: "segment", segment });
  }
  if (!hasMore) for (; next < slides.length; next += 1) rows.push({ kind: "slide", slide: slides[next]! });
  return rows;
}
