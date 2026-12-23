// keeper-sharing KS-7 (design §2, §2.2, §3): who may open a page, and the
// routes that change it.
//
//   GET    /pages/{id}/access              who has access and why (view; read and write as since KC-2)
//   PUT    /pages/{id}/grants              share with a member, an email, the workspace, an API key or a group (full)
//   DELETE /pages/{id}/grants/{grt}        unshare (full)
//   PUT    /pages/{id}/restriction         restrict: the restriction and a full grant to the caller (full)
//   DELETE /pages/{id}/restriction         inherit again (full)
//   POST   /pages/{id}/access/reclaim      an owner takes back an orphaned restricted page
//   GET    /restricted-pages               owners: restricted pages with no full holder left
//   GET    /shared                         pages granted to the caller whose parent they cannot open
//   GET    /guests · DELETE /guests/{email} owners and admins
//   GET    /v1/shared-with-me              not org-scoped: workspaces where the caller holds email grants
//
// Every change tells the rooms of the page and the pages under it to re-check
// their sockets (KS-5), so a lost grant closes a live editor within seconds.

import type {
  AccessRole,
  GetPageAccessResponse,
  GrantPrincipal,
  GuestsResponse,
  PublicAccessEntry,
  PutGrantResponse,
  RestrictedPagesResponse,
  SharedPagesResponse,
  SharedWithMeResponse,
} from "@saas/contracts/pages";
import { ACCESS_ROLES } from "@saas/contracts/pages";
import { isServicePrincipalSubjectId } from "@saas/contracts/service-principal";
import {
  buildIdempotencyKey,
  enqueueNotification,
} from "@saas/notifications-client";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import {
  createPagesRepository,
  createSharingRepository,
  createTeamspacesRepository,
  createPublicLinksRepository,
  createWorkspaceSettingsRepository,
  type ChainGrant,
  type Page,
} from "@saas/db/pages";
import {
  accessTo,
  atLeast,
  resolveAccess,
  sectionBase,
  workspaceAccess,
  type Level,
} from "../access.js";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { isInternalMcpRequest } from "./agent-connections.js";
import {
  denied,
  requireBindings,
  type ActorContext,
  type PageRouteEnv,
} from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import {
  grantPublicId,
  orgPublicId,
  pagePublicId,
  parseGrantPublicId,
  teamspacePublicId,
} from "../ids.js";
import { INTERNAL_CALLER, lookupUsers } from "../inbox-email.js";
import { fetchAuthorizationContext, lookupGroups } from "../membership-client.js";
import { toPublicPage } from "../present.js";
import { roomRecheck } from "../room-broadcast.js";
import {
  appendPageEvent,
  pageNotFound,
  readSmallJsonObject,
  unavailable,
  type RouteContext,
} from "./shared.js";
import { refusedBySetting } from "./workspace-settings.js";

const EMAIL_RE =
  /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const GROUP_ID_RE = /^grp_[0-9a-f]{32}$/;
/** Rooms re-checked after a change: the page and at most this many pages under it. */
const RECHECK_SUBTREE_MAX = 200;
const LIST_MAX = 200;

function isRole(value: unknown): value is AccessRole {
  return ACCESS_ROLES.includes(value as AccessRole);
}

/** The principal as stored: `usr_…`, `email:<lowercased>`, `workspace`, an API key's `sp_…`, or a group's `grp_…`. */
function storedPrincipal(p: GrantPrincipal): string {
  if ("userId" in p) return p.userId;
  if ("email" in p) return `email:${p.email}`;
  if ("serviceId" in p) return p.serviceId;
  if ("groupId" in p) return p.groupId;
  return "workspace";
}

function publicPrincipal(stored: string): GrantPrincipal {
  if (stored === "workspace") return { workspace: true };
  if (stored.startsWith("email:")) return { email: stored.slice(6) };
  if (stored.startsWith("grp_")) return { groupId: stored };
  if (isServicePrincipalSubjectId(stored)) return { serviceId: stored };
  return { userId: stored };
}

/** The principal's kind for an event: never a guest's address (design §6). */
function principalKind(p: GrantPrincipal): "member" | "guest" | "workspace" | "api_key" | "group" {
  if ("groupId" in p) return "group";
  if ("serviceId" in p) return "api_key";
  return "userId" in p ? "member" : "email" in p ? "guest" : "workspace";
}

