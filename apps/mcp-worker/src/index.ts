// Keeper internal MCP Worker entrypoint.
//
// Serves stateless Streamable HTTP MCP at `POST /mcp` for agents holding a
// `Bearer kpa_…` token. `GET /mcp` and `DELETE /mcp` answer 405.
// Internal only (`workers_dev: false` in stage and prod).

import type { Env } from "./env.js";
import { PagesClientError, resolveAgentToken } from "./pages-client.js";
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

export async function route(request: Request, env: Env): Promise<Response> {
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

  if (url.pathname === "/mcp") {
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

    const token = extractBearerKpaToken(request);
    if (!token) {
      return jsonResponse(
        { error: { code: "unauthorized", message: "Valid Bearer kpa_ token required" } },
        401,
        { "www-authenticate": 'Bearer realm="keeper-mcp"' },
      );
    }

    let rawBody: string;
    try {
      rawBody = await readBoundedText(request, MAX_MCP_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return jsonResponse(
          { error: { code: "payload_too_large", message: "Request body too large" } },
          413,
        );
      }
      return jsonResponse(
        { error: { code: "bad_request", message: "Unable to read request body" } },
        400,
      );
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return jsonResponse(
        {
          jsonrpc: "2.0",
          error: { code: -32700, message: "Parse error: invalid JSON" },
          id: null,
        },
        400,
      );
    }

    // Reject JSON-RPC batch arrays to prevent subrequest amplification.
    if (Array.isArray(parsedBody)) {
      return jsonResponse(
        {
          jsonrpc: "2.0",
          error: {
            code: -32600,
            message: "Invalid Request: JSON-RPC batch requests are not supported.",
          },
          id: null,
        },
        400,
      );
    }

    let connection;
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
      return await handleMcpPost(request, parsedBody, connection, env, requestId);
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

  return jsonResponse(
    { error: { code: "not_found", message: "Not found" } },
    404,
  );
}

const worker: ExportedHandler<Env> = {
  fetch(request, env) {
    return route(request, env);
  },
};

export default worker;
