// OAuth 2.1 authorization & consent flow for Keeper MCP (KM-8).
//
// Implements keeper-mcp design §7:
// 1. GET /oauth/authorize -> parses & validates S256-only PKCE request, stores
//    a single-use consent handle in MCP_KV (`consent:<32 bytes>`, TTL 600s),
//    and redirects the browser to `<APP_ORIGIN>/connect?request=<id>`.
// 2. GET /v1/agent-connect/{id} -> returns client name, redirect host, scopes.
// 3. POST /v1/agent-connect/{id}/approve -> deletes consent (single-use),
//    creates the OAuth connection in pages-worker as the signed-in member,
//    completes OAuth authorization, and returns `{ redirectTo }`.
// 4. POST /v1/agent-connect/{id}/deny -> deletes consent (single-use) and
//    returns `{ redirectTo }` with `error=access_denied`.

import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import type {
  AgentConnectDecisionResponse,
  AgentConnectRequestPreview,
} from "@saas/contracts/pages";
import type { Env } from "./env.js";
import {
  assertSafeId,
  createOAuthAgentConnection,
  PagesClientError,
} from "./pages-client.js";

const CONSENT_TTL_SECONDS = 600; // 10 minutes
const CONSENT_ID_RE = /^[A-Za-z0-9_-]{32,128}$/;

interface StoredConsent {
  authReq: AuthRequest;
  clientName: string;
  redirectHost: string;
  createdAt: number;
}

export interface OAuthGrantProps {
  connectionId: string;
  orgId: string;
  userId: string;
}

function consentKey(id: string): string {
  return `consent:${id}`;
}

function randomConsentId(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonNoStore(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function oauthErrorJson(error: string, description: string, status = 400): Response {
  return jsonNoStore({ error, error_description: description }, status);
}

function extractActor(request: Request): { subjectId: string; subjectType: string } | null {
  const subjectId = request.headers.get("x-actor-subject-id")?.trim();
  const subjectType = request.headers.get("x-actor-subject-type")?.trim();
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType };
}

function safeRedirectHost(redirectUri: string): string {
  try {
    return new URL(redirectUri).host;
  } catch {
    return redirectUri;
  }
}

function buildDenyRedirect(authReq: AuthRequest): string {
  const url = new URL(authReq.redirectUri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "The user denied the authorization request.");
  if (authReq.state) {
    url.searchParams.set("state", authReq.state);
  }
  return url.toString();
}

/**
 * GET /oauth/authorize — validates the OAuth 2.1 + S256 PKCE request, stores a
 * 10-minute single-use consent record in `MCP_KV`, and redirects to `/connect`.
 */
export async function handleOAuthAuthorize(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "GET") {
    return oauthErrorJson("invalid_request", "GET required for /oauth/authorize.", 405);
  }
  if (!env.OAUTH_PROVIDER || !env.MCP_KV) {
    return oauthErrorJson("server_error", "OAuth provider is not configured.", 503);
  }

  let authReq: AuthRequest;
  try {
    authReq = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid authorization request.";
    return oauthErrorJson("invalid_request", msg, 400);
  }

  // Defense-in-depth: strictly enforce S256-only PKCE (refuse plain or missing).
  if (!authReq.codeChallenge || authReq.codeChallengeMethod !== "S256") {
    return oauthErrorJson(
      "invalid_request",
      "PKCE with code_challenge_method=S256 is required.",
      400,
    );
  }

  const client = await env.OAUTH_PROVIDER.lookupClient(authReq.clientId);
  if (!client) {
    return oauthErrorJson("invalid_client", "Unknown OAuth client.", 400);
  }

  const clientName =
    (typeof client.clientName === "string" && client.clientName.trim().length > 0
      ? client.clientName.trim()
      : authReq.clientId
    ).slice(0, 80);

  const consentId = randomConsentId();
  const record: StoredConsent = {
    authReq,
    clientName,
    redirectHost: safeRedirectHost(authReq.redirectUri),
    createdAt: Date.now(),
  };

  await env.MCP_KV.put(consentKey(consentId), JSON.stringify(record), {
    expirationTtl: CONSENT_TTL_SECONDS,
  });

  const appOrigin = (env.APP_ORIGIN ?? "http://localhost:3000").replace(/\/+$/, "");
  const location = `${appOrigin}/connect?request=${encodeURIComponent(consentId)}`;
  return new Response(null, {
    status: 302,
    headers: {
      location,
      "cache-control": "no-store",
    },
  });
}

const CONSENT_GET_RE = /^\/v1\/agent-connect\/([^/]+)$/;
const CONSENT_DECISION_RE = /^\/v1\/agent-connect\/([^/]+)\/(approve|deny)$/;

/**
 * Handles `/v1/agent-connect/{id}`, `/v1/agent-connect/{id}/approve`, and
 * `/v1/agent-connect/{id}/deny` forwarded from `api-edge` with member actor headers.
 */
