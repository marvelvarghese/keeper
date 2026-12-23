import { createD1Adapter } from "@saas/db/d1";
import type { HealthStatus } from "@saas/contracts/health";
import type { Env } from "./env";
import { resolveRequestId, notFound } from "./http";
import { handlePreflight, applyCorsHeaders } from "./cors";
import { isAuthRoute, handleAuthRoute } from "./auth-facade";
import { isOrgRoute, handleOrgRoute } from "./org-facade";
import { isProjectRoute, handleProjectRoute } from "./project-facade";
import { isPagesRoute, handlePagesRoute } from "./pages-facade";
import { isMeetingsRoute, handleMeetingsRoute } from "./meetings-facade";
import { isRoomSocketRoute, handleRoomSocket, isRoomTicketRoute, handleRoomTicket } from "./room-facade";
import {
  isMcpRoute,
  handleMcpRoute,
  isAgentConnectRoute,
  handleAgentConnectRoute,
} from "./mcp-facade";
import { isPublicFileContentRoute, handlePublicFileContentRoute } from "./files-facade";
import { isPublicFormRoute, handlePublicFormRoute } from "./public-forms-facade";
import { isDocsRoute, handleDocsRoute } from "./docs-facade";
import { isPublicRecordingRoute, handlePublicRecordingRoute } from "./public-recordings-facade";
import { isPublicPageRoute, handlePublicPageRoute } from "./public-pages-facade";
import { isAuditRoute, handleAuditRoute } from "./audit-facade";
import { isConfigRoute, handleConfigRoute } from "./config-facade";
import { isWebhooksRoute, handleWebhooksRoute } from "./webhooks-facade";
import { isMeteringRoute, handleMeteringRoute } from "./metering-facade";
import { isBillingRoute, handleBillingRoute } from "./billing-facade";
import { isBillingWebhookRoute, handleBillingWebhookRoute } from "./billing-webhooks-facade";
import { isNotificationsRoute, handleNotificationsRoute } from "./notifications-facade";
import {
  isIntegrationsRoute,
  isIntegrationsIngressRoute,
  handleIntegrationsRoute,
  handleIntegrationsIngressRoute,
} from "./integrations-facade";
import { isScimRoute, handleScimRoute } from "./scim-facade";
import { isSoloMode, isSoloSuppressed } from "./solo-mode";

