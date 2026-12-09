/**
 * The app's own addresses. Every link and redirect builds its path here, so
 * the route tree has one description. Dependency-free.
 */

export const LOGIN_PATH = "/login";
export const WELCOME_PATH = "/welcome";
export const CREATE_WORKSPACE_PATH = "/create-workspace";
export const OAUTH_CALLBACK_PATH = "/auth/callback";

/** The root of one workspace's part of the app: `/w/<slug>`. */
export function workspacePath(slug: string): string {
  return `/w/${encodeURIComponent(slug)}`;
}

/** A workspace's Home, where the app lands. */
export function workspaceHomePath(slug: string): string {
  return `${workspacePath(slug)}/home`;
}
