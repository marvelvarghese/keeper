/**
 * The frame's keyboard shortcuts: cmd-K search, cmd-J chat, cmd-\ sidebar, cmd-, settings
 * (ctrl in place of cmd off the Mac). Dependency-free.
 */

export type Shortcut = "search" | "chat" | "sidebar" | "settings";

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function shortcutFor(event: KeyLike): Shortcut | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null;
  switch (event.key.toLowerCase()) {
    case "k":
      return "search";
    case "j":
      return "chat";
    case "\\":
      return "sidebar";
    case ",":
      return "settings";
    default:
      return null;
  }
}

/** How a shortcut is written beside a label: "⌘K" on a Mac, "Ctrl+K" elsewhere. */
export function shortcutHint(key: string, isMac: boolean): string {
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}
