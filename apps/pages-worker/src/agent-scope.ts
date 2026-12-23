import type { Uuid } from "@saas/db/ids";
import type { PageCrumb, PagesRepository } from "@saas/db/pages";
import type { ActorContext } from "./authz.js";

/** The actor id written to `created_by`, `updated_by`, and audit events. */
export function effectiveActorId(actor: ActorContext): string {
  return actor.agent ? actor.agent.connectionId : actor.subjectId;
}

/** The actor type written to versions and audit events. */
export function effectiveActorType(actor: ActorContext): string {
  return actor.agent ? "agent" : actor.subjectType;
}

/**
 * Read-only connections may call GET routes, and (KD-12) POST routes that
 * only read (KG-31: `readable-pages`, which the meeting lists ask). A read connection may call these; the
 * handler still checks read access and the connection's scope.
 */
const READ_ONLY_POST_RE = /^\/v1\/organizations\/[^/]+\/(databases\/[^/]+\/(query|aggregate)|formulas\/check|readable-pages)$/;

export function isMethodAllowedForAgent(actor: ActorContext, method: string, pathname?: string): boolean {
  if (!actor.agent) return true;
  if (actor.agent.access === "write") return true;
  if (method === "POST" && pathname !== undefined && READ_ONLY_POST_RE.test(pathname)) return true;
  return method === "GET";
}

/** True when `actor` is confined to a single page tree and `pageId` is its root. */
export function isRootPageOfAgent(actor: ActorContext, pageId: Uuid): boolean {
  return Boolean(actor.agent?.rootPageId && actor.agent.rootPageId === pageId);
}

/**
 * Checks whether `pageId` is reachable by `actor`. Unconfined actors (humans or
 * workspace-wide agents) always return true; confined agents must target their
 * `rootPageId` or a descendant of it within `orgId`.
 */
export async function isPageAllowedForAgent(
  repo: PagesRepository,
  orgId: Uuid,
  actor: ActorContext,
  pageId: Uuid,
): Promise<boolean> {
  const rootId = actor.agent?.rootPageId;
  if (!rootId) return true;
  // Always verify via SQL so a trashed or deleted rootPageId denies the whole subtree.
  const check = await repo.isPageInSubtree(orgId, rootId, pageId);
  return check.ok && check.value;
}

/**
 * For a confined agent, strips breadcrumb ancestors above `rootPageId` so
 * pages outside the confined tree are never revealed in breadcrumbs.
 */
export function trimBreadcrumbForAgent(
  actor: ActorContext,
  crumbs: PageCrumb[],
): PageCrumb[] {
  const rootId = actor.agent?.rootPageId;
  if (!rootId) return crumbs;
  const idx = crumbs.findIndex((c) => c.id === rootId);
  if (idx < 0) return [];
  return crumbs.slice(idx);
}