// Durable Object class backing the PERF5 Stage B rate-limit counters. Must be
// exported from the Worker entry so the runtime can instantiate it for the
// `RATE_LIMITER_DO` binding.
export { RateLimiterDO } from "./rate-limit-do";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = resolveRequestId(request);

    if (url.pathname === "/health") {
      const rl = await enforceRateLimit(request, requestId, env, "health");
      if (rl.kind === "denied") return applyCorsHeaders(rl.response, request, env);
      return applyCorsHeaders(mergeRateLimitHeaders(await handleHealth(env), rl.headers), request, env);
    }

    // MCP Streamable HTTP endpoint (keeper-mcp design §7 & §9): dispatched
    // first after /health, bypassing app-origin CORS preflight/headers and
    // session resolveActor.
    if (isMcpRoute(url.pathname)) {
      return handleMcpRoute(request, env, requestId, url.pathname);
    }

    // KC-2: a page's live room. The WebSocket upgrade is dispatched before the
    // preflight and answered as sync-worker answered it — never rebuilt, so
    // its socket survives, and without CORS (src/room-facade.ts).
    if (isRoomSocketRoute(url.pathname)) {
      return handleRoomSocket(request, env, requestId);
    }

    // KT-7: an identity provider's SCIM client, with a token of its own and no
    // CORS (src/scim-facade.ts). Letting people in is no part of Solo.
    if (isScimRoute(url.pathname)) {
      return isSoloMode(env) ? notFound(requestId, url.pathname) : handleScimRoute(request, env, requestId);
    }

    const preflight = handlePreflight(request, env);
    if (preflight) return preflight;

    let response: Response;

    if (isSoloMode(env) && isSoloSuppressed(url.pathname, request.method)) {
      // M0 / Solo profile: org/team/project and platform-plumbing surfaces are
      // hidden. Suppress at the edge before any facade dispatch — the route
      // reads as "not found" to the single-user surface. Flip SOLO_MODE off and
      // this branch is dead, restoring the full baseline. (See ./solo-mode.ts.)
      response = notFound(requestId, url.pathname);
    } else if (isDocsRoute(url.pathname)) {
      // KU-1: the OpenAPI document (no session).
      response = await handleDocsRoute(request, env, requestId);
    } else if (isAuthRoute(url.pathname)) {
      response = await handleAuthRoute(request, env, requestId, url.pathname);
    } else if (isAuditRoute(url.pathname)) {
      response = await handleAuditRoute(request, env, requestId, url.pathname);
    } else if (isConfigRoute(url.pathname)) {
      response = await handleConfigRoute(request, env, requestId, url.pathname);
    } else if (isIntegrationsIngressRoute(url.pathname)) {
      // Public install-callback ingress (no session) — authenticated by the
      // signed single-use state verified in integrations-worker.
      response = await handleIntegrationsIngressRoute(request, env, requestId, url.pathname);
    } else if (isIntegrationsRoute(url.pathname)) {
      response = await handleIntegrationsRoute(request, env, requestId, url.pathname);
    } else if (isBillingWebhookRoute(url.pathname)) {
      // Public inbound provider webhook (no session) — matched before the
      // authenticated webhooks/billing facades.
      response = await handleBillingWebhookRoute(request, env, requestId, url.pathname);
    } else if (isPublicFormRoute(url.pathname)) {
      // KA-7: a public form (no session); pages-worker never answers it with row data.
      response = await handlePublicFormRoute(request, env, requestId, url.pathname);
    } else if (isPublicFileContentRoute(url.pathname)) {
      // Public signed file download (no session) — authorization is the HMAC
      // signature checked by pages-worker.
      response = await handlePublicFileContentRoute(request, env, requestId, url.pathname);
    } else if (isPublicPageRoute(url.pathname)) {
      // KS-9: a published page, for anyone (no session); rate-limited per IP.
      response = await handlePublicPageRoute(request, env, requestId, url.pathname);
    } else if (isPublicRecordingRoute(url.pathname)) {
      // KW-2: who is recording a meeting, and Stop, for the people in it (no session).
      response = await handlePublicRecordingRoute(request, env, requestId, url.pathname);
    } else if (isWebhooksRoute(url.pathname)) {
      response = await handleWebhooksRoute(request, env, requestId, url.pathname);
    } else if (isNotificationsRoute(url.pathname)) {
      response = await handleNotificationsRoute(request, env, requestId, url.pathname);
    } else if (isMeteringRoute(url.pathname)) {
      response = await handleMeteringRoute(request, env, requestId, url.pathname);
    } else if (isBillingRoute(url.pathname)) {
      response = await handleBillingRoute(request, env, requestId, url.pathname);
    } else if (isProjectRoute(url.pathname)) {
      response = await handleProjectRoute(request, env, requestId, url.pathname);
    } else if (isRoomTicketRoute(url.pathname)) {
      // KC-2: a single-use ticket for the page's live room (sync-worker).
      response = await handleRoomTicket(request, env, requestId, url.pathname);
    } else if (isPagesRoute(url.pathname)) {
      // Pages, documents, trash, favorites and recents (pages-worker). Never
      // Solo-suppressed: the notes are the product in either profile.
      response = await handlePagesRoute(request, env, requestId, url.pathname);
    } else if (isMeetingsRoute(url.pathname)) {
      // Meetings (meetings-worker, KG-2): a meeting is a page plus a
      // recording. Never Solo-suppressed, like pages.
      response = await handleMeetingsRoute(request, env, requestId, url.pathname);
    } else if (isAgentConnectRoute(url.pathname)) {
      // OAuth 2.1 agent consent endpoints called by the app with member session.
      response = await handleAgentConnectRoute(request, env, requestId, url.pathname);
    } else if (isOrgRoute(url.pathname)) {
      response = await handleOrgRoute(request, env, requestId, url.pathname);
    } else {
      response = notFound(requestId, url.pathname);
    }

    // KG-6: a WebSocket upgrade (the live transcript) is answered as it is —
    // CORS does not apply to it, and rebuilding a 101 would drop its socket.
    if (response.status === 101) return response;
    return applyCorsHeaders(response, request, env);
  },
} satisfies ExportedHandler<Env>;

async function handleHealth(env: Env): Promise<Response> {
  const db = await checkDatabase(env);
  const identity = checkIdentityBinding(env);
  const membership = checkMembershipBinding(env);

  const status: HealthStatus = !db.configured
    ? "ok"
    : db.reachable
      ? "ok"
      : "degraded";

  const code = status === "ok" ? 200 : 503;

  return Response.json(
    {
      status,
      service: "api-edge",
      environment: env.ENVIRONMENT ?? "local",
      timestamp: new Date().toISOString(),
      checks: { database: db, identity, membership },
    },
    { status: code },
  );
}

function checkIdentityBinding(env: Env): { configured: boolean } {
  return { configured: !!env.IDENTITY_WORKER };
}

function checkMembershipBinding(env: Env): { configured: boolean } {
  return { configured: !!env.MEMBERSHIP_WORKER };
}

async function checkDatabase(
  env: Env,
): Promise<{ configured: boolean; reachable: boolean }> {
  if (!env.PLATFORM_DB) {
    return { configured: false, reachable: false };
  }

  const adapter = createD1Adapter(env.PLATFORM_DB);
  try {
    return await adapter.ping();
  } finally {
    await adapter.dispose();
  }
}