/** Sharing is a person's act: never an agent connection or an API key. */
export function notAPerson(actor: ActorContext): boolean {
  return Boolean(actor.agent) || actor.subjectType !== "user";
}

/** Roles an agent may give through `share_page`: never full, which would let it hand out restriction and publishing. */
const AGENT_SHARE_ROLES: readonly AccessRole[] = ["view", "comment", "edit"];

/**
 * KS-8 (design §5): `share_page` is the one share an agent makes. It holds
 * only for a request that mcp-worker sent over its binding (`x-internal-caller:
 * mcp-worker` on the internal host; api-edge never forwards that header), on
 * a write connection, of a person who is a member of the workspace. Whether
 * that member holds full access on the page is the caller's next check.
 */
function isMcpShare(ctx: RouteContext): boolean {
  const { actor } = ctx;
  return (
    actor.agent?.access === "write" &&
    actor.subjectType === "user" &&
    isInternalMcpRequest(ctx.request, new URL(ctx.request.url))
  );
}

/** The actor without its agent connection: the member the connection acts for. */
function memberOf(actor: ActorContext): ActorContext {
  const member: ActorContext = { subjectId: actor.subjectId, subjectType: actor.subjectType };
  if (actor.email) member.email = actor.email;
  return member;
}

function toEntry(grant: ChainGrant): PublicAccessEntry {
  return {
    grantId: grantPublicId(grant.id),
    principal: publicPrincipal(grant.principal),
    role: grant.role,
    from: pagePublicId(grant.pageId),
    fromTitle: grant.pageTitle,
    inherited: grant.depth > 0,
  };
}

/** True when `userId` is a member of the workspace (membership-worker says so). */
export async function isMember(
  bindings: PageRouteEnv,
  userId: string,
  orgId: Uuid,
  requestId: string,
): Promise<boolean> {
  const context = await fetchAuthorizationContext(
    bindings.membership,
    userId,
    "user",
    orgId,
    requestId,
  );
  return (
    context.ok &&
    context.memberships.some(
      (m) => m.scope.orgId === orgId || m.scope.orgId === orgPublicId(orgId),
    )
  );
}

/** Tells the rooms of the page and the pages under it to re-check their sockets. */
export async function recheckRooms(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  pageId: Uuid,
): Promise<void> {
  if (!ctx.env.SYNC_WORKER) return;
  try {
    const rows = (
      await createSqlExecutor(bindings.db).execute<Record<string, unknown>>(
        `WITH RECURSIVE sub(id) AS (
           SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2
           UNION
           SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1
         )
         SELECT id FROM sub LIMIT ${RECHECK_SUBTREE_MAX}`,
        [ctx.orgId, pageId],
      )
    ).rows;
    for (const row of rows)
      roomRecheck(ctx, orgPublicId(ctx.orgId), pagePublicId(String(row.id)));
  } catch {
    // The rooms re-check on their own every five minutes.
  }
}

/** Loads the page as the caller and checks they hold `minimum`; a Response otherwise. */
export async function pageAt(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  pageId: Uuid,
  minimum: Level,
): Promise<{ page: Page; level: Level } | Response> {
  const { requestId, orgId, actor } = ctx;
  const level = await accessTo(bindings, actor, orgId, pageId, requestId);
  if (!atLeast(level, minimum === "none" ? "view" : minimum)) {
    // Below view: not found. At view but short of the action: not found too (the baseline hides it).
    return denied(requestId);
  }
  const repo = createPagesRepository(createSqlExecutor(bindings.db));
  if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId)))
    return denied(requestId);
  const page = await repo.getPage(orgId, pageId);
  if (!page.ok)
    return page.error.kind === "not_found"
      ? pageNotFound(requestId)
      : unavailable(requestId);
  return { page: page.value, level };
}

function keepsHolder(requestId: string): Response {
  return errorResponse("conflict", "A restricted page keeps someone with full access", 409, requestId);
}

// ── GET /pages/{id}/access ───────────────────────────────────

