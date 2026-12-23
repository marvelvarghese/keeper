import type { Env } from "./env";
import { isAllowedOrigin } from "./cors";
import { errorResponse } from "./http";
import { replayOrExecute } from "./idempotency";
import { cacheApiStore, bearerToken } from "./actor-cache";
import { clientNetwork } from "./rate-limit";
import { CLIENT_NETWORK_HEADER } from "@saas/contracts/auth";

const LOGIN_START_PATH = "/v1/auth/login/start";
const LOGOUT_PATH = "/v1/auth/logout";
const DELEGATE_PATH = "/v1/auth/sessions/delegate";
// KU-8: end a session made for an app.
const SESSION_RE = /^\/v1\/auth\/sessions\/(?!delegate$)[^/]+$/;

const AUTH_ROUTES: Record<string, string> = {
  [LOGIN_START_PATH]: "POST",
  "/v1/auth/login/complete": "POST",
  "/v1/auth/session": "GET",
  "/v1/auth/resolve": "GET",
  "/v1/auth/logout": "POST",
  "/v1/auth/security-events": "GET",
  "/v1/auth/sessions": "GET",
  [DELEGATE_PATH]: "POST",
};

const AUTH_MULTI_METHOD_ROUTES: Record<string, Set<string>> = {
  "/v1/auth/profile": new Set(["GET", "PATCH"]),
};

// OAuth sign-in routes (all GET). `start` and `callback` are browser-redirect
// navigations; `providers` is a JSON read. The `:provider` segment is dynamic,
// so these are matched by pattern rather than the static route map.
const OAUTH_PROVIDERS_PATH = "/v1/auth/oauth/providers";
const OAUTH_START_RE = /^\/v1\/auth\/oauth\/[^/]+\/start$/;
const OAUTH_CALLBACK_RE = /^\/v1\/auth\/oauth\/[^/]+\/callback$/;

// keeper-teams KT-6: signing in through a workspace's identity provider. The
// two GETs are navigations; `acs` is a form the provider's own page posts.
const SSO_ROUTES: ReadonlyArray<readonly [RegExp, ReadonlySet<string>]> = [
  [/^\/v1\/auth\/sso\/start$/, new Set(["POST"])],
  [/^\/v1\/auth\/sso\/sso_[0-9a-f]{32}\/begin$/, new Set(["GET"])],
  [/^\/v1\/auth\/sso\/oidc\/sso_[0-9a-f]{32}\/callback$/, new Set(["GET"])],
  [/^\/v1\/auth\/sso\/saml\/sso_[0-9a-f]{32}\/acs$/, new Set(["POST"])],
  [/^\/v1\/auth\/sso\/saml\/sso_[0-9a-f]{32}\/metadata$/, new Set(["GET"])],
  [/^\/v1\/auth\/joinable-workspaces$/, new Set(["GET", "POST"])],
];

function isOAuthRoute(pathname: string): boolean {
  return (
    pathname === OAUTH_PROVIDERS_PATH ||
    OAUTH_START_RE.test(pathname) ||
    OAUTH_CALLBACK_RE.test(pathname)
  );
}

const FORWARDED_HEADERS = [
  "authorization",
  "content-type",
  "x-request-id",
  "traceparent",
  // Forwarded so the OAuth callback can read the state cookie set by `start`
  // (double-submit CSRF defense). Cookies are first-party to api-edge.
  "cookie",
];

export function isAuthRoute(pathname: string): boolean {
  return (
    pathname in AUTH_ROUTES ||
    pathname in AUTH_MULTI_METHOD_ROUTES ||
    SESSION_RE.test(pathname) ||
    isOAuthRoute(pathname) ||
    SSO_ROUTES.some(([re]) => re.test(pathname))
  );
}

export async function handleAuthRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const expectedMethod = SESSION_RE.test(pathname) ? "DELETE" : AUTH_ROUTES[pathname];
  const sso = SSO_ROUTES.find(([re]) => re.test(pathname));
  const allowedMethods = AUTH_MULTI_METHOD_ROUTES[pathname] ?? sso?.[1];
  const oauth = isOAuthRoute(pathname);

  if (!expectedMethod && !allowedMethods && !oauth) {
    return errorResponse("not_found", `Route not found: ${pathname}`, 404, requestId);
  }

  if (oauth) {
    if (request.method !== "GET") {
      return errorResponse("unsupported", "Method not allowed", 405, requestId);
    }
  } else if (expectedMethod && request.method !== expectedMethod) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  } else if (allowedMethods && !allowedMethods.has(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (pathname === DELEGATE_PATH) {
    // A person makes one from the app, never a script of another site's.
    if (!isAllowedOrigin(request.headers.get("origin"), env)) {
      return errorResponse("forbidden", "Connect an app from Keeper", 403, requestId);
    }
  }

  // An office signs in from one address, and each of these is one of several
  // steps: they have a budget of their own, and leave the codes' alone.
  //
  // No answer from here is stored for a replay: these are a person's own, a
  // session token, a code, a profile, or a logout that has to happen.
  return replayOrExecute(request, requestId, env, sso ? "sso" : "auth", async () => {
    if (!env.IDENTITY_WORKER) {
      return errorResponse(
        "internal_error",
        "Authentication service unavailable",
        503,
        requestId,
      );
    }

    const headers = new Headers();
    headers.set("x-request-id", requestId);
    for (const name of FORWARDED_HEADERS) {
      if (name === "x-request-id") continue;
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    // KR-14: identity-worker limits the codes one client network may ask for.
    // Cloudflare sets the address on every request from outside. One without it
    // would share a limit with all such, so it is logged: something is wrong.
    if (pathname === LOGIN_START_PATH) {
      const ip = request.headers.get("CF-Connecting-IP");
      if (!ip) console.warn(JSON.stringify({ level: "warn", msg: "auth.login_start.no_client_address", requestId }));
      headers.set(CLIENT_NETWORK_HEADER, clientNetwork(ip ?? "unknown"));
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, "https://identity.internal");

    const init: RequestInit = {
      method: request.method,
      headers,
      // OAuth `start`/`callback` return 302s (to the provider, then back to the
      // console). Without manual mode the service-binding fetch would FOLLOW
      // them server-side instead of handing the redirect to the browser.
      // Other auth routes never redirect, so this is inert for them.
      redirect: "manual",
    };

    if (request.method === "POST" || request.method === "PATCH") {
      init.body = request.body;
    }

    try {
      const downstream = await env.IDENTITY_WORKER.fetch(target.toString(), init);
      // On a successful logout, evict the cached actor so the (now-revoked)
      // session can't be served from the edge cache for the rest of its TTL.
      if (pathname === LOGOUT_PATH && downstream.ok) {
        const token = bearerToken(request.headers.get("authorization"));
        if (token) await cacheApiStore().evict(token);
      }
      return new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
    } catch {
      return errorResponse(
        "internal_error",
        "Authentication service unavailable",
        503,
        requestId,
      );
    }
  }, { idempotency: "off" });
}
