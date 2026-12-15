/**
 * The installed app's shortcuts (keeper-offline KN-5): the manifest's "New
 * page" opens `/?action=new-page` and "Search" `/?action=search`. The root
 * (src/components/auth/root-redirect.tsx) carries the action on to the
 * workspace it opens; the frame (src/components/app/launch-action.tsx) does
 * it once, then takes it out of the address so a reload does not repeat it.
 * Dependency-free, for the tests.
 */

export const LAUNCH_ACTION_PARAM = "action";

export type LaunchAction = "new-page" | "search";

const ACTIONS: readonly LaunchAction[] = ["new-page", "search"];

/** The action a query string asks for (`?action=…`), or null. */
export function parseLaunchAction(search: string | null | undefined): LaunchAction | null {
  if (!search) return null;
  const value = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get(LAUNCH_ACTION_PARAM);
  return (ACTIONS as readonly string[]).includes(value ?? "") ? (value as LaunchAction) : null;
}

/**
 * `path` with the action on it. Only an address in a workspace (`/w/…`) takes
 * one: elsewhere (first run, sign-in) there is no workspace to act in, and
 * the action is dropped.
 */
export function withLaunchAction(path: string, action: LaunchAction | null): string {
  if (!action || !/^\/w\/[^/?#]+/.test(path)) return path;
  const [base, hash = ""] = path.split("#", 2) as [string, string?];
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${LAUNCH_ACTION_PARAM}=${action}${hash ? `#${hash}` : ""}`;
}

/** The query string without the action (and without `source=pwa`), "" when nothing is left. */
export function withoutLaunchAction(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete(LAUNCH_ACTION_PARAM);
  params.delete("source");
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}
