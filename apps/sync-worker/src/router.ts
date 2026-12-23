// sync-worker's routes (keeper-collab KC-2, design §2).
//
//   POST /v1/organizations/{org}/pages/{id}/room-ticket   from api-edge, with the x-actor-* headers
//   GET  /v1/organizations/{org}/pages/{id}/room?ticket=  from api-edge, the WebSocket upgrade, passed whole
//   POST /internal/rooms/{org}/{page}/apply               from pages-worker: a write not made by the room
//   POST /internal/rooms/{org}/{page}/recheck             from pages-worker: who may open the page changed (KS-5)
//   POST /internal/rooms/{org}/{page}/save                from pages-worker: saves what was typed now (KE-7, KH-4)
//   GET  /health
//
// The worker has no public address; api-edge forwards only the first two
// (and checks the upgrade's Origin first), so /internal is reachable only by
// pages-worker's binding.

import type { Env } from "./env.js";
import { pageAccess } from "./pages-client.js";
import { ROOM_HEADERS, ROOM_HOST, roomName } from "./room.js";
import { newNonce, signTicket, TICKET_TTL_MS, verifyTicket } from "./ticket.js";

const TICKET_RE = /^\/v1\/organizations\/([^/]+)\/pages\/([^/]+)\/room-ticket$/;
const ROOM_RE = /^\/v1\/organizations\/([^/]+)\/pages\/([^/]+)\/room$/;
const APPLY_RE = /^\/internal\/rooms\/([^/]+)\/([^/]+)\/apply$/;
/** What the room is asked to do, with no body. */
const ASK_RE = /^\/internal\/rooms\/([^/]+)\/([^/]+)\/(recheck|save)$/;
/** Public ids are a short prefix and 32 hex; anything else is not a page. */
const PUBLIC_ID_RE = /^[a-z]{2,4}_[0-9a-f]{32}$/;

/** At most this much JSON in an apply: a page document is at most 1 MiB, base64 grows it by 4/3. */
const MAX_APPLY_BYTES = 1_500_000;

function json(body: unknown, status: number, requestId: string): Response {
  return Response.json(body, { status, headers: { "x-request-id": requestId } });
}

function error(code: string, message: string, status: number, requestId: string): Response {
  return json({ error: { code, message, details: {}, requestId } }, status, requestId);
}

function notFound(requestId: string): Response {
  return error("not_found", "Not found", 404, requestId);
}

function roomStub(env: Env, org: string, page: string): DurableObjectStub | null {
  if (!env.PAGE_ROOM) return null;
  return env.PAGE_ROOM.get(env.PAGE_ROOM.idFromName(roomName(org, page)));
}

export async function route(request: Request, env: Env, now: () => number = Date.now): Promise<Response> {
  const url = new URL(request.url);
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();

  if (request.method === "GET" && url.pathname === "/health") {
    return json(
      {
        data: {
          ok: true,
          environment: env.ENVIRONMENT,
          bindings: {
            PAGE_ROOM: Boolean(env.PAGE_ROOM),
            PAGES_WORKER: Boolean(env.PAGES_WORKER),
            ROOM_TICKET_SECRET: Boolean(env.ROOM_TICKET_SECRET),
          },
        },
      },
      200,
      requestId,
    );
  }

  let m = url.pathname.match(TICKET_RE);
  if (m) {
    if (request.method !== "POST") return error("unsupported", "Method not allowed", 405, requestId);
    return issueTicket(request, env, m[1]!, m[2]!, requestId, now);
  }
  m = url.pathname.match(ROOM_RE);
  if (m) {
    if (request.method !== "GET") return error("unsupported", "Method not allowed", 405, requestId);
    return openRoom(request, env, m[1]!, m[2]!, requestId, now);
  }
  m = url.pathname.match(APPLY_RE);
  if (m) {
    if (request.method !== "POST") return error("unsupported", "Method not allowed", 405, requestId);
    return applyToRoom(request, env, m[1]!, m[2]!, requestId);
  }
  m = url.pathname.match(ASK_RE);
  if (m) {
    if (request.method !== "POST") return error("unsupported", "Method not allowed", 405, requestId);
    if (!PUBLIC_ID_RE.test(m[1]!) || !PUBLIC_ID_RE.test(m[2]!)) return notFound(requestId);
    const stub = roomStub(env, m[1]!, m[2]!);
    if (!stub) return error("internal_error", "Service unavailable", 503, requestId);
    return stub.fetch(new Request(`${ROOM_HOST}/${m[3]!}`, { method: "POST" }));
  }
  return notFound(requestId);
}

