// All this extension knows about Google Meet's page (keeper-transcripts
// KV-9). Meet publishes no way to ask who speaks, so this reads what it
// shows, and will need mending when Meet changes: change it here only.
//
// Class names there are scrambled and change with every release, so none is
// used. What is relied on:
//
//   - someone on the call is an element with `data-participant-id` (or
//     `data-requested-participant-id`);
//   - inside it, their name is the text of an element with `data-self-name`,
//     or of one marked not to be translated (`notranslate`), and the
//     member's own name element reads what `data-self-name` says ("You");
//   - while someone speaks, a small mark without text on their tile, the
//     sound level, keeps changing its class; while they are silent it rests.
//
// It reads display names and nothing else: no captions, chat, addresses or
// pictures.

const TILE = "[data-participant-id], [data-requested-participant-id]";
/** A mark that changed class this often within CHANGE_WINDOW_MS is moving. */
const CHANGES = 2;
const CHANGE_WINDOW_MS = 1_000;
/** …and has stopped when it has rested this long. */
const REST_MS = 500;
/** The sound level is no larger than this. */
const MARK_MAX_PX = 64;

/** The address of a call, not of Meet's start page. */
export function inCall(path: string): boolean {
  return /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(path) || /^\/lookup\/[\w-]+$/.test(path);
}

/** The outermost tile around an element: tiles hold parts with the same mark. */
function tileOf(el: Element): Element | null {
  let tile: Element | null = null;
  for (let at = el.closest(TILE); at; at = at.parentElement?.closest(TILE) ?? null) tile = at;
  return tile;
}

/** Whether anyone's tile is there. */
export const people = (doc: Document): boolean => doc.querySelector(TILE) !== null;

/** Icons are words too ("mic_off"), and are marked not to be translated as names are. */
const ICON = "i, [aria-hidden='true'], [class*='icon'], [class*='symbols']";
const LIGATURE_RE = /^[a-z]+(_[a-z0-9]+)+$/;

function shownName(tile: Element): { el: Element; text: string } | null {
  for (const el of [...tile.querySelectorAll("[data-self-name]"), ...tile.querySelectorAll(".notranslate, [translate='no']")]) {
    const text = el.textContent?.trim() ?? "";
    if (text !== "" && !el.closest(ICON) && !el.querySelector(ICON) && !LIGATURE_RE.test(text)) return { el, text };
  }
  return null;
}

/** Whose tile it is; null for the member's own, and for one that shows no name. */
export function nameOn(tile: Element): string | null {
  const shown = shownName(tile);
  return shown && shown.text !== shown.el.getAttribute("data-self-name")?.trim() ? shown.text : null;
}

/** Whether any tile on the page shows a name, the member's own included. */
export function readable(doc: Document): boolean {
  return [...doc.querySelectorAll(TILE)].some((tile) => shownName(tile) !== null);
}

/** Follows the marks that move, and says who speaks. */
export class Speaking {
  private changes = new Map<Element, number[]>();

  /** An element's class changed at `now`. */
  changed(el: Element, now: number): void {
    if ((el.textContent?.trim() ?? "") !== "" || el.matches(TILE)) return;
    const { width, height } = el.getBoundingClientRect();
    if (width > MARK_MAX_PX || height > MARK_MAX_PX) return;
    const tile = tileOf(el);
    // The pointer over a tile moves its buttons.
    if (!tile || tile.matches(":hover")) return;
    this.changes.set(el, [...(this.changes.get(el) ?? []), now]);
  }

  /** The names on tiles whose mark is moving at `now`. */
  names(now: number): string[] {
    const names = new Set<string>();
    for (const [el, times] of this.changes) {
      const recent = times.filter((at) => now - at < CHANGE_WINDOW_MS);
      if (recent.length === 0 || !el.isConnected) {
        this.changes.delete(el);
        continue;
      }
      this.changes.set(el, recent);
      const tile = recent.length >= CHANGES && now - recent.at(-1)! < REST_MS ? tileOf(el) : null;
      const name = tile ? nameOn(tile) : null;
      if (name) names.add(name);
    }
    return [...names];
  }
}
