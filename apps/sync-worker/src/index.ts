import type { Env } from "./env.js";
import { route } from "./router.js";

// KC-1: the live room's Durable Object, bound as PAGE_ROOM.
export { PageRoom, ROOM_HEADERS, ROOM_HOST, roomName } from "./room.js";

// sync-worker has no public address (`workers_dev: false`). api-edge forwards
// the room ticket route and the WebSocket upgrade to it; pages-worker posts
// the writes not made by a room (src/router.ts).
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
} satisfies ExportedHandler<Env>;