export async function handleGetPageAccess(
  ctx: RouteContext,
  pageId: Uuid,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const at = await pageAt(ctx, bindings, pageId, "view");
  if (at instanceof Response) return at;
  const [chain, settings, published] = await Promise.all([
    createSharingRepository(createSqlExecutor(bindings.db)).chain(orgId, pageId),
    createWorkspaceSettingsRepository(createSqlExecutor(bindings.db)).get(orgId),
    createPublicLinksRepository(createSqlExecutor(bindings.db)).isPublished(orgId, pageId),
  ]);
  if (!chain.ok) return unavailable(requestId);
  // (review) Grants on an ancestor the caller cannot open stay unnamed: a
  // guest of a sub-page learns neither the page above nor who holds it. Only
  // the workspace's own entry is kept, without the page's title.
  const sources = [...new Set([...chain.value.grants.map((g) => g.pageId), ...(chain.value.restrictedAt ? [chain.value.restrictedAt.pageId] : [])])];
  const levels = await resolveAccess(bindings, actor, orgId, sources, requestId);
  const opens = (id: string) => id === pageId || atLeast(levels.get(id) ?? "none", "view");
  // KS-6 (review M3): a guest sees no other guest's address.
  const own = actor.email ? `email:${actor.email}` : null;
  const member = (await workspaceAccess(bindings, actor, orgId, requestId)).member;
  const entries = chain.value.grants
    .filter((g) => member || !g.principal.startsWith("email:") || g.principal === own)
    .filter((g) => opens(g.pageId) || g.principal === "workspace")
    .map((g) => (opens(g.pageId) ? toEntry(g) : { ...toEntry(g), fromTitle: "" }));
  const agentMayWrite = !actor.agent || actor.agent.access === "write";
  const body: GetPageAccessResponse = {
    read: true,
    // The room's question since KC-2: may this person's edits be kept?
    write: atLeast(at.level, "edit") && agentMayWrite && !at.page.trashedAt,
    level: at.level,
    canShare: at.level === "full" && !actor.agent,
    restricted: chain.value.restrictedAt
      ? {
          pageId: pagePublicId(chain.value.restrictedAt.pageId),
          title: opens(chain.value.restrictedAt.pageId) ? chain.value.restrictedAt.title : "",
          inherited: chain.value.restrictedAt.depth > 0,
        }
      : null,
    entries,
    // KG-33. Not for an agent, which is told nothing of what is above its root page.
    ...(actor.agent
      ? {}
      : {
          ...(published.ok ? { published: published.value } : {}),
          place: { parentId: at.page.parentId ? pagePublicId(at.page.parentId) : null, teamspaceId: at.page.teamspaceId ? teamspacePublicId(at.page.teamspaceId) : null },
        }),
    ...(settings.ok ? { allowed: { guests: settings.value.guestsAllowed, publish: settings.value.publishAllowed, export: settings.value.exportAllowed } } : {}),
  };
  return successResponse(body, requestId);
}

// ── PUT /pages/{id}/grants ───────────────────────────────────

const PRINCIPAL_SHAPES = "Must be { userId }, { email }, { workspace: true }, { serviceId } or { groupId }";

function readPrincipal(raw: unknown): GrantPrincipal | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return PRINCIPAL_SHAPES;
  const p = raw as Record<string, unknown>;
  const keys = Object.keys(p);
  if (keys.length !== 1)
    return "Must name exactly one of userId, email, workspace, serviceId, groupId";
  if (typeof p.userId === "string")
    return USER_ID_RE.test(p.userId)
      ? { userId: p.userId }
      : "userId must be usr_<32 hex>";
  if (typeof p.email === "string") {
    const email = p.email.trim().toLowerCase();
    return email.length <= 254 && EMAIL_RE.test(email)
      ? { email }
      : "email must be an email address";
  }
  if (p.workspace === true) return { workspace: true };
  if (typeof p.serviceId === "string")
    return isServicePrincipalSubjectId(p.serviceId)
      ? { serviceId: p.serviceId }
      : "serviceId must be sp_<32 hex>";
  if (typeof p.groupId === "string")
    return GROUP_ID_RE.test(p.groupId)
      ? { groupId: p.groupId }
      : "groupId must be grp_<32 hex>";
  return PRINCIPAL_SHAPES;
}

/** True when the principal holds `role` or more on the page itself already. */
async function hasAtLeast(executor: SqlExecutor, orgId: Uuid, pageId: Uuid, principal: string, role: AccessRole): Promise<boolean> {
  const chain = await createSharingRepository(executor).chain(orgId, pageId);
  return chain.ok && chain.value.grants.some((g) => g.depth === 0 && g.principal === principal && atLeast(g.role, role));
}

