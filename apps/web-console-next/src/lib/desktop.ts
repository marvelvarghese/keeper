/**
 * The desktop app (keeper-offline KN-6, design §8). A Tauri 2 shell
 * (`apps/desktop`) whose window loads this very app from its hosted origin;
 * what differs inside it is small and lives here:
 *
 *   detection   Tauri 2 injects `window.__TAURI_INTERNALS__` into every page
 *               of its webviews (and `window.__TAURI__` only with
 *               `withGlobalTauri`, which the shell leaves off). The shell
 *               also sets `window.__KEEPER_DESKTOP__` in an initialization
 *               script. Any of the three means "inside the desktop app".
 *   links       `keeper://w/<workspace>/p/<page>` and `keeper://w/<workspace>/home`.
 *               The shell maps them to app addresses with the same rule as
 *               `appPathFromDesktopLink` (src-tauri/src/links.rs mirrors it;
 *               the tests pin both against the same cases). Anything else is
 *               ignored.
 *   quick note  Cmd/Ctrl+Shift+K opens a small window on `QUICK_NOTE_PATH`.
 *               The page needs no IPC to close it: after a save it navigates
 *               to `QUICK_NOTE_DONE_PATH`, which the shell intercepts (the
 *               navigation never happens) and answers by closing the window.
 *
 * The remote page is given one narrow grant (keeper-meetings KG-11): the
 * shell's `audio_*` commands and listening to events, in the main window on
 * the app's own origin only (lib/meetings/native-capture.ts). Nothing else
 * native: no file system, shell, http or other plugin.
 *
 * Dependency-free, so it is unit-tested without a DOM.
 */

/** The URL scheme the desktop app registers. */
export const DESKTOP_SCHEME = "keeper";

/** The quick-note screen (opened by the shortcut; works in a browser too). */
export const QUICK_NOTE_PATH = "/quick-note";

/** Where the quick note goes when it is done; the desktop shell closes the window on it. */
export const QUICK_NOTE_DONE_PATH = "/quick-note/done";

/**
 * KG-20: the corner prompt the desktop app opens when it notices a call
 * (`?app=Zoom&auto=0`), and where it goes with the answer, which the shell
 * intercepts (src-tauri/src/call_watch.rs): `?action=record&event=google:…`
 * or `?action=dismiss`.
 */
export const CALL_PROMPT_PATH = "/desktop/call";
export const CALL_PROMPT_DONE_PATH = "/desktop/call/done";

/** What the shell put in the prompt's address. */
export function readCallPrompt(search: string): { app: string; auto: boolean } {
  const params = new URLSearchParams(search);
  const app = (params.get("app") ?? "").trim().slice(0, 80);
  return { app: app || "A call", auto: params.get("auto") === "1" };
}

/** The prompt's answer, as the address the shell intercepts. */
export function callPromptDone(answer: { action: "record"; event: string | null } | { action: "dismiss" }): string {
  const params = new URLSearchParams({ action: answer.action });
  if (answer.action === "record" && answer.event) params.set("event", answer.event);
  return `${CALL_PROMPT_DONE_PATH}?${params.toString()}`;
}

/** A workspace slug, as the membership worker accepts one. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Any page id, server-made or client-chosen. */
const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;

export function isDesktopSlug(value: string): boolean {
  return SLUG_RE.test(value);
}

export function isDesktopPageId(value: string): boolean {
  return PAGE_ID_RE.test(value);
}

/** The globals the shell leaves on a page, as far as detection reads them. */
export interface DesktopGlobals {
  __TAURI_INTERNALS__?: unknown;
  __TAURI__?: unknown;
  __KEEPER_DESKTOP__?: unknown;
}

/**
 * Whether this page runs inside the app's Tauri shell — the desktop app, or
 * (keeper-meetings KG-13) the iOS and Android apps, which are the same
 * shell. False on the server. Native recording keys off this.
 */
export function isDesktopApp(globals: DesktopGlobals | null | undefined = currentWindow()): boolean {
  if (!globals) return false;
  return Boolean(globals.__TAURI_INTERNALS__ || globals.__TAURI__ || globals.__KEEPER_DESKTOP__);
}

/** The class `<html>` carries inside the phone app (KG-13): globals.css pads the safe area under it. */
export const PHONE_SHELL_CLASS = "keeper-phone";

/** The platforms the shell runs on as a phone app (KG-13). */
export const PHONE_PLATFORMS: readonly string[] = ["ios", "android"];

