import type { RouteContext } from "./handlers/shared.js";
import { wakeScheduler } from "./scheduler.js";

/** KB-7: a merge's `onReminders`: wake the workspace's scheduler after the answer. */
export function remindersChanged(ctx: RouteContext): () => void {
  return () => {
    const run = wakeScheduler(ctx.env, ctx.orgId);
    if (ctx.execution) ctx.execution.waitUntil(run);
  };
}
