// keeper-teams KT-2 (design §1.3): teamspaces.
//
//   GET   /v1/organizations/{org}/teamspaces                 the caller's, and the open and closed ones
//   POST  /v1/organizations/{org}/teamspaces                 teamspace.create
//   PATCH /v1/organizations/{org}/teamspaces/{prj}           teamspace.manage
//   POST  /v1/organizations/{org}/teamspaces/{prj}/archive · /unarchive
//   POST  /v1/organizations/{org}/teamspaces/{prj}/join      an open one, teamspace.join
//   POST  /v1/internal/pages/teamspaces/recheck              membership-worker, when a teamspace's or a group's people changed
//
// A teamspace is a project (projects-worker) with people (membership-worker)
// and settings (kp_teamspaces, here). Creating one goes through all three, so
// the app makes one call. Its name is kept here only: a private teamspace's
// name is for its people, so the project carries a neutral one.
//
// Making, changing and joining a teamspace is a person's act: never an agent
// connection's or an API key's, as sharing a page is (keeper-sharing KS-7).

import type { ListTeamspacesResponse, PublicTeamspace, TeamspaceResponse } from "@saas/contracts/pages";
import { TEAMSPACE_ACCESS, TEAMSPACE_DEFAULT_ROLES, TEAMSPACE_NAME_MAX } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import { eventWithAuditStatements, type AppendEventWithAuditInput } from "@saas/db/events";
import { asUuid, isUuid, type Uuid } from "@saas/db/ids";
import { createSharingRepository, createTeamspacesRepository, createWorkspaceSettingsRepository, type Teamspace, type TeamspaceChanges } from "@saas/db/pages";
import { atLeast, sectionBase, workspaceAccess, type Level, type WorkspaceAccess } from "../access.js";
import { effectiveActorId } from "../agent-scope.js";
import { denied, requireBindings, type PageRouteEnv } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { orgPublicId, pagePublicId, parseTeamspacePublicId, teamspacePublicId } from "../ids.js";
import { fetchAuthorizationContext } from "../membership-client.js";
import { authorizeViaPolicy } from "../policy-client.js";
import { firstKeys, keyAfter, keyBetween } from "../positions.js";
import { roomRecheck } from "../room-broadcast.js";
import { INTERNAL_CALLER_HEADER, INTERNAL_HOST } from "./agent-connections.js";
import { readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";
import { notAPerson } from "./sharing.js";
import { turnedOff } from "./workspace-settings.js";

const ICON_MAX = 200;
const NAME_IN_PROJECTS = "Teamspace";
/** No teamspace has it, so only a workspace-wide role can manage it. */
const NO_TEAMSPACE = "00000000-0000-0000-0000-000000000000";
/** At most this many of a teamspace's rooms are asked to check again; the rest do so within five minutes. */
export const RECHECK_MAX = 200;
/** At most this many rooms in one request, whatever it changes: a Worker may make 1,000 calls in one. */
export const RECHECK_TOTAL = 400;
/** How many rooms each of `count` teamspaces may ask, the first ones people have open. */
export function recheckBudget(count: number): number {
  return Math.min(RECHECK_MAX, Math.max(1, Math.floor(RECHECK_TOTAL / Math.max(1, count))));
}

type Fields = Record<string, string[]>;

export async function mayManage(bindings: PageRouteEnv, ctx: RouteContext, projectId: string): Promise<boolean> {
  return allowed(bindings, ctx, "teamspace.manage", { kind: "teamspace", id: projectId, orgId: ctx.orgId, projectId });
}

async function allowed(
  bindings: PageRouteEnv,
  ctx: RouteContext,
  action: "teamspace.create" | "teamspace.join" | "teamspace.manage",
  resource: { kind: string; orgId: string; id?: string; projectId?: string },
): Promise<boolean> {
  if (notAPerson(ctx.actor)) return false;
  const { subjectId, subjectType } = ctx.actor;
  const context = await fetchAuthorizationContext(bindings.membership, subjectId, subjectType, ctx.orgId, ctx.requestId);
  if (!context.ok) return false;
  return (await authorizeViaPolicy(bindings.policy, subjectId, subjectType, action, resource, context.memberships, ctx.requestId)).allow;
}

/**
 * KR-20: positions as the caller counts them: the first keys of a list of the
 * teamspaces they may know of. Whoever manages every teamspace has them as
 * they are stored. `stored` turns one the caller sends into one to keep.
 */
function positionsFor(teamspaces: readonly Teamspace[], workspace: WorkspaceAccess, managesAll: boolean) {
  const known = teamspaces.filter((t) => managesAll || workspace.teamspaces?.has(t.projectId) || (t.access !== "private" && !t.archivedAt));
  const keys = managesAll ? known.map((t) => t.position) : firstKeys(known.length);
  const shown = new Map(known.map((t, i) => [t.projectId, keys[i]!]));
  return {
    of: (t: Teamspace) => shown.get(t.projectId) ?? keys[0] ?? t.position,
    stored(position: string, moved: Teamspace): string {
      if (managesAll) return position;
      const others = known.filter((t) => t.projectId !== moved.projectId);
      if (others.length === 0) return moved.position;
      const next = others.findIndex((t) => shown.get(t.projectId)! > position);
      const before = others[next === -1 ? others.length - 1 : next - 1]?.position ?? null;
      // Right after the one before it, or right before the first: no other has the key.
      const keys = teamspaces.filter((t) => t.projectId !== moved.projectId).map((t) => t.position).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (before !== null) return keyBetween(before, keys.find((key) => key > before) ?? null) ?? moved.position;
      const first = others[next]?.position ?? null;
      return keyBetween(first === null ? null : (keys.filter((key) => key < first).pop() ?? null), first) ?? moved.position;
    },
  };
}

function toPublicTeamspace(t: Teamspace, ctx: RouteContext, workspace: WorkspaceAccess, canManage: boolean, position: string): PublicTeamspace {
  let level: Level = sectionBase(workspace, t.projectId, t.access);
  const { agent } = ctx.actor;
  if (agent && atLeast(level, "edit")) level = agent.access === "write" ? "edit" : "view";
  return {
    id: teamspacePublicId(t.projectId),
    name: t.name,
    icon: t.icon,
    access: t.access,
    defaultRole: t.defaultRole,
    position,
    createdAt: t.createdAt.toISOString(),
    archivedAt: t.archivedAt ? t.archivedAt.toISOString() : null,
    joined: workspace.teamspaces?.has(t.projectId) ?? false,
    // No role gives comment on a whole teamspace.
    level: level === "comment" ? "view" : level,
    canManage,
  };
}

function eventFor(ctx: RouteContext, type: string, t: { projectId: string; name: string }, description: string, payload: Record<string, unknown>): AppendEventWithAuditInput {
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
      projectId: t.projectId,
      subjectKind: "teamspace",
      subjectId: t.projectId,
      subjectName: t.name,
      requestId: ctx.requestId,
      payload: { teamspaceId: teamspacePublicId(t.projectId), orgId: orgPublicId(ctx.orgId), ...payload },
    },
    audit: { id: crypto.randomUUID(), category: "teamspaces", description, projectId: t.projectId },
  };
}

