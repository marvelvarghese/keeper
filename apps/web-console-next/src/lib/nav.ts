/**
 * The sidebar as data. Two groups, with the page tree's slot between them:
 *
 *   New note, Search, Chat, Home, New meeting, Meetings ← `top`
 *   (Favorites, Pages)      ← mounted by components/app/sidebar-pages.tsx
 *   Settings, Invite members ← `bottom` (inviting, for those who may)
 *
 * A `link` row goes to an address and can be the current one; an `action` row
 * opens something (search, settings) and is wired by the frame. Dependency-free.
 */

import { workspaceHomePath, workspaceMeetingsPath } from "./routes";

export type NavIcon = "note" | "search" | "chat" | "home" | "inbox" | "meeting" | "meetings" | "settings" | "invite";

export type NavItem =
  | { id: "home" | "meetings"; kind: "link"; label: string; icon: NavIcon; href: string }
  | { id: "note" | "search" | "chat" | "inbox" | "meeting" | "settings" | "invite"; kind: "action"; label: string; icon: NavIcon };

export interface SidebarNav {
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
    top: [
      // KP-10: the composer. First, because writing something down is what the app is for.
      { id: "note", kind: "action", label: "New note", icon: "note" },
      { id: "search", kind: "action", label: "Search", icon: "search" },
      // KH-3: a question about the page on screen or about everything.
      { id: "chat", kind: "action", label: "Chat", icon: "chat" },
      { id: "home", kind: "link", label: "Home", icon: "home", href: workspaceHomePath(workspaceSlug) },
      // KC-9: mentions and replies; the unread count sits on the row.
      { id: "inbox", kind: "action", label: "Inbox", icon: "inbox" },
      // KG-5: makes a meeting page and opens it.
      { id: "meeting", kind: "action", label: "New meeting", icon: "meeting" },
      // KG-24: the week of meetings, and the count still waiting for notes.
      { id: "meetings", kind: "link", label: "Meetings", icon: "meetings", href: workspaceMeetingsPath(workspaceSlug) },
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
