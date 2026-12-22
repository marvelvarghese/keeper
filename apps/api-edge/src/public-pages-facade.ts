// keeper-sharing KS-9 (design §2.3): published pages, for anyone.
//
//   GET /v1/public/pages/{slug}           the published page
//   GET /v1/public/pages/{slug}/{pageId}  a page below it in the published tree
//
// Answered before any session is resolved: no Authorization is read, and no
// actor header reaches pages-worker (its public branch never reads one
// either). Rate-limited per client IP in the `public_page` family (60 a
// minute). Every answer says noindex — the API is never for crawlers; the
// app's /s page carries the owner's choice — and is kept 60 seconds in the
// edge's cache, so an unpublished page is gone everywhere within a minute.

import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";

const PUBLIC_PAGE_RE = /^\/v1\/public\/pages\/[0-9A-Za-z]{1,64}(?:\/[0-9A-Za-z_]{1,64})?$/;
const CACHE_SECONDS = 60;

export function isPublicPageRoute(pathname: string): boolean {
  return pathname.startsWith("/v1/public/pages/");
}

function withPublicHeaders(response: Response): Response {
  const res = new Response(response.body, response);
  res.headers.set("x-robots-tag", "noindex");
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", `public, max-age=${CACHE_SECONDS}`);
  return res;
}

/** The edge's cache when the runtime has one (Workers), else none (tests, local). */
function edgeCache(): Cache | null {
  const c = (globalThis as { caches?: { default?: Cache } }).caches;
  return c?.default ?? null;
}

export async function handlePublicPageRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return withPublicHeaders(errorResponse("unsupported", "Method not allowed", 405, requestId));
  }
  const rl = await enforceRateLimit(request, requestId, env, "public_page");
  if (rl.kind === "denied") return withPublicHeaders(rl.response);
  if (!PUBLIC_PAGE_RE.test(pathname)) {
    return mergeRateLimitHeaders(withPublicHeaders(errorResponse("not_found", "Not found", 404, requestId)), rl.headers);
  }
  if (!env.PAGES_WORKER) {
    return mergeRateLimitHeaders(withPublicHeaders(errorResponse("internal_error", "Pages service unavailable", 503, requestId)), rl.headers);
  }

  // Keyed by the path alone: the answer is the same for every visitor.
  const cacheKey = new Request(new URL(pathname, "https://public-pages.cache").toString(), { method: "GET" });
  const cache = edgeCache();
  const cached = cache ? await cache.match(cacheKey) : undefined;
  if (cached) return mergeRateLimitHeaders(withPublicHeaders(cached), rl.headers);

  // Only these reach pages-worker: never Authorization, cookies or actor headers.
  const headers = new Headers({ "x-request-id": requestId });
  const traceparent = request.headers.get("traceparent");
  if (traceparent) headers.set("traceparent", traceparent);

  let downstream: Response;
  try {
    downstream = await env.PAGES_WORKER.fetch(new URL(pathname, "https://pages.internal").toString(), { method: "GET", headers });
  } catch {
    return mergeRateLimitHeaders(withPublicHeaders(errorResponse("internal_error", "Pages service unavailable", 503, requestId)), rl.headers);
  }
  const res = withPublicHeaders(downstream);
  res.headers.set("cache-control", `public, max-age=${CACHE_SECONDS}`);
  if (cache && (res.status === 200 || res.status === 404)) {
    await cache.put(cacheKey, res.clone()).catch(() => undefined);
  }
  return mergeRateLimitHeaders(res, rl.headers);
}
