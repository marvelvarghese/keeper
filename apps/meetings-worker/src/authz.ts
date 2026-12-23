import type { MeetingAction } from "@saas/contracts/meetings";
import type { PageAction } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import type { MeetingEventBy } from "@saas/db/meetings";
import type { AgentScope } from "./agent.js";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { fetchAuthorizationContext } from "./membership-client.js";
import { authorizeViaPolicy } from "./policy-client.js";

export interface ActorContext {
  /** A public subject id: `usr_<hex>`, or a service principal's. */
  subjectId: string;
  /** `user | service_principal | workflow | system`. */
  subjectType: string;
  /** Forwarded to pages-worker unchanged when present. */
  email: string | null;
  /**
   * KG-9: the MCP agent connection the member is acting through, checked by
   * `attachAgent`. Sent on to pages-worker on every page call, so its read/
   * write access and root-page confinement hold here too.
   */
  agent?: AgentScope;
}

/** KX-1: who an event says did it: the agent's connection when a member acts through one. */
export function eventBy(ctx: { actor: ActorContext; requestId: string }): MeetingEventBy {
  const { actor, requestId } = ctx;
  return actor.agent ? { actorType: "agent", actorId: actor.agent.connectionId, requestId } : { actorType: actor.subjectType, actorId: actor.subjectId, requestId };
}

/** KX-4: a signed-in person, not an agent or a key: with no role here they may still be a guest of a page. */
export function mayBeGuest(actor: ActorContext): boolean {
  return actor.subjectType === "user" && !actor.agent && Boolean(actor.email);
}

/** The bindings a meeting route needs, proven present. */
export interface MeetingRouteEnv {
  db: D1Database;
  pages: Fetcher;
  membership: Fetcher;
  policy: Fetcher;
}

/** 503 when a binding is missing — the same answer every worker gives. */
export function requireBindings(env: Env, requestId: string): MeetingRouteEnv | Response {
  if (!env.PLATFORM_DB || !env.PAGES_WORKER || !env.MEMBERSHIP_WORKER || !env.POLICY_WORKER) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }
  return {
    db: env.PLATFORM_DB,
    pages: env.PAGES_WORKER,
    membership: env.MEMBERSHIP_WORKER,
    policy: env.POLICY_WORKER,
  };
}

/**
 * The baseline's two-call authorization: the caller's membership facts from
 * membership-worker (once), then a decision from policy-worker on each named
 * action. Allowed only when every action is explicitly allowed; the caller
 * answers anything else with 404 `not_found`.
 */
export async function isAllowed(
  bindings: MeetingRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  actions: ReadonlyArray<MeetingAction | PageAction | "organization.security.manage">,
  requestId: string,
  meetingId?: Uuid,
): Promise<boolean> {
  const context = await fetchAuthorizationContext(
    bindings.membership,
    actor.subjectId,
    actor.subjectType,
    orgId,
    requestId,
  );
  if (!context.ok) return false;

  for (const action of actions) {
    const resource = action.startsWith("meeting.")
      ? meetingId
        ? { kind: "meeting", id: meetingId, orgId }
        : { kind: "meeting", orgId }
      : { kind: action.startsWith("organization.") ? "organization" : "page", orgId };
    const decision = await authorizeViaPolicy(
      bindings.policy,
      actor.subjectId,
      actor.subjectType,
      action,
      resource,
      context.memberships,
      requestId,
    );
    if (!decision.allow) return false;
  }
  return true;
}

/**
 * A meeting that is not there, one the caller may not see, and a malformed id
 * all answer with this body, byte for byte, as pages-worker answers for a page.
 */
export function notFoundResponse(requestId: string): Response {
  return errorResponse("not_found", "Not found", 404, requestId);
}
