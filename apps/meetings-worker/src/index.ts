import type { Env } from "./env.js";
import { route } from "./router.js";
import { sweep } from "./sweeper.js";

// KG-6: the live transcript's Durable Object, bound as MEETING_SESSION.
export { MeetingSession } from "./live/session.js";

// KH-1: a conversation's run and sockets, bound as CONVERSATION.
export { Conversation } from "./chat/conversation.js";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, ctx);
  },

  // KG-3: the transcription sweeper, `*/2 * * * *` in stage and prod
  // (wrangler.template.jsonc). See src/sweeper.ts.
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const summary = await sweep(env);
    const worked = Object.values(summary).some((n) => n > 0);
    if (worked) {
      // eslint-disable-next-line no-console -- one structured line per run that did something
      console.log(JSON.stringify({ level: "info", msg: "meetings.sweep", ...summary }));
    }
  },
} satisfies ExportedHandler<Env>;