/**
 * Who may open the teamspace's pages changed: the rooms of its pages ask
 * again and close for whoever lost access (KS-5). Last edited first, since
 * those are the ones people have open.
 */
async function recheckTeamspace(ctx: Pick<RouteContext, "env" | "requestId" | "execution">, db: D1Database, orgId: Uuid, projectId: string, rooms = RECHECK_MAX): Promise<void> {
  const pages = await createTeamspacesRepository(createSqlExecutor(db)).pageIds(orgId, projectId, rooms);
  if (!pages.ok) return;
  for (const id of pages.value) roomRecheck(ctx, orgPublicId(orgId), pagePublicId(id));
}

// ── GET /teamspaces ──────────────────────────────────────────

/**
 * The caller's teamspaces and, as a directory, the open and closed ones.
 * `?all=1` adds the private ones for who manages every teamspace (a workspace
 * owner or admin): their names and settings, never their pages. Archived ones
 * come only with `?archived=1`, to their people and to those managers.
 */
export async function handleListTeamspaces(ctx: RouteContext): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  const { orgId, requestId, actor } = ctx;
  const workspace = await workspaceAccess(bindings, actor, orgId, requestId);
  if (!workspace.member) return denied(requestId);
  // An agent confined to a page knows of nothing outside it.
  if (actor.agent?.rootPageId) return successResponse({ teamspaces: [] } satisfies ListTeamspacesResponse, requestId);

  const [listed, managesAll, mayCreate, settings] = await Promise.all([
    createTeamspacesRepository(createSqlExecutor(bindings.db)).list(orgId),
    mayManage(bindings, ctx, NO_TEAMSPACE),
    allowed(bindings, ctx, "teamspace.create", { kind: "teamspace", orgId }),
    createWorkspaceSettingsRepository(createSqlExecutor(bindings.db)).get(orgId),
  ]);
  if (!listed.ok) return unavailable(requestId);
  const params = new URL(ctx.request.url).searchParams;
  const all = managesAll && params.get("all") === "1";
  const archived = params.get("archived") === "1";
  const shown = listed.value.filter((t) => {
    const joined = workspace.teamspaces?.has(t.projectId) ?? false;
    if (t.archivedAt) return archived && (joined || managesAll) && (joined || t.access !== "private" || all);
    return joined || t.access !== "private" || all;
  });
  const positions = positionsFor(listed.value, workspace, managesAll);
  const data: ListTeamspacesResponse = {
    canCreate: mayCreate && settings.ok && (managesAll || settings.value.teamspaceCreation === "members"),
    teamspaces: shown.map((t) =>
      toPublicTeamspace(t, ctx, workspace, managesAll || (!notAPerson(actor) && workspace.teamspaces?.get(t.projectId) === "full"), positions.of(t)),
    ),
  };
  return successResponse(data, requestId);
}

