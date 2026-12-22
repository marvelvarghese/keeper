// keeper-blocks KB-4: who may read and edit a synced block (design 2.4).
//
// A synced block has no access of its own. It lends from the pages that show
// it: the caller's level on it is the highest they hold on any LIVE page that
// shows it (kp_synced_refs) or on the page it was made on, through the one
// access function (KS-4: grants, restrictions, the workspace rule). So a
// guest invited to one of those pages reads it there and learns nothing of
// the others, and a restricted page shows it only to those who can open that
// page. An agent confined to a subtree counts only pages inside it. A forged
// id names a synced block of no page the caller can open, so it reads
// nothing: a page's merge drops a reference the actor could not read.

import type { PagesRepository } from "@saas/db/pages";
import { createSyncedRepository, type SyncedBlock } from "@saas/db/pages";
import type { SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { atLeast, resolveAccess, type Level } from "./access.js";
import type { ActorContext, PageRouteEnv } from "./authz.js";

export interface SyncedAccess {
  block: SyncedBlock;
  level: Level;
  /** The live pages showing it that the caller may at least view, origin first if it is one. */
  readablePageIds: Uuid[];
}

/** The caller's access to a synced block, or null when it does not exist in the workspace. */
export async function syncedAccess(
  bindings: PageRouteEnv,
  executor: SqlExecutor,
  repo: PagesRepository,
  actor: ActorContext,
  orgId: Uuid,
  syncedId: Uuid,
  requestId: string,
): Promise<SyncedAccess | null> {
  const found = await createSyncedRepository(executor).accessPages(orgId, syncedId);
  if (!found.ok) return null;
  let pageIds = found.value.pageIds;
  // A confined agent counts only the pages it may reach.
  const root = actor.agent?.rootPageId;
  if (root) {
    const inside = await Promise.all(pageIds.map((id) => repo.isPageInSubtree(orgId, root, id)));
    pageIds = pageIds.filter((_, i) => inside[i]!.ok && (inside[i] as { value: boolean }).value);
  }
  const levels = await resolveAccess(bindings, actor, orgId, pageIds, requestId);
  let level: Level = "none";
  const readable: Uuid[] = [];
  for (const id of pageIds) {
    const l = levels.get(id) ?? "none";
    if (atLeast(l, "view")) readable.push(id);
    if (atLeast(l, level)) level = l;
  }
  const origin = found.value.block.originPageId;
  readable.sort((a, b) => (a === origin ? -1 : b === origin ? 1 : 0));
  return { block: found.value.block, level, readablePageIds: readable };
}

/**
 * Of `syncedIds`, those the actor may reference from a page: the ones they
 * can at least view. Used by a page's merge for references it did not hold
 * before; a reference it already holds is kept without asking.
 */
export function syncedReferenceCheck(
  bindings: PageRouteEnv,
  executor: SqlExecutor,
  repo: PagesRepository,
  actor: ActorContext,
  orgId: Uuid,
  requestId: string,
): (syncedIds: Uuid[]) => Promise<Set<string>> {
  return async (syncedIds) => {
    const allowed = new Set<string>();
    await Promise.all(
      syncedIds.map(async (id) => {
        const access = await syncedAccess(bindings, executor, repo, actor, orgId, id, requestId);
        if (access && atLeast(access.level, "view")) allowed.add(id);
      }),
    );
    return allowed;
  };
}
