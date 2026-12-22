// The GitHub App install flow's second half (design §4; KU-9).
//
//   GET  /ingress/github/setup                               (GitHub's redirect)
//   POST /v1/organizations/{org}/integrations/github/preview  (the member, before confirming)
//   POST /v1/organizations/{org}/integrations/github/complete (the member)
//
// GitHub redirects whoever installed the App here with an `installation_id`,
// GitHub's user-authorization `code` and the signed state. None of that says
// who is in the browser, and `installation_id` is a query parameter anyone can
// write. So the ingress binds nothing:
//
//   valid, unused state  → 302 to the app origin that started the flow, with
//                          the installation id, code and state in the URL
//                          fragment; nothing is stored, the state stays unused
//   anything else        → record the installation as ORPHANED (admin-visible,
//                          never auto-bound) — fail closed
//
// In the app, the signed-in member who started the connect sees the GitHub
// account (`preview`, which uses nothing up) and confirms; then `complete`.
// It consumes the state only if the pending connection is that member's in
// that workspace, exchanges the code for a GitHub user token, and binds the
// installation only if that GitHub user can access it (GET /user/installations)
// and owns its account (the account itself, or an admin of the organization).
// So an install link forwarded to someone else's GitHub org binds nothing to
// the forwarder's workspace, and an installation id typed into the redirect
// binds nothing at all.

import { EVERYTHING, tellPages } from "../pages.js";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { SqlExecutor } from "@saas/db/d1";
import type { FetchLike, GithubInstallationFacts } from "../github-app.js";
import {
  GITHUB_CONNECTED_PATH,
  INTEGRATION_EVENT_TYPES,
  INTEGRATION_POLICY_ACTIONS,
  type CompleteGithubConnectResponse,
  type PreviewGithubConnectResponse,
} from "@saas/contracts/integrations";
import {
  createIntegrationsRepository,
  type IntegrationConnection,
  type IntegrationsRepository,
} from "@saas/db/integrations";
import { createEventsRepository } from "@saas/db/events";
import { createSqlExecutor } from "@saas/db/d1";
import { asUuid, uuidFromPublicId, type Uuid } from "@saas/db/ids";
import { errorResponse, successResponse, validationError } from "../http.js";
import { generateUuid, orgPublicId } from "../ids.js";
import { toPublicConnection } from "../mappers.js";
import { getConfiguredProvider } from "../providers/registry.js";
import { hashStateNonce, verifyConnectState } from "../state.js";
import {
  exchangeGithubUserCode,
  revokeGithubUserToken,
  userAdministersAccount,
  userCanAccessInstallation,
  type GithubOAuthClient,
} from "../github-user.js";
import { authorizeIntegration } from "./connections.js";

