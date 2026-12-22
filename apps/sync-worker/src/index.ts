import type { Env } from "./env.js";

// KC-1: the live room's Durable Object, bound as PAGE_ROOM.
export { PageRoom, ROOM_HEADERS, ROOM_HOST, roomName } from "./room.js";

// sync-worker has no public address (`workers_dev: false`) and, until KC-2
// adds the ticket and the passage through the edge, nothing binds to it: the
// worker answers only its health check. The room is reached through
// `PAGE_ROOM.get(idFromName(roomName(org, page))).fetch(ROOM_HOST + "/socket")`
// with the ROOM_HEADERS set, after the ticket is checked.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        data: {
          ok: true,
          environment: env.ENVIRONMENT,
          bindings: { PAGE_ROOM: Boolean(env.PAGE_ROOM), PAGES_WORKER: Boolean(env.PAGES_WORKER) },
        },
      });
    }
    return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
