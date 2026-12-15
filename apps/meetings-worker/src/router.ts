import type { Uuid } from "@saas/db/ids";
import { notFoundResponse, type ActorContext } from "./authz.js";
import type { Env } from "./env.js";
import { handleHealth } from "./handlers/health.js";
import {
  handleCreateMeeting,
  handleGetMeeting,
  handleListMeetings,
  type RouteContext,
} from "./handlers/meetings.js";
import { errorResponse, methodNotAllowed, notFound } from "./http.js";
import { generateRequestId, parseMeetingPublicId, parseOrgPublicId } from "./ids.js";

// The internal paths ARE the public ones: api-edge authenticates the caller,
// sets the actor headers and forwards `/v1/organizations/{org}/meetings…`
// unchanged, exactly as it does for pages-worker. This worker is not publicly
// routable (workers_dev is false in stage and prod), so it trusts those headers.

const REQUEST_ID_RE = /^[\w-]{1,128}$/;
const ORG_SCOPED_RE = /^\/v1\/organizations\/([^/]+)\/meetings(?:\/(.*))?$/;

type Method = "GET" | "POST";
type CollectionHandler = (ctx: RouteContext) => Promise<Response>;
type MeetingHandler = (ctx: RouteContext, meetingId: Uuid) => Promise<Response>;

const MEETINGS: Partial<Record<string, CollectionHandler>> = {
  GET: handleListMeetings,
  POST: handleCreateMeeting,
};
const MEETING: Partial<Record<string, MeetingHandler>> = {
  GET: handleGetMeeting,
};

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType, email: request.headers.get("x-actor-email") };
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    const scoped = url.pathname.match(ORG_SCOPED_RE);
    if (!scoped) return notFound(requestId, url.pathname);
    const rest = scoped[2];
    const segments = rest === undefined ? [] : rest.split("/");
    if (segments.length > 1 || segments.some((segment) => segment.length === 0)) {
      return notFound(requestId, url.pathname);
    }

    const handlers: Partial<Record<string, CollectionHandler | MeetingHandler>> =
      segments.length === 0 ? MEETINGS : MEETING;
    const handler = handlers[request.method as Method];
    if (!handler) return methodNotAllowed(requestId);

    const actor = resolveActor(request);
    if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);

    // Agent connections (MCP) reach meetings in KG-9. Until then a request
    // carrying one is answered as a meeting that is not there.
    if (request.headers.get("x-agent-connection-id") !== null) return notFoundResponse(requestId);

    // An unknown organization is a 404, never a 400: the baseline does not
    // say which part of a path it did not like.
    const orgPublicId = scoped[1]!;
    const orgId = parseOrgPublicId(orgPublicId);
    if (!orgId) return notFoundResponse(requestId);

    const ctx: RouteContext = { request, env, requestId, actor, orgId, orgPublicId };
    if (segments.length === 0) return await (handler as CollectionHandler)(ctx);

    const meetingId = parseMeetingPublicId(segments[0]!);
    if (!meetingId) return notFoundResponse(requestId);
    return await (handler as MeetingHandler)(ctx, meetingId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
