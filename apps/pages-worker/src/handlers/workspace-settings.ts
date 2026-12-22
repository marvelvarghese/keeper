// keeper-teams KT-5 (design §4): what a workspace lets its people do.
//
//   GET   /v1/organizations/{org}/workspace-settings                 organization.security.manage
//   PATCH /v1/organizations/{org}/workspace-settings                 the settings named
//   POST  /v1/organizations/{org}/workspace-settings/unpublish-all   every public link, pages and forms
//
// The routes that enforce a setting (guests, public links, export, making a
// teamspace) read it here in the same request, after they have decided that
// the caller may act at all, so a refusal tells nobody about a page they
// cannot open. A setting that cannot be read refuses the act: 503.

import type { PublicWorkspaceSettings, UnpublishAllResponse, WorkspaceSettingsResponse } from "@saas/contracts/pages";
import { PAGE_ERROR_CODES, TEAMSPACE_CREATION } from "@saas/contracts/pages";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { eventWithAuditStatements, type AppendEventWithAuditInput } from "@saas/db/events";
import { createWorkspaceSettingsRepository, type WorkspaceSettings } from "@saas/db/pages";
import { effectiveActorId } from "../agent-scope.js";
import { denied, requireBindings, type PageRouteEnv } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { orgPublicId } from "../ids.js";
import { fetchAuthorizationContext } from "../membership-client.js";
import { authorizeViaPolicy } from "../policy-client.js";
import { readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";
import { notAPerson } from "./sharing.js";

// ── What the enforcing routes ask ────────────────────────────

const TURNED_OFF = {
  guestsAllowed: "This workspace doesn't allow sharing with people outside it",
  publishAllowed: "This workspace doesn't allow publishing to the web",
  exportAllowed: "This workspace doesn't allow exporting pages",
} as const;

/** Null when the workspace allows it; the response that refuses it otherwise. */
export async function refusedBySetting(executor: SqlExecutor, ctx: Pick<RouteContext, "orgId" | "requestId">, setting: keyof typeof TURNED_OFF): Promise<Response | null> {
  const settings = await createWorkspaceSettingsRepository(executor).get(ctx.orgId);
  if (!settings.ok) return unavailable(ctx.requestId);
  return settings.value[setting] ? null : turnedOff(ctx.requestId, setting, TURNED_OFF[setting]);
}

export function turnedOff(requestId: string, setting: keyof WorkspaceSettings, message: string): Response {
  return errorResponse(PAGE_ERROR_CODES.TURNED_OFF, message, 403, requestId, { setting });
}

// ── The routes ───────────────────────────────────────────────

/** A person who manages the workspace's security; anyone else finds nothing here. */
async function manager(ctx: RouteContext): Promise<PageRouteEnv | Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(ctx.actor)) return denied(ctx.requestId);
  const { subjectId, subjectType } = ctx.actor;
  const context = await fetchAuthorizationContext(bindings.membership, subjectId, subjectType, ctx.orgId, ctx.requestId);
  if (!context.ok) return denied(ctx.requestId);
  const { allow } = await authorizeViaPolicy(
    bindings.policy, subjectId, subjectType, "organization.security.manage",
    { kind: "organization", orgId: ctx.orgId }, context.memberships, ctx.requestId,
  );
  return allow ? bindings : denied(ctx.requestId);
}

function eventFor(ctx: RouteContext, type: string, category: string, description: string, payload: Record<string, unknown>): AppendEventWithAuditInput {
  return {
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: ctx.actor.subjectType,
      actorId: effectiveActorId(ctx.actor),
      orgId: ctx.orgId,
      subjectKind: "organization",
      subjectId: ctx.orgId,
      subjectName: null,
      requestId: ctx.requestId,
      payload: { orgId: orgPublicId(ctx.orgId), ...payload },
    },
    audit: { id: crypto.randomUUID(), category, description },
  };
}

async function answer(ctx: RouteContext, executor: SqlExecutor, settings: PublicWorkspaceSettings): Promise<Response> {
  const published = await createWorkspaceSettingsRepository(executor).published(ctx.orgId);
  if (!published.ok) return unavailable(ctx.requestId);
  return successResponse({ settings, published: published.value } satisfies WorkspaceSettingsResponse, ctx.requestId);
}

