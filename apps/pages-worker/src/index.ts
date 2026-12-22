import type { Env } from "./env.js";
import { route } from "./router.js";
import { purgeExpiredTrash } from "./trash/purge.js";
import { wakeGithub, wakeOverdue } from "./scheduler.js";
import { sweepStaleImports } from "./imports/runner.js";

// KR-4: the import job, a Durable Object class of this worker.
export { ImportJob } from "./imports/durable.js";

// KB-7: the per-workspace reminder scheduler (Durable Object class).
export { WorkspaceScheduler } from "./scheduler.js";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, ctx);
  },
  // KG-30: the daily purge of pages in the trash for more than 30 days.
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      purgeExpiredTrash(env, new Date(controller.scheduledTime)).then((summary) => {
        if (summary.failed > 0 || summary.listFailed) console.warn(JSON.stringify({ msg: "trash purge: some pages could not be deleted", ...summary }));
      }),
    );
    // KR-4: imports whose Durable Object gave up are failed and their zips deleted.
    ctx.waitUntil(
      sweepStaleImports(env, new Date(controller.scheduledTime)).catch((err: unknown) =>
        console.warn(JSON.stringify({ msg: "import sweep failed", error: err instanceof Error ? err.message : String(err) })),
      ),
    );
    // KU-4: automation runs whose wake was lost.
    ctx.waitUntil(
      wakeOverdue(env, new Date(controller.scheduledTime)).catch((err: unknown) =>
        console.warn(JSON.stringify({ msg: "waking overdue automations failed", error: err instanceof Error ? err.message : String(err) })),
      ),
    );
    // KU-7: pull requests still open, asked about again.
    ctx.waitUntil(
      wakeGithub(env, new Date(controller.scheduledTime)).catch((err: unknown) =>
        console.warn(JSON.stringify({ msg: "refreshing pull requests failed", error: err instanceof Error ? err.message : String(err) })),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
