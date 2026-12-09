"use client";

import { shortcutHint } from "./shortcuts";

/** The hint for a shortcut key on this machine. Client-only (tooltips, menus). */
export function useShortcutHint(key: string): string {
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform);
  return shortcutHint(key, isMac);
}
