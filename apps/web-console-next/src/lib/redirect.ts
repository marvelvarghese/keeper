/**
 * Where to go back to after sign-in.
 *
 * A signed-out visit to an app address is sent to `/login?next=<that address>`
 * and returned there afterwards. `next` arrives from the URL, so anybody can
 * write one: it is honoured only when it is a path on this origin. Anything
 * that could leave the origin (a scheme, `//host`, a backslash a browser reads
 * as a slash, a control character a browser strips) is dropped, and the app
 * lands where it would have without it.
 *
 * Dependency-free, so the open-redirect check is unit-tested.
 */

import { LOGIN_PATH, OAUTH_CALLBACK_PATH, isInvitePath } from "./routes";

const MAX_LENGTH = 2048;
/** A base no real link can name: resolving against it shows whether a target stays put. */
const PROBE_ORIGIN = "http://keeper.invalid";

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** True for the sign-in screens themselves: returning to them would loop. */
function isAuthPath(pathname: string): boolean {
  return (
    pathname === LOGIN_PATH ||
    pathname.startsWith(`${LOGIN_PATH}/`) ||
    pathname === OAUTH_CALLBACK_PATH ||
    pathname.startsWith("/auth/")
  );
}

/**
 * The same-origin path a raw `next` value names, or null when it must not be
 * followed. The result always starts with one `/` and carries its query and
 * fragment.
 */
export function safeRedirectTarget(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw.includes("\\") || hasControlCharacter(raw)) return null;

  let url: URL;
  try {
    url = new URL(raw, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN) return null;
  // Normalising may have changed the path ("/./x", "/a/../x"): judge that one.
  if (url.pathname.startsWith("//")) return null;
  if (isAuthPath(url.pathname)) return null;

  const target = `${url.pathname}${url.search}${url.hash}`;
  return target === "/" ? null : target;
}

/** The sign-in address that returns to `current` (a path with its query). */
export function loginPathFor(current: string | null | undefined): string {
  const next = safeRedirectTarget(current);
  return next ? `${LOGIN_PATH}?next=${encodeURIComponent(next)}` : LOGIN_PATH;
}

/**
 * Why a sign-in is happening, when the place it returns to says: somebody
 * headed for an invitation is there to join that workspace, and the API is
 * told so (`intent: "invite"`), which keeps their first sign-in from also
 * making them a workspace of their own. Anything else has no intent.
 */
export function signInIntentFor(rawNext: string | null | undefined): "invite" | undefined {
  return isInvitePath(safeRedirectTarget(rawNext)) ? "invite" : undefined;
}
