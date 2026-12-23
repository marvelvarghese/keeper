// The live transcript's socket at the edge (keeper-meetings KG-6, risk KG-J).
//
//   GET /v1/organizations/{org}/meetings/{id}/live[?role=viewer]
//   Upgrade: websocket
//   Sec-WebSocket-Protocol: keeper.v1, bearer.<token>
//
// A browser WebSocket cannot set `Authorization`, so the token comes as a
// subprotocol. It is resolved exactly as the header would be (`resolveActor`,
// which refuses agent tokens), and never leaves this file: the request
// forwarded to meetings-worker carries the actor headers and `keeper.v1` only,
// and the 101 answers `Sec-WebSocket-Protocol: keeper.v1` — never the token.
// Nothing here logs. The chat's socket (KH-1, `…/chats/{id}/live`) is served the
// same way, counted in `chat_live`.
//
// The upgrade bypasses the idempotency store (there is no response to keep)
// and is counted once, before anything else is called, in its own rate family
// `meetings_live`. Its frames are not counted.
//
// The edge relays the socket rather than handing meetings-worker's 101
// straight back, so that it can close it when the token stops being valid:
// every LIVE_REVALIDATE_MS it asks identity-worker about the token again, past
// the actor cache, and on a 401 or 403 sends
// `{"type":"closed","reason":"token_revoked"}` and closes both ends with 4401.
// An identity outage (5xx, or no answer) does not close the socket.

import {
  MEETING_LIVE_BEARER_PROTOCOL_PREFIX,
  MEETING_LIVE_CLOSE_CODES,
  MEETING_LIVE_PROTOCOL,
} from "@saas/contracts/meetings-live";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { enforceRateLimit } from "./rate-limit.js";
import { resolveActor } from "./resolve-actor.js";

/** How often the relay checks that the token is still valid. */
export const LIVE_REVALIDATE_MS = 60_000;

/** What the runtime gives the relay; a seam so tests can run it in Node. */
export interface LiveRelayRuntime {
  pair(): { client: WebSocket; server: WebSocket };
  /** The 101 answer carrying the client end, with the accepted subprotocol if any. */
  upgrade(client: WebSocket, protocol: string | null): Response;
  /** Run `fn` every `ms`; answers a cancel. */
  every(ms: number, fn: () => void): () => void;
}

export const workersRelayRuntime: LiveRelayRuntime = {
  pair() {
    const pair = new WebSocketPair();
    return { client: pair[0], server: pair[1] };
  },
  upgrade(client, protocol) {
    const headers = new Headers();
    if (protocol) headers.set("sec-websocket-protocol", protocol);
    return new Response(null, { status: 101, webSocket: client, headers });
  },
  every(ms, fn) {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
};

/** The offered subprotocols, and the token among them if any. */
export function parseLiveProtocols(header: string | null): { offered: string[]; token: string | null } {
  const offered = (header ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const bearer = offered.find((value) => value.startsWith(MEETING_LIVE_BEARER_PROTOCOL_PREFIX));
  const token = bearer ? bearer.slice(MEETING_LIVE_BEARER_PROTOCOL_PREFIX.length) : null;
  return { offered, token: token && token.length > 0 ? token : null };
}

/** The token: from the subprotocol, or from `Authorization` for clients that can set it. */
function liveToken(request: Request, offered: { token: string | null }): string | null {
  if (offered.token) return offered.token;
  const authorization = request.headers.get("authorization");
  const match = authorization ? /^Bearer\s+(\S+)$/i.exec(authorization.trim()) : null;
  return match?.[1] ?? null;
}

/** Close codes that may not be sent in a close frame. */
const RESERVED_CLOSE_CODES: ReadonlySet<number> = new Set([1004, 1005, 1006, 1015]);

function sendable(code: number | undefined): number {
  if (code === undefined || RESERVED_CLOSE_CODES.has(code) || code < 1000 || code > 4999) return 1000;
  return code;
}

export async function handleMeetingLive(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
  runtime: LiveRelayRuntime = workersRelayRuntime,
  family: "meetings_live" | "chat_live" = "meetings_live",
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse("upgrade_required", "This route takes a WebSocket upgrade", 426, requestId);
  }
  const protocols = parseLiveProtocols(request.headers.get("sec-websocket-protocol"));
  const token = liveToken(request, protocols);
  if (!token) {
    return errorResponse("unauthenticated", "Missing bearer token", 401, requestId);
  }

  // The rest of the edge reads the token from `Authorization`: a request that
  // carries it there, never forwarded, is what the limiter and the resolver see.
  const authHeaders = new Headers({ authorization: `Bearer ${token}` });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) authHeaders.set("cf-connecting-ip", ip);
  const authRequest = new Request(request.url, { method: "GET", headers: authHeaders });

  const rate = await enforceRateLimit(authRequest, requestId, env, family);
  if (rate.kind === "denied") return rate.response;

  if (!env.IDENTITY_WORKER) {
    return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
  }
  if (!env.MEETINGS_WORKER) {
    return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);
  }
  const actor = await resolveActor(authRequest, env, requestId);
  if ("error" in actor) return actor.error;

  const headers = new Headers({
    upgrade: "websocket",
    "x-request-id": requestId,
    "x-actor-subject-id": actor.subjectId,
    "x-actor-subject-type": actor.subjectType,
    "x-actor-email": actor.email,
  });
  const keeperOffered = protocols.offered.includes(MEETING_LIVE_PROTOCOL);
  if (keeperOffered) headers.set("sec-websocket-protocol", MEETING_LIVE_PROTOCOL);
  const traceparent = request.headers.get("traceparent");
  if (traceparent) headers.set("traceparent", traceparent);

  const url = new URL(request.url);
  const target = new URL(pathname + url.search, "https://meetings.internal");

  let downstream: Response;
  try {
    downstream = await env.MEETINGS_WORKER.fetch(target.toString(), { method: "GET", headers });
  } catch {
    return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);
  }
  if (downstream.status !== 101) {
    // meetings-worker's refusal (404, 409, 426, 503…), as it answered.
    return new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
  }
  const upstream = downstream.webSocket;
  if (!upstream) return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);

  return relay(upstream, keeperOffered ? MEETING_LIVE_PROTOCOL : null, runtime, async () => {
    return !(await tokenRefused(env, token, requestId));
  });
}

