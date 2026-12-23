// keeper-followup KX-6 (design §6): which Slack channel a teamspace's meeting
// notes, or those of a member's own recurring meeting, are posted to.
//
//   GET  /note-posts?teamspace=prj_… | ?series=…   the channel, and its log
//   PUT  /note-posts                               choose one, or none
//   POST /note-posts/wake                          meetings-worker: a post was queued
//
// A teamspace's is its managers' to choose, and its people's to see; a series
// is its member's alone. A person's act: never an agent's, nor an API key's.

import { SERIES_KEY_RE, type NotePostsResponse } from "@saas/contracts/note-posts";
import { SLACK_DESTINATION_ID_RE } from "@saas/contracts/slack";
import { createSqlExecutor } from "@saas/db/d1";
import { createNotePostsRepository, createSlackRepository, type NoteScope, type NotePostsRepository } from "@saas/db/databases";
import { createPagesRepository } from "@saas/db/pages";
import type { Uuid } from "@saas/db/ids";
import { atLeast, filterReadable, sectionAccess, workspaceAccess } from "../access.js";
import { denied, requireBindings, type PageRouteEnv } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId, parseTeamspacePublicId, teamspacePublicId } from "../ids.js";
import { wakeScheduler } from "../scheduler.js";
import { appendSlackEvent } from "../slack/events.js";
import { pausedFor, seenNow } from "../slack/notes.js";
import { mayManage } from "./teamspaces.js";
import { readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";
import { notAPerson } from "./sharing.js";

const LOG_MAX = 20;

function readScope(ctx: RouteContext, raw: { teamspace?: unknown; series?: unknown }): NoteScope | null {
  const { teamspace, series } = raw;
  if (typeof teamspace === "string" && series == null) {
    const id = parseTeamspacePublicId(teamspace);
    return id ? { scope: "teamspace", scopeId: id, owner: "" } : null;
  }
  return typeof series === "string" && teamspace == null && SERIES_KEY_RE.test(series) ? { scope: "series", scopeId: series, owner: ctx.actor.subjectId } : null;
}

/** Whether the caller may see it, and choose; null when they may know nothing of it. */
async function rights(ctx: RouteContext, bindings: PageRouteEnv, s: NoteScope): Promise<{ canEdit: boolean } | null> {
  if (notAPerson(ctx.actor)) return null;
  if (s.scope === "series") return (await workspaceAccess(bindings, ctx.actor, ctx.orgId, ctx.requestId)).member ? { canEdit: true } : null;
  if (await mayManage(bindings, ctx, s.scopeId as Uuid)) return { canEdit: true };
  const section = await sectionAccess(bindings, ctx.actor, ctx.orgId, s.scopeId as Uuid, ctx.requestId);
  return atLeast(section.level, "edit") ? { canEdit: false } : null;
}

async function answer(ctx: RouteContext, bindings: PageRouteEnv, repo: NotePostsRepository, s: NoteScope, canEdit: boolean): Promise<Response> {
  const rule = await repo.rule(ctx.orgId, s);
  const posts = rule ? await repo.log(ctx.orgId, rule.id, LOG_MAX) : [];
  const open = new Set(await filterReadable(bindings, ctx.actor, ctx.orgId, posts.map((p) => p.pageId), (id) => id, ctx.requestId));
  const executor = createSqlExecutor(bindings.db);
  const pages = createPagesRepository(executor);
  const destination = rule ? await createSlackRepository(executor).get(ctx.orgId, rule.destinationId) : null;
  const titles = new Map(await Promise.all([...open].map(async (id) => {
    const page = await pages.getPage(ctx.orgId, id as Uuid);
    return [id, page.ok ? page.value.title : ""] as const;
  })));
  const body: NotePostsResponse = {
    destinationId: rule?.destinationId ?? null,
    canEdit,
    paused: rule && destination ? await pausedFor(repo, rule, destination) : null,
    posts: posts.map((p) => ({ id: p.id, pageId: open.has(p.pageId) ? pagePublicId(p.pageId) : null, title: titles.get(p.pageId) ?? null, status: p.status, error: p.error, createdAt: p.createdAt, finishedAt: p.finishedAt })),
  };
  return successResponse(body, ctx.requestId);
}

export async function handleGetNotePosts(ctx: RouteContext): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  const query = new URL(ctx.request.url).searchParams;
  const scope = readScope(ctx, { teamspace: query.get("teamspace"), series: query.get("series") });
  if (!scope) return validationError(ctx.requestId, { teamspace: ["Give a teamspace or a series"] });
  const may = await rights(ctx, bindings, scope);
  if (!may) return denied(ctx.requestId);
  try {
    return await answer(ctx, bindings, createNotePostsRepository(createSqlExecutor(bindings.db)), scope, may.canEdit);
  } catch {
    return unavailable(ctx.requestId);
  }
}

