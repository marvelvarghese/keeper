import type { AgentConnectionAction, PageAction } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { fetchAuthorizationContext } from "./membership-client.js";
import { authorizeViaPolicy } from "./policy-client.js";
import { ACTION_LEVEL, accessTo, atLeast, workspaceAccess } from "./access.js";

export interface AgentContext {
  /** Public id `agc_<32hex>` */
  connectionId: string;
  /** Raw UUID of the connection */
  connectionUuid: Uuid;
  access: "read" | "write";
  /** Raw UUID of the root page when confined, else null */
  rootPageId: Uuid | null;
  name: string;
}

export interface ActorContext {
  /** A public subject id: `usr_<hex>`, or a service principal's. */
  subjectId: string;
  /** `user | service_principal | workflow | system`. */
  subjectType: string;
  /** Present when the request is acting on behalf of an agent connection. */
  agent?: AgentContext;
  /**
   * The allow-listed internal worker the request came through
   * (`meetings-worker` for Enhance; KG-4). Content writes record it on the
   * version they make (`kp_page_versions.via`). Only ever set from
   * `x-internal-caller` on a request to the internal host: api-edge never
   * forwards that header (it builds the forwarded headers from an allow-list).
   */
  via?: string;
  /**
   * KS-4: the caller's email, from `x-actor-email` (api-edge sets it from the
   * session; pages-worker is reached only through service bindings). A guest
   * grant (`email:<address>`) matches it.
   */
  email?: string;
}

/** The bindings a page route needs, proven present. */
export interface PageRouteEnv {
  db: D1Database;
  membership: Fetcher;
  policy: Fetcher;
}

const shared = new WeakMap<Env, PageRouteEnv>();

/**
 * KH-4: an env for the handlers one request runs one after another: they share
 * its bindings, and so what was decided of the caller's roles (access.ts),
 * which each would otherwise ask for again. For this request only.
 */
export function shareBindings(env: Env, bindings: PageRouteEnv): Env {
  const own = { ...env };
  shared.set(own, bindings);
  return own;
}

/** 503 when a binding is missing — the same answer every worker gives. */
export function requireBindings(env: Env, requestId: string): PageRouteEnv | Response {
  const known = shared.get(env);
  if (known) return known;
  if (!env.PLATFORM_DB || !env.MEMBERSHIP_WORKER || !env.POLICY_WORKER) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }
  return { db: env.PLATFORM_DB, membership: env.MEMBERSHIP_WORKER, policy: env.POLICY_WORKER };
}

/**
 * The baseline's two-call authorization: the caller's membership facts from
 * membership-worker, then a decision on a named action from policy-worker.
 * Anything short of an explicit allow is a deny, and the caller answers a deny
 * with 404 `not_found` — the baseline hides what the actor may not see.
 */
export async function isAllowed(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  action: PageAction | AgentConnectionAction,
  requestId: string,
  pageId?: Uuid,
): Promise<boolean> {
  // KS-4: a page action goes through the one access function: on a page, the
  // caller's level there (grants, restrictions and the workspace rule); with
  // no page (a list, a top-level create), their workspace level.
  const needed = ACTION_LEVEL[action];
  if (needed) {
    const level = pageId
      ? await accessTo(bindings, actor, orgId, pageId, requestId)
      : (await workspaceAccess(bindings, actor, orgId, requestId)).level;
    return atLeast(level, needed);
  }
  const context = await fetchAuthorizationContext(
    bindings.membership,
    actor.subjectId,
    actor.subjectType,
    orgId,
    requestId,
  );
  if (!context.ok) return false;

  const resource = action.startsWith("agent_connection.")
    ? { kind: "organization", orgId }
    : pageId
      ? { kind: "page", id: pageId, orgId }
      : { kind: "page", orgId };

  const decision = await authorizeViaPolicy(
    bindings.policy,
    actor.subjectId,
    actor.subjectType,
    action,
    resource,
    context.memberships,
    requestId,
  );
  return decision.allow;
}

export function denied(requestId: string): Response {
  return errorResponse("not_found", "Not found", 404, requestId);
}