export async function handleGetWorkspaceSettings(ctx: RouteContext): Promise<Response> {
  const bindings = await manager(ctx);
  if (bindings instanceof Response) return bindings;
  const executor = createSqlExecutor(bindings.db);
  const settings = await createWorkspaceSettingsRepository(executor).get(ctx.orgId);
  return settings.ok ? answer(ctx, executor, settings.value) : unavailable(ctx.requestId);
}

const FLAGS = ["guestsAllowed", "publishAllowed", "exportAllowed"] as const;

/** What an entry says about each change. */
function describe(changes: Partial<WorkspaceSettings>): string {
  const on = (v: boolean) => (v ? "on" : "off");
  const parts: string[] = [];
  if (changes.guestsAllowed !== undefined) parts.push(`turned inviting guests ${on(changes.guestsAllowed)}`);
  if (changes.publishAllowed !== undefined) parts.push(`turned publishing to the web ${on(changes.publishAllowed)}`);
  if (changes.exportAllowed !== undefined) parts.push(`turned exporting ${on(changes.exportAllowed)}`);
  if (changes.teamspaceCreation !== undefined) parts.push(changes.teamspaceCreation === "admins" ? "let only owners and admins create teamspaces" : "let every member create teamspaces");
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export async function handleUpdateWorkspaceSettings(ctx: RouteContext): Promise<Response> {
  const bindings = await manager(ctx);
  if (bindings instanceof Response) return bindings;
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;

  const fields: Record<string, string[]> = {};
  const wanted: Partial<WorkspaceSettings> = {};
  for (const flag of FLAGS) {
    const value = body[flag];
    if (value === undefined) continue;
    if (typeof value === "boolean") wanted[flag] = value;
    else fields[flag] = ["Must be true or false"];
  }
  if (body.teamspaceCreation !== undefined) {
    const value = TEAMSPACE_CREATION.find((v) => v === body.teamspaceCreation);
    if (value) wanted.teamspaceCreation = value;
    else fields.teamspaceCreation = [`Must be one of: ${TEAMSPACE_CREATION.join(", ")}`];
  }
  // A name we do not know is refused: a typo must not look like a setting that was saved.
  for (const key of Object.keys(body)) {
    if (key !== "teamspaceCreation" && !(FLAGS as readonly string[]).includes(key)) fields[key] = ["Is not a setting"];
  }
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);

  const executor = createSqlExecutor(bindings.db);
  const repo = createWorkspaceSettingsRepository(executor);
  const before = await repo.get(ctx.orgId);
  if (!before.ok) return unavailable(ctx.requestId);
  const keys = (Object.keys(wanted) as Array<keyof WorkspaceSettings>).filter((key) => wanted[key] !== before.value[key]);
  if (keys.length === 0) return answer(ctx, executor, before.value);
  const pick = (from: Partial<WorkspaceSettings>) => Object.fromEntries(keys.map((key) => [key, from[key]])) as Partial<WorkspaceSettings>;
  const changes = pick(wanted);
  const saved = await repo.update(
    ctx.orgId, changes, effectiveActorId(ctx.actor), new Date(),
    eventWithAuditStatements(eventFor(ctx, "workspace.settings.updated", "security", describe(changes), { before: pick(before.value), after: changes })),
  );
  return saved.ok ? answer(ctx, executor, saved.value) : unavailable(ctx.requestId);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export async function handleUnpublishAll(ctx: RouteContext): Promise<Response> {
  const bindings = await manager(ctx);
  if (bindings instanceof Response) return bindings;
  const repo = createWorkspaceSettingsRepository(createSqlExecutor(bindings.db));
  const before = await repo.published(ctx.orgId, { trashed: true });
  if (!before.ok) return unavailable(ctx.requestId);
  const { pages, forms } = before.value;
  if (pages + forms === 0) return successResponse({ removed: { pages: 0, forms: 0 } } satisfies UnpublishAllResponse, ctx.requestId);
  const removed = await repo.unpublishAll(
    ctx.orgId, new Date(),
    eventWithAuditStatements(eventFor(ctx, "workspace.unpublished", "security", `Unpublished everything: ${plural(pages, "page")} and ${plural(forms, "form")}`, { pages, forms })),
  );
  if (!removed.ok) return unavailable(ctx.requestId);
  return successResponse({ removed: removed.value } satisfies UnpublishAllResponse, ctx.requestId);
}
