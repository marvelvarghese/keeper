/**
 * Reads what `landingPath` needs and answers where to go. Used right after
 * sign-in (email code and provider) and at the app's root.
 *
 * Pass a client built with the NEW token after a sign-in: the session
 * context's client may not have it yet on that tick. Neither read can block
 * the redirect: a failed one counts as "unknown" and `landingPath` decides.
 */

import { landingPath } from "./landing";
import { readLastWorkspaceSlug, readWelcomed } from "./local-state";
import { safeRedirectTarget } from "./redirect";

/** The part of the API client this needs. */
export interface LandingClient {
  auth: { getProfile: () => Promise<{ user: { id: string; lastOrgSlug?: string | null } }> };
  organizations: {
    list: () => Promise<{ organizations: { slug: string; createdAt: string; role?: string | null }[] }>;
  };
}

export async function resolveLanding(
  client: LandingClient,
  rawNext: string | null = null,
): Promise<string> {
  const [profile, list] = await Promise.all([
    client.auth.getProfile().then(
      (r) => r.user,
      () => null,
    ),
    client.organizations.list().then(
      (r) => r.organizations,
      () => null,
    ),
  ]);
  return landingPath({
    workspaces: list,
    profileLastSlug: profile?.lastOrgSlug ?? null,
    localLastSlug: readLastWorkspaceSlug(),
    // An unreadable profile is no reason to welcome somebody: count it as done.
    welcomed: profile === null || readWelcomed(profile.id),
    next: safeRedirectTarget(rawNext),
  });
}
