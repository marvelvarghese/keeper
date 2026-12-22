import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";

// KA-7 (keeper-databases-plus design §2): the public form, no session.
//
//   GET  /v1/public/forms/{slug}               the form's title, description and questions
//   POST /v1/public/forms/{slug}/submissions   { answers } → 201 { submitted: true }
//
// Matched before the authenticated facades, like the billing webhook: no
// `resolveActor`. Rate-limited under `public_forms` (10 a minute per client
// IP, 120 a minute per form). The body is read here with a 16 KB cap and sent
// to pages-worker's internal path with `x-internal-caller: api-edge`; only
// the client IP goes with it. pages-worker answers that path to api-edge
// alone, and never returns row data.

const PUBLIC_FORM_RE = /^\/v1\/public\/forms\/([A-Za-z0-9_-]{24})(\/submissions)?$/;
export const PUBLIC_FORM_BODY_MAX = 16 * 1024;

export function isPublicFormRoute(pathname: string): boolean {
  return /^\/v1\/public\/forms(\/|$)/.test(pathname);
}

/** The body as text, or null when it is over the cap (counted as it streams). */
async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function handlePublicFormRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  const match = PUBLIC_FORM_RE.exec(pathname);
  if (!match) return errorResponse("not_found", "Not found", 404, requestId);
  const submissions = match[2] !== undefined;
  if (submissions ? request.method !== "POST" : request.method !== "GET") {
    return errorResponse("method_not_allowed", "Method not allowed", 405, requestId);
  }

  const rl = await enforceRateLimit(request, requestId, env, "public_forms");
  if (rl.kind === "denied") return rl.response;
  if (!env.PAGES_WORKER) return mergeRateLimitHeaders(errorResponse("internal_error", "Service unavailable", 503, requestId), rl.headers);

  let body: string | undefined;
  if (submissions) {
    const text = await readCapped(request, PUBLIC_FORM_BODY_MAX);
    if (text === null) return mergeRateLimitHeaders(errorResponse("payload_too_large", "The answers are too long", 413, requestId), rl.headers);
    body = text;
  }

  // Only what pages-worker needs: no cookie, no authorization, no client headers.
  const headers = new Headers();
  headers.set("x-request-id", requestId);
  headers.set("x-internal-caller", "api-edge");
  headers.set("x-client-ip", request.headers.get("CF-Connecting-IP") ?? "");
  if (submissions) headers.set("content-type", "application/json");
  const target = new URL(`/v1/internal/pages/forms/${match[1]}${submissions ? "/submissions" : ""}`, "https://pages.internal");
  try {
    const downstream = await env.PAGES_WORKER.fetch(target.toString(), { method: request.method, headers, ...(body !== undefined ? { body } : {}) });
    const res = new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
    return mergeRateLimitHeaders(res, rl.headers);
  } catch {
    return mergeRateLimitHeaders(errorResponse("internal_error", "Service unavailable", 503, requestId), rl.headers);
  }
}
