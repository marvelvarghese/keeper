// Keeper internal MCP Worker entrypoint.
//
// Supports dual authentication at `POST /mcp`:
// 1. Personal agent tokens (`Bearer kpa_…`) resolved directly through `pages-worker`.
// 2. OAuth 2.1 access tokens issued by `@cloudflare/workers-oauth-provider`
//    (with DCR at `/oauth/register`, PKCE S256-only at `/oauth/authorize`,
//    token/refresh at `/oauth/token`, and `/.well-known/oauth-*` metadata).
//
// Internal only (`workers_dev: false` in stage and prod).

import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import type { PublicAgentConnection } from "@saas/contracts/pages";
import type { Env } from "./env.js";
import {
  handleAgentConnectRoute,
  handleOAuthAuthorize,
  type OAuthGrantProps,
} from "./oauth.js";
import {
  PagesClientError,
  resolveAgentConnectionById,
  resolveAgentToken,
} from "./pages-client.js";
import { handleMcpPost } from "./server.js";

const KPA_PREFIX = "kpa_";
const MAX_TOKEN_LENGTH = 256;
export const MAX_MCP_BODY_BYTES = 524_288; // 512 KiB

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function extractBearerKpaToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (!match || !match[1]) return null;
  const token = match[1];
  if (
    !token.startsWith(KPA_PREFIX) ||
    token.length <= KPA_PREFIX.length ||
    token.length > MAX_TOKEN_LENGTH
  ) {
    return null;
  }
  return token;
}

class BodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
    this.name = "BodyTooLargeError";
  }
}

/**
 * Read a request body stream up to `maxBytes`, aborting immediately if a
 * chunked or missing-Content-Length request exceeds the cap.
 */
async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  const contentLengthRaw = request.headers.get("content-length");
  if (contentLengthRaw !== null) {
    const declared = Number(contentLengthRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new BodyTooLargeError();
    }
  }

  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function parseMcpJsonBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  let rawBody: string;
  try {
    rawBody = await readBoundedText(request, MAX_MCP_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return {
        ok: false,
        response: jsonResponse(
          { error: { code: "payload_too_large", message: "Request body too large" } },
          413,
        ),
      };
    }
    return {
      ok: false,
      response: jsonResponse(
        { error: { code: "bad_request", message: "Unable to read request body" } },
        400,
      ),
    };
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        {
          jsonrpc: "2.0",
          error: { code: -32700, message: "Parse error: invalid JSON" },
          id: null,
        },
        400,
      ),
    };
  }

  if (Array.isArray(parsedBody)) {
    return {
      ok: false,
      response: jsonResponse(
        {
          jsonrpc: "2.0",
          error: {
            code: -32600,
            message: "Invalid Request: JSON-RPC batch requests are not supported.",
          },
          id: null,
        },
        400,
      ),
    };
  }

  return { ok: true, body: parsedBody };
}

async function dispatchMcpWithConnection(
  request: Request,
  connection: PublicAgentConnection,
  env: Env,
  requestId: string,
): Promise<Response> {
  if (request.method === "GET" || request.method === "DELETE") {
    return jsonResponse(
      {
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method Not Allowed. Stateless MCP accepts POST /mcp only.",
        },
        id: null,
      },
      405,
      { allow: "POST" },
    );
  }

  if (request.method !== "POST") {
    return jsonResponse(
      { error: { code: "method_not_allowed", message: "Method not allowed" } },
      405,
      { allow: "POST" },
    );
  }

  const parsed = await parseMcpJsonBody(request);
  if (!parsed.ok) return parsed.response;

  try {
    return await handleMcpPost(request, parsed.body, connection, env, requestId);
  } catch {
    return jsonResponse(
      {
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal MCP server error" },
        id: null,
      },
      500,
    );
  }
}

const oauthApiHandler = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const requestId = request.headers.get("x-request-id") || crypto.randomUUID();
    const props = (ctx as ExecutionContext & { props?: OAuthGrantProps }).props;
    if (!props?.connectionId) {
      return jsonResponse(
        { error: { code: "unauthorized", message: "Invalid OAuth grant" } },
        401,
        { "www-authenticate": 'Bearer realm="keeper-mcp"' },
      );
    }

    let connection: PublicAgentConnection | null;
    try {
      connection = await resolveAgentConnectionById(env, props.connectionId, requestId);
    } catch (err) {
      const status = err instanceof PagesClientError ? err.status : 503;
      return jsonResponse(
        { error: { code: "service_unavailable", message: "Unable to verify connection" } },
        status >= 500 ? status : 503,
      );
    }

    if (!connection) {
      return jsonResponse(
        { error: { code: "unauthorized", message: "Agent connection has been revoked" } },
        401,
        { "www-authenticate": 'Bearer realm="keeper-mcp", error="invalid_token"' },
      );
    }

    return dispatchMcpWithConnection(request, connection, env, requestId);
  },
};

