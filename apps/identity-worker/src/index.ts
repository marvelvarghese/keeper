import type { Env } from "./env.js";
import { route } from "./router.js";
import { deleteOldSignInHistory } from "./sign-in-history.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },

  // KR-11: sign-in history older than 12 months, daily in stage and prod. The
  // line is written when nothing was deleted too: it shows that the run happened.
  // Counts and table names only, never an id or an address.
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const { deleted, failed } = await deleteOldSignInHistory(env, new Date());
    const line = JSON.stringify({ level: failed.length > 0 ? "error" : "info", msg: "identity.sign_in_history", deleted, failed });
    // eslint-disable-next-line no-console -- one structured line a day
    (failed.length > 0 ? console.error : console.log)(line);
    // So that the run shows as failed in the cron's past events too.
    if (failed.length > 0) throw new Error("Some old sign-in history could not be deleted");
  },
} satisfies ExportedHandler<Env>;

// perf(db): reverted to per-request DB client (task 0134 connection reuse rolled back).