export async function handlePutGrant(
  ctx: RouteContext,
  pageId: Uuid,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  // KS-8: an agent shares only through mcp-worker's share_page (isMcpShare);
  // API keys never, and agents never restrict, unshare or publish.
  const viaMcp = Boolean(actor.agent) && isMcpShare(ctx);
  if (notAPerson(actor) && !viaMcp) return denied(requestId);

  const principal = readPrincipal(body.principal);
  const fields: Record<string, string[]> = {};
  if (typeof principal === "string") fields.principal = [principal];
  if (!isRole(body.role))
    fields.role = [`Must be one of ${ACCESS_ROLES.join(", ")}`];
  if (body.onlyRaise !== undefined && typeof body.onlyRaise !== "boolean") fields.onlyRaise = ["Must be a boolean"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const p = principal as GrantPrincipal;
  const role = body.role as AccessRole;
  // KU-2: full is a person's: it shares, restricts and purges.
  if ("serviceId" in p && role === "full")
    return validationError(requestId, { role: ["An API key can have view, comment or edit"] });

  let at: { page: Page; level: Level } | Response;
  if (viaMcp) {
    // share_page names a person (a member or an email), never the workspace
    // or a group: a workspace grant on a restricted page opens it to everyone.
    if ("workspace" in p || "serviceId" in p || "groupId" in p || !AGENT_SHARE_ROLES.includes(role)) return denied(requestId);
    // The connection's own scope (its root, its write cap) at edit…
    at = await pageAt(ctx, bindings, pageId, "edit");
    if (at instanceof Response) return at;
    // …and its member, as a member, at full on the page: the access function decides.
    const member = memberOf(actor);
    if (!(await workspaceAccess(bindings, member, orgId, requestId)).member) return denied(requestId);
    if ((await accessTo(bindings, member, orgId, pageId, requestId)) !== "full") return denied(requestId);
    // An agent adds or raises a grant; it never lowers someone who holds full there.
    const chain = await createSharingRepository(createSqlExecutor(bindings.db)).chain(orgId, pageId);
    if (!chain.ok) return unavailable(requestId);
    const stored = storedPrincipal(p);
    if (chain.value.grants.some((g) => g.depth === 0 && g.principal === stored && g.role === "full")) return denied(requestId);
  } else {
    at = await pageAt(ctx, bindings, pageId, "full");
    if (at instanceof Response) return at;
  }
  if (at.page.trashedAt)
    return errorResponse(
      "conflict",
      "The page is in the trash",
      409,
      requestId,
    );
  // A member grant is for a member: it matches only while they are one.
  if (
    "userId" in p &&
    !(await isMember(bindings, p.userId, orgId, requestId))
  ) {
    return validationError(requestId, {
      principal: ["Is not a member of this workspace; share by email instead"],
    });
  }
  // A revoked key has no role left; a project's key has none on pages.
  if (
    "serviceId" in p &&
    !(await workspaceAccess(bindings, { subjectId: p.serviceId, subjectType: "service_principal" }, orgId, requestId)).member
  ) {
    return validationError(requestId, { principal: ["Is not an API key of this workspace"] });
  }
  if ("groupId" in p) {
    const found = await lookupGroups(bindings.membership, orgId, [p.groupId], requestId);
    if (!found) return unavailable(requestId);
    if (!found.some((g) => g.id === p.groupId)) return validationError(requestId, { principal: ["Is not a group of this workspace"] });
  }

  const executor = createSqlExecutor(bindings.db);
  // KT-5: with guests turned off nobody outside gets in, or gets more. A guest
  // the page already has can still be given less.
  if ("email" in p) {
    const refused = await refusedBySetting(executor, ctx, "guestsAllowed");
    if (refused && !(refused.status === 403 && (await hasAtLeast(executor, orgId, pageId, storedPrincipal(p), role)))) return refused;
  }
  const now = new Date();
  const written = await createSharingRepository(executor).putGrant({
    id: crypto.randomUUID(),
    orgId,
    pageId,
    principal: storedPrincipal(p),
    role,
    actor: actor.subjectId,
    at: now,
    ...(body.onlyRaise === true ? { onlyRaise: true } : {}),
  });
  // Turned off since it was checked above.
  if (!written.ok && written.error.kind === "conflict" && "email" in p) {
    const refused = await refusedBySetting(executor, ctx, "guestsAllowed");
    if (refused) return refused;
  }
  if (!written.ok)
    return written.error.kind === "not_found"
      ? pageNotFound(requestId)
      : written.error.kind === "conflict"
        ? keepsHolder(requestId)
        : unavailable(requestId);
  // KX-4: they had as much already: nothing changed, so nothing is said or sent.
  if (body.onlyRaise === true && written.value.updatedAt.getTime() !== now.getTime()) {
    return successResponse({ grant: { ...toEntry({ ...written.value, depth: 0, pageTitle: at.page.title }) } } satisfies PutGrantResponse, requestId, 200);
  }
  await appendPageEvent(
    executor,
    ctx,
    "page.shared",
    at.page,
    `Shared ${at.page.title || "Untitled"}`,
    { principal: principalKind(p), role },
  );
  await recheckRooms(ctx, bindings, pageId);

  const response: PutGrantResponse = {
    grant: {
      ...toEntry({ ...written.value, depth: 0, pageTitle: at.page.title }),
    },
  };
  if ("email" in p) {
    const link = shareLink(ctx, at.page);
    if (ctx.env.DEBUG_DELIVERY === "true" || ctx.env.DEBUG_DELIVERY === "1")
      response.inviteLink = link;
    else sendShared(ctx, p.email, at.page, role, link, written.value.id);
  }
  return successResponse(response, requestId, 200);
}

/** `<APP_ORIGIN>/shared/<org>/<page>`: the app finds the workspace from shared-with-me. */
function shareLink(ctx: RouteContext, page: Page): string {
  const origin = (ctx.env.APP_ORIGIN ?? "").replace(/\/+$/, "");
  return `${origin}/shared/${orgPublicId(ctx.orgId)}/${pagePublicId(page.id)}`;
}

function sendShared(
  ctx: RouteContext,
  email: string,
  page: Page,
  role: AccessRole,
  link: string,
  grantId: string,
): void {
  if (!ctx.env.NOTIFICATIONS_WORKER) return;
  const sent = (async () => {
    const people = await lookupUsers(
      ctx.env,
      [ctx.actor.subjectId],
      ctx.requestId,
    );
    const actorName = people.get(ctx.actor.subjectId)?.name ?? "";
    await enqueueNotification(
      ctx.env,
      {
        internalActor: INTERNAL_CALLER,
        actorSubjectType: ctx.actor.subjectType,
        actorSubjectId: ctx.actor.subjectId,
        requestId: ctx.requestId,
      },
      {
        orgId: ctx.orgId,
        category: "product",
        templateKey: "page.shared",
        templateData: {
          pageTitle: page.title || "Untitled",
          kind: role,
          link,
          actorName,
        },
        recipient: { channel: "email", address: email },
        idempotencyKey: buildIdempotencyKey(
          "page.shared",
          `${grantId}:${role}`,
        ),
      },
    );
  })().catch(() => undefined);
  if (ctx.execution) ctx.execution.waitUntil(sent);
}

// ── DELETE /pages/{id}/grants/{grt} ──────────────────────────

export async function handleDeleteGrant(
  ctx: RouteContext,
  pageId: Uuid,
  grantPublic: string,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor)) return denied(requestId);
  const at = await pageAt(ctx, bindings, pageId, "full");
  if (at instanceof Response) return at;
  const grantId = parseGrantPublicId(grantPublic);
  if (!grantId) return pageNotFound(requestId);
  const executor = createSqlExecutor(bindings.db);
  const sharing = createSharingRepository(executor);
  const grant = await sharing.getGrant(orgId, grantId);
  if (!grant.ok) return unavailable(requestId);
  if (!grant.value || grant.value.pageId !== pageId)
    return pageNotFound(requestId);
  // A restricted page keeps a member holding full access: the statement
  // itself refuses to remove the last one (so two at once cannot both pass).
  const removed = await sharing.deleteGrant(orgId, grantId);
  if (!removed.ok)
    return removed.error.kind === "conflict" ? keepsHolder(requestId) : unavailable(requestId);
  await appendPageEvent(
    executor,
    ctx,
    "page.unshared",
    at.page,
    `Unshared ${at.page.title || "Untitled"}`,
    { principal: principalKind(publicPrincipal(grant.value.principal)), role: grant.value.role },
  );
  await recheckRooms(ctx, bindings, pageId);
  return successResponse(
    { grantId: grantPublic, removed: removed.value },
    requestId,
  );
}

