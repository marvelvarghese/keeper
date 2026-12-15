// Agent connections (KG-9): mcp-worker's meeting tools reach this worker with
// the member's actor headers plus `x-agent-connection-id`, exactly as its page
// tools reach pages-worker. The connection is checked here the way
// pages-worker checks it (`attachAgentContext`): loaded from D1, active, in
// the path's organization, owned by the actor; a read-only one may only GET.
// Root-page confinement is pages-worker's: every page call this worker makes
// carries the same header, so a meeting whose page lies outside the
// connection's tree answers 404 there, and so here. The list, which reads no
// page per meeting, filters with the pages repository's own subtree check.
//
// Only mcp-worker sends the header, and only over the service binding: a
// request on another host, or without `x-internal-caller: mcp-worker`, that
// carries it answers 404. api-edge never forwards it (meetings-facade.ts).

import { createSqlExecutor } from "@saas/db/d1";
import { uuidFromPublicId, uuidToHex, type Uuid } from "@saas/db/ids";
import type { Meeting } from "@saas/db/meetings";
import { createPagesRepository } from "@saas/db/pages";
import type { ActorContext } from "./authz.js";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";

export const AGENT_CONNECTION_HEADER = "x-agent-connection-id";
export const INTERNAL_CALLER_HEADER = "x-internal-caller";
/** The host every service binding call to this worker uses. */
export const INTERNAL_HOST = "meetings.internal";
/** The only worker that may send an agent connection. */
export const AGENT_INTERNAL_CALLER = "mcp-worker";

/** The most meetings one agent list reads (each may cost a subtree check). */
export const AGENT_LIST_MAX_LIMIT = 50;

/** The connection, as this worker needs it. */
export interface AgentScope {
  /** `agc_<32 hex>`: sent on to pages-worker, recorded on Enhance runs. */
  connectionId: string;
  access: "read" | "write";
  /** The confined root page's UUID, or null for the whole workspace. */
  rootPageId: Uuid | null;
}

/**
 * The routes an agent may reach, by method and the path after the meeting id
 * (`null` is the collection). Everything else — create, audio, stop, setting a
 * meeting's template — answers 404 to an agent: the MCP tools need none of it.
 */
const AGENT_ROUTES: ReadonlyArray<{ method: string; sub: string | null }> = [
  { method: "GET", sub: null }, // list
  { method: "GET", sub: "" }, // one meeting
  { method: "GET", sub: "transcript" },
  { method: "GET", sub: "enhance-runs" },
  { method: "POST", sub: "enhance" },
];

function notFound(requestId: string): Response {
  return errorResponse("not_found", "Not found", 404, requestId);
}

/** The path a route is under: the meetings, or the templates (KG-8). */
export type MeetingsCollection = "meetings" | "meeting-templates";

/**
 * True when an agent may call this method on this path (segments after the
 * collection). Of the templates (KG-8) an agent may only list them: adding,
 * editing and deleting are a workspace admin's, in the app.
 */
export function isAgentRoute(method: string, segments: readonly string[], collection: MeetingsCollection = "meetings"): boolean {
  if (collection === "meeting-templates") return method === "GET" && segments.length === 0;
  const sub = segments.length === 0 ? null : segments.length === 1 ? "" : segments.length === 2 ? segments[1]! : undefined;
  if (sub === undefined) return false;
  return AGENT_ROUTES.some((route) => route.method === method && route.sub === sub);
}

/**
 * When the request carries `x-agent-connection-id`, the actor with its agent
 * scope attached, or the 404/503 to answer. Without the header, the actor as
 * it came.
 */
export async function attachAgent(
  request: Request,
  env: Env,
  orgId: Uuid,
  actor: ActorContext,
  collection: MeetingsCollection,
  segments: readonly string[],
  requestId: string,
): Promise<ActorContext | Response> {
  const raw = request.headers.get(AGENT_CONNECTION_HEADER);
  if (raw === null) return actor;

  // Only mcp-worker, over the binding, speaks for an agent.
  if (
    new URL(request.url).hostname !== INTERNAL_HOST ||
    request.headers.get(INTERNAL_CALLER_HEADER) !== AGENT_INTERNAL_CALLER
  ) {
    return notFound(requestId);
  }
  if (!isAgentRoute(request.method, segments, collection)) return notFound(requestId);

  const connUuid = uuidFromPublicId(raw, "agc");
  if (!connUuid) return notFound(requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Service unavailable", 503, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const found = await createPagesRepository(executor).getAgentConnectionById(connUuid);
    if (!found.ok) {
      return found.error.kind === "not_found"
        ? notFound(requestId)
        : errorResponse("internal_error", "Service unavailable", 503, requestId);
    }
    const conn = found.value;
    if (conn.revokedAt !== null || conn.orgId !== orgId || conn.userId !== actor.subjectId) {
      return notFound(requestId);
    }
    // A read-only connection reads; Enhance is a write.
    if (conn.access !== "write" && request.method !== "GET") return notFound(requestId);
    return {
      ...actor,
      agent: {
        connectionId: `agc_${uuidToHex(conn.id)}`,
        access: conn.access,
        rootPageId: (conn.rootPageId as Uuid | null) ?? null,
      },
    };
  } catch {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  } finally {
    await executor.dispose();
  }
}

/** The list's limit for an agent: at most {@link AGENT_LIST_MAX_LIMIT}. */
export function agentListLimit(actor: ActorContext, limit: number): number {
  return actor.agent ? Math.min(limit, AGENT_LIST_MAX_LIMIT) : limit;
}

/**
 * The meetings a confined agent may see: those whose page is its root or
 * under it (and the root not in the trash), checked with the same recursive
 * statement pages-worker confines with. One check per meeting, at most
 * {@link AGENT_LIST_MAX_LIMIT}. Unconfined actors get the list unchanged.
 * Null when a check could not be made.
 */
export async function filterToAgentScope(
  db: D1Database,
  orgId: Uuid,
  actor: ActorContext,
  meetings: Meeting[],
): Promise<Meeting[] | null> {
  const root = actor.agent?.rootPageId;
  if (!root || meetings.length === 0) return meetings;
  const executor = createSqlExecutor(db);
  try {
    const repo = createPagesRepository(executor);
    const kept: Meeting[] = [];
    for (const meeting of meetings) {
      const inTree = await repo.isPageInSubtree(orgId, root, meeting.pageId as Uuid);
      if (!inTree.ok) return null;
      if (inTree.value) kept.push(meeting);
    }
    return kept;
  } catch {
    return null;
  } finally {
    await executor.dispose();
  }
}
