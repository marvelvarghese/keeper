import type { Env } from "./env";
import { isDelegatedRoute } from "@saas/contracts/auth";
import { errorResponse } from "./http";
import { cacheApiStore, bearerToken, type ActorCacheStore } from "./actor-cache";

export interface ActorInfo {
  subjectId: string;
  subjectType: string;
  email: string;
  orgId?: string;
  /** KU-8: a session made for an app, which may do only what `isDelegatedRoute` says. */
  delegated?: true;
}

export interface ActorFailure {
  error: Response;
}

export interface ResolveActorDeps {
  /** Injectable cache store (tests). Defaults to the Cache-API store. */
  cache?: ActorCacheStore;
}

/** Who sent each request, once it is known: the replay store and then the facade ask (KR-18). */
const resolved = new WeakMap<Request, ActorInfo>();

/**
 * Resolves bearer token to actor context via IDENTITY_WORKER /v1/auth/resolve.
 * Supports both user sessions (sps_ses_ tokens) and API keys (service_principal).
 *
 * Hot-path cache (Task 0131 / PERF2): a successful resolution is cached by a
 * hash of the token for a short TTL, so repeat requests skip the identity-worker
 * hop + its DB queries. Misses and failures fall through to a live resolve.
 */
export async function resolveActor(
  request: Request,
  env: Env,
  requestId: string,
  deps?: ResolveActorDeps,
): Promise<ActorInfo | ActorFailure> {
  const authorization = request.headers.get("authorization");
  const token = bearerToken(authorization);
  if (!authorization || !token) {
    return {
      error: errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId),
    };
  }

  // Agent tokens (`kpa_…`) are authenticated only by mcp-worker on `/mcp`
  // and must never resolve as user sessions or API keys on any other route.
  // SCIM tokens (`scim_…`, KT-7) open `/scim/v2` and nothing else.
  if (token.startsWith("kpa_") || token.startsWith("scim_")) {
    return {
      error: errorResponse("unauthenticated", "Authentication failed", 401, requestId),
    };
  }

  if (!env.IDENTITY_WORKER) {
    return {
      error: errorResponse("internal_error", "Authentication service unavailable", 503, requestId),
    };
  }

  const known = resolved.get(request);
  if (known) return allowed(request, known, requestId);

  const cache = deps?.cache ?? cacheApiStore();
  const cached = await cache.get(token);
  if (cached) {
    resolved.set(request, cached);
    return allowed(request, cached, requestId);
  }

  const headers = new Headers();
  headers.set("authorization", authorization);
  headers.set("x-request-id", requestId);

  const target = new URL("/v1/auth/resolve", "https://identity.internal");

  try {
    const response = await env.IDENTITY_WORKER.fetch(target.toString(), {
      method: "GET",
      headers,
    });

    if (!response.ok) {
      return {
        error: errorResponse("unauthenticated", "Authentication failed", 401, requestId),
      };
    }

    const json = (await response.json()) as {
      data?: {
        actor?: {
          actorType?: string;
          actorId?: string;
          email?: string;
          orgId?: string;
        };
        user?: { id?: string; email?: string };
        session?: { delegated?: boolean };
      };
    };

    const actor = json?.data?.actor;
    if (!actor?.actorType || !actor?.actorId) {
      return {
        error: errorResponse("unauthenticated", "Authentication failed", 401, requestId),
      };
    }

    // For user actors, prefer user-level email; for service_principal, use actor email or empty
    const email = json?.data?.user?.email ?? actor.email ?? "";

    const info: ActorInfo = {
      subjectId: actor.actorId,
      subjectType: actor.actorType,
      email,
      ...(actor.orgId && { orgId: actor.orgId }),
      ...(json.data?.session?.delegated && { delegated: true as const }),
    };
    // Cache only successful resolutions (best-effort; never cache a denial).
    await cache.set(token, info);
    resolved.set(request, info);
    return allowed(request, info, requestId);
  } catch {
    return {
      error: errorResponse("internal_error", "Authentication service unavailable", 503, requestId),
    };
  }
}

/** Every route that resolves its caller comes through here, so a new one is closed to a delegated session until it is listed. */
function allowed(request: Request, info: ActorInfo, requestId: string): ActorInfo | ActorFailure {
  if (!info.delegated || isDelegatedRoute(request.method, new URL(request.url).pathname)) return info;
  return { error: errorResponse("forbidden", "A connected app cannot do this", 403, requestId) };
}