/**
 * The shell's platform, from the marker it sets (`platform`, KG-13:
 * `macos`, `windows`, `linux`, `ios`, `android`), or null outside the shell
 * or from a desktop build before KG-13 (which is a computer).
 */
export function shellPlatform(globals: DesktopGlobals | null | undefined = currentWindow()): string | null {
  const marker = globals?.__KEEPER_DESKTOP__;
  if (!marker || typeof marker !== "object") return null;
  const platform = (marker as { platform?: unknown }).platform;
  return typeof platform === "string" && platform !== "" ? platform : null;
}

/**
 * Whether the window has no title bar and its three buttons lie over the page
 * (keeper-desktop KL-6): the macOS app, from the build that says so. An older
 * one, and every other system, has the system's bar.
 */
export function hasOverlayTitleBar(globals: DesktopGlobals | null | undefined = currentWindow()): boolean {
  const marker = globals?.__KEEPER_DESKTOP__;
  return Boolean(marker) && typeof marker === "object" && (marker as { titleBar?: unknown }).titleBar === "overlay";
}

/**
 * Whether this page runs inside the phone app (KG-13). What only the
 * desktop has is hidden there: `keeper://` links (the phones do not
 * register the scheme) and the quick-note window.
 */
export function isMobileShell(
  globals: DesktopGlobals | null | undefined = currentWindow(),
  userAgent: string | null = typeof navigator === "undefined" ? null : navigator.userAgent,
): boolean {
  if (!isDesktopApp(globals)) return false;
  const platform = shellPlatform(globals);
  if (platform !== null) return PHONE_PLATFORMS.includes(platform);
  // No platform in the marker: the shell's initialization script may not
  // reach a remote page on a phone (seen in the iOS simulator), while Tauri
  // still injects __TAURI_INTERNALS__. Inside the shell, a phone's user
  // agent decides.
  return userAgent !== null && PHONE_USER_AGENT.test(userAgent);
}

/** A phone or tablet WebView's user agent: iOS (iPhone, iPad, iPod) or Android. */
export const PHONE_USER_AGENT = /\b(iPhone|iPad|iPod|Android)\b/;

function currentWindow(): DesktopGlobals | null {
  return typeof window === "undefined" ? null : (window as unknown as DesktopGlobals);
}

/** `keeper://w/<slug>/p/<pageId>`, or null when either part is not one the app links to. */
export function desktopPageLink(slug: string, pageId: string): string | null {
  if (!isDesktopSlug(slug) || !isDesktopPageId(pageId)) return null;
  return `${DESKTOP_SCHEME}://w/${slug}/p/${pageId}`;
}

/** `keeper://w/<slug>/home`. */
export function desktopHomeLink(slug: string): string | null {
  return isDesktopSlug(slug) ? `${DESKTOP_SCHEME}://w/${slug}/home` : null;
}

/** The desktop link for an app address (`/w/<slug>/p/<id>` or `/w/<slug>/home`), or null. */
export function desktopLinkForPath(pathname: string): string | null {
  const page = /^\/w\/([^/?#]+)\/p\/([^/?#]+)\/?$/.exec(pathname);
  if (page) return desktopPageLink(page[1]!, page[2]!);
  const home = /^\/w\/([^/?#]+)\/home\/?$/.exec(pathname);
  if (home) return desktopHomeLink(home[1]!);
  return null;
}

/**
 * The app address a `keeper://` link opens, or null for anything else. Strict:
 * exactly `keeper://w/<slug>/p/<pg_32hex>` or `keeper://w/<slug>/home`, an
 * optional trailing slash, nothing percent-encoded, no query, fragment,
 * user, port or other host. The shell's Rust parser (`links.rs`) is the same
 * rule; the cases in tests/web-console-next/src/desktop.test.ts are its spec.
 */
export function appPathFromDesktopLink(raw: string): string | null {
  if (typeof raw !== "string" || raw.length > 256) return null;
  const prefix = `${DESKTOP_SCHEME}://`;
  if (raw.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  const rest = raw.slice(prefix.length).replace(/\/$/, "");
  const parts = rest.split("/");
  if (parts[0] !== "w" || parts.length < 3) return null;
  const slug = parts[1]!;
  if (!isDesktopSlug(slug)) return null;
  if (parts.length === 3 && parts[2] === "home") return `/w/${slug}/home`;
  if (parts.length === 4 && parts[2] === "p" && isDesktopPageId(parts[3]!)) return `/w/${slug}/p/${parts[3]!}`;
  return null;
}
