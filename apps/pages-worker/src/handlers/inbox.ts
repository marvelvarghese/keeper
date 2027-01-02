// Keeper's own inbox (keeper-collab KC-9, design §7).
//
//   GET   /v1/organizations/{org}/inbox?filter=unread|all|archived&cursor=   own items, unreadCount
//   PATCH /v1/organizations/{org}/inbox/{inb}   { read?, archived? }          own only
//   POST  /v1/organizations/{org}/inbox/read-all
//
// Who gets an item:
//   mention  a member newly mentioned in a block of a page (written in the
//            merge's batch, at most once per person, block and day)
//   comment  a member mentioned in a comment
//   reply    an earlier participant of a thread that gets a reply
//   notes    whoever recorded a meeting whose notes wrote themselves (KG-34;
//            meetings-worker writes it in the batch that finishes them)
// Never the actor, and never someone who cannot read the page at that moment
// (asked of the policy engine as that person). An agent has no inbox.

import type { PublicInboxItem } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { createCommentsRepository, createInboxRepository, type InboxFilter, type InboxItem, type NewInboxItem } from "@saas/db/pages";
import type { SqlExecutor } from "@saas/db/d1";
import { effectiveActorId, effectiveActorType } from "../agent-scope.js";
import { isAllowed, requireBindings, type ActorContext, type PageRouteEnv } from "../authz.js";
import { atLeast, filterReadable, resolveAccess } from "../access.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { commentPublicId, pagePublicId, parseOrgPublicId } from "../ids.js";
import { decodeTimeCursor, encodeTimeCursor } from "../pagination.js";
import { readSmallJsonObject, unavailable, withDatabase, type RouteContext } from "./shared.js";
import { emailInboxItems } from "../inbox-email.js";

const INBOX_PAGE_SIZE = 50;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const MENTION_IN_BODY_RE = /@\[(usr_[0-9a-f]{32})\]/g;
/** At most this many people are told of one comment, or asked about by one write. */
const MAX_COMMENT_RECIPIENTS = 50;
const MAX_RECIPIENTS = 50;

export function inboxItemPublicId(uuid: string): string {
  return `inb_${uuid.replace(/-/g, "")}`;
}

