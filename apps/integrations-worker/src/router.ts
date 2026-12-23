import type { Env } from "./env.js";
import { handleHealth } from "./handlers/health.js";
import {
  handleCompleteGithubConnect,
  handleGithubSetupCallback,
  handlePreviewGithubConnect,
} from "./handlers/setup.js";
import { handleGithubWebhookIngest } from "./handlers/ingest.js";
import { handleListDeliveries, handleReplayDelivery } from "./handlers/deliveries.js";
import { handleListRepositories } from "./handlers/repositories.js";
import { handleReadPullRequest } from "./handlers/pull-request.js";
import { handleIssueGithubToken } from "./handlers/token-broker.js";
import {
  handleCreateRepoLink,
  handleListRepoLinks,
  handleUnlinkRepoLink,
  handleUpdateRepoLink,
} from "./handlers/repo-links.js";
import {
  handleConnectIntegration,
  handleGetIntegration,
  handleListIntegrations,
  handleRevokeIntegration,
} from "./handlers/connections.js";
import {
  calendarCallbackProvider,
  handleCompleteCalendar,
  handleConnectCalendar,
  handleDisconnectCalendar,
  handleCalendarCallback,
  handleListCalendarAccounts,
  handleListCalendarEvents,
} from "./handlers/calendar.js";
import {
  handleCompleteMail,
  handleConnectMail,
  handleDisconnectMail,
  handleListMailAccounts,
  handleMailCallback,
  handleSendMail,
  mailCallbackProvider,
} from "./handlers/mail.js";
import {
  generateRequestId,
  parseConnectionPublicId,
  parseInboundDeliveryPublicId,
  parseOrgPublicId,
  parseProjectPublicId,
  parseRepoLinkPublicId,
} from "./ids.js";
import { GITHUB_PULL_REQUEST_PATH } from "@saas/contracts/github";
import { MAIL_SEND_PATH } from "@saas/contracts/mail";
import { asUuid } from "@saas/db/ids";
import { errorResponse, methodNotAllowed, notFound } from "./http.js";

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

export interface ActorContext {
  subjectId: string;
  subjectType: string;
}

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType };
}

const ORG_INTEGRATIONS_RE = /^\/v1\/organizations\/([^/]+)\/integrations$/;
const ORG_INTEGRATIONS_CONNECT_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/github\/connect$/;
// KU-9: the member who started the install completes it.
const ORG_GITHUB_COMPLETE_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/github\/(complete|preview)$/;
const ORG_INTEGRATION_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/([^/]+)$/;
const ORG_DELIVERIES_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/([^/]+)\/deliveries$/;
const ORG_DELIVERY_REPLAY_RE =
  /^\/v1\/organizations\/([^/]+)\/integrations\/([^/]+)\/deliveries\/([^/]+)\/replay$/;
const ORG_GITHUB_TOKEN_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/github\/token$/;
const ORG_CONNECTION_REPOSITORIES_RE =
  /^\/v1\/organizations\/([^/]+)\/integrations\/([^/]+)\/repositories$/;
const PROJECT_REPO_LINKS_RE =
  /^\/v1\/organizations\/([^/]+)\/projects\/([^/]+)\/repo-links$/;
const PROJECT_REPO_LINK_RE =
  /^\/v1\/organizations\/([^/]+)\/projects\/([^/]+)\/repo-links\/([^/]+)$/;
// KG-15: the member's own calendar. Matched before ORG_INTEGRATION_RE.
const ORG_CALENDAR_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/calendar$/;
const ORG_CALENDAR_EVENTS_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/calendar\/events$/;
const ORG_CALENDAR_CONNECT_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/calendar\/([a-z]+)\/(connect|complete)$/;
const ORG_CALENDAR_PROVIDER_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/calendar\/([a-z]+)$/;
// KX-3: the member's own mail, to send with.
const ORG_MAIL_RE = /^\/v1\/organizations\/([^/]+)\/integrations\/mail(?:\/([a-z]+)(?:\/(connect|complete))?)?$/;
const GITHUB_SETUP_PATH = "/ingress/github/setup";
const GITHUB_WEBHOOK_PATH = "/ingress/github/webhook";

