/**
 * What is at the foot of a phone's screen (keeper-phones KZ-2): Home, Meetings
 * and Ask behind one button, and what the row beside it offers on each screen.
 * Pure.
 */
import { isNavActive, type NavItem } from "@/lib/nav";
import { pageIdFromPath, workspaceHomePath, workspaceMeetingsPath, workspacePagesPath } from "@/lib/routes";

export type PlaceId = "home" | "meetings" | "ask";

export const PLACES: ReadonlyArray<{ id: PlaceId; label: string }> = [
  { id: "home", label: "Home" },
  { id: "meetings", label: "Meetings" },
  { id: "ask", label: "Ask" },
];

/** The sidebar's rows that a phone has at the foot instead. */
export const AT_THE_FOOT: ReadonlySet<NavItem["id"]> = new Set<NavItem["id"]>(["note", "chat", "home", "meeting", "meetings"]);

/** Where the member is, of the three; null anywhere else. */
export function placeOf(pathname: string, slug: string, asking: boolean): PlaceId | null {
  if (asking) return "ask";
  if (isNavActive(pathname, workspaceHomePath(slug))) return "home";
  if (isNavActive(pathname, workspaceMeetingsPath(slug))) return "meetings";
  return null;
}

/** A place's address; Ask has none, it opens over the screen. */
export function placePath(id: PlaceId, slug: string): string | null {
  if (id === "home") return workspaceHomePath(slug);
  if (id === "meetings") return workspaceMeetingsPath(slug);
  return null;
}

/** The name under a thumb at `x`, along a row that starts at `left`. The ends reach past the row. */
export function placeUnder(x: number, left: number, width: number): PlaceId {
  const at = Math.floor(((x - left) / Math.max(1, width)) * PLACES.length);
  return PLACES[Math.max(0, Math.min(PLACES.length - 1, at))]!.id;
}

/** Which side the next place comes from: 1 from the right, -1 from the left. */
export function slideFrom(from: PlaceId | null, to: PlaceId): 1 | -1 {
  const index = (id: PlaceId | null) => PLACES.findIndex((p) => p.id === id);
  return from === null || index(to) > index(from) ? 1 : -1;
}

export type FootKind = "home" | "meetings" | "pages" | "page";

/** Which row a screen has; null where there is none. */
export function footOf(pathname: string, slug: string): FootKind | null {
  if (pageIdFromPath(pathname)) return "page";
  if (isNavActive(pathname, workspaceHomePath(slug))) return "home";
  if (isNavActive(pathname, workspaceMeetingsPath(slug))) return "meetings";
  if (isNavActive(pathname, workspacePagesPath(slug))) return "pages";
  return null;
}

/**
 * Reading down puts the row away, reading up brings it back, and near the top
 * it is always there. A small shake of the finger changes nothing.
 */
export function awayAfter(away: boolean, from: number, to: number): boolean {
  if (to < 30) return false;
  if (Math.abs(to - from) <= 5) return away;
  return to > from;
}
