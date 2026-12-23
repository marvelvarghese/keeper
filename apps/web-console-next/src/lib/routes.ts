/**
 * The app's own addresses. Every link and redirect builds its path here, so
 * the route tree has one description. Dependency-free.
 */

export const LOGIN_PATH = "/login";
export const SIGNUP_PATH = "/signup";
export const WELCOME_PATH = "/welcome";
export const CREATE_WORKSPACE_PATH = "/create-workspace";
/** KT-6: `/login?with=code` asks for a code without looking for an identity provider. */
export const LOGIN_WITH_CODE_PATH = "/login?with=code";
export const OAUTH_CALLBACK_PATH = "/auth/callback";

/** The root of one workspace's part of the app: `/w/<slug>`. */
export function workspacePath(slug: string): string {
  return `/w/${encodeURIComponent(slug)}`;
}

/** A workspace's Home, where the app lands. */
export function workspaceHomePath(slug: string): string {
  return `${workspacePath(slug)}/home`;
}

/** Where an invitation's link opens: `/invite/<token>`, outside any workspace. */
export const INVITE_PATH_PREFIX = "/invite/";

/** An invitation token: 32 random bytes as hex, as membership issues them. */
const INVITE_TOKEN_RE = /^[0-9a-f]{64}$/;

export function isInviteToken(value: string | null | undefined): value is string {
  return typeof value === "string" && INVITE_TOKEN_RE.test(value);
}

export function invitePath(token: string): string {
  return `${INVITE_PATH_PREFIX}${encodeURIComponent(token)}`;
}

/**
 * Is this path (it may carry a query or fragment) an invitation's address?
 * Only the exact shape counts: `/invite/<token>` and nothing under it.
 */
export function isInvitePath(path: string | null | undefined): boolean {
  if (typeof path !== "string" || !path.startsWith(INVITE_PATH_PREFIX)) return false;
  const pathname = path.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
  return isInviteToken(pathname.slice(INVITE_PATH_PREFIX.length));
}

/** KG-23: every page the member can open, in one table. */
export function workspacePagesPath(slug: string): string {
  return `${workspacePath(slug)}/pages`;
}

/** KG-24: the week of meetings. */
export function workspaceMeetingsPath(slug: string): string {
  return `${workspacePath(slug)}/meetings`;
}

/** One page: `/w/<slug>/p/<pageId>`. */
export function pagePath(slug: string, pageId: string): string {
  return `${workspacePath(slug)}/p/${encodeURIComponent(pageId)}`;
}

/**
 * The workspace slug in an address under `/w/<slug>`, or null. The frame and
 * the page screen read their ids from the address rather than the route's
 * params: offline, the service worker may answer with the cached document of
 * another address of the same shape, whose params (and server-passed props)
 * are that address's; the address bar is always the one asked for
 * (keeper-offline KN-2, risk KN-B).
 */
export function workspaceSlugFromPath(pathname: string): string | null {
  const m = /^\/w\/([^/?#]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** The page id in a page's address, or null when `pathname` is not a page. */
export function pageIdFromPath(pathname: string): string | null {
  const m = /^\/w\/[^/]+\/p\/([^/?#]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}