async function issueTicket(
  request: Request,
  env: Env,
  org: string,
  page: string,
  requestId: string,
  now: () => number,
): Promise<Response> {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId) return error("unauthenticated", "Authentication required", 401, requestId);
  // The room is for people: an agent writes through the page tools.
  if (subjectType !== "user" || request.headers.has("x-agent-connection-id")) return notFound(requestId);
  if (!PUBLIC_ID_RE.test(org) || !PUBLIC_ID_RE.test(page)) return notFound(requestId);
  if (!env.PAGES_WORKER || !env.ROOM_TICKET_SECRET) {
    return error("internal_error", "Service unavailable", 503, requestId);
  }

  let schemaVersion = 1;
  const text = await request.text().catch(() => "");
  if (text.length > 4096) return error("validation_failed", "Request body too large", 422, requestId);
  if (text.trim().length > 0) {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return error("validation_failed", "Request body must be a JSON object", 422, requestId);
    }
    const sv = (body as { schemaVersion?: unknown } | null)?.schemaVersion;
    if (sv !== undefined && sv !== null) {
      if (typeof sv !== "number" || !Number.isSafeInteger(sv) || sv < 1) {
        return error("validation_failed", "schemaVersion must be a positive integer", 422, requestId);
      }
      schemaVersion = sv;
    }
  }

  const email = request.headers.get("x-actor-email") || null;
  const access = await pageAccess(env.PAGES_WORKER, org, page, { userId: subjectId, email, schemaVersion }, requestId);
  if (access.kind === "forbidden") return notFound(requestId);
  if (access.kind === "unavailable") return error("internal_error", "Service unavailable", 503, requestId);

  const exp = now() + TICKET_TTL_MS;
  const ticket = await signTicket(env.ROOM_TICKET_SECRET, {
    v: 1,
    sub: subjectId,
    email,
    org,
    page,
    write: access.write,
    sv: schemaVersion,
    exp,
    nonce: newNonce(),
  });
  return json(
    {
      data: {
        ticket,
        url: `/v1/organizations/${org}/pages/${page}/room`,
        expiresAt: new Date(exp).toISOString(),
        write: access.write,
      },
    },
    200,
    requestId,
  );
}

async function openRoom(
  request: Request,
  env: Env,
  org: string,
  page: string,
  requestId: string,
  now: () => number,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return error("upgrade_required", "This route takes a WebSocket upgrade", 426, requestId);
  }
  const ticket = new URL(request.url).searchParams.get("ticket");
  if (!ticket) return error("unauthenticated", "Missing room ticket", 401, requestId);
  if (!env.ROOM_TICKET_SECRET) return error("internal_error", "Service unavailable", 503, requestId);
  const verified = await verifyTicket(env.ROOM_TICKET_SECRET, ticket, now());
  // One answer for every refusal: the caller learns nothing about why.
  if (!verified.ok) return error("unauthenticated", "Invalid room ticket", 401, requestId);
  const t = verified.payload;
  if (t.org !== org || t.page !== page) return error("unauthenticated", "Invalid room ticket", 401, requestId);

  const stub = roomStub(env, org, page);
  if (!stub) return error("internal_error", "Service unavailable", 503, requestId);

  // The upgrade goes to the room with its WebSocket headers intact; who the
  // person is comes only from the verified ticket.
  const headers = new Headers();
  request.headers.forEach((value, name) => {
    if (!name.startsWith("x-room-") && !name.startsWith("x-actor-")) headers.set(name, value);
  });
  headers.set(ROOM_HEADERS.org, org);
  headers.set(ROOM_HEADERS.page, page);
  headers.set(ROOM_HEADERS.user, t.sub);
  if (t.email) headers.set(ROOM_HEADERS.email, t.email);
  headers.set(ROOM_HEADERS.write, t.write ? "1" : "0");
  headers.set(ROOM_HEADERS.schemaVersion, String(t.sv));
  headers.set(ROOM_HEADERS.nonce, t.nonce);
  headers.set(ROOM_HEADERS.ticketExpires, String(t.exp));
  return stub.fetch(new Request(`${ROOM_HOST}/socket`, { method: "GET", headers }));
}

async function applyToRoom(request: Request, env: Env, org: string, page: string, requestId: string): Promise<Response> {
  if (!PUBLIC_ID_RE.test(org) || !PUBLIC_ID_RE.test(page)) return notFound(requestId);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_APPLY_BYTES) return error("validation_failed", "Too large", 413, requestId);
  const body = await request.text();
  if (body.length > MAX_APPLY_BYTES) return error("validation_failed", "Too large", 413, requestId);
  const stub = roomStub(env, org, page);
  if (!stub) return error("internal_error", "Service unavailable", 503, requestId);
  return stub.fetch(
    new Request(`${ROOM_HOST}/apply`, { method: "POST", headers: { "content-type": "application/json" }, body }),
  );
}