export async function handlePutNotePosts(ctx: RouteContext): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const scope = readScope(ctx, body);
  if (!scope) return validationError(ctx.requestId, { teamspace: ["Give a teamspace or a series"] });
  const { destinationId } = body;
  if (destinationId !== null && (typeof destinationId !== "string" || !SLACK_DESTINATION_ID_RE.test(destinationId))) return validationError(ctx.requestId, { destinationId: ["Must be a Slack channel's id, or null"] });
  if (!(await rights(ctx, bindings, scope))?.canEdit) return denied(ctx.requestId);
  try {
    const executor = createSqlExecutor(bindings.db);
    const repo = createNotePostsRepository(executor);
    const channels = createSlackRepository(executor);
    const before = await repo.rule(ctx.orgId, scope);
    const at = new Date().toISOString();
    const by = { actorType: ctx.actor.subjectType, actorId: ctx.actor.subjectId, requestId: ctx.requestId };
    // A teamspace's channel is for the audit log; which series someone posts is their own.
    const about = scope.scope === "teamspace" ? { teamspaceId: teamspacePublicId(scope.scopeId) } : { teamspaceId: null };
    const what = scope.scope === "teamspace" ? "a teamspace's meeting notes" : "the notes of a recurring meeting";
    if (destinationId === null) {
      if (before) {
        await repo.deleteRule(ctx.orgId, before.id, at);
        const was = await channels.get(ctx.orgId, before.destinationId);
        await appendSlackEvent(executor, "slack.notes_stopped", was ?? { id: before.destinationId, orgId: ctx.orgId, name: "a removed channel" }, by, `Stopped posting ${what} to ${was?.name ?? "a removed channel"}`, about);
      }
    } else {
      const destination = await channels.get(ctx.orgId, destinationId);
      if (!destination) return validationError(ctx.requestId, { destinationId: ["Is not a Slack channel of this workspace"] });
      const paused = before?.destinationId === destinationId && (await pausedFor(repo, before, destination)) !== null;
      await repo.putRule({ ...scope, ...(await seenNow(repo, ctx.orgId, scope, destination)), id: before?.id ?? `nrl_${crypto.randomUUID().replace(/-/g, "")}`, orgId: ctx.orgId, destinationId, author: ctx.actor.subjectId }, at);
      if (paused || before?.destinationId !== destinationId) await appendSlackEvent(executor, "slack.notes_started", destination, by, `Started posting ${what} to ${destination.name}`, about);
    }
    return await answer(ctx, bindings, repo, scope, true);
  } catch {
    return unavailable(ctx.requestId);
  }
}

/** From meetings-worker over its binding, after it queued a post. It says nothing and gives nothing. */
export async function handleWakeNotePosts(ctx: RouteContext): Promise<Response> {
  if (ctx.request.headers.get("x-internal-caller") !== "meetings-worker") return denied(ctx.requestId);
  await wakeScheduler(ctx.env, ctx.orgId);
  return successResponse({ woken: true }, ctx.requestId);
}
