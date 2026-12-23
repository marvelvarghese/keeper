import type { Env } from "./env.js";
import { handleHealth } from "./handlers/health.js";
import { handleLoginStart } from "./handlers/login-start.js";
import { handleLoginComplete } from "./handlers/login-complete.js";
import { handleSession } from "./handlers/session.js";
import { handleResolveBearer } from "./handlers/resolve-bearer.js";
import { handleLogout } from "./handlers/logout.js";
import { handleDelegateSession, handleListDelegated, handleRevokeDelegated } from "./handlers/delegated-sessions.js";
import { handleSecurityEvents } from "./handlers/security-events.js";
import { handleProfile } from "./handlers/profile.js";
import { handleOAuthProviders } from "./handlers/oauth-providers.js";
import { handleOAuthStart } from "./handlers/oauth-start.js";
import { handleOAuthCallback } from "./handlers/oauth-callback.js";
import { handleJoinableWorkspaces } from "./handlers/joinable-workspaces.js";
import { handleSsoAdmin, isSsoAdminPath } from "./handlers/sso-admin.js";
import { handleSsoSignIn, isSsoSignInPath } from "./handlers/sso-sign-in.js";
import { handleResolveScimToken, handleScimTokens, isScimTokensPath, SCIM_RESOLVE_PATH } from "./handlers/scim-tokens.js";
import { handleScimUsers, isScimUsersPath } from "./scim/users.js";
import { handleCreateApiKey, handleListApiKeys, handleRevokeApiKey } from "./handlers/api-key-admin.js";
import { handleUsersLookup, isInternalRequest } from "./handlers/users-lookup.js";
import { errorResponse, notFound, methodNotAllowed } from "./http.js";

const ORG_API_KEYS_RE = /^\/v1\/organizations\/[^/]+\/api-keys$/;
const ORG_API_KEY_ID_RE = /^\/v1\/organizations\/[^/]+\/api-keys\/[^/]+$/;
const OAUTH_START_RE = /^\/v1\/auth\/oauth\/[^/]+\/start$/;
const OAUTH_CALLBACK_RE = /^\/v1\/auth\/oauth\/[^/]+\/callback$/;
const SESSION_ID_RE = /^\/v1\/auth\/sessions\/([^/]+)$/;
const INTERNAL_USERS_LOOKUP_PATH = "/v1/internal/identity/users/lookup";
import { generateRequestId } from "./ids.js";

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    // Internal seam (KP-6): service binding only. Anything else that asks is
    // told there is no such route, before the method is even looked at, so
    // the path does not show from this worker's public hostname.
    if (url.pathname === INTERNAL_USERS_LOOKUP_PATH) {
      if (!isInternalRequest(request, url)) return notFound(requestId, url.pathname);
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleUsersLookup(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/login/start") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleLoginStart(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/login/complete") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleLoginComplete(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/session") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleSession(request, env, requestId);
    }

    // KU-8: sessions a person makes for their apps.
    if (url.pathname === "/v1/auth/sessions/delegate") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleDelegateSession(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/sessions") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleListDelegated(request, env, requestId);
    }

    const sessionId = SESSION_ID_RE.exec(url.pathname)?.[1];
    if (sessionId) {
      if (request.method !== "DELETE") return methodNotAllowed(requestId);
      return handleRevokeDelegated(request, env, requestId, sessionId);
    }

    if (url.pathname === "/v1/auth/resolve") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleResolveBearer(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/logout") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleLogout(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/security-events") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleSecurityEvents(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/profile") {
      if (request.method !== "GET" && request.method !== "PATCH") return methodNotAllowed(requestId);
      return handleProfile(request, env, requestId);
    }

    // OAuth sign-in (pre-organization, identity-owned). Browser-redirect flow.
    if (url.pathname === "/v1/auth/oauth/providers") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleOAuthProviders(env, requestId);
    }

    if (OAUTH_START_RE.test(url.pathname)) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleOAuthStart(request, env, requestId);
    }

    if (OAUTH_CALLBACK_RE.test(url.pathname)) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleOAuthCallback(request, env, requestId);
    }

    // KT-6: a workspace's identity provider, its domains, and who may join by email.
    if (isSsoSignInPath(url.pathname)) return await handleSsoSignIn(request, env, requestId);
    if (url.pathname === "/v1/auth/joinable-workspaces") return await handleJoinableWorkspaces(request, env, requestId);
    if (isSsoAdminPath(url.pathname)) return await handleSsoAdmin(request, env, requestId);

    // KT-7: SCIM. Its tokens, whose a token is, and the people it provisions.
    if (isScimTokensPath(url.pathname)) return await handleScimTokens(request, env, requestId);
    if (url.pathname === SCIM_RESOLVE_PATH) return await handleResolveScimToken(request, env, requestId);
    if (isScimUsersPath(url.pathname)) return await handleScimUsers(request, env, requestId);

    // API-key admin routes (forwarded from api-edge)
    if (ORG_API_KEYS_RE.test(url.pathname)) {
      if (request.method === "POST") return handleCreateApiKey(request, env, requestId);
      if (request.method === "GET") return handleListApiKeys(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    if (ORG_API_KEY_ID_RE.test(url.pathname)) {
      if (request.method === "DELETE") return handleRevokeApiKey(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    return notFound(requestId, url.pathname);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
