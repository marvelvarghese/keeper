import type { Env } from "./env.js";
import { errorResponse, notFound } from "./http.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";
import { resolveActor } from "./resolve-actor.js";

// MCP & OAuth 2.1 facade (keeper-mcp design §7 & §9).
//
// 1. Public MCP/OAuth routes (`/mcp`, `/oauth/register`, `/oauth/token`,
//    `/oauth/authorize`, `/.well-known/oauth-*`): dispatched BEFORE
//    `handlePreflight` and `applyCorsHeaders` so external MCP clients can send
//    preflights from arbitrary origins, and BEFORE `resolveActor`. Forwarded
//    to `MCP_WORKER` with the ORIGINAL public URL.
// 2. Member consent routes (`/v1/agent-connect/{id}[/approve|/deny]`):
//    dispatched inside the normal app-CORS flow, authenticated via
//    `resolveActor`, rate-limited under `org`, and forwarded with `x-actor-*`.
//
// All routes are gated by `MCP_ENABLED === "true"` (false in prod until KM-9).

const MCP_FORWARDED_HEADERS = [
  "authorization",
  "content-type",
  "accept",
  "content-length",
  "origin",
  "access-control-request-method",
  "access-control-request-headers",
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

const OAUTH_PUBLIC_PATHS: ReadonlySet<string> = new Set([
  "/oauth/register",
  "/oauth/token",
  "/oauth/authorize",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
]);

const AGENT_CONNECT_RE = /^\/v1\/agent-connect\/[^/]+(?:\/(?:approve|deny))?$/;

export function isMcpEnabled(env: Env): boolean {
  return env.MCP_ENABLED === "true";
}

export function isMcpRoute(pathname: string): boolean {
  return pathname === "/mcp" || OAUTH_PUBLIC_PATHS.has(pathname);
}

export function isAgentConnectRoute(pathname: string): boolean {
  return AGENT_CONNECT_RE.test(pathname);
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

  const isOAuthPublic = OAUTH_PUBLIC_PATHS.has(pathname);

  if (pathname === "/mcp" && request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: MCP_CORS_HEADERS,
    });
  }

  let rlHeaders: Record<string, string> = {};
  if (isOAuthPublic) {
    if (request.method !== "OPTIONS") {
      const rl = await enforceRateLimit(request, requestId, env, "oauth");
      if (rl.kind === "denied") {
        return withMcpCors(rl.response);
      }
      rlHeaders = rl.headers;
    }
  } else {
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
    rlHeaders = rl.headers;
  }

  if (!env.MCP_WORKER) {
    return withMcpCors(
      mergeRateLimitHeaders(
        errorResponse("internal_error", "MCP service unavailable", 503, requestId),
        rlHeaders,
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
    // Never follow 302 redirects (e.g. /oauth/authorize -> /connect) inside
    // the service binding; return the redirect intact to the browser.
    redirect: "manual",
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
    const withRl = mergeRateLimitHeaders(res, rlHeaders);
    // For `/oauth/*` and `/.well-known/oauth-*`, preserve the provider's own
    // CORS/redirect headers untouched; for `/mcp`, apply `*` CORS (no credentials).
    return isOAuthPublic ? withRl : withMcpCors(withRl);
  } catch {
    return withMcpCors(
      mergeRateLimitHeaders(
        errorResponse("internal_error", "MCP service unavailable", 503, requestId),
        rlHeaders,
      ),
    );
  }
}

export async function handleAgentConnectRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (!isMcpEnabled(env)) {
    return notFound(requestId, pathname);
  }

  const rl = await enforceRateLimit(request, requestId, env, "org");
  if (rl.kind === "denied") {
    return rl.response;
  }

  const actor = await resolveActor(request, env, requestId);
  if ("error" in actor) {
    return mergeRateLimitHeaders(actor.error, rl.headers);
  }

  if (!env.MCP_WORKER) {
    return mergeRateLimitHeaders(
      errorResponse("internal_error", "MCP service unavailable", 503, requestId),
      rl.headers,
    );
  }

  const headers = new Headers();
  headers.set("x-request-id", requestId);
  headers.set("x-actor-subject-id", actor.subjectId);
  headers.set("x-actor-subject-type", actor.subjectType);
  if (actor.email) {
    headers.set("x-actor-email", actor.email);
  }
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);

  const init: RequestInit = {
    method: request.method,
    headers,
    // Never follow 302 redirects (e.g. /oauth/authorize -> /connect) inside
    // the service binding; return the redirect intact to the browser.
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD" && request.body !== null) {
    init.body = request.body;
  }

  try {
    const downstream = await env.MCP_WORKER.fetch(request.url, init);
    const res = new Response(downstream.body, {
      status: downstream.status,
      statusText: downstream.statusText,
      headers: downstream.headers,
    });
    return mergeRateLimitHeaders(res, rl.headers);
  } catch {
    return mergeRateLimitHeaders(
      errorResponse("internal_error", "MCP service unavailable", 503, requestId),
      rl.headers,
    );
  }
}
