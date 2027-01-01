/**
 * The sidebar as data, with the page tree's slot between `top` and the foot:
 *
 *   Search
 *   Home, Meetings, Ask     ← `places`, one row (a phone has them at its foot)
 *   Inbox, All pages        ← `top`
 *   (Favorites, Meetings, Pages) ← mounted by components/pages/sidebar-pages.tsx
 *   Settings, Invite members ← `bottom`, on a phone; a wide screen has the
 *                              person and New page at the menu's foot (KL-3)
 *
 * A `link` row goes to an address and can be the current one; an `action` row
 * opens something (search, settings) and is wired by the frame. Dependency-free.
 */

import { workspaceHomePath, workspaceMeetingsPath, workspacePagesPath } from "./routes";

export type NavIcon = "search" | "ask" | "home" | "inbox" | "meetings" | "pages" | "settings" | "invite";

export type NavItem =
  | { id: "home" | "meetings" | "pages"; kind: "link"; label: string; icon: NavIcon; href: string }
  | { id: "search" | "ask" | "inbox" | "settings" | "invite"; kind: "action"; label: string; icon: NavIcon };

export interface SidebarNav {
  places: NavItem[];
  top: NavItem[];
  bottom: NavItem[];
}

export interface SidebarNavOptions {
  /** May this person invite? Only then is "Invite members" offered (roles.ts). */
  canInvite: boolean;
}

export function buildSidebarNav(workspaceSlug: string, { canInvite }: SidebarNavOptions): SidebarNav {
  const bottom: NavItem[] = [{ id: "settings", kind: "action", label: "Settings", icon: "settings" }];
  if (canInvite) bottom.push({ id: "invite", kind: "action", label: "Invite members", icon: "invite" });
  return {
    places: [
      { id: "home", kind: "link", label: "Home", icon: "home", href: workspaceHomePath(workspaceSlug) },
      // KG-24: the week of meetings, marked while one waits for notes.
      { id: "meetings", kind: "link", label: "Meetings", icon: "meetings", href: workspaceMeetingsPath(workspaceSlug) },
      // KH-3: a question about the page on screen or about everything.
      { id: "ask", kind: "action", label: "Ask", icon: "ask" },
    ],
    top: [
      { id: "search", kind: "action", label: "Search", icon: "search" },
      // KC-9: mentions and replies; the unread count sits on the row.
      { id: "inbox", kind: "action", label: "Inbox", icon: "inbox" },
      // KG-23: every page in one list.
      { id: "pages", kind: "link", label: "All pages", icon: "pages", href: workspacePagesPath(workspaceSlug) },
    ],
    bottom,
  };
}

/** Is `pathname` this link, or something inside it? */
export function isNavActive(pathname: string, href: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === href || path.startsWith(`${href}/`);
}

/**
 * What the top bar calls the screen at `pathname`: the breadcrumb until pages
 * exist to supply their own. Empty for an address the app does not know.
 */
export function screenTitle(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "w" || segments.length < 3) return "";
  if (segments[2] === "home") return "Home";
  if (segments[2] === "pages") return "All pages";
  if (segments[2] === "meetings") return "Meetings";
  return "";
}
