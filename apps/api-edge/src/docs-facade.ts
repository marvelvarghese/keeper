// KU-1: GET /v1/openapi.json — the public API's OpenAPI document, for anyone.
// No session is read; counted per client IP in the `docs` family.

import type { Env } from "./env.js";
import openapi from "./generated/openapi.json";
import { errorResponse } from "./http.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";

export const OPENAPI_PATH = "/v1/openapi.json";

export function isDocsRoute(pathname: string): boolean {
  return pathname === OPENAPI_PATH;
}

export async function handleDocsRoute(request: Request, env: Env, requestId: string): Promise<Response> {
  if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const rl = await enforceRateLimit(request, requestId, env, "docs");
  if (rl.kind === "denied") return rl.response;
  const response = Response.json(openapi, {
    headers: { "cache-control": "public, max-age=300", "x-request-id": requestId },
  });
  return mergeRateLimitHeaders(response, rl.headers);
}
