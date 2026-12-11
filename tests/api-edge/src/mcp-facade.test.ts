// The MCP edge facade (KM-7):
// - POST /mcp forwards to MCP_WORKER with the original public URL and
//   Authorization header, skipping resolveActor and stripping spoofed internal
//   headers.
// - Rate family `mcp` is keyed on bearer token hash (120/min).
// - MCP_ENABLED="false" (prod) answers 404 without touching MCP_WORKER.
// - OPTIONS /mcp bypasses the app-origin CORS allow-list.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "@api-edge/index";
import type { Env } from "@api-edge/env";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const __dirname = dirname(fileURLToPath(import.meta.url));

function stripJsoncComments(text: string): string {
  return text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

function createMemoryKv(): KVNamespace & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string, type?: string) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as KVNamespace & { store: Map<string, string> };
}

function makeEnv(overrides?: Partial<Env>) {
  const mcpCalls: FetchCall[] = [];
  const identityCalls: FetchCall[] = [];

  const MCP_WORKER = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      let body: string | null = null;
      if (init?.body) {
        body = await new Response(init.body).text();
      }
      mcpCalls.push({ url, method: init?.method ?? "GET", headers, body });

      if (init?.method === "GET" || init?.method === "DELETE") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method Not Allowed" }, id: null }),
          { status: 405, headers: { "content-type": "application/json", allow: "POST" } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
          },
        },
      );
    },
  } as unknown as Fetcher;

  const IDENTITY_WORKER = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      identityCalls.push({ url, method: init?.method ?? "GET", headers: {}, body: null });
      return new Response(JSON.stringify({ error: { code: "unauthenticated" } }), { status: 401 });
    },
  } as unknown as Fetcher;

  const env: Env = {
    ENVIRONMENT: "stage",
    MCP_ENABLED: "true",
    MCP_WORKER,
    IDENTITY_WORKER,
    IDEMPOTENCY_KV: createMemoryKv(),
    ...overrides,
  };

  return { env, mcpCalls, identityCalls };
}