// ── POST /teamspaces ─────────────────────────────────────────

interface Settings {
  name?: string;
  icon?: string | null;
  access?: Teamspace["access"];
  defaultRole?: Teamspace["defaultRole"];
  position?: string;
}

function readSettings(body: Record<string, unknown>, fields: Fields): Settings {
  const out: Settings = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length === 0 || name.length > TEAMSPACE_NAME_MAX) fields.name = [`Must be 1 to ${TEAMSPACE_NAME_MAX} characters`];
    else out.name = name;
  }
  if (body.icon !== undefined) {
    if (body.icon !== null && (typeof body.icon !== "string" || body.icon.length > ICON_MAX)) fields.icon = [`Must be a string of at most ${ICON_MAX} characters, or null`];
    else out.icon = body.icon || null;
  }
  if (body.access !== undefined) {
    if (!(TEAMSPACE_ACCESS as readonly unknown[]).includes(body.access)) fields.access = [`Must be one of: ${TEAMSPACE_ACCESS.join(", ")}`];
    else out.access = body.access as Teamspace["access"];
  }
  if (body.defaultRole !== undefined) {
    if (!(TEAMSPACE_DEFAULT_ROLES as readonly unknown[]).includes(body.defaultRole)) fields.defaultRole = [`Must be one of: ${TEAMSPACE_DEFAULT_ROLES.join(", ")}`];
    else out.defaultRole = body.defaultRole as Teamspace["defaultRole"];
  }
  if (body.position !== undefined) {
    // A key the index itself can place another after.
    if (typeof body.position !== "string" || body.position.length > 200 || keyBetween(body.position, null) === null) fields.position = ["Must be a fractional index"];
    else out.position = body.position;
  }
  return out;
}

const PROJECTS_ORIGIN = "https://projects.internal";

function actorHeaders(ctx: RouteContext): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-request-id": ctx.requestId,
    "x-actor-subject-id": ctx.actor.subjectId,
    "x-actor-subject-type": ctx.actor.subjectType,
  };
}

