import type { KeeperEventType } from "@saas/contracts/keeper-events";
import {
  AGENT_CONNECTION_ACCESS,
  AGENT_CONNECTION_NAME_MAX_LENGTH,
  AGENT_CONNECTION_VIA,
  type AgentConnectionAccess,
  type AgentConnectionVia,
  type CreateAgentConnectionResponse,
  type ListAgentConnectionsResponse,
  type ResolveAgentTokenResponse,
  type RevokeAgentConnectionResponse,
} from "@saas/contracts/pages";
import { createEventsRepository } from "@saas/db/events";
import type { SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import type { AgentConnection } from "@saas/db/pages";
import {
  generateAgentToken,
  parseAgentToken,
  verifyAgentTokenSecret,
} from "../agent-tokens.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { accessTo, atLeast } from "../access.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import {
  agentConnectionPublicId,
  orgPublicId,
  pagePublicId,
  parseAgentConnectionPublicId,
  parsePagePublicId,
} from "../ids.js";
import { toPublicAgentConnection } from "../present.js";
import {
  pageNotFound,
  readSmallJsonObject,
  unavailable,
  withDatabase,
  type RouteContext,
} from "./shared.js";

/** Internal host used over Cloudflare service bindings to call pages-worker. */
export const INTERNAL_HOST = "pages.internal";
export const INTERNAL_CALLER_HEADER = "x-internal-caller";
/** Allow-listed workers permitted to call internal agent-connection routes. */
export const ALLOWED_INTERNAL_CALLERS: ReadonlySet<string> = new Set(["mcp-worker"]);

export function isInternalMcpRequest(request: Request, url: URL): boolean {
  if (url.hostname !== INTERNAL_HOST) return false;
  const caller = request.headers.get(INTERNAL_CALLER_HEADER);
  return caller !== null && ALLOWED_INTERNAL_CALLERS.has(caller);
}

/** KU-2 review: connections API keys made before they were refused do not work either. */
const isPersonsConnection = (conn: AgentConnection): boolean => conn.userId.startsWith("usr_");

const ACCESS_SET: ReadonlySet<string> = new Set(AGENT_CONNECTION_ACCESS);
const VIA_SET: ReadonlySet<string> = new Set(AGENT_CONNECTION_VIA);

async function appendAgentEvent(
  executor: SqlExecutor,
  ctx: RouteContext,
  type: Extract<KeeperEventType, `agent.${string}`>,
  conn: AgentConnection,
  description: string,
): Promise<boolean> {
  const result = await createEventsRepository(executor).appendEventWithAudit({
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: ctx.actor.subjectType,
      actorId: ctx.actor.subjectId,
      orgId: ctx.orgId,
      subjectKind: "agent_connection",
      subjectId: conn.id,
      subjectName: conn.name,
      requestId: ctx.requestId,
      // Public ids and display metadata only — never token or tokenHash.
      payload: {
        connectionId: agentConnectionPublicId(conn.id),
        orgId: orgPublicId(conn.orgId),
        userId: conn.userId,
        name: conn.name,
        access: conn.access,
        rootPageId: conn.rootPageId ? pagePublicId(conn.rootPageId) : null,
        via: conn.via,
      },
    },
    audit: {
      id: crypto.randomUUID(),
      category: "pages",
      description,
    },
  });
  return result.ok;
}

/**
 * GET /v1/organizations/{org}/agent-connections
 *
 * Members see their own active connections; owners and admins
 * (`agent_connection.manage`) see all active connections in the workspace.
 */
export async function handleListAgentConnections(ctx: RouteContext): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, ctx.actor, ctx.orgId, "agent_connection.read", ctx.requestId))) {
    return denied(ctx.requestId);
  }

  const canManage = await isAllowed(
    bindings,
    ctx.actor,
    ctx.orgId,
    "agent_connection.manage",
    ctx.requestId,
  );

  return withDatabase(bindings.db, ctx.requestId, async (repo) => {
    const res = await repo.listAgentConnections(
      ctx.orgId,
      // KT-5: `?revoked=1` adds those that no longer work, so the audit log can name them.
      canManage ? { revoked: new URL(ctx.request.url).searchParams.get("revoked") === "1" } : { userId: ctx.actor.subjectId },
    );
    if (!res.ok) return unavailable(ctx.requestId);
    const body: ListAgentConnectionsResponse = {
      connections: res.value.map(toPublicAgentConnection),
    };
    return successResponse(body, ctx.requestId, 200);
  });
}