describe("api-edge /mcp facade (KM-7)", () => {
  beforeEach(() => {
    __resetRateLimitMemoryForTest();
  });

  it("forwards POST /mcp with original URL and Authorization, skipping resolveActor and stripping spoofed headers", async () => {
    const { env, mcpCalls, identityCalls } = makeEnv();
    const publicUrl = "https://keeper-api-edge-stage.cookpool.workers.dev/mcp";
    const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

    const req = new Request(publicUrl, {
      method: "POST",
      headers: {
        authorization: "Bearer kpa_0123456789abcdef.secret",
        "content-type": "application/json",
        accept: "application/json",
        "x-actor-id": "usr_spoofed",
        "x-actor-type": "user",
        "x-agent-connection-id": "agc_spoofed",
        "x-internal-caller": "spoofed",
      },
      body: payload,
    });

    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("x-ratelimit-limit-identity")).toBe("120");

    // Never calls IDENTITY_WORKER (skips resolveActor)
    expect(identityCalls).toHaveLength(0);

    // Reaches MCP_WORKER with original public URL & Authorization, no spoofed headers
    expect(mcpCalls).toHaveLength(1);
    expect(mcpCalls[0]?.url).toBe(publicUrl);
    expect(mcpCalls[0]?.method).toBe("POST");
    expect(mcpCalls[0]?.headers.authorization).toBe("Bearer kpa_0123456789abcdef.secret");
    expect(mcpCalls[0]?.headers["x-actor-id"]).toBeUndefined();
    expect(mcpCalls[0]?.headers["x-agent-connection-id"]).toBeUndefined();
    expect(mcpCalls[0]?.headers["x-internal-caller"]).toBeUndefined();
    expect(mcpCalls[0]?.body).toBe(payload);
  });

  it("returns 404 when MCP_ENABLED is false (prod) for all methods without calling MCP_WORKER or setting CORS", async () => {
    const { env, mcpCalls, identityCalls } = makeEnv({
      ENVIRONMENT: "prod",
      MCP_ENABLED: "false",
    });

    for (const method of ["POST", "OPTIONS", "GET", "DELETE"] as const) {
      const res = await worker.fetch(
        new Request("https://keeper-api-edge-prod.cookpool.workers.dev/mcp", {
          method,
          headers: {
            authorization: "Bearer kpa_0123456789abcdef.secret",
            "content-type": "application/json",
          },
          body: method === "POST" ? "{}" : null,
        }),
        env,
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(mcpCalls).toHaveLength(0);
    expect(identityCalls).toHaveLength(0);
  });

  it("bypasses app CORS allow-list on OPTIONS /mcp (never setting credentials) and forwards GET/DELETE for 405s", async () => {
    const { env } = makeEnv();

    const opt = await worker.fetch(
      new Request("https://keeper-api-edge-stage.cookpool.workers.dev/mcp", {
        method: "OPTIONS",
        headers: { origin: "https://random-mcp-client.example" },
      }),
      env,
    );
    expect(opt.status).toBe(204);
    expect(opt.headers.get("access-control-allow-origin")).toBe("*");
    expect(opt.headers.get("access-control-allow-credentials")).toBeNull();

    const getRes = await worker.fetch(
      new Request("https://keeper-api-edge-stage.cookpool.workers.dev/mcp", { method: "GET" }),
      env,
    );
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("keys the mcp rate family on token hash case-insensitively (120/min) and falls back to IP when unauthenticated", async () => {
    expect(__rateLimitConfigForTest.mcp.identity).toEqual({ limit: 120, windowSec: 60 });
    expect(__rateLimitConfigForTest.mcp_ip.identity).toEqual({ limit: 300, windowSec: 60 });

    const { env } = makeEnv();
    const resA1 = await worker.fetch(
      new Request("https://keeper-api-edge-stage.cookpool.workers.dev/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer kpa_token_a",
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.10",
        },
        body: "{}",
      }),
      env,
    );
    // Lowercase `bearer` maps to the SAME bucket as `Bearer`
    const resA2 = await worker.fetch(
      new Request("https://keeper-api-edge-stage.cookpool.workers.dev/mcp", {
        method: "POST",
        headers: {
          authorization: "bearer kpa_token_a",
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.10",
        },
        body: "{}",
      }),
      env,
    );
    const resB = await worker.fetch(
      new Request("https://keeper-api-edge-stage.cookpool.workers.dev/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer kpa_token_b",
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.11",
        },
        body: "{}",
      }),
      env,
    );
    const resAnon = await worker.fetch(
      new Request("https://keeper-api-edge-stage.cookpool.workers.dev/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.99",
        },
        body: "{}",
      }),
      env,
    );

    expect(resA1.status).toBe(200);
    expect(resA2.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(resAnon.status).toBe(200);
    expect(resA1.headers.get("x-ratelimit-remaining-identity")).toBe("119");
    expect(resA2.headers.get("x-ratelimit-remaining-identity")).toBe("118");
    expect(resB.headers.get("x-ratelimit-remaining-identity")).toBe("119");
    expect(resAnon.headers.get("x-ratelimit-remaining-identity")).toBe("119");
  });

  it("pins MCP_ENABLED (stage true, prod false) and MCP_WORKER bindings in wrangler.template.jsonc", () => {
    const raw = readFileSync(
      resolve(__dirname, "../../../apps/api-edge/wrangler.template.jsonc"),
      "utf-8",
    );
    const cfg = JSON.parse(stripJsoncComments(raw)) as {
      env: {
        stage: { vars: Record<string, string>; services: { binding: string; service: string }[] };
        prod: { vars: Record<string, string>; services: { binding: string; service: string }[] };
      };
    };

    expect(cfg.env.stage.vars.MCP_ENABLED).toBe("true");
    expect(cfg.env.prod.vars.MCP_ENABLED).toBe("false");
    expect(cfg.env.stage.services).toContainEqual({
      binding: "MCP_WORKER",
      service: "keeper-mcp-worker-stage",
    });
    expect(cfg.env.prod.services).toContainEqual({
      binding: "MCP_WORKER",
      service: "keeper-mcp-worker-prod",
    });
  });
});