function parseInboxItemId(publicId: string): string | null {
  const m = /^inb_([0-9a-f]{32})$/.exec(publicId);
  if (!m) return null;
  const h = m[1]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Those of `userIds` who are people, not the actor, and may read the page. */
async function readers(
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  pageId: Uuid,
  requestId: string,
  userIds: string[],
): Promise<string[]> {
  // An agent never notifies the person it acts for, nor anyone it names as itself.
  const me = new Set([effectiveActorId(actor), actor.subjectId]);
  // At most 50 people are asked about, so one write cannot fan out policy calls (KC-9 review).
  const candidates = [...new Set(userIds)].filter((u) => USER_ID_RE.test(u) && !me.has(u)).slice(0, MAX_RECIPIENTS);
  const checks = await Promise.all(
    candidates.map(async (userId) =>
      (await isAllowed(bindings, { subjectId: userId, subjectType: "user" }, orgId, "page.read", requestId, pageId)) ? userId : null,
    ),
  );
  return checks.filter((u): u is string => u !== null);
}

/** The merge option that emails the mention items a merge wrote (KC-10). */
export function emailMentions(ctx: RouteContext, pageId: Uuid) {
  return (written: { items: Array<{ id: string; userId: string; blockId: string }>; blockText: Map<string, string> }): void =>
    emailInboxItems(
      ctx,
      written.items.map((item) => ({ ...item, kind: "mention" as const, snippet: written.blockText.get(item.blockId) ?? "" })),
      { pageId },
    );
}

/** The merge option that turns new page mentions into inbox items (doc routes). */
export function mentionRecipients(ctx: RouteContext, pageId: Uuid): ((userIds: string[]) => Promise<string[]>) | undefined {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return undefined;
  return (userIds) => readers(bindings, ctx.actor, ctx.orgId, pageId, ctx.requestId, userIds);
}

/**
 * After a comment is written: an item for each member it mentions
 * (`comment`), and for each earlier participant of its thread (`reply`).
 */
export async function writeCommentInbox(
  executor: SqlExecutor,
  ctx: RouteContext,
  bindings: PageRouteEnv,
  pageId: Uuid,
  comment: { id: string; threadId: string; blockId: string; body: string },
  isReply: boolean,
  pageTitle: string,
): Promise<void> {
  const mentioned = [...comment.body.matchAll(MENTION_IN_BODY_RE)].map((m) => m[1]!);
  let participants: string[] = [];
  if (isReply) {
    const authors = await createCommentsRepository(executor).threadAuthors(ctx.orgId, pageId, comment.threadId);
    if (authors.ok) participants = authors.value;
  }
  const allowed = new Set(
    await readers(bindings, ctx.actor, ctx.orgId, pageId, ctx.requestId, [...mentioned, ...participants]),
  );
  const items: NewInboxItem[] = [];
  const told = new Set<string>();
  for (const userId of mentioned) {
    if (!allowed.has(userId) || told.has(userId)) continue;
    told.add(userId);
    items.push({ id: crypto.randomUUID(), userId, kind: "comment", blockId: comment.blockId, commentId: comment.id });
  }
  for (const userId of participants) {
    if (!allowed.has(userId) || told.has(userId)) continue;
    told.add(userId);
    items.push({ id: crypto.randomUUID(), userId, kind: "reply", blockId: comment.blockId, commentId: comment.id });
  }
  const kept = items.slice(0, MAX_COMMENT_RECIPIENTS);
  const written = await createInboxRepository(executor).insert(
    ctx.orgId,
    pageId,
    effectiveActorId(ctx.actor),
    effectiveActorType(ctx.actor),
    new Date(),
    kept,
  );
  // KC-10: one email per item, after the answer.
  if (written.ok) {
    emailInboxItems(
      ctx,
      // Comment items are mentions or replies; a reminder or an automation's message is never written here.
      kept.map((i) => ({ id: i.id, userId: i.userId, kind: i.kind === "reminder" || i.kind === "automation" || i.kind === "notes" ? "mention" : i.kind, blockId: i.blockId, snippet: comment.body })),
      { pageId, pageTitle },
    );
  }
}

function toPublic(item: InboxItem): PublicInboxItem {
  return {
    id: inboxItemPublicId(item.id),
    kind: item.kind,
    pageId: pagePublicId(item.pageId),
    pageTitle: item.pageTitle,
    pageIcon: item.pageIcon,
    blockId: item.blockId,
    commentId: item.commentId ? commentPublicId(item.commentId) : null,
    actor: item.actor,
    actorType: item.actorType === "agent" ? "agent" : "user",
    snippet: item.snippet,
    createdAt: item.createdAt.toISOString(),
    readAt: item.readAt ? item.readAt.toISOString() : null,
    archivedAt: item.archivedAt ? item.archivedAt.toISOString() : null,
  };
}

const countOf = (pages: ReadonlyArray<{ count: number }>) => pages.reduce((sum, page) => sum + page.count, 0);

/** `/v1/organizations/{org}/inbox…`: `rest` is what follows `inbox`. */
export async function handleInbox(ctx: Omit<RouteContext, "orgId">, orgPublic: string, rest: string): Promise<Response> {
  const { request, requestId, actor } = ctx;
  const orgId = parseOrgPublicId(orgPublic);
  if (!orgId || actor.agent || actor.subjectType !== "user") return errorResponse("not_found", "Not found", 404, requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  // A member of the workspace: anyone who may read its pages.
  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return errorResponse("not_found", "Not found", 404, requestId);
  const userId = actor.subjectId;
  const method = request.method;

  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    const inbox = createInboxRepository(executor);
    if (rest === "") {
      if (method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      const url = new URL(request.url);
      const filter = url.searchParams.get("filter") ?? "unread";
      if (filter !== "unread" && filter !== "all" && filter !== "archived") {
        return validationError(requestId, { filter: ["Must be unread, all or archived"] });
      }
      const raw = url.searchParams.get("cursor");
      const cursor = raw === null ? undefined : decodeTimeCursor(raw);
      if (cursor === null) return validationError(requestId, { cursor: ["Is not a cursor this list issued"] });
      const [listed, unread] = await Promise.all([
        inbox.list(orgId, userId, filter as InboxFilter, INBOX_PAGE_SIZE + 1, cursor ? { createdAt: cursor.at, id: cursor.id } : undefined),
        inbox.unreadByPage(orgId, userId),
      ]);
      if (!listed.ok || !unread.ok) return unavailable(requestId);
      const items = listed.value.slice(0, INBOX_PAGE_SIZE);
      const last = items.at(-1);
      const next = listed.value.length > INBOX_PAGE_SIZE && last ? encodeTimeCursor(last.createdAt.toISOString(), last.id) : null;
      // KS-4 review: an item on a page the member can no longer open (restricted
      // since, or a grant gone) is left out, and not counted (KR-28).
      const levels = await resolveAccess(bindings, actor, orgId, [...items, ...unread.value].map((i) => i.pageId), requestId);
      const readable = <T extends { pageId: string }>(list: readonly T[]) => list.filter((i) => atLeast(levels.get(i.pageId) ?? "none", "view"));
      return Response.json(
        {
          data: { items: readable(items).map(toPublic), unreadCount: countOf(readable(unread.value)), nextCursor: next },
          meta: { requestId, cursor: next },
        },
        { status: 200 },
      );
    }
    if (rest === "read-all") {
      if (method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      const done = await inbox.readAll(orgId, userId, new Date());
      if (!done.ok) return unavailable(requestId);
      return successResponse({ read: done.value, unreadCount: 0 }, requestId);
    }
    const id = parseInboxItemId(rest);
    if (!id) return errorResponse("not_found", "Not found", 404, requestId);
    if (method !== "PATCH") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const body = await readSmallJsonObject(request, requestId);
    if (body instanceof Response) return body;
    const change: { read?: boolean; archived?: boolean } = {};
    if (body.read !== undefined) {
      if (typeof body.read !== "boolean") return validationError(requestId, { read: ["Must be true or false"] });
      change.read = body.read;
    }
    if (body.archived !== undefined) {
      if (typeof body.archived !== "boolean") return validationError(requestId, { archived: ["Must be true or false"] });
      change.archived = body.archived;
    }
    if (change.read === undefined && change.archived === undefined) {
      return validationError(requestId, { body: ["Send read or archived"] });
    }
    const updated = await inbox.update(orgId, userId, id, change, new Date());
    if (!updated.ok) {
      return updated.error.kind === "not_found" ? errorResponse("not_found", "Not found", 404, requestId) : unavailable(requestId);
    }
    const unread = await inbox.unreadByPage(orgId, userId);
    const count = unread.ok ? countOf(await filterReadable(bindings, actor, orgId, unread.value, (i) => i.pageId, requestId)) : null;
    return successResponse({ item: toPublic(updated.value), unreadCount: count }, requestId);
  });
}