// ── PUT / DELETE /pages/{id}/restriction ─────────────────────

export async function handlePutRestriction(
  ctx: RouteContext,
  pageId: Uuid,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor)) return denied(requestId);
  const at = await pageAt(ctx, bindings, pageId, "full");
  if (at instanceof Response) return at;
  // (review) A guest's full grant there is by email; the restricter's grant is
  // a member's, so a guest restricting would lock the workspace out.
  if (!(await workspaceAccess(bindings, actor, orgId, requestId)).member)
    return errorResponse("forbidden", "Only members of the workspace can restrict a page", 403, requestId);
  if (at.page.kind === "row")
    return validationError(requestId, {
      page: ["A database row cannot be restricted; restrict its database"],
    });
  if (at.page.trashedAt)
    return errorResponse(
      "conflict",
      "The page is in the trash",
      409,
      requestId,
    );
  const executor = createSqlExecutor(bindings.db);
  const done = await createSharingRepository(executor).restrict({
    orgId,
    pageId,
    actor: actor.subjectId,
    grantId: crypto.randomUUID(),
    at: new Date(),
  });
  if (!done.ok) return unavailable(requestId);
  await appendPageEvent(
    executor,
    ctx,
    "page.restricted",
    at.page,
    `Restricted ${at.page.title || "Untitled"}`,
    {},
  );
  await recheckRooms(ctx, bindings, pageId);
  return successResponse(
    { pageId: pagePublicId(pageId), restricted: true },
    requestId,
  );
}

