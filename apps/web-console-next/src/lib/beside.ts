/**
 * The second card (keeper-desktop KL-1): what lies beside the page on a wide
 * screen, how wide it is, and where the side menu goes meanwhile. One page and
 * one card beside it, never a third. Dependency-free: the frame draws it
 * (components/app/app-frame.tsx, beside-page.tsx).
 */

import { pageIdFromPath, pagePath, workspaceHomePath, workspaceSlugFromPath } from "./routes";

/** One address in the second card's own history. */
export interface BesideAt {
  pageId: string;
  /** With its `#`, or "". */
  hash: string;
}

export type Beside =
  | { kind: "page"; at: BesideAt; trail: readonly BesideAt[] }
  | { kind: "ask" }
  /** Comments, history or a transcript: the page that owns it draws it there. */
  | { kind: "panel"; owner: string }
  | null;

/** A page id as the API mints them. */
const PAGE_ID = /^pg_[0-9a-f]{32}$/;

export const BESIDE_PARAM = "beside";

/** Opens a page in the second card. The page already on the main one is never open twice. */
export function openBeside(cur: Beside, pageId: string, hash: string, mainPageId: string | null): Beside {
  if (pageId === mainPageId) return cur;
  if (cur?.kind === "page") return goBeside(cur, pageId, hash);
  return { kind: "page", at: { pageId, hash }, trail: [] };
}

/** Follows a link inside the second card. */
export function goBeside(cur: Beside, pageId: string, hash: string): Beside {
  if (cur?.kind !== "page") return { kind: "page", at: { pageId, hash }, trail: [] };
  // To another place on the same page: the same step.
  if (cur.at.pageId === pageId) return { ...cur, at: { pageId, hash } };
  return { kind: "page", at: { pageId, hash }, trail: [...cur.trail, cur.at] };
}

/** The next or the one before in a list: it takes the place, and Back leaves the list. */
export function stepBeside(cur: Beside, pageId: string): Beside {
  return cur?.kind === "page" ? { ...cur, at: { pageId, hash: "" } } : cur;
}

export function backBeside(cur: Beside): Beside {
  if (cur?.kind !== "page" || cur.trail.length === 0) return cur;
  return { kind: "page", at: cur.trail[cur.trail.length - 1]!, trail: cur.trail.slice(0, -1) };
}

/**
 * The main card went to another page. One that was in the second card has
 * moved over; a page, and Ask, otherwise stay. (A panel goes with the page
 * that draws it, which lets go of it itself.)
 */
export function besideAfterMove(cur: Beside, mainPageId: string | null): Beside {
  if (cur?.kind !== "page" || mainPageId === null) return cur;
  if (cur.at.pageId === mainPageId) return null;
  const trail = cur.trail.filter((at) => at.pageId !== mainPageId);
  return trail.length === cur.trail.length ? cur : { ...cur, trail };
}

/** What an address asks for beside its page. */
export function besideFromSearch(search: string, mainPageId: string | null): Beside {
  const id = new URLSearchParams(search).get(BESIDE_PARAM);
  return id && PAGE_ID.test(id) && id !== mainPageId ? { kind: "page", at: { pageId: id, hash: "" }, trail: [] } : null;
}

/** The query with the second card's page in it, every other value kept. "" or "?…". */
export function searchWithBeside(search: string, beside: Beside): string {
  const params = new URLSearchParams(search);
  if (beside?.kind === "page") params.set(BESIDE_PARAM, beside.at.pageId);
  else params.delete(BESIDE_PARAM);
  const query = params.toString();
  return query ? `?${query}` : "";
}

// --- Where a link leads -----------------------------------------------------

/** The page of this workspace a link leads to, or null for any other address. */
export function pageTarget(href: string, origin: string, slug: string): BesideAt | null {
  let url: URL;
  try {
    url = new URL(href, `${origin}${pagePath(slug, "x")}`);
  } catch {
    return null;
  }
  if (url.origin !== origin || workspaceSlugFromPath(url.pathname) !== slug) return null;
  const pageId = pageIdFromPath(url.pathname);
  return pageId && PAGE_ID.test(pageId) ? { pageId, hash: url.hash } : null;
}

/** What going to `href` does inside the second card: another page in it, closing it, or the main card's matter. */
export function besideStep(href: string, origin: string, slug: string): BesideAt | "close" | "main" {
  const page = pageTarget(href, origin, slug);
  if (page) return page;
  // Where a page that was put away or has gone sends its reader.
  return href.split(/[?#]/, 1)[0] === workspaceHomePath(slug) ? "close" : "main";
}

// --- Widths -------------------------------------------------------------------

/** From here the side menu stays beside two cards. */
export const ROOM_FOR_ALL = 1240;
/** Under this (and over a phone's 768) the menu is away and the second card lies over the page. */
export const ROOM_FOR_TWO = 900;

const BESIDE_MIN = 340;
const MAIN_MIN = 360;
/** The space between the cards, where the handle is. */
export const GAP = 8;

/** The second card's usual part of the room both cards have. */
export function usualPart(windowWidth: number): number {
  return windowWidth >= ROOM_FOR_ALL ? 0.42 : 0.46;
}

/** The least and the most of `room` (px, both cards and the gap) the second card may take. */
export function partLimits(room: number): { min: number; max: number } {
  if (!(room > 0)) return { min: 0.2, max: 0.8 };
  const min = BESIDE_MIN / room;
  return { min, max: Math.max(min, (room - GAP - MAIN_MIN) / room) };
}

export function clampPart(part: number, room: number): number {
  const { min, max } = partLimits(room);
  return Math.min(max, Math.max(min, part));
}

/** A remembered width; anything else is the usual one. */
export function parsePart(value: string | null | undefined): number | null {
  const part = Number(value ?? "");
  return part > 0.1 && part < 0.9 ? part : null;
}

/** Is the side menu off the screen, so that the button, the keys and the edge bring it over the page? */
export function menuIsAway(windowWidth: number, besideShown: boolean, collapsed: boolean): boolean {
  return collapsed || windowWidth < ROOM_FOR_TWO || (besideShown && windowWidth < ROOM_FOR_ALL);
}

/** Would opening it put it beside the page to stay? */
export function menuCanStay(windowWidth: number, besideShown: boolean): boolean {
  return !menuIsAway(windowWidth, besideShown, false);
}