/**
 * Whether identity-worker now refuses the token (401 or 403). Asked directly,
 * past the actor cache, so a revoked token does not stay valid for the cache's
 * TTL; and unlike `resolveActor`, which reads any failure as a 401, an
 * identity outage (5xx, or no answer) is not taken for a revocation.
 */
async function tokenRefused(env: Env, token: string, requestId: string): Promise<boolean> {
  if (!env.IDENTITY_WORKER) return false;
  try {
    const response = await env.IDENTITY_WORKER.fetch("https://identity.internal/v1/auth/resolve", {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, "x-request-id": requestId },
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status === 401 || response.status === 403;
  } catch {
    return false;
  }
}

/** Relay frames both ways; close both ends together; close on a revoked token. */
function relay(
  upstream: WebSocket,
  protocol: string | null,
  runtime: LiveRelayRuntime,
  stillValid: () => Promise<boolean>,
): Response {
  const { client, server } = runtime.pair();
  server.accept();
  upstream.accept();

  let closed = false;
  let stopChecks = (): void => undefined;
  const closeBoth = (code: number, reason: string): void => {
    if (closed) return;
    closed = true;
    stopChecks();
    for (const socket of [server, upstream]) {
      try {
        socket.close(sendable(code), reason);
      } catch {
        // Already closed.
      }
    }
  };

  server.addEventListener("message", (event) => {
    try {
      upstream.send(event.data);
    } catch {
      closeBoth(1011, "upstream_error");
    }
  });
  upstream.addEventListener("message", (event) => {
    try {
      server.send(event.data);
    } catch {
      closeBoth(1011, "client_error");
    }
  });
  server.addEventListener("close", (event) => closeBoth(event.code, event.reason));
  upstream.addEventListener("close", (event) => closeBoth(event.code, event.reason));
  server.addEventListener("error", () => closeBoth(1011, "client_error"));
  upstream.addEventListener("error", () => closeBoth(1011, "upstream_error"));

  stopChecks = runtime.every(LIVE_REVALIDATE_MS, () => {
    void stillValid()
      .then((valid) => {
        if (valid || closed) return;
        try {
          server.send(JSON.stringify({ type: "closed", reason: "token_revoked" }));
        } catch {
          // Closing anyway.
        }
        closeBoth(MEETING_LIVE_CLOSE_CODES.token_revoked, "token_revoked");
      })
      .catch(() => undefined);
  });

  return runtime.upgrade(client, protocol);
}
