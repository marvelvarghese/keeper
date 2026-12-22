// The live room at the edge (keeper-collab KC-2, design §2).
//
//   POST /v1/organizations/{org}/pages/{id}/room-ticket
//     An ordinary bearer request: resolveActor, family `pages_room`, CORS as
//     usual, never stored for replay (a ticket is single use). Forwarded to
//     sync-worker with the actor headers; it asks pages-worker what the
//     person may do with the page and signs a 60-second ticket.
//
//   GET /v1/organizations/{org}/pages/{id}/room?ticket=…   (Upgrade: websocket)
//     No bearer: the ticket is the credential, and sync-worker checks it. The
//     edge checks the Origin against the app's origins, counts the upgrade in
//     `pages_room_socket` (keyed on the client IP), and hands the request to
//     sync-worker whole — its Upgrade and Sec-WebSocket-* headers intact —
//     returning sync-worker's Response as the same object. index.ts dispatches
//     this before the preflight and returns it without CORS: rebuilding a 101
//     would drop its socket.

import { isAllowedOrigin } from "./cors.js";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { enforceRateLimit } from "./rate-limit.js";
import { resolveActor } from "./resolve-actor.js";

const ORG = "\\/v1\\/organizations\\/[^/]+";
const ORG_PAGE_ROOM_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/room$`);
const ORG_PAGE_ROOM_TICKET_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/room-ticket$`);

const SYNC_ORIGIN = "https://sync.internal";

/** The upgrade route. Matched on the path alone, so a wrong method is answered here, not by another facade. */
export function isRoomSocketRoute(pathname: string): boolean {
  return ORG_PAGE_ROOM_RE.test(pathname);
}

export function isRoomTicketRoute(pathname: string): boolean {
  return ORG_PAGE_ROOM_TICKET_RE.test(pathname);
}

export async function handleRoomSocket(request: Request, env: Env, requestId: string): Promise<Response> {
  if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse("upgrade_required", "This route takes a WebSocket upgrade", 426, requestId);
  }
  // A browser always sends Origin on a WebSocket; a page on another site must
  // not open a socket even with a ticket it somehow got.
  if (!isAllowedOrigin(request.headers.get("origin"), env)) {
    return errorResponse("forbidden", "Origin not allowed", 403, requestId);
  }

  // Counted on the client IP alone: the upgrade has no bearer, and a header a
  // caller makes up must not choose its bucket.
  const rateHeaders = new Headers();
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) rateHeaders.set("cf-connecting-ip", ip);
  const rate = await enforceRateLimit(
    new Request(request.url, { method: "GET", headers: rateHeaders }),
    requestId,
    env,
    "pages_room_socket",
  );
  if (rate.kind === "denied") return rate.response;

  if (!env.SYNC_WORKER) return errorResponse("internal_error", "Rooms unavailable", 503, requestId);
  try {
    return await env.SYNC_WORKER.fetch(request);
  } catch {
    return errorResponse("internal_error", "Rooms unavailable", 503, requestId);
  }
}

export async function handleRoomTicket(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  return replayOrExecute(
    request,
    requestId,
    env,
    "pages_room",
    async () => {
      if (!env.IDENTITY_WORKER) {
        return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
      }
      if (!env.SYNC_WORKER) return errorResponse("internal_error", "Rooms unavailable", 503, requestId);
      const actor = await resolveActor(request, env, requestId);
      if ("error" in actor) return actor.error;

      const headers = new Headers({
        "content-type": "application/json",
        "x-request-id": requestId,
        "x-actor-subject-id": actor.subjectId,
        "x-actor-subject-type": actor.subjectType,
        "x-actor-email": actor.email,
      });
      const traceparent = request.headers.get("traceparent");
      if (traceparent) headers.set("traceparent", traceparent);
      // The body is at most `{ "schemaVersion": n }`; sync-worker refuses more.
      const body = await request.text();
      try {
        const downstream = await env.SYNC_WORKER.fetch(new URL(pathname, SYNC_ORIGIN).toString(), {
          method: "POST",
          headers,
          body,
        });
        return new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
      } catch {
        return errorResponse("internal_error", "Rooms unavailable", 503, requestId);
      }
    },
    // A ticket is single use and names its holder: never kept for replay.
    { idempotency: "off" },
  );
}