/** Gives the caller a role in the teamspace, through membership-worker's internal route. */
async function giveRole(bindings: PageRouteEnv, ctx: RouteContext, projectId: string, mode: "create" | "join", role: string): Promise<Response | null> {
  try {
    return await bindings.membership.fetch("https://membership.internal/v1/internal/membership/project-members", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-request-id": ctx.requestId, [INTERNAL_CALLER_HEADER]: "pages-worker" },
      body: JSON.stringify({ orgId: ctx.orgId, projectId, subjectId: ctx.actor.subjectId, role, mode }),
    });
  } catch {
    return null;
  }
}

export async function handleCreateTeamspace(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const projects = ctx.env.PROJECTS_WORKER;
  if (!projects) return unavailable(requestId);
  if (!(await allowed(bindings, ctx, "teamspace.create", { kind: "teamspace", orgId }))) return denied(requestId);
  // KT-5: the workspace may keep this to who manages every teamspace.
  const settings = await createWorkspaceSettingsRepository(createSqlExecutor(bindings.db)).get(orgId);
  if (!settings.ok) return unavailable(requestId);
  if (settings.value.teamspaceCreation === "admins" && !(await mayManage(bindings, ctx, NO_TEAMSPACE)))
    return turnedOff(requestId, "teamspaceCreation", "Only owners and admins create teamspaces in this workspace");

  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const fields: Fields = {};
  const { name, icon = null, access = "open", defaultRole = "project_builder" } = readSettings(body, fields);
  if (body.name === undefined) fields.name = ["Required"];
  if (Object.keys(fields).length > 0 || name === undefined) return validationError(requestId, fields);

  const repo = createTeamspacesRepository(createSqlExecutor(bindings.db));
  const listed = await repo.list(orgId);
  if (!listed.ok) return unavailable(requestId);

  // 1. The project, as the caller.
  const projectsUrl = `${PROJECTS_ORIGIN}/v1/organizations/${orgPublicId(orgId)}/projects`;
  let projectId: Uuid | null = null;
  try {
    const slug = `ts-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const response = await projects.fetch(projectsUrl, { method: "POST", headers: actorHeaders(ctx), body: JSON.stringify({ name: NAME_IN_PROJECTS, slug }) });
    if (response.ok) {
      const parsed = (await response.json()) as { data?: { project?: { id?: unknown } } };
      const id = parsed.data?.project?.id;
      projectId = typeof id === "string" ? parseTeamspacePublicId(id) : null;
    }
  } catch {
    projectId = null;
  }
  if (!projectId) return unavailable(requestId);

  // 2. Its owner, the caller. 3. Its settings, with their audit entry.
  const owner = await giveRole(bindings, ctx, projectId, "create", "project_admin");
  if (owner?.ok) {
    const last = listed.value[listed.value.length - 1];
    const created = await repo.create(
      { projectId, orgId, name, icon, access, defaultRole, position: keyAfter(last?.position ?? null), createdBy: effectiveActorId(ctx.actor), createdAt: new Date() },
      eventWithAuditStatements(eventFor(ctx, "teamspace.created", { projectId, name }, `Created the teamspace "${name}"`, { name, access, defaultRole })),
    );
    if (created.ok) return answer(ctx, created.value, 201);
  }
  // Without its settings the project is no teamspace: put it away.
  await projects
    .fetch(`${projectsUrl}/${teamspacePublicId(projectId)}`, { method: "DELETE", headers: actorHeaders(ctx) })
    .then((response) => response.body?.cancel())
    .catch(() => undefined);
  return unavailable(requestId);
}

/** The teamspace as the caller now stands in it (read afresh: this request may have changed that). */
async function answer(ctx: RouteContext, teamspace: Teamspace, status = 200): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  const [workspace, canManage, managesAll, listed] = await Promise.all([
    workspaceAccess(bindings, ctx.actor, ctx.orgId, ctx.requestId),
    mayManage(bindings, ctx, teamspace.projectId),
    mayManage(bindings, ctx, NO_TEAMSPACE),
    createTeamspacesRepository(createSqlExecutor(bindings.db)).list(ctx.orgId),
  ]);
  if (!listed.ok) return unavailable(ctx.requestId);
  const position = positionsFor(listed.value, workspace, managesAll).of(teamspace);
  return successResponse({ teamspace: toPublicTeamspace(teamspace, ctx, workspace, canManage, position) } satisfies TeamspaceResponse, ctx.requestId, status);
}

// ── PATCH /teamspaces/{prj}, archive, unarchive ──────────────

/** The teamspace, when the caller may manage it; otherwise 404, as when there is none. */
async function managed(ctx: RouteContext, projectId: Uuid): Promise<{ bindings: PageRouteEnv; teamspace: Teamspace } | Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await mayManage(bindings, ctx, projectId))) return denied(ctx.requestId);
  const found = await createTeamspacesRepository(createSqlExecutor(bindings.db)).get(ctx.orgId, projectId);
  if (!found.ok) return unavailable(ctx.requestId);
  return found.value ? { bindings, teamspace: found.value } : denied(ctx.requestId);
}

async function change(ctx: RouteContext, bindings: PageRouteEnv, before: Teamspace, changes: TeamspaceChanges, event: AppendEventWithAuditInput): Promise<Response> {
  const saved = await createTeamspacesRepository(createSqlExecutor(bindings.db)).update(ctx.orgId, before.projectId, changes, new Date(), eventWithAuditStatements(event));
  if (!saved.ok || !saved.value) return unavailable(ctx.requestId);
  if (saved.value.access !== before.access) await recheckTeamspace(ctx, bindings.db, ctx.orgId, before.projectId);
  return answer(ctx, saved.value);
}

export async function handleUpdateTeamspace(ctx: RouteContext, projectId: Uuid): Promise<Response> {
  const found = await managed(ctx, projectId);
  if (found instanceof Response) return found;
  const { bindings, teamspace } = found;
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const fields: Fields = {};
  const settings = readSettings(body, fields);
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);
  if (settings.position !== undefined) {
    const [workspace, managesAll, listed] = await Promise.all([
      workspaceAccess(bindings, ctx.actor, ctx.orgId, ctx.requestId),
      mayManage(bindings, ctx, NO_TEAMSPACE),
      createTeamspacesRepository(createSqlExecutor(bindings.db)).list(ctx.orgId),
    ]);
    if (!listed.ok) return unavailable(ctx.requestId);
    const positions = positionsFor(listed.value, workspace, managesAll);
    // Sent back as it was given, it stays where it is.
    settings.position = settings.position === positions.of(teamspace) ? teamspace.position : positions.stored(settings.position, teamspace);
  }
  const changed = (Object.keys(settings) as Array<keyof Settings>).filter((key) => settings[key] !== teamspace[key]);
  if (changed.length === 0) return answer(ctx, teamspace);
  const pick = (from: Settings) => Object.fromEntries(changed.map((key) => [key, from[key] ?? null]));
  const label = settings.name ?? teamspace.name;
  return change(
    ctx, bindings, teamspace, pick(settings) as TeamspaceChanges,
    eventFor(ctx, "teamspace.updated", { projectId, name: label }, `Changed the ${changed.join(", ").replace("defaultRole", "default role")} of the teamspace "${label}"`, { before: pick(teamspace), after: pick(settings) }),
  );
}

/** Archiving takes a teamspace out of the sidebar; its people still open its pages. */
function setArchived(archive: boolean) {
  return async (ctx: RouteContext, projectId: Uuid): Promise<Response> => {
    const found = await managed(ctx, projectId);
    if (found instanceof Response) return found;
    const { bindings, teamspace } = found;
    if ((teamspace.archivedAt !== null) === archive) return answer(ctx, teamspace);
    return change(
      ctx, bindings, teamspace, { archivedAt: archive ? new Date() : null },
      eventFor(ctx, archive ? "teamspace.archived" : "teamspace.unarchived", teamspace, `${archive ? "Archived" : "Brought back"} the teamspace "${teamspace.name}"`, {}),
    );
  };
}
export const handleArchiveTeamspace = setArchived(true);
export const handleUnarchiveTeamspace = setArchived(false);

// ── POST /teamspaces/{prj}/join ──────────────────────────────

export async function handleJoinTeamspace(ctx: RouteContext, projectId: Uuid): Promise<Response> {
  const { requestId, orgId } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await allowed(bindings, ctx, "teamspace.join", { kind: "teamspace", orgId }))) return denied(requestId);
  const found = await createTeamspacesRepository(createSqlExecutor(bindings.db)).get(orgId, projectId);
  if (!found.ok) return unavailable(requestId);
  const teamspace = found.value;
  if (!teamspace || teamspace.access === "private") return denied(requestId);
  if (teamspace.access !== "open") return errorResponse("conflict", "This teamspace is by invitation", 409, requestId, { reason: "not_open" });
  if (teamspace.archivedAt) return errorResponse("conflict", "The teamspace is archived", 409, requestId, { reason: "teamspace_archived" });
  const given = await giveRole(bindings, ctx, projectId, "join", teamspace.defaultRole);
  if (!given?.ok) return unavailable(requestId);
  await recheckTeamspace(ctx, bindings.db, orgId, projectId);
  return answer(ctx, teamspace);
}

// ── POST /v1/internal/pages/teamspaces/recheck ───────────────

export const INTERNAL_TEAMSPACES_RECHECK_PATH = "/v1/internal/pages/teamspaces/recheck";

/** Only membership-worker, over its binding (api-edge never forwards the caller header). */
export async function handleRecheckTeamspaces(request: Request, env: Env, requestId: string, execution?: ExecutionContext): Promise<Response> {
  if (new URL(request.url).hostname !== INTERNAL_HOST || request.headers.get(INTERNAL_CALLER_HEADER) !== "membership-worker") {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const body = await readSmallJsonObject(request, requestId);
  if (body instanceof Response) return body;
  const { orgId, projectIds } = body;
  // KT-4: the groups whose people changed, for the pages shared with them.
  const groupIds = body.groupIds ?? [];
  if (typeof orgId !== "string" || !isUuid(orgId) || !Array.isArray(projectIds) || projectIds.length > 100 || !projectIds.every((id) => typeof id === "string" && isUuid(id))) {
    return validationError(requestId, { body: ["orgId and at most 100 projectIds are required"] });
  }
  if (!Array.isArray(groupIds) || groupIds.length > 100 || !groupIds.every((id) => typeof id === "string" && /^grp_[0-9a-f]{32}$/.test(id))) {
    return validationError(requestId, { groupIds: ["At most 100 grp_ ids"] });
  }
  // KT-7: somebody who left the workspace. Being in it opened every page that is not in a closed or private teamspace.
  const { left } = body;
  if (left !== undefined && (typeof left !== "string" || !/^usr_[0-9a-f]{32}$/.test(left))) return validationError(requestId, { left: ["Must be a usr_ id"] });
  // KR-25: pages whose share with their email has just ended.
  const pageIds = body.pageIds ?? [];
  if (!Array.isArray(pageIds) || pageIds.length > 100 || !pageIds.every((id) => typeof id === "string" && isUuid(id))) {
    return validationError(requestId, { pageIds: ["At most 100 page ids"] });
  }
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const shared = await createSharingRepository(executor).pagesUnderGrants(orgId, [...(groupIds as string[]), ...(left ? [left] : [])], RECHECK_MAX, pageIds as string[]);
  const recent = left ? await createTeamspacesRepository(executor).recentPageIds(orgId, RECHECK_MAX) : null;
  for (const id of new Set([...(shared.ok ? shared.value : []), ...(recent?.ok ? recent.value : [])])) roomRecheck({ env, requestId, execution }, orgPublicId(asUuid(orgId)), pagePublicId(id));
  for (const projectId of projectIds as string[]) await recheckTeamspace({ env, requestId, execution }, env.PLATFORM_DB, asUuid(orgId), projectId, recheckBudget(projectIds.length));
  return successResponse({ ok: true }, requestId);
}
