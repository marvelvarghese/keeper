/**
 * Where a signed-in person lands: after sign-in, and at the app's root.
 *
 *   they followed an invitation    → the invitation (it is how they get a workspace)
 *   no workspace, pages shared     → the first page shared with them (KS-8: a guest)
 *   no workspace at all            → create one
 *   a first sign-in                → the welcome screen, once
 *   they were going somewhere      → there (`next`, already checked by redirect.ts)
 *   otherwise                      → Home of the workspace they last used
 *
 * "Last used" is the profile's `lastOrgSlug` (it follows the person across
 * devices), then this browser's own memory, then their oldest workspace.
 *
 * A first sign-in is recognised without asking the person anything: the
 * profile has never recorded a workspace (the frame writes `lastOrgSlug` the
 * first time one is opened), they belong to exactly one and own it (the one
 * sign-in made for them, not one they were invited to), and this browser has
 * not shown the welcome screen. An account
 * from before Keeper has a `lastOrgSlug` and is never welcomed; somebody with
 * a link to follow goes to the link and is not interrupted.
 *
 * Pure: the caller reads the profile, the list and localStorage.
 */

import { SHARED_PATH_PREFIX } from "./guest";
import { CREATE_WORKSPACE_PATH, WELCOME_PATH, isInvitePath, workspaceHomePath } from "./routes";

export interface LandingWorkspace {
  slug: string;
  createdAt: string;
  /** The person's role there, as the API states it; absent when unknown. */
  role?: string | null;
}

export interface LandingInput {
  /** The person's workspaces, or null when the list could not be read. */
  workspaces: ReadonlyArray<LandingWorkspace> | null;
  /** `lastOrgSlug` from the profile; null when unset or unread. */
  profileLastSlug: string | null;
  /** The slug this browser remembers. */
  localLastSlug: string | null;
  /** Has this browser shown the welcome screen? */
  welcomed: boolean;
  /** A checked same-origin path the person was going to, if any. */
  next: string | null;
  /**
   * KS-8: for a person with no workspace, the first page shared with them
   * (src/lib/guest.ts `guestLandingPath`); null or absent when none.
   */
  guestPath?: string | null;
}

/** The oldest workspace: the one sign-in made, for most people. */
export function oldestWorkspace<T extends LandingWorkspace>(workspaces: ReadonlyArray<T>): T | null {
  if (workspaces.length === 0) return null;
  return workspaces.reduce((a, b) =>
    new Date(a.createdAt).getTime() <= new Date(b.createdAt).getTime() ? a : b,
  );
}

/** Is this the person's first time in the app? See the file comment. */
export function isFirstRun(
  input: Pick<LandingInput, "workspaces" | "profileLastSlug" | "welcomed">,
): boolean {
  if (input.welcomed || input.profileLastSlug || input.workspaces?.length !== 1) return false;
  // The welcome screen names the workspace: it is for the person who owns it.
  const role = input.workspaces[0]!.role;
  return role === undefined || role === "owner";
}

/** The workspace to open when the person did not name one. */
export function landingWorkspace<T extends LandingWorkspace>(
  workspaces: ReadonlyArray<T>,
  profileLastSlug: string | null,
  localLastSlug: string | null,
): T | null {
  const bySlug = (slug: string | null): T | undefined =>
    slug ? workspaces.find((w) => w.slug === slug) : undefined;
  return bySlug(profileLastSlug) ?? bySlug(localLastSlug) ?? oldestWorkspace(workspaces);
}

export function landingPath(input: LandingInput): string {
  const { workspaces, profileLastSlug, localLastSlug, next } = input;

  // The list could not be read (offline, a blip). Do not guess that there is
  // no workspace: go where the person was going, or to the one this browser
  // remembers, and let that screen report the trouble.
  if (workspaces === null) {
    if (next) return next;
    const remembered = profileLastSlug ?? localLastSlug;
    return remembered ? workspaceHomePath(remembered) : CREATE_WORKSPACE_PATH;
  }

  // An invitation is followed whatever the person has: with no workspace it is
  // how they are about to get one.
  if (next && isInvitePath(next)) return next;
  // KS-8: so is a share link, and a guest goes to what was shared with them.
  if (next && next.startsWith(SHARED_PATH_PREFIX)) return next;
  if (workspaces.length === 0) return input.guestPath ?? CREATE_WORKSPACE_PATH;
  if (next) return next;
  if (isFirstRun(input)) return WELCOME_PATH;
  return workspaceHomePath(landingWorkspace(workspaces, profileLastSlug, localLastSlug)!.slug);
}
