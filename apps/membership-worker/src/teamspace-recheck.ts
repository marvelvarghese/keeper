import type { Env } from "./env.js";

/**
 * KT-2: a teamspace's people changed. pages-worker asks the live rooms of its
 * pages to check again, so whoever lost access is disconnected at once. Best
 * effort: the change stands without it, every request checks access anyway,
 * and a room checks again by itself every five minutes. `left` is somebody who
 * is no longer in the workspace at all: what they had open may be in none of these.
 * `pageIds` were shared with their email (KR-25); pages-worker can't look those shares up any more.
 */
export async function recheckTeamspaces(env: Env, requestId: string, orgId: string, projectIds: readonly string[], groupIds: readonly string[] = [], left?: string, pageIds: readonly string[] = []): Promise<void> {
  if (!env.PAGES_WORKER || (projectIds.length === 0 && groupIds.length === 0 && pageIds.length === 0 && !left)) return;
  // KT-4: the groups whose people changed, for the pages shared with them.
  for (let i = 0; i < Math.max(projectIds.length, groupIds.length, pageIds.length, left ? 1 : 0); i += 100) {
    try {
      const response = await env.PAGES_WORKER.fetch("https://pages.internal/v1/internal/pages/teamspaces/recheck", {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "membership-worker" },
        body: JSON.stringify({ orgId, projectIds: projectIds.slice(i, i + 100), ...(groupIds.length > i ? { groupIds: groupIds.slice(i, i + 100) } : {}), ...(pageIds.length > i ? { pageIds: pageIds.slice(i, i + 100) } : {}), ...(left && i === 0 ? { left } : {}) }),
      });
      await response.body?.cancel();
    } catch {
      return;
    }
  }
}