/** GitHub's OAuth client for the App, used only to check who completes a connect. */
export function githubOAuthClient(env: Env): GithubOAuthClient | null {
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** The app origins a connect may return to (the same list the calendar uses). */
export function integrationAppOrigins(env: Env): string[] {
  return (env.CALENDAR_APP_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter((o) => /^https?:\/\/[^/]+$/.test(o));
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function popupPage(kind: "success" | "error", title: string, message: string): Response {
  const tone = kind === "success" ? "#16a34a" : "#dc2626";
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  body{font-family:ui-sans-serif,system-ui,sans-serif;background:#0a0a0a;color:#fafafa;
       display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
  .card{max-width:24rem;text-align:center;padding:2rem}
  .dot{width:.75rem;height:.75rem;border-radius:9999px;background:${tone};margin:0 auto 1rem}
  h1{font-size:1rem;font-weight:600;margin:0 0 .5rem}
  p{font-size:.875rem;color:#a1a1aa;margin:0}
</style></head>
<body><div class="card"><div class="dot"></div>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)} You can close this window.</p></div>
<script>setTimeout(function(){window.close()},2500)</script>
</body></html>`;
  return new Response(html, {
    status: kind === "success" ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

/** Record an unsolicited/unbindable installation as orphaned (fail closed). */
async function recordOrphan(
  repo: IntegrationsRepository,
  env: Env,
  installationId: number,
  fetchImpl?: FetchLike,
): Promise<void> {
  // Anyone can reach this path with any id: a known installation is left
  // exactly as it is (its facts come from GitHub's webhooks and the
  // member's own complete), and GitHub is asked about new ones only.
  const known = await repo.getGithubInstallationByInstallationId(installationId);
  if (known.ok) return;
  let facts: {
    accountLogin?: string | null;
    accountId?: number | null;
    accountType?: string | null;
    repositorySelection?: string | null;
    permissions?: Record<string, unknown> | null;
    events?: unknown[] | null;
  } = {};
  const configured = getConfiguredProvider(env, "github", fetchImpl);
  if (configured) {
    const fetched = await configured.provider.completeConnect({
      installationId,
      nowMs: Date.now(),
    });
    if (fetched) facts = fetched;
  }
  await repo.upsertGithubInstallation({
    id: generateUuid(),
    connectionId: null,
    installationId,
    accountLogin: facts.accountLogin ?? null,
    accountId: facts.accountId ?? null,
    accountType: facts.accountType ?? null,
    repositorySelection: facts.repositorySelection ?? null,
    permissions: facts.permissions ?? null,
    events: facts.events ?? null,
  });
}

const LINK_FAILED_MESSAGE =
  "We couldn't link this installation to a workspace. Start connecting GitHub again from Keeper.";

/** Test seam: inject a fake executor / GitHub fetch; production omits it. */
export interface SetupDeps {
  executor?: SqlExecutor;
  fetchImpl?: FetchLike;
}

function disposer(executor: SqlExecutor, owned: boolean): () => Promise<void> {
  return async () => {
    if (owned && "dispose" in executor && typeof (executor as { dispose?: unknown }).dispose === "function") {
      await (executor as unknown as { dispose: () => Promise<void> }).dispose();
    }
  };
}

// ── GET /ingress/github/setup ───────────────────────────────

/**
 * Any browser may arrive here, so nothing is bound: a valid, unused state is
 * sent on to the app origin that started the flow, with GitHub's answer in
 * the URL fragment (never sent to a server, never in a log).
 */
export async function handleGithubSetupCallback(
  request: Request,
  env: Env,
  _requestId: string,
  deps?: SetupDeps,
): Promise<Response> {
  if (!env.PLATFORM_DB && !deps?.executor) {
    return popupPage("error", "Service unavailable", "The integration service is not ready.");
  }

  const url = new URL(request.url);
  const installationIdRaw = url.searchParams.get("installation_id");
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const setupAction = url.searchParams.get("setup_action");

  const installationId = Number(installationIdRaw);
  if (!installationIdRaw || !Number.isInteger(installationId) || installationId <= 0) {
    return popupPage("error", "Invalid callback", "The installation reference is missing.");
  }

  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const done = disposer(executor, !deps?.executor);
  try {
    const repo = createIntegrationsRepository(executor);

    // No usable state → orphan. Covers marketplace installs, tampered or
    // expired state, and replays — identical observable outcome by design.
    const fail = async (): Promise<Response> => {
      await recordOrphan(repo, env, installationId, deps?.fetchImpl);
      return popupPage("error", "Connection not completed", LINK_FAILED_MESSAGE);
    };

    if (!state || !env.INTEGRATIONS_STATE_SECRET) return await fail();
    const payload = await verifyConnectState(state, env.INTEGRATIONS_STATE_SECRET, Date.now());
    if (!payload || payload.p !== "github") return await fail();

    // Read, never use: only the member who started the flow consumes it.
    const pending = await repo.peekConnectionState(await hashStateNonce(payload.n));
    const origin = payload.r;
    if (
      !pending.ok ||
      pending.value.id !== payload.c ||
      pending.value.orgId !== payload.o ||
      pending.value.provider !== "github" ||
      !origin ||
      !integrationAppOrigins(env).includes(origin)
    ) {
      return await fail();
    }

    const fragment = new URLSearchParams({
      org: orgPublicId(pending.value.orgId),
      installation_id: String(installationId),
      state,
    });
    if (setupAction) fragment.set("setup_action", setupAction.slice(0, 32));
    if (code) fragment.set("code", code);
    else fragment.set("error", "no_code");
    return new Response(null, {
      status: 302,
      headers: {
        location: `${origin}${GITHUB_CONNECTED_PATH}#${fragment.toString()}`,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  } catch {
    return popupPage("error", "Something went wrong", "Try connecting again from Keeper.");
  } finally {
    await done();
  }
}

// ── POST …/integrations/github/complete ─────────────────────

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => "");
  if (text.length > 8192) return null;
  try {
    const parsed = JSON.parse(text || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function handleCompleteGithubConnect(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  deps?: SetupDeps,
): Promise<Response> {
  const denied = await authorizeIntegration(env, actor, orgId, INTEGRATION_POLICY_ACTIONS.CONNECT, requestId);
  if (denied) return denied;

  const body = await readJson(request);
  const state = body?.state;
  const code = body?.code;
  const installationId = body?.installationId;
  const fields: Record<string, string[]> = {};
  if (typeof state !== "string" || state.length === 0 || state.length > 2048) fields.state = ["Required"];
  if (typeof code !== "string" || code.length === 0 || code.length > 512) fields.code = ["Required"];
  if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) {
    fields.installationId = ["Must be a positive integer"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const fetchImpl: FetchLike = deps?.fetchImpl ?? ((input, init) => fetch(input, init));
  const configured = getConfiguredProvider(env, "github", fetchImpl);
  const oauth = githubOAuthClient(env);
  if (!configured || !oauth || !env.INTEGRATIONS_STATE_SECRET || (!env.PLATFORM_DB && !deps?.executor)) {
    return errorResponse(
      "precondition_failed",
      "The GitHub App for this environment is not configured yet",
      412,
      requestId,
      { reason: "not_configured", gate: "github_app_registration" },
    );
  }

  const expired = () =>
    errorResponse("github_link_expired", "This connection has expired or is not yours. Start again.", 404, requestId);

  const payload = await verifyConnectState(state as string, env.INTEGRATIONS_STATE_SECRET, Date.now());
  if (!payload || payload.p !== "github" || payload.o !== orgId) return expired();

  // created_by holds the decoded actor UUID, as connect wrote it.
  const createdBy = uuidFromPublicId(actor.subjectId);
  if (!createdBy) return expired();

  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const done = disposer(executor, !deps?.executor);
  try {
    const repo = createIntegrationsRepository(executor);
    // Owner-only and single-use: the org and the member are in the WHERE.
    const consumed = await repo.consumeConnectionState(orgId, createdBy, await hashStateNonce(payload.n));
    if (!consumed.ok) {
      return consumed.error.kind === "not_found"
        ? expired()
        : errorResponse("internal_error", "Service unavailable", 503, requestId);
    }
    const connection = consumed.value;
    if (connection.id !== payload.c || connection.provider !== "github") return expired();

    // The GitHub user who authorized during the install must be able to
    // access the installation; the id alone proves nothing.
    const userToken = await exchangeGithubUserCode(oauth, code as string, fetchImpl);
    if (!userToken) {
      return errorResponse(
        "github_not_authorized",
        "GitHub did not confirm who installed the app. Start again.",
        403,
        requestId,
      );
    }
    let canAccess = false;
    let administers = false;
    let facts: GithubInstallationFacts | null = null;
    try {
      canAccess = await userCanAccessInstallation(userToken, installationId as number, fetchImpl);
      if (canAccess) {
        // Verify the installation with GitHub as the App — never trust the
        // redirect's claims beyond the id we look up.
        facts = await configured.provider.completeConnect({ installationId: installationId as number, nowMs: Date.now() });
        if (facts && facts.installationId === installationId) {
          administers = await userAdministersAccount(userToken, facts, fetchImpl);
        }
      }
    } finally {
      await revokeGithubUserToken(oauth, userToken, fetchImpl);
    }
    if (!canAccess || (facts && facts.installationId === installationId && !administers)) {
      return errorResponse(
        "github_installation_not_yours",
        "Your GitHub account does not own this installation's account. Ask an owner of it to connect.",
        403,
        requestId,
      );
    }
    if (!facts || facts.installationId !== installationId) {
      return errorResponse("github_not_verified", "GitHub did not confirm this installation. Start again.", 502, requestId);
    }

    return await bindInstallation(env, repo, executor, connection, installationId as number, facts, requestId);
  } catch {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  } finally {
    await done();
  }
}

// ── POST …/integrations/github/preview ──────────────────────

/**
 * What the member is about to connect, before anything is used up: the app
 * shows the GitHub account and asks the member to confirm, so a link someone
 * else built for the member's own state (their installation, their code)
 * does not connect silently. Only the member who started the flow, in that
 * workspace, can preview it; the state stays unused.
 */
export async function handlePreviewGithubConnect(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: Uuid,
  deps?: SetupDeps,
): Promise<Response> {
  const denied = await authorizeIntegration(env, actor, orgId, INTEGRATION_POLICY_ACTIONS.CONNECT, requestId);
  if (denied) return denied;

  const body = await readJson(request);
  const state = body?.state;
  const installationId = body?.installationId;
  const fields: Record<string, string[]> = {};
  if (typeof state !== "string" || state.length === 0 || state.length > 2048) fields.state = ["Required"];
  if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) {
    fields.installationId = ["Must be a positive integer"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const fetchImpl: FetchLike = deps?.fetchImpl ?? ((input, init) => fetch(input, init));
  const configured = getConfiguredProvider(env, "github", fetchImpl);
  if (!configured || !githubOAuthClient(env) || !env.INTEGRATIONS_STATE_SECRET || (!env.PLATFORM_DB && !deps?.executor)) {
    return errorResponse(
      "precondition_failed",
      "The GitHub App for this environment is not configured yet",
      412,
      requestId,
      { reason: "not_configured", gate: "github_app_registration" },
    );
  }
  const expired = () =>
    errorResponse("github_link_expired", "This connection has expired or is not yours. Start again.", 404, requestId);

  const payload = await verifyConnectState(state as string, env.INTEGRATIONS_STATE_SECRET, Date.now());
  const createdBy = uuidFromPublicId(actor.subjectId);
  if (!payload || payload.p !== "github" || payload.o !== orgId || !createdBy) return expired();

  const executor = deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!);
  const done = disposer(executor, !deps?.executor);
  try {
    const pending = await createIntegrationsRepository(executor).peekConnectionState(await hashStateNonce(payload.n));
    if (
      !pending.ok ||
      pending.value.id !== payload.c ||
      pending.value.orgId !== orgId ||
      pending.value.createdBy !== createdBy ||
      pending.value.provider !== "github"
    ) {
      return expired();
    }
    const facts = await configured.provider.completeConnect({ installationId: installationId as number, nowMs: Date.now() });
    if (!facts || facts.installationId !== installationId) {
      return errorResponse("github_not_verified", "GitHub did not confirm this installation. Start again.", 502, requestId);
    }
    const data: PreviewGithubConnectResponse = {
      accountLogin: facts.accountLogin,
      accountType: facts.accountType,
      repositorySelection: facts.repositorySelection,
    };
    return successResponse(data, requestId);
  } catch {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  } finally {
    await done();
  }
}

/** Bind the verified installation to the connection and activate it. */
async function bindInstallation(
  env: Env,
  repo: IntegrationsRepository,
  executor: SqlExecutor,
  connection: IntegrationConnection,
  installationId: number,
  facts: GithubInstallationFacts,
  requestId: string,
): Promise<Response> {
  const upsert = () => repo.upsertGithubInstallation({
    id: generateUuid(),
    connectionId: asUuid(connection.id),
    installationId,
    accountLogin: facts.accountLogin,
    accountId: facts.accountId,
    accountType: facts.accountType,
    repositorySelection: facts.repositorySelection,
    permissions: facts.permissions,
    events: facts.events,
    suspendedAt: facts.suspendedAt ? new Date(facts.suspendedAt) : null,
  });
  let installation = await upsert();
  if (!installation.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  // A binding left by a revoked connection (one revoked before revoke
  // released bindings, or whose release failed) is the only one released here.
  const heldBy = installation.value.connectionId;
  if (heldBy && heldBy !== connection.id) {
    const holder = await repo.getConnectionById(asUuid(heldBy));
    if (holder.ok && holder.value.status === "revoked") {
      await repo.unbindGithubInstallation(asUuid(heldBy));
      installation = await upsert();
      if (!installation.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    }
  }
  // The installation row must end up bound to THIS connection — an
  // installation already claimed by another connection must not flip.
  if (installation.value.connectionId !== connection.id) {
    return errorResponse("conflict", "This GitHub installation is already linked to a connection.", 409, requestId);
  }

  const activated = await repo.activateConnection(asUuid(connection.orgId), asUuid(connection.id), {
    displayName: connection.displayName ?? facts.accountLogin,
    externalAccountLogin: facts.accountLogin,
    externalAccountId: facts.accountId == null ? null : String(facts.accountId),
    externalAccountType: facts.accountType,
  });
  if (!activated.ok) {
    // The connection stays pending with its state used up: release the
    // installation so it is not held by a connection that cannot finish.
    await repo.unbindGithubInstallation(asUuid(connection.id));
    if (activated.error.kind === "conflict") {
      return errorResponse(
        "conflict",
        "An active connection for this GitHub account already exists in the workspace.",
        409,
        requestId,
      );
    }
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  // KU-7: pull requests pasted into rows before this can be seen now.
  await tellPages(env.PAGES_WORKER, connection.orgId, [EVERYTHING]);

  try {
    const events = createEventsRepository(executor);
    await events.appendEventWithAudit({
      event: {
        id: generateUuid(),
        type: INTEGRATION_EVENT_TYPES.CONNECTED,
        version: 1,
        source: "integrations-worker",
        occurredAt: new Date(),
        actorType: "user",
        actorId: connection.createdBy ?? "unknown",
        orgId: connection.orgId,
        subjectKind: "integration_connection",
        subjectId: connection.id,
        requestId,
        payload: {
          provider: "github",
          externalAccountLogin: facts.accountLogin,
          repositorySelection: facts.repositorySelection,
        },
      },
      audit: {
        id: generateUuid(),
        category: "integrations",
        description: `GitHub connected${facts.accountLogin ? ` (${facts.accountLogin})` : ""}`,
      },
    });
  } catch {
    // Best-effort: the connection is active; audit emission is not a gate.
  }

  const data: CompleteGithubConnectResponse = { connection: toPublicConnection(activated.value) };
  return successResponse(data, requestId);
}
