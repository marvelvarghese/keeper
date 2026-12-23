import crypto from "node:crypto";
import type { PublicAgentConnection } from "@saas/contracts/pages";
import { route } from "@mcp-worker/index.js";
import type { Env } from "@mcp-worker/env.js";

function createMemoryKv(): KVNamespace & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string, opts?: string | { type?: string }) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      const mode = typeof opts === "string" ? opts : opts?.type;
      return mode === "json" ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const keys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
  } as unknown as KVNamespace & { store: Map<string, string> };
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function makePkce(): { verifier: string; challenge: string } {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

const ORIGIN = "https://keeper-api-edge-stage.cookpool.workers.dev";
const ORG_ID = "org_00000000000000000000000000000001";
const USER_ID = "usr_00000000000000000000000000000001";
const OAUTH_CONN_ID = "agc_00000000000000000000000000000099";

function createOAuthTestEnv() {
  const kv = createMemoryKv();
  let revoked = false;
  let createdConn: PublicAgentConnection | null = null;

  const PAGES_WORKER = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(url);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;

      if (parsed.pathname === `/v1/organizations/${ORG_ID}/agent-connections` && method === "POST") {
        createdConn = {
          id: OAUTH_CONN_ID,
          orgId: ORG_ID,
          userId: USER_ID,
          name: body.name,
          access: body.access,
          rootPageId: body.rootPageId ?? null,
          via: "oauth",
          tokenPrefix: null,
          oauthClientId: body.oauthClientId,
          lastUsedAt: null,
          revokedAt: null,
          createdAt: "2026-12-11T00:00:00.000Z",
        };
        return new Response(JSON.stringify({ data: { connection: createdConn } }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }

      if (parsed.pathname === "/v1/internal/pages/agent-connections/resolve" && method === "POST") {
        if (body?.connectionId === OAUTH_CONN_ID && createdConn && !revoked) {
          return new Response(JSON.stringify({ data: { connection: createdConn } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    },
  } as unknown as Fetcher;

  const MEMBERSHIP_WORKER = {
    async fetch(): Promise<Response> {
      return new Response(
        JSON.stringify({ data: { organization: { id: ORG_ID, name: "Acme", slug: "acme" } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  } as unknown as Fetcher;

  const env: Env = {
    PAGES_WORKER,
    MEMBERSHIP_WORKER,
    MCP_KV: kv,
    APP_ORIGIN: "https://keeper-web-console-next-stage.cookpool.workers.dev",
    ENVIRONMENT: "stage",
  };

  return {
    env,
    kv,
    revoke() {
      revoked = true;
    },
  };
}

describe("@saas/mcp-worker OAuth 2.1 (KM-8)", () => {
  it("serves authorization-server and protected-resource metadata advertising S256-only PKCE", async () => {
    const { env } = createOAuthTestEnv();

    const asRes = await route(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server`),
      env,
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as Record<string, unknown>;
    expect(asMeta.issuer).toBe(ORIGIN);
    expect(asMeta.authorization_endpoint).toBe(`${ORIGIN}/oauth/authorize`);
    expect(asMeta.token_endpoint).toBe(`${ORIGIN}/oauth/token`);
    expect(asMeta.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(asMeta.code_challenge_methods_supported).toEqual(["S256"]);

    const prRes = await route(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource`),
      env,
    );
    expect(prRes.status).toBe(200);
    const prMeta = (await prRes.json()) as Record<string, unknown>;
    expect(prMeta.authorization_servers).toContain(ORIGIN);
  });

  it("refuses plain PKCE on /oauth/authorize and completes full S256 DCR -> consent -> token -> /mcp -> revoke -> refresh flow", async () => {
    const { env, revoke } = createOAuthTestEnv();

    // 1. Dynamic client registration (RFC 7591)
    const regRes = await route(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Claude Code",
          redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      }),
      env,
    );
    expect(regRes.status).toBe(201);
    const client = (await regRes.json()) as { client_id: string };
    expect(client.client_id).toBeTruthy();

    // 2. Refuse plain PKCE
    const plainAuthUrl = new URL(`${ORIGIN}/oauth/authorize`);
    plainAuthUrl.searchParams.set("response_type", "code");
    plainAuthUrl.searchParams.set("client_id", client.client_id);
    plainAuthUrl.searchParams.set("redirect_uri", "https://claude.ai/api/mcp/auth_callback");
    plainAuthUrl.searchParams.set("code_challenge", "plain_challenge_value_12345678901234567890123");
    plainAuthUrl.searchParams.set("code_challenge_method", "plain");
    plainAuthUrl.searchParams.set("state", "st-plain");

    const plainRes = await route(new Request(plainAuthUrl.toString()), env);
    expect(plainRes.status).toBe(400);

    // 3. Valid S256 PKCE redirects to /connect?request=<id>
    const pkce = makePkce();
    const authUrl = new URL(`${ORIGIN}/oauth/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", client.client_id);
    authUrl.searchParams.set("redirect_uri", "https://claude.ai/api/mcp/auth_callback");
    authUrl.searchParams.set("code_challenge", pkce.challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("scope", "write");
    authUrl.searchParams.set("state", "st-123");

    const authRes = await route(new Request(authUrl.toString()), env);
    expect(authRes.status).toBe(302);
    const location = authRes.headers.get("location")!;
    expect(location).toMatch(
      /^https:\/\/keeper-web-console-next-stage\.cookpool\.workers\.dev\/connect\?request=/,
    );
    const consentId = new URL(location).searchParams.get("request")!;

    // 4. GET /v1/agent-connect/{id} requires actor headers and returns preview
    const unauthPreview = await route(
      new Request(`${ORIGIN}/v1/agent-connect/${consentId}`),
      env,
    );
    expect(unauthPreview.status).toBe(401);

    const previewRes = await route(
      new Request(`${ORIGIN}/v1/agent-connect/${consentId}`, {
        headers: {
          "x-actor-subject-id": USER_ID,
          "x-actor-subject-type": "user",
        },
      }),
      env,
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      data: { clientName: string; redirectHost: string };
    };
    expect(previewJson.data.clientName).toBe("Claude Code");
    expect(previewJson.data.redirectHost).toBe("claude.ai");

    // 5. Approve consent (single-use)
    const approveRes = await route(
      new Request(`${ORIGIN}/v1/agent-connect/${consentId}/approve`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-subject-id": USER_ID,
          "x-actor-subject-type": "user",
        },
        body: JSON.stringify({ orgId: ORG_ID, access: "write", rootPageId: null }),
      }),
      env,
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as { data: { redirectTo: string } };
    const callbackUrl = new URL(approveJson.data.redirectTo);
    expect(callbackUrl.origin).toBe("https://claude.ai");
    expect(callbackUrl.searchParams.get("state")).toBe("st-123");
    const code = callbackUrl.searchParams.get("code")!;
    expect(code).toBeTruthy();

    // Consent handle is single-use: replaying approve returns 404
    const replayApprove = await route(
      new Request(`${ORIGIN}/v1/agent-connect/${consentId}/approve`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-subject-id": USER_ID,
          "x-actor-subject-type": "user",
        },
        body: JSON.stringify({ orgId: ORG_ID, access: "write" }),
      }),
      env,
    );
    expect(replayApprove.status).toBe(404);

    // 6. Exchange authorization code + PKCE verifier at /oauth/token
    const tokenRes = await route(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.client_id,
          code,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          code_verifier: pkce.verifier,
        }).toString(),
      }),
      env,
    );
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
    };
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();

    // 7. Call POST /mcp with OAuth access token -> whoami succeeds
    const mcpRes = await route(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokens.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "whoami", arguments: {} },
        }),
      }),
      env,
    );
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as {
      result: { content: { text: string }[] };
    };
    expect(mcpJson.result.content[0]?.text).toContain("Claude Code");
    expect(mcpJson.result.content[0]?.text).toContain("Access: write");

    // 8. Refresh token works
    const refreshRes = await route(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: client.client_id,
          refresh_token: tokens.refresh_token!,
        }).toString(),
      }),
      env,
    );
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as { access_token: string };
    expect(refreshed.access_token).toBeTruthy();

    // 9. Revoking the connection in pages-worker immediately invalidates the OAuth token at /mcp
    revoke();
    const afterRevoke = await route(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${refreshed.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      }),
      env,
    );
    expect(afterRevoke.status).toBe(401);
  });

  it("handles consent denial (single-use) with access_denied redirect", async () => {
    const { env } = createOAuthTestEnv();

    const regRes = await route(
      new Request(`${ORIGIN}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Denied Client",
          redirect_uris: ["https://client.example/cb"],
          token_endpoint_auth_method: "none",
        }),
      }),
      env,
    );
    const { client_id } = (await regRes.json()) as { client_id: string };
    const pkce = makePkce();
    const authUrl = new URL(`${ORIGIN}/oauth/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", client_id);
    authUrl.searchParams.set("redirect_uri", "https://client.example/cb");
    authUrl.searchParams.set("code_challenge", pkce.challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", "st-deny");

    const authRes = await route(new Request(authUrl.toString()), env);
    const consentId = new URL(authRes.headers.get("location")!).searchParams.get("request")!;

    const denyRes = await route(
      new Request(`${ORIGIN}/v1/agent-connect/${consentId}/deny`, {
        method: "POST",
        headers: {
          "x-actor-subject-id": USER_ID,
          "x-actor-subject-type": "user",
        },
      }),
      env,
    );
    expect(denyRes.status).toBe(200);
    const denyJson = (await denyRes.json()) as { data: { redirectTo: string } };
    const cb = new URL(denyJson.data.redirectTo);
    expect(cb.searchParams.get("error")).toBe("access_denied");
    expect(cb.searchParams.get("state")).toBe("st-deny");

    // Replaying deny returns 404
    const replayDeny = await route(
      new Request(`${ORIGIN}/v1/agent-connect/${consentId}/deny`, {
        method: "POST",
        headers: {
          "x-actor-subject-id": USER_ID,
          "x-actor-subject-type": "user",
        },
      }),
      env,
    );
    expect(replayDeny.status).toBe(404);
  });

  it("rejects service_principal actors with 403 and malformed consent encodings with 404", async () => {
    const { env } = createOAuthTestEnv();

    const spRes = await route(
      new Request(`${ORIGIN}/v1/agent-connect/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, {
        headers: {
          "x-actor-subject-id": "sp_00000000000000000000000000000001",
          "x-actor-subject-type": "service_principal",
        },
      }),
      env,
    );
    expect(spRes.status).toBe(403);

    const badEncoding = await route(
      new Request(`${ORIGIN}/v1/agent-connect/%E0%A4%A`, {
        headers: {
          "x-actor-subject-id": USER_ID,
          "x-actor-subject-type": "user",
        },
      }),
      env,
    );
    expect(badEncoding.status).toBe(404);
  });

  it("takes no session of the app's or the web clipper's as an agent's token", async () => {
    const { env } = createOAuthTestEnv();
    for (const token of [`sps_ses_${"a".repeat(32)}.${"b".repeat(64)}`, "sps_ses_x", "a:b:c"]) {
      const res = await route(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        }),
        env,
      );
      expect([token, res.status]).toEqual([token, 401]);
    }
  });
});