const oauthDefaultHandler: ExportedHandler<Env> = {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("x-request-id") || crypto.randomUUID();

    if (url.pathname === "/oauth/authorize") {
      return handleOAuthAuthorize(request, env);
    }

    const consentRes = await handleAgentConnectRoute(request, env, url.pathname, requestId);
    if (consentRes) return consentRes;

    if (url.pathname === "/mcp" && (request.method === "GET" || request.method === "DELETE")) {
      return jsonResponse(
        {
          jsonrpc: "2.0",
          error: {
            code: -32000,
            message: "Method Not Allowed. Stateless MCP accepts POST /mcp only.",
          },
          id: null,
        },
        405,
        { allow: "POST" },
      );
    }

    return jsonResponse(
      { error: { code: "not_found", message: "Not found" } },
      404,
    );
  },
};

const providerCache = new Map<string, OAuthProvider<Env>>();

function getOAuthProvider(origin: string): OAuthProvider<Env> {
  let provider = providerCache.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: oauthApiHandler,
      defaultHandler: oauthDefaultHandler,
      authorizeEndpoint: "/oauth/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: ["read", "write"],
      resourceMetadata: {
        resource: `${origin}/mcp`,
        resource_name: "Keeper MCP",
        scopes_supported: ["read", "write"],
      },
    });
    if (providerCache.size < 16) {
      providerCache.set(origin, provider);
    }
  }
  return provider;
}

export async function route(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const requestId = request.headers.get("x-request-id") || crypto.randomUUID();

  if (url.pathname === "/health" && request.method === "GET") {
    return jsonResponse(
      {
        ok: true,
        service: "mcp-worker",
        environment: env.ENVIRONMENT ?? "local",
      },
      200,
    );
  }

  if (url.pathname === "/.well-known/oauth-protected-resource") {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-max-age": "86400",
        },
      });
    }
    if (request.method === "GET") {
      return new Response(
        JSON.stringify({
          resource: `${url.origin}/mcp`,
          resource_name: "Keeper MCP",
          authorization_servers: [url.origin],
          scopes_supported: ["read", "write"],
          bearer_methods_supported: ["header"],
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*",
          },
        },
      );
    }
  }

  // Handle GET/DELETE /mcp directly with 405 before OAuth token checks.
  if (url.pathname === "/mcp" && (request.method === "GET" || request.method === "DELETE")) {
    return jsonResponse(
      {
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method Not Allowed. Stateless MCP accepts POST /mcp only.",
        },
        id: null,
      },
      405,
      { allow: "POST" },
    );
  }

  // Personal `Bearer kpa_…` tokens bypass OAuthProvider and resolve directly
  // through `pages-worker`.
  if (url.pathname === "/mcp") {
    const auth = request.headers.get("authorization");
    if (auth && /^Bearer\s+kpa_/i.test(auth.trim())) {
      const token = extractBearerKpaToken(request);
      if (!token) {
        return jsonResponse(
          { error: { code: "unauthorized", message: "Valid Bearer kpa_ token required" } },
          401,
          { "www-authenticate": 'Bearer realm="keeper-mcp"' },
        );
      }

      if (request.method !== "POST") {
        return jsonResponse(
          { error: { code: "method_not_allowed", message: "Method not allowed" } },
          405,
          { allow: "POST" },
        );
      }

      const parsed = await parseMcpJsonBody(request);
      if (!parsed.ok) return parsed.response;

      let connection: PublicAgentConnection | null;
      try {
        connection = await resolveAgentToken(env, token, requestId);
      } catch (err) {
        const status = err instanceof PagesClientError ? err.status : 503;
        return jsonResponse(
          { error: { code: "service_unavailable", message: "Unable to authenticate request" } },
          status >= 500 ? status : 503,
        );
      }

      if (!connection) {
        return jsonResponse(
          { error: { code: "unauthorized", message: "Invalid or revoked agent token" } },
          401,
          { "www-authenticate": 'Bearer realm="keeper-mcp"' },
        );
      }

      try {
        return await handleMcpPost(request, parsed.body, connection, env, requestId);
      } catch {
        return jsonResponse(
          {
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal MCP server error" },
            id: null,
          },
          500,
        );
      }
    }
  }

  // Everything else (OAuth metadata, DCR, authorize, token, consent, and OAuth
  // Bearer calls to /mcp) runs through @cloudflare/workers-oauth-provider using
  // MCP_KV as OAUTH_KV.
  const oauthEnv: Env =
    env.OAUTH_KV || !env.MCP_KV ? env : { ...env, OAUTH_KV: env.MCP_KV };
  const execCtx =
    ctx ??
    ({
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext);

  return getOAuthProvider(url.origin).fetch(request, oauthEnv, execCtx);
}

const worker: ExportedHandler<Env> = {
  fetch(request, env, ctx) {
    return route(request, env, ctx);
  },
};

export default worker;
