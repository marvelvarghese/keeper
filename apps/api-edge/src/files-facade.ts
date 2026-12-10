import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";

// Public signed file download route: `GET /v1/files/{fileId}/content?exp=...&sig=...`
//
// Matched before the authenticated facades (like `/ingress/github/*`):
// no session / `resolveActor` check — authorization is the HMAC signature
// verified by `pages-worker`. Rate-limited per client IP under `files_read`.

const FILE_CONTENT_RE = /^\/v1\/files\/[^/]+\/content$/;
const FORWARDED_HEADERS = ["range", "if-none-match", "traceparent"];

export function isPublicFileContentRoute(pathname: string): boolean {
  return FILE_CONTENT_RE.test(pathname);
}

export async function handlePublicFileContentRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const rl = await enforceRateLimit(request, requestId, env, "files_read");
  if (rl.kind === "denied") {
    return rl.response;
  }

  if (!env.PAGES_WORKER) {
    return mergeRateLimitHeaders(
      errorResponse("internal_error", "Pages service unavailable", 503, requestId),
      rl.headers,
    );
  }

  const headers = new Headers();
  headers.set("x-request-id", requestId);
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const url = new URL(request.url);
  const target = new URL(pathname + url.search, "https://pages.internal");

  try {
    const downstream = await env.PAGES_WORKER.fetch(target.toString(), {
      method: "GET",
      headers,
    });
    const res = new Response(downstream.body, {
      status: downstream.status,
      headers: downstream.headers,
    });
    return mergeRateLimitHeaders(res, rl.headers);
  } catch {
    return mergeRateLimitHeaders(
      errorResponse("internal_error", "Pages service unavailable", 503, requestId),
      rl.headers,
    );
  }
}
