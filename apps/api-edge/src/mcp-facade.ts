import type { Env } from "./env.js";
import { errorResponse, notFound } from "./http.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";

// MCP Streamable HTTP facade at `/mcp` (keeper-mcp design §9).
//
// Dispatched before `handlePreflight` and `applyCorsHeaders` so browser-based
// MCP clients can send preflights from arbitrary origins, and before any
// session `resolveActor` call — `mcp-worker` authenticates `Bearer kpa_…`
// tokens directly. Gated by `MCP_ENABLED === "true"` (false in prod until KM-9).

const MCP_FORWARDED_HEADERS = [
  "authorization",
  "content-type",
  "accept",
  "content-length",
  "mcp-protocol-version",
  "mcp-session-id",
  "traceparent",
];

const MCP_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
  "access-control-max-age": "86400",
};

export function isMcpEnabled(env: Env): boolean {
  return env.MCP_ENABLED === "true";
}

export function isMcpRoute(pathname: string): boolean {
  return pathname === "/mcp";
}

function withMcpCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete("access-control-allow-credentials");
  headers.set("access-control-allow-origin", "*");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleMcpRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (!isMcpEnabled(env)) {
    return notFound(requestId, pathname);
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: MCP_CORS_HEADERS,
    });
  }

  // Enforce both the token-keyed `mcp` bucket (120/min) and the IP-keyed
  // `mcp_ip` bucket (300/min) concurrently so rotating random Bearer strings
  // from a single IP cannot bypass rate limiting.
  const [rl, rlIp] = await Promise.all([
    enforceRateLimit(request, requestId, env, "mcp"),
    enforceRateLimit(request, requestId, env, "mcp_ip"),
  ]);
  if (rl.kind === "denied") {
    return withMcpCors(rl.response);
  }
  if (rlIp.kind === "denied") {
    return withMcpCors(rlIp.response);
  }

  if (!env.MCP_WORKER) {
    return withMcpCors(
      mergeRateLimitHeaders(
        errorResponse("internal_error", "MCP service unavailable", 503, requestId),
        rl.headers,
      ),
    );
  }

  // Forward only allow-listed headers (never incoming x-actor-* or x-internal-*).
  const headers = new Headers();
  headers.set("x-request-id", requestId);
  for (const name of MCP_FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }

  const init: RequestInit = {
    method: request.method,
    headers,
  };
  if (request.method !== "GET" && request.method !== "HEAD" && request.body !== null) {
    init.body = request.body;
  }

  try {
    // Forward with the ORIGINAL public URL (never rewritten to *.internal) so
    // issuer metadata and redirects reference the public edge origin.
    const downstream = await env.MCP_WORKER.fetch(request.url, init);
    const res = new Response(downstream.body, {
      status: downstream.status,
      statusText: downstream.statusText,
      headers: downstream.headers,
    });
    return withMcpCors(mergeRateLimitHeaders(res, rl.headers));
  } catch {
    return withMcpCors(
      mergeRateLimitHeaders(
        errorResponse("internal_error", "MCP service unavailable", 503, requestId),
        rl.headers,
      ),
    );
  }
}