export async function handleDeleteRestriction(
  ctx: RouteContext,
  pageId: Uuid,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor)) return denied(requestId);
  const at = await pageAt(ctx, bindings, pageId, "full");
  if (at instanceof Response) return at;
  const executor = createSqlExecutor(bindings.db);
  const done = await createSharingRepository(executor).unrestrict(
    orgId,
    pageId,
  );
  if (!done.ok) return unavailable(requestId);
  await appendPageEvent(
    executor,
    ctx,
    "page.unrestricted",
    at.page,
    `Opened ${at.page.title || "Untitled"} to the workspace`,
    {},
  );
  await recheckRooms(ctx, bindings, pageId);
  return successResponse(
    { pageId: pagePublicId(pageId), restricted: false },
    requestId,
  );
}

// ── Orphaned restricted pages ────────────────────────────────

/** KT-2: the caller's base level by section, before any grant; null when the teamspaces cannot be read. */
async function sectionBases(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  requestId: string,
): Promise<((teamspaceId: string | null) => Level) | null> {
  const [workspace, listed] = await Promise.all([
    workspaceAccess(bindings, actor, orgId, requestId),
    createTeamspacesRepository(createSqlExecutor(bindings.db)).list(orgId),
  ]);
  if (!listed.ok) return null;
  const access = new Map(listed.value.map((t) => [t.projectId, t.access]));
  return (id) => sectionBase(workspace, id, id === null ? null : (access.get(id) ?? null));
}

/** Restricted pages whose every full holder has left the workspace, and no group with people in it holds full (KT-4). */
async function orphanedRestricted(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  requestId: string,
  pageId?: Uuid,
) {
  const listed = await createSharingRepository(
    createSqlExecutor(bindings.db),
  ).restrictedPagesWithFullHolders(orgId, pageId ? 1 : LIST_MAX, pageId);
  if (!listed.ok) return null;
  const memberCache = new Map<string, Promise<boolean>>();
  const member = (id: string) => {
    let p = memberCache.get(id);
    if (!p) memberCache.set(id, (p = isMember(bindings, id, orgId, requestId)));
    return p;
  };
  // KT-2: an owner of the workspace does not see into a teamspace they are not
  // in, so its pages are neither named nor reclaimed by them; joining it (an
  // audited change) is how they get there.
  const bases = await sectionBases(bindings, actor, orgId, requestId);
  if (!bases) return null;
  const isGroup = (id: string) => id.startsWith("grp_");
  const groups = await lookupGroups(bindings.membership, orgId, [...new Set(listed.value.flatMap((p) => p.holders.filter(isGroup)))], requestId);
  if (!groups) return null;
  const peopled = new Set(groups.filter((g) => g.memberCount > 0).map((g) => g.id));
  const pages = createPagesRepository(createSqlExecutor(bindings.db));
  const out: Array<{ pageId: string; title: string }> = [];
  for (const page of listed.value) {
    const row = await pages.getPage(orgId, page.pageId as Uuid);
    if (!row.ok || !atLeast(bases(row.value.teamspaceId), "view")) continue;
    const held = await Promise.all(page.holders.map((id) => (isGroup(id) ? peopled.has(id) : member(id))));
    if (!held.some(Boolean))
      out.push({ pageId: page.pageId, title: page.title });
  }
  return out;
}