/**
 * POST /v1/organizations/{org}/agent-connections
 *
 * Creates an agent connection. A `write` connection additionally requires
 * `page.update` (so viewers can create `read` connections only).
 * `via: "oauth"` is only accepted from `mcp-worker` over the internal binding.
 */
export async function handleCreateAgentConnection(ctx: RouteContext): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;

  // KU-2 review: a connection acts for a person. One an API key made would keep
  // working after the key was revoked or expired.
  if (ctx.actor.subjectType !== "user") return denied(ctx.requestId);
  if (!(await isAllowed(bindings, ctx.actor, ctx.orgId, "agent_connection.create", ctx.requestId))) {
    return denied(ctx.requestId);
  }

  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;

  const fields: Record<string, string[]> = {};
  const rawName = typeof body.name === "string" ? body.name.trim() : "";
  if (rawName.length === 0 || rawName.length > AGENT_CONNECTION_NAME_MAX_LENGTH) {
    fields.name = [`Name must be 1 to ${AGENT_CONNECTION_NAME_MAX_LENGTH} characters`];
  }

  const rawAccess = typeof body.access === "string" ? body.access : "";
  if (!ACCESS_SET.has(rawAccess)) {
    fields.access = ['Access must be "read" or "write"'];
  }

  const rawVia = body.via === undefined ? "token" : typeof body.via === "string" ? body.via : "";
  if (!VIA_SET.has(rawVia)) {
    fields.via = ['Via must be "token" or "oauth"'];
  }

  let rootPageUuid: Uuid | null = null;
  if (body.rootPageId !== undefined && body.rootPageId !== null) {
    if (typeof body.rootPageId !== "string") {
      fields.rootPageId = ["rootPageId must be a page id or null"];
    } else {
      const parsed = parsePagePublicId(body.rootPageId);
      if (!parsed) {
        fields.rootPageId = ["rootPageId must be a valid page id"];
      } else {
        rootPageUuid = parsed;
      }
    }
  }

  let oauthClientId: string | null = null;
  if (rawVia === "oauth") {
    const url = new URL(ctx.request.url);
    if (!isInternalMcpRequest(ctx.request, url)) {
      return denied(ctx.requestId);
    }
    const clientId = typeof body.oauthClientId === "string" ? body.oauthClientId.trim() : "";
    if (clientId.length === 0 || clientId.length > 128) {
      fields.oauthClientId = ["oauthClientId is required for oauth connections"];
    } else {
      oauthClientId = clientId;
    }
  }

  if (Object.keys(fields).length > 0) {
    return validationError(ctx.requestId, fields);
  }

  const access = rawAccess as AgentConnectionAccess;
  const via = rawVia as AgentConnectionVia;

  // A viewer cannot mint a write connection.
  if (access === "write") {
    if (!(await isAllowed(bindings, ctx.actor, ctx.orgId, "page.update", ctx.requestId))) {
      return denied(ctx.requestId);
    }
  }

  // KS-6 (review M2): a connection is rooted only at a page its member may
  // open (edit for a write connection), answered as a missing page otherwise.
  if (rootPageUuid) {
    const level = await accessTo(bindings, ctx.actor, ctx.orgId, rootPageUuid, ctx.requestId);
    if (!atLeast(level, access === "write" ? "edit" : "view")) return pageNotFound(ctx.requestId);
  }

  const id = crypto.randomUUID() as Uuid;
  const generated = via === "token" ? await generateAgentToken(id) : null;

  return withDatabase(bindings.db, ctx.requestId, async (repo, executor) => {
    const created = await repo.createAgentConnection({
      id,
      orgId: ctx.orgId,
      userId: ctx.actor.subjectId,
      name: rawName,
      access,
      rootPageId: rootPageUuid,
      via,
      tokenHash: generated ? generated.tokenHash : null,
      tokenPrefix: generated ? generated.tokenPrefix : null,
      oauthClientId,
      createdAt: new Date(),
    });
    if (!created.ok) {
      if (created.error.kind === "conflict") return pageNotFound(ctx.requestId);
      return unavailable(ctx.requestId);
    }

    await appendAgentEvent(
      executor,
      ctx,
      "agent.connected",
      created.value,
      `Connected agent "${created.value.name}" (${created.value.access})`,
    );

    const response: CreateAgentConnectionResponse = generated
      ? { connection: toPublicAgentConnection(created.value), token: generated.token }
      : { connection: toPublicAgentConnection(created.value) };
    const res = successResponse(response, ctx.requestId, 201);
    if (generated) {
      res.headers.set("cache-control", "no-store");
    }
    return res;
  });
}

