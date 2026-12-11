/**
 * The sidebar's remembered state: open or collapsed, per browser.
 *
 * It is stored in localStorage and mirrored on `<html data-sidebar>`, which is
 * what the stylesheet reads (globals.css). The root layout inlines
 * `sidebarBootScript` so the attribute is set before first paint and a reload
 * never flashes the sidebar open. Dependency-free.
 */

export type SidebarState = "open" | "collapsed";

export const SIDEBAR_ATTRIBUTE = "data-sidebar";

export function sidebarStorageKey(storagePrefix: string): string {
  return `${storagePrefix}.sidebar`;
}

/** Anything but the exact word "collapsed" is open, the default. */
export function parseSidebarState(value: string | null | undefined): SidebarState {
  return value === "collapsed" ? "collapsed" : "open";
}

/** The script the root layout inlines in <body>, ahead of the app. */
export function sidebarBootScript(storagePrefix: string): string {
  // `<` escaped so no value can close the inline <script>.
  const key = JSON.stringify(sidebarStorageKey(storagePrefix)).replace(/</g, "\\u003c");
  return `try{if(localStorage.getItem(${key})==="collapsed")document.documentElement.setAttribute("${SIDEBAR_ATTRIBUTE}","collapsed")}catch(e){}`;
}