export async function route(request: Request, env: Env): Promise<Response> {
  const requestId = resolveRequestId(request);
  const url = new URL(request.url);
  const pathname = url.pathname;

  // Health check — no auth required
  if (pathname === "/health") {
    return handleHealth(env, requestId);
  }

  // Install-callback ingress (design §4/§5): authenticated by signed state,
  // not by a bearer token — reached only via api-edge's allowlisted forward.
  if (pathname === GITHUB_SETUP_PATH) {
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleGithubSetupCallback(request, env, requestId);
  }

  // Inbound webhook ingress: authenticated by HMAC over the raw body, never
  // by a bearer token (design §5). Verify-insert-ack; the cron drain does
  // the rest.
  if (pathname === GITHUB_WEBHOOK_PATH) {
    if (request.method !== "POST") return methodNotAllowed(requestId);
    return handleGithubWebhookIngest(request, env, requestId);
  }

  // The calendar's OAuth redirect (KG-15, KG-16): authenticated by the signed,
  // single-use state, like the GitHub setup callback above.
  const callbackProvider = calendarCallbackProvider(pathname);
  if (callbackProvider) {
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleCalendarCallback(request, env, callbackProvider);
  }

  const mailCallback = mailCallbackProvider(pathname);
  if (mailCallback) {
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleMailCallback(request, env, mailCallback);
  }

  // KX-3: meetings-worker, over its binding, when a member presses Send.
  if (pathname === MAIL_SEND_PATH) {
    if (request.method !== "POST") return methodNotAllowed(requestId);
    return handleSendMail(request, env, requestId, resolveActor(request));
  }

  // KU-7: pages-worker, over its binding, for the rows that hold a pull request's URL.
  if (pathname === GITHUB_PULL_REQUEST_PATH) {
    if (request.method !== "POST") return methodNotAllowed(requestId);
    return handleReadPullRequest(request, env, requestId);
  }

  // Everything below is the authenticated org surface.
  if (!env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }
  if (!env.MEMBERSHIP_WORKER || !env.POLICY_WORKER) {
    return errorResponse("internal_error", "Authorization services not configured", 503, requestId);
  }

  const actor = resolveActor(request);
  if (!actor) {
    return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  }

  let m: RegExpMatchArray | null;

  m = pathname.match(ORG_CALENDAR_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleListCalendarAccounts(env, requestId, actor, orgId);
  }

  m = pathname.match(ORG_CALENDAR_EVENTS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleListCalendarEvents(request, env, requestId, actor, orgId);
  }

  m = pathname.match(ORG_CALENDAR_CONNECT_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "POST") return methodNotAllowed(requestId);
    return m[3] === "complete"
      ? handleCompleteCalendar(request, env, requestId, actor, orgId, m[2]!)
      : handleConnectCalendar(request, env, requestId, actor, orgId, m[2]!);
  }

  m = pathname.match(ORG_CALENDAR_PROVIDER_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "DELETE") return methodNotAllowed(requestId);
    return handleDisconnectCalendar(env, requestId, actor, orgId, m[2]!);
  }

  m = pathname.match(ORG_MAIL_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    const [, , provider, step] = m;
    if (request.method !== (step ? "POST" : provider ? "DELETE" : "GET")) return methodNotAllowed(requestId);
    if (!provider) return handleListMailAccounts(env, requestId, actor, orgId);
    if (!step) return handleDisconnectMail(env, requestId, actor, orgId, provider);
    return (step === "complete" ? handleCompleteMail : handleConnectMail)(request, env, requestId, actor, orgId, provider);
  }

  m = pathname.match(ORG_INTEGRATIONS_CONNECT_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "POST") return methodNotAllowed(requestId);
    if (!env.BILLING_WORKER) {
      return errorResponse("internal_error", "Entitlement service not configured", 503, requestId);
    }
    return handleConnectIntegration(request, env, requestId, actor, orgId);
  }

  m = pathname.match(ORG_GITHUB_COMPLETE_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "POST") return methodNotAllowed(requestId);
    return m[2] === "preview"
      ? handlePreviewGithubConnect(request, env, requestId, actor, orgId)
      : handleCompleteGithubConnect(request, env, requestId, actor, orgId);
  }

  m = pathname.match(ORG_INTEGRATIONS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleListIntegrations(request, env, requestId, actor, orgId);
  }

  m = pathname.match(ORG_GITHUB_TOKEN_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    if (!orgId) return notFound(requestId, pathname);
    if (request.method !== "POST") return methodNotAllowed(requestId);
    if (!env.BILLING_WORKER) {
      return errorResponse("internal_error", "Entitlement service not configured", 503, requestId);
    }
    return handleIssueGithubToken(request, env, requestId, actor, orgId);
  }

  m = pathname.match(ORG_CONNECTION_REPOSITORIES_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const connectionUuid = parseConnectionPublicId(m[2]!);
    if (!orgId || !connectionUuid) return notFound(requestId, pathname);
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleListRepositories(request, env, requestId, actor, orgId, asUuid(connectionUuid));
  }

  m = pathname.match(PROJECT_REPO_LINKS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const projectUuid = parseProjectPublicId(m[2]!);
    if (!orgId || !projectUuid) return notFound(requestId, pathname);
    switch (request.method) {
      case "GET":
        return handleListRepoLinks(request, env, requestId, actor, orgId, projectUuid);
      case "POST":
        if (!env.BILLING_WORKER) {
          return errorResponse("internal_error", "Entitlement service not configured", 503, requestId);
        }
        return handleCreateRepoLink(request, env, requestId, actor, orgId, projectUuid);
      default:
        return methodNotAllowed(requestId);
    }
  }

  m = pathname.match(PROJECT_REPO_LINK_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const projectUuid = parseProjectPublicId(m[2]!);
    const repoLinkUuid = parseRepoLinkPublicId(m[3]!);
    if (!orgId || !projectUuid || !repoLinkUuid) return notFound(requestId, pathname);
    switch (request.method) {
      case "PATCH":
        return handleUpdateRepoLink(request, env, requestId, actor, orgId, projectUuid, asUuid(repoLinkUuid));
      case "DELETE":
        return handleUnlinkRepoLink(env, requestId, actor, orgId, projectUuid, asUuid(repoLinkUuid));
      default:
        return methodNotAllowed(requestId);
    }
  }

  m = pathname.match(ORG_DELIVERIES_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const connectionUuid = parseConnectionPublicId(m[2]!);
    if (!orgId || !connectionUuid) return notFound(requestId, pathname);
    if (request.method !== "GET") return methodNotAllowed(requestId);
    return handleListDeliveries(request, env, requestId, actor, orgId, asUuid(connectionUuid));
  }

  m = pathname.match(ORG_DELIVERY_REPLAY_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const connectionUuid = parseConnectionPublicId(m[2]!);
    const deliveryUuid = parseInboundDeliveryPublicId(m[3]!);
    if (!orgId || !connectionUuid || !deliveryUuid) return notFound(requestId, pathname);
    if (request.method !== "POST") return methodNotAllowed(requestId);
    return handleReplayDelivery(
      env,
      requestId,
      actor,
      orgId,
      asUuid(connectionUuid),
      asUuid(deliveryUuid),
    );
  }

  m = pathname.match(ORG_INTEGRATION_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const connectionUuid = parseConnectionPublicId(m[2]!);
    if (!orgId || !connectionUuid) return notFound(requestId, pathname);
    switch (request.method) {
      case "GET":
        return handleGetIntegration(env, requestId, actor, orgId, asUuid(connectionUuid));
      case "DELETE":
        return handleRevokeIntegration(env, requestId, actor, orgId, asUuid(connectionUuid));
      default:
        return methodNotAllowed(requestId);
    }
  }

  return notFound(requestId, pathname);
}
