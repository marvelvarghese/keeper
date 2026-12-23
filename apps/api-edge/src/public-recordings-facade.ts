import type { InternalRecordingResponse, PublicRecordingResponse } from "@saas/contracts/meetings";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { nameOfUser } from "./member-names.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";

// KW-2 (keeper-consent design §2): the page of a recording, for the people in
// the meeting. No session.
//
//   GET  /v1/public/recordings/{token}        who is recording, since when
//   POST /v1/public/recordings/{token}/stop   end it, for good
//
// Matched before the authenticated facades. No Authorization, cookie, actor
// header or body is read or sent on. Rate-limited under `public_recording`:
// 30 a minute per client address, and reading 120 a minute per token. What is
// no such route is answered before that, and spends nothing. meetings-worker
// answers with the recorder's id; the name goes out in its place, never the
// id or an email address. Nothing is cached, and everything says noindex.

const PUBLIC_RECORDING_RE = /^\/v1\/public\/recordings\/[0-9A-Za-z]{22}(\/stop)?$/;

export function isPublicRecordingRoute(pathname: string): boolean {
  return pathname.startsWith("/v1/public/recordings/");
}

function withPublicHeaders(response: Response): Response {
  const res = new Response(response.body, response);
  res.headers.set("x-robots-tag", "noindex");
  res.headers.set("cache-control", "no-store");
  res.headers.set("referrer-policy", "no-referrer");
  return res;
}

export async function handlePublicRecordingRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  const match = PUBLIC_RECORDING_RE.exec(pathname);
  if (!match) return withPublicHeaders(errorResponse("not_found", "Not found", 404, requestId));
  const stop = match[1] !== undefined;
  if (request.method !== (stop ? "POST" : "GET")) return withPublicHeaders(errorResponse("unsupported", "Method not allowed", 405, requestId));
  const rl = await enforceRateLimit(request, requestId, env, "public_recording");
  if (rl.kind === "denied") return withPublicHeaders(rl.response);
  if (!stop) {
    const byToken = await enforceRateLimit(request, requestId, env, "public_recording_token");
    if (byToken.kind === "denied") return withPublicHeaders(byToken.response);
  }
  const answer = (response: Response) => mergeRateLimitHeaders(withPublicHeaders(response), rl.headers);
  const unavailable = () => answer(errorResponse("internal_error", "Service unavailable", 503, requestId));
  if (!env.MEETINGS_WORKER) return unavailable();

  try {
    const downstream = await env.MEETINGS_WORKER.fetch(`https://meetings.internal${pathname}`, {
      method: request.method,
      headers: { "x-request-id": requestId, "x-internal-caller": "api-edge" },
    });
    if (stop || downstream.status !== 200) return answer(downstream);
    const { data } = (await downstream.json()) as { data: InternalRecordingResponse };
    const said: PublicRecordingResponse =
      data.state === "recording"
        ? { state: "recording", recorder: env.IDENTITY_WORKER ? await nameOfUser(env.IDENTITY_WORKER, data.recorderId, requestId) : null, since: data.since, heardAt: data.heardAt, ...(data.pictures ? { pictures: true } : {}) }
        : { state: "stopped" };
    return answer(Response.json({ data: said, meta: { requestId, cursor: null } }));
  } catch {
    return unavailable();
  }
}