/**
 * DELETE /v1/organizations/{org}/agent-connections/{id}
 *
 * Revokes an active connection. A member may revoke their own; owners and
 * admins (`agent_connection.manage`) may revoke anyone's in the workspace.
 */
export async function handleRevokeAgentConnection(
  ctx: RouteContext,
  connectionId: Uuid,
): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, ctx.actor, ctx.orgId, "agent_connection.revoke", ctx.requestId))) {
    return denied(ctx.requestId);
  }

  return withDatabase(bindings.db, ctx.requestId, async (repo, executor) => {
    const existing = await repo.getAgentConnection(ctx.orgId, connectionId);
    if (!existing.ok) {
      if (existing.error.kind === "not_found") return pageNotFound(ctx.requestId);
      return unavailable(ctx.requestId);
    }

    if (existing.value.userId !== ctx.actor.subjectId) {
      const canManage = await isAllowed(
        bindings,
        ctx.actor,
        ctx.orgId,
        "agent_connection.manage",
        ctx.requestId,
      );
      if (!canManage) return denied(ctx.requestId);
    }

    const revoked = await repo.revokeAgentConnection(
      ctx.orgId,
      connectionId,
      ctx.actor.subjectId,
      new Date(),
    );
    if (!revoked.ok) {
      if (revoked.error.kind === "not_found") return pageNotFound(ctx.requestId);
      return unavailable(ctx.requestId);
    }

    await appendAgentEvent(
      executor,
      ctx,
      "agent.revoked",
      revoked.value,
      `Revoked agent "${revoked.value.name}"`,
    );

    const response: RevokeAgentConnectionResponse = {
      id: agentConnectionPublicId(revoked.value.id),
      revoked: true,
    };
    return successResponse(response, ctx.requestId, 200);
  });
}

/**
 * POST /v1/internal/pages/agent-connections/resolve
 *
 * Internal-only route for `mcp-worker` over a service binding. Resolves a
 * `kpa_<32hex>.<secret>` bearer token by id and verifies its SHA-256 hash in
 * constant time. Returns 404 for invalid, revoked, or mismatched tokens.
 */
export async function handleResolveAgentToken(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  if (!env.PLATFORM_DB) return unavailable(requestId);

  const body = await readSmallJsonObject(request, requestId);
  if (body instanceof Response) return body;

  const rawToken = typeof body.token === "string" ? body.token : "";
  const rawConnectionId = typeof body.connectionId === "string" ? body.connectionId : "";

  if (rawConnectionId.length > 0 && rawToken.length === 0) {
    const connUuid = parseAgentConnectionPublicId(rawConnectionId);
    if (!connUuid) return errorResponse("not_found", "Not found", 404, requestId);

    return withDatabase(env.PLATFORM_DB, requestId, async (repo) => {
      const found = await repo.getAgentConnectionById(connUuid);
      if (!found.ok) {
        if (found.error.kind === "not_found") {
          return errorResponse("not_found", "Not found", 404, requestId);
        }
        return unavailable(requestId);
      }

      const conn = found.value;
      // Only OAuth connections may be resolved by connectionId (bearer token
      // connections must always pass their secret token for hash verification).
      if (conn.revokedAt !== null || conn.via !== "oauth" || !isPersonsConnection(conn)) {
        return errorResponse("not_found", "Not found", 404, requestId);
      }

      const response: ResolveAgentTokenResponse = {
        connection: toPublicAgentConnection(conn),
      };
      return successResponse(response, requestId, 200);
    });
  }

  const parsed = parseAgentToken(rawToken);
  if (!parsed) return errorResponse("not_found", "Not found", 404, requestId);

  return withDatabase(env.PLATFORM_DB, requestId, async (repo) => {
    const found = await repo.getAgentConnectionById(parsed.connectionUuid);
    if (!found.ok) {
      if (found.error.kind === "not_found") {
        return errorResponse("not_found", "Not found", 404, requestId);
      }
      return unavailable(requestId);
    }

    const conn = found.value;
    if (conn.revokedAt !== null || conn.via !== "token" || !conn.tokenHash || !isPersonsConnection(conn)) {
      return errorResponse("not_found", "Not found", 404, requestId);
    }

    const valid = await verifyAgentTokenSecret(parsed.secret, conn.tokenHash);
    if (!valid) {
      return errorResponse("not_found", "Not found", 404, requestId);
    }

    const response: ResolveAgentTokenResponse = {
      connection: toPublicAgentConnection(conn),
    };
    return successResponse(response, requestId, 200);
  });
}