export async function handleAgentConnectRoute(
  request: Request,
  env: Env,
  pathname: string,
  requestId: string,
): Promise<Response | null> {
  const getMatch = CONSENT_GET_RE.exec(pathname);
  const decMatch = CONSENT_DECISION_RE.exec(pathname);
  if (!getMatch && !decMatch) return null;

  const actor = extractActor(request);
  if (!actor) {
    return jsonNoStore(
      { error: { code: "unauthenticated", message: "Authentication required" } },
      401,
    );
  }
  if (actor.subjectType !== "user") {
    return jsonNoStore(
      { error: { code: "forbidden", message: "User session required" } },
      403,
    );
  }
  if (!env.MCP_KV || !env.OAUTH_PROVIDER) {
    return jsonNoStore(
      { error: { code: "service_unavailable", message: "OAuth service unavailable" } },
      503,
    );
  }

  function decodeConsentId(rawSegment: string): string | null {
    try {
      const decoded = decodeURIComponent(rawSegment);
      return CONSENT_ID_RE.test(decoded) ? decoded : null;
    } catch {
      return null;
    }
  }

  function isExpired(stored: StoredConsent): boolean {
    return (
      typeof stored.createdAt !== "number" ||
      Date.now() - stored.createdAt > CONSENT_TTL_SECONDS * 1000
    );
  }

  if (getMatch) {
    if (request.method !== "GET") {
      return jsonNoStore(
        { error: { code: "method_not_allowed", message: "Method not allowed" } },
        405,
      );
    }
    const id = decodeConsentId(getMatch[1]!);
    if (!id) {
      return jsonNoStore(
        { error: { code: "not_found", message: "Consent request not found or expired" } },
        404,
      );
    }
    const raw = await env.MCP_KV.get(consentKey(id));
    if (!raw) {
      return jsonNoStore(
        { error: { code: "not_found", message: "Consent request not found or expired" } },
        404,
      );
    }
    const stored = JSON.parse(raw) as StoredConsent;
    if (isExpired(stored)) {
      await env.MCP_KV.delete(consentKey(id));
      return jsonNoStore(
        { error: { code: "not_found", message: "Consent request not found or expired" } },
        404,
      );
    }
    const preview: AgentConnectRequestPreview = {
      requestId: id,
      clientName: stored.clientName,
      redirectHost: stored.redirectHost,
      scope: stored.authReq.scope ?? [],
    };
    return jsonNoStore({ data: preview, meta: { requestId } }, 200);
  }

  // POST /v1/agent-connect/{id}/approve or /deny
  if (request.method !== "POST") {
    return jsonNoStore(
      { error: { code: "method_not_allowed", message: "Method not allowed" } },
      405,
    );
  }

  const id = decodeConsentId(decMatch![1]!);
  const action = decMatch![2]! as "approve" | "deny";
  if (!id) {
    return jsonNoStore(
      { error: { code: "not_found", message: "Consent request not found or expired" } },
      404,
    );
  }

  const raw = await env.MCP_KV.get(consentKey(id));
  if (!raw) {
    return jsonNoStore(
      { error: { code: "not_found", message: "Consent request not found or expired" } },
      404,
    );
  }

  // Delete immediately so the consent handle is strictly single-use.
  await env.MCP_KV.delete(consentKey(id));
  const stored = JSON.parse(raw) as StoredConsent;
  if (isExpired(stored)) {
    return jsonNoStore(
      { error: { code: "not_found", message: "Consent request not found or expired" } },
      404,
    );
  }

  if (action === "deny") {
    const decision: AgentConnectDecisionResponse = {
      redirectTo: buildDenyRedirect(stored.authReq),
    };
    return jsonNoStore({ data: decision, meta: { requestId } }, 200);
  }

  // Approve: validate request body with an explicit 8 KiB cap (KM-9 I-1)
  let body: Record<string, unknown>;
  try {
    const rawText = await request.text();
    if (new TextEncoder().encode(rawText).byteLength > 8_192) {
      return jsonNoStore(
        { error: { code: "payload_too_large", message: "Approval payload too large" } },
        413,
      );
    }
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonNoStore(
        { error: { code: "validation_error", message: "JSON object required" } },
        422,
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonNoStore(
      { error: { code: "validation_error", message: "Invalid JSON body" } },
      422,
    );
  }

  const orgId = typeof body.orgId === "string" ? body.orgId.trim() : "";
  const access = body.access === "read" || body.access === "write" ? body.access : null;
  const rootPageId =
    body.rootPageId === undefined || body.rootPageId === null
      ? null
      : typeof body.rootPageId === "string"
        ? body.rootPageId.trim()
        : undefined;

  if (!orgId || !access || rootPageId === undefined) {
    return jsonNoStore(
      {
        error: {
          code: "validation_error",
          message: 'orgId and access ("read" | "write") are required.',
        },
      },
      422,
    );
  }

  try {
    assertSafeId(orgId, "orgId");
    if (rootPageId !== null) assertSafeId(rootPageId, "rootPageId");

    const conn = await createOAuthAgentConnection(
      env,
      actor,
      {
        orgId,
        name: stored.clientName,
        access,
        rootPageId,
        oauthClientId: stored.authReq.clientId,
      },
      requestId,
    );

    const props: OAuthGrantProps = {
      connectionId: conn.id,
      orgId: conn.orgId,
      userId: actor.subjectId,
    };

    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: stored.authReq,
      userId: actor.subjectId,
      metadata: { label: stored.clientName },
      scope: [conn.access],
      props,
    });

    const decision: AgentConnectDecisionResponse = { redirectTo };
    return jsonNoStore({ data: decision, meta: { requestId } }, 200);
  } catch (err) {
    if (err instanceof PagesClientError) {
      return jsonNoStore(
        { error: { code: err.code ?? "error", message: err.message } },
        err.status,
      );
    }
    return jsonNoStore(
      { error: { code: "internal_error", message: "Unable to complete authorization" } },
      500,
    );
  }
}
