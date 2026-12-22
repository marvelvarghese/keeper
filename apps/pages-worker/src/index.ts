import type { Env } from "./env.js";
import { route } from "./router.js";
import { purgeExpiredTrash } from "./trash/purge.js";

// KR-4: the import job, a Durable Object class of this worker.
export { ImportJob } from "./imports/durable.js";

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
  },
} satisfies ExportedHandler<Env>;
