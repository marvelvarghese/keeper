import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import { createTimings } from "@saas/contracts/timing";

// Meetings (keeper-meetings, KG-2), served by meetings-worker. Its internal
// paths ARE the public ones, so a matched request is forwarded with its path
// and query string unchanged, with the actor headers the edge sets.
//
// Every pattern is anchored at both ends: a path under `/meetings` that is not
// listed here does not match, and `index.ts` answers it 404. The audio, stop,
// enhance and live routes arrive with KG-3 and later, each with its own
// rate-limit family (`meetings_audio`, `meetings_live`; design §9).

const ORG = "\\/v1\\/organizations\\/[^/]+";
const ORG_MEETINGS_RE = new RegExp(`^${ORG}\\/meetings$`);
const ORG_MEETING_ID_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+$`);

/** Each route with the methods meetings-worker answers on it. */
const ROUTES: ReadonlyArray<{ pattern: RegExp; methods: ReadonlySet<string> }> = [
  { pattern: ORG_MEETINGS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_ID_RE, methods: new Set(["GET"]) },
];

const FORWARDED_HEADERS = ["content-type", "content-length", "traceparent", "idempotency-key"];

const BODY_METHODS: ReadonlySet<string> = new Set(["POST"]);

export function isMeetingsRoute(pathname: string): boolean {
  return ROUTES.some((route) => route.pattern.test(pathname));
}

export async function handleMeetingsRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const route = ROUTES.find((candidate) => candidate.pattern.test(pathname));
  if (!route || !route.methods.has(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  // Creating a meeting is an unsafe POST that makes a page: it keeps the
  // baseline's Idempotency-Key replay, so a retried create makes one meeting.
  return replayOrExecute(request, requestId, env, "meetings", async () => {
    if (!env.IDENTITY_WORKER) {
      return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
    }
    if (!env.MEETINGS_WORKER) {
      return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);
    }

    const timings = createTimings();
    const endTotal = timings.start("edge_total");
    const sessionResult = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
    if ("error" in sessionResult) {
      return sessionResult.error;
    }

    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType);
    headers.set("x-actor-email", sessionResult.email);
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, "https://meetings.internal");
    const init: RequestInit = { method: request.method, headers };
    // Handed on as the stream it arrived as; meetings-worker caps it.
    if (BODY_METHODS.has(request.method)) init.body = request.body;

    try {
      const downstream = await timings.measure("edge_downstream", () =>
        env.MEETINGS_WORKER!.fetch(target.toString(), init),
      );
      const res = new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
      endTotal();
      return withEdgeTimings(res, requestId, "edge.meetings", timings);
    } catch {
      return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);
    }
  });
}
