/**
 * KS-8: guests (keeper-sharing design §2.2, §4). A guest is a signed-in
 * person who holds an email grant in a workspace they are not a member of.
 * There is no guest role: the app learns it from `GET /v1/shared-with-me`.
 *
 *   /shared/<org>/<page>        the link a share email carries: a member goes
 *                               to the page's ordinary address, a guest to the
 *                               same address, which the frame then renders as
 *                               the guest frame
 *   /w/<slug>/…, not a member   the guest frame, when shared-with-me lists
 *                               that slug; only page addresses open in it
 *   no workspace at all         the first page shared with them, if any
 *
 * Dependency-free, so the DOM-less suite tests it.
 */

import { pagePath } from "./routes";

export const SHARED_PATH_PREFIX = "/shared/";

const SHARED_PATH_RE = /^\/shared\/(org_[0-9a-f]{32})\/(pg_[0-9a-f]{32})\/?$/;

/** The workspace and page of a share link's path, or null for anything else. */
export function parseSharedPath(pathname: string): { orgId: string; pageId: string } | null {
  const m = SHARED_PATH_RE.exec(pathname);
  return m ? { orgId: m[1]!, pageId: m[2]! } : null;
}

export function sharedPath(orgId: string, pageId: string): string {
  return `${SHARED_PATH_PREFIX}${orgId}/${pageId}`;
}

export interface SharedWorkspace {
  orgId: string;
  name: string;
  slug: string;
  pages: ReadonlyArray<{ id: string; title: string; icon: string | null; role: string }>;
}

export interface MemberWorkspace {
  id: string;
  slug: string;
}

/**
 * The guest workspace at this slug: listed by shared-with-me, with pages, and
 * not one the person is a member of (a member always gets the full frame).
 */
export function guestWorkspaceFor<T extends SharedWorkspace>(
  slug: string,
  memberWorkspaces: ReadonlyArray<MemberWorkspace>,
  shared: ReadonlyArray<T> | null,
): T | null {
  if (!slug || memberWorkspaces.some((w) => w.slug === slug)) return null;
  const found = (shared ?? []).find((w) => w.slug === slug) ?? null;
  return found && found.pages.length > 0 ? found : null;
}

/** Workspaces where the person is a guest only: for the switcher's "Guest" group. */
export function guestWorkspaces<T extends SharedWorkspace>(memberWorkspaces: ReadonlyArray<MemberWorkspace>, shared: ReadonlyArray<T> | null): T[] {
  const member = new Set(memberWorkspaces.map((w) => w.id));
  return (shared ?? []).filter((w) => !member.has(w.orgId) && w.pages.length > 0);
}

/** Where a share link goes. `none`: neither a member nor shared with them (yet). */
export type SharedLinkTarget = { kind: "member" | "guest"; path: string } | { kind: "none" } | { kind: "error" };

export function sharedLinkTarget(
  link: { orgId: string; pageId: string },
  memberWorkspaces: ReadonlyArray<MemberWorkspace>,
  shared: ReadonlyArray<SharedWorkspace> | null,
  opts: { failed?: boolean } = {},
): SharedLinkTarget {
  const member = memberWorkspaces.find((w) => w.id === link.orgId);
  if (member) return { kind: "member", path: pagePath(member.slug, link.pageId) };
  const guest = (shared ?? []).find((w) => w.orgId === link.orgId);
  // The link's own page, even when shared-with-me lists only the top of what
  // was shared (a sub-page opens through its parent's grant).
  if (guest) return { kind: "guest", path: pagePath(guest.slug, link.pageId) };
  // (review) A lookup that failed says nothing about whether it was shared.
  if (opts.failed) return { kind: "error" };
  return { kind: "none" };
}

/** (review) True while the guest frame is about to move the guest to a page: render no screen meanwhile. */
export function guestHoldsScreen(guest: SharedWorkspace | null, pageIdInPath: string | null): boolean {
  return guest !== null && guestRedirect(guest, pageIdInPath) !== null;
}

/** A guest frame opens pages only: any other address there goes to the first shared page. */
export function guestRedirect(guest: SharedWorkspace, pageIdInPath: string | null): string | null {
  if (pageIdInPath) return null;
  const first = guest.pages[0];
  return first ? pagePath(guest.slug, first.id) : null;
}

/** For a person with no workspace: the first page shared with them, or null. */
export function guestLandingPath(shared: ReadonlyArray<SharedWorkspace> | null): string | null {
  for (const w of shared ?? []) {
    const first = w.pages[0];
    if (first) return pagePath(w.slug, first.id);
  }
  return null;
}