async function requireOwner(
  ctx: RouteContext,
  bindings: PageRouteEnv,
): Promise<boolean> {
  // An owner or admin: the workspace's full level (page.purge), never an agent.
  if (ctx.actor.agent) return false;
  return (
    (await workspaceAccess(bindings, ctx.actor, ctx.orgId, ctx.requestId))
      .level === "full"
  );
}

export async function handleListRestrictedPages(
  ctx: RouteContext,
): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await requireOwner(ctx, bindings))) return denied(ctx.requestId);
  const pages = await orphanedRestricted(bindings, ctx.actor, ctx.orgId, ctx.requestId);
  if (!pages) return unavailable(ctx.requestId);
  const body: RestrictedPagesResponse = {
    pages: pages.map((p) => ({ id: pagePublicId(p.pageId), title: p.title })),
  };
  return successResponse(body, ctx.requestId);
}

export async function handleReclaim(
  ctx: RouteContext,
  pageId: Uuid,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor) || !(await requireOwner(ctx, bindings))) return denied(requestId);
  // (review) This page alone, not a place in a list that stops at LIST_MAX.
  const orphans = await orphanedRestricted(bindings, actor, orgId, requestId, pageId);
  if (!orphans) return unavailable(requestId);
  if (!orphans.some((p) => p.pageId === pageId)) return pageNotFound(requestId);
  const executor = createSqlExecutor(bindings.db);
  const page = await createPagesRepository(executor).getPage(orgId, pageId);
  if (!page.ok)
    return page.error.kind === "not_found"
      ? pageNotFound(requestId)
      : unavailable(requestId);
  const written = await createSharingRepository(executor).putGrant({
    id: crypto.randomUUID(),
    orgId,
    pageId,
    principal: actor.subjectId,
    role: "full",
    actor: actor.subjectId,
    at: new Date(),
  });
  if (!written.ok) return unavailable(requestId);
  await appendPageEvent(
    executor,
    ctx,
    "page.access.reclaimed",
    page.value,
    `Reclaimed ${page.value.title || "Untitled"}`,
    {},
  );
  await recheckRooms(ctx, bindings, pageId);
  return successResponse(
    { pageId: pagePublicId(pageId), reclaimed: true },
    requestId,
  );
}

// ── GET /shared ──────────────────────────────────────────────

/** The caller's own principals: their member id, their groups (KT-4), and their email as a guest. */
function principalsOf(actor: ActorContext, groups: ReadonlySet<string> | undefined): string[] {
  const out = [actor.subjectId, ...(groups ?? [])];
  if (actor.email && actor.subjectType === "user")
    out.push(`email:${actor.email}`);
  return out;
}

export async function handleListShared(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.agent) return denied(requestId);
  const executor = createSqlExecutor(bindings.db);
  const granted = await createSharingRepository(executor).grantedPages(
    orgId,
    principalsOf(actor, (await workspaceAccess(bindings, actor, orgId, requestId)).groups),
    LIST_MAX,
  );
  if (!granted.ok) return unavailable(requestId);
  // Pages the caller can open whose parent they cannot: the tops of what was
  // shared. A member sees the top level in their tree already, except in a
  // teamspace they are not in (KT-2).
  const ids = granted.value.map((g) => g.pageId);
  const parents = granted.value
    .map((g) => g.parentId)
    .filter((p): p is string => p !== null);
  const [levels, bases] = await Promise.all([
    resolveAccess(bindings, actor, orgId, [...ids, ...parents], requestId),
    sectionBases(bindings, actor, orgId, requestId),
  ]);
  if (!bases) return unavailable(requestId);
  const tops = granted.value.filter(
    (g) =>
      atLeast(levels.get(g.pageId) ?? "none", "view") &&
      (g.parentId === null
        ? !atLeast(bases(g.teamspaceId), "view")
        : !atLeast(levels.get(g.parentId) ?? "none", "view")),
  );
  const repo = createPagesRepository(executor);
  const pages = [];
  for (const g of tops) {
    const page = await repo.getPage(orgId, g.pageId as Uuid);
    if (page.ok) pages.push(toPublicPage(page.value));
  }
  const body: SharedPagesResponse = { pages };
  return successResponse(body, requestId);
}

// ── Guests ───────────────────────────────────────────────────

