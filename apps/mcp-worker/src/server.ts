// Stateless MCP server factory and Streamable HTTP request handler.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { PublicAgentConnection } from "@saas/contracts/pages";
import type { Env } from "./env.js";
import { MeetingsClient } from "./meetings-client.js";
import { PagesClient } from "./pages-client.js";
import { registerKeeperResources, registerKeeperTools } from "./tools.js";

export function createKeeperMcpServer(
  connection: PublicAgentConnection,
  env: Env,
  requestId: string,
): McpServer {
  const server = new McpServer({
    name: "keeper",
    version: "1.0.0",
  });

  const client = new PagesClient(env, connection, requestId);
  const meetings = new MeetingsClient(env, connection, requestId);
  registerKeeperTools(server, client, env, meetings);
  registerKeeperResources(server, client);

  return server;
}

export async function handleMcpPost(
  request: Request,
  parsedBody: unknown,
  connection: PublicAgentConnection,
  env: Env,
  requestId: string,
): Promise<Response> {
  const server = createKeeperMcpServer(connection, env, requestId);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });

  await server.connect(transport);

  try {
    // Ensure Accept header includes both application/json and text/event-stream
    // so strict Streamable HTTP transport checks accept standard JSON clients.
    const headers = new Headers(request.headers);
    const accept = headers.get("accept") ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      headers.set("accept", "application/json, text/event-stream");
    }
    const normalizedRequest = new Request(request.url, {
      method: request.method,
      headers,
    });

    const rawRes = await transport.handleRequest(normalizedRequest, {
      parsedBody,
    });

    // Always enforce Cache-Control: no-store on authenticated MCP responses.
    const outHeaders = new Headers(rawRes.headers);
    outHeaders.set("cache-control", "no-store");
    return new Response(rawRes.body, {
      status: rawRes.status,
      statusText: rawRes.statusText,
      headers: outHeaders,
    });
  } finally {
    await transport.close();
    await server.close();
  }
}