export async function handleListGuests(ctx: RouteContext): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await requireOwner(ctx, bindings))) return denied(ctx.requestId);
  const guests = await createSharingRepository(
    createSqlExecutor(bindings.db),
  ).guests(ctx.orgId);
  if (!guests.ok) return unavailable(ctx.requestId);
  const body: GuestsResponse = { guests: guests.value };
  return successResponse(body, ctx.requestId);
}

export async function handleRemoveGuest(
  ctx: RouteContext,
  rawEmail: string,
): Promise<Response> {
  const { requestId, orgId } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await requireOwner(ctx, bindings))) return denied(requestId);
  let email: string;
  try {
    email = decodeURIComponent(rawEmail).trim().toLowerCase();
  } catch {
    return pageNotFound(requestId);
  }
  if (!EMAIL_RE.test(email))
    return validationError(requestId, { email: ["Must be an email address"] });
  const executor = createSqlExecutor(bindings.db);
  const sharing = createSharingRepository(executor);
  const removed = await sharing.removeGuest(orgId, email);
  if (!removed.ok) return unavailable(requestId);
  // Every page they lost: its event (the kind, never the address) and its rooms.
  const repo = createPagesRepository(executor);
  for (const id of new Set(removed.value)) {
    const page = await repo.getPage(orgId, id as Uuid);
    if (page.ok)
      await appendPageEvent(executor, ctx, "page.unshared", page.value, `Removed a guest from ${page.value.title || "Untitled"}`, { principal: "guest" });
    await recheckRooms(ctx, bindings, id as Uuid);
  }
  return successResponse({ email, removedGrants: removed.value.length }, requestId);
}

// ── GET /v1/shared-with-me ───────────────────────────────────

/** The workspace's name and slug from membership-worker's internal summary route. */
async function workspaceSummary(
  ctx: Omit<RouteContext, "orgId">,
  orgId: string,
): Promise<{ name: string; slug: string } | null> {
  const membership = ctx.env.MEMBERSHIP_WORKER;
  if (!membership) return null;
  try {
    const response = await membership.fetch(
      `https://membership.internal/v1/internal/membership/organizations/${orgPublicId(orgId)}/summary`,
      {
        method: "GET",
        headers: {
          "x-internal-caller": INTERNAL_CALLER,
          "x-request-id": ctx.requestId,
        },
      },
    );
    if (!response.ok) return null;
    const parsed = (await response.json()) as {
      data?: { organization?: { name?: string; slug?: string } };
    };
    const org = parsed.data?.organization;
    return org?.name && org.slug ? { name: org.name, slug: org.slug } : null;
  } catch {
    return null;
  }
}

export async function handleSharedWithMe(
  ctx: Omit<RouteContext, "orgId">,
): Promise<Response> {
  const { requestId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.agent || actor.subjectType !== "user" || !actor.email)
    return successResponse(
      { workspaces: [] } satisfies SharedWithMeResponse,
      requestId,
    );
  const granted = await createSharingRepository(
    createSqlExecutor(bindings.db),
  ).grantedPages(null, [`email:${actor.email}`], LIST_MAX);
  if (!granted.ok) return unavailable(requestId);
  const byOrg = new Map<string, typeof granted.value>();
  for (const g of granted.value)
    byOrg.set(g.orgId, [...(byOrg.get(g.orgId) ?? []), g]);
  const workspaces: SharedWithMeResponse["workspaces"] = [];
  for (const [orgId, pages] of byOrg) {
    const parents = pages
      .map((g) => g.parentId)
      .filter((p): p is string => p !== null);
    const levels = await resolveAccess(
      bindings,
      actor,
      orgId as Uuid,
      [...pages.map((g) => g.pageId), ...parents],
      requestId,
    );
    const tops = pages.filter(
      (g) =>
        atLeast(levels.get(g.pageId) ?? "none", "view") &&
        (g.parentId === null ||
          !atLeast(levels.get(g.parentId) ?? "none", "view")),
    );
    if (tops.length === 0) continue;
    const summary = await workspaceSummary(ctx, orgId);
    if (!summary) continue;
    workspaces.push({
      orgId: orgPublicId(orgId),
      name: summary.name,
      slug: summary.slug,
      pages: tops.map((g) => ({
        id: pagePublicId(g.pageId),
        title: g.title,
        icon: g.icon,
        role: (levels.get(g.pageId) ?? "view") as AccessRole,
      })),
    });
  }
  return successResponse(
    { workspaces } satisfies SharedWithMeResponse,
    requestId,
  );
}
