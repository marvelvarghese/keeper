// Comments on a page's blocks (keeper-collab KC-6, design §5).
//
//   GET    /pages/{id}/comments?state=open|resolved|all     page.read
//   POST   /pages/{id}/comments   { blockId, body, threadId? }  page.comment
//   PATCH  /pages/{id}/comments/{cmt}   { body }      the author only        page.comment
//   PATCH  /pages/{id}/comments/{cmt}   { resolved }  a thread's first comment   page.comment
//   DELETE /pages/{id}/comments/{cmt}   the author, or an owner or admin      page.comment
//
// page.comment is held by owner, admin, builder and viewer: a viewer can
// comment without editing. An agent comments only with a write connection
// (the router refuses a read connection's writes) inside its tree. A page in
// the trash takes no new comments. Every refusal of who-you-are is 404, as
// every page route answers.

import type { KeeperEventType } from "@saas/contracts/keeper-events";
import { appendEventAboutPage } from "../unnamed-events.js";
import {
  COMMENT_MAX_CHARS,
  PAGE_ERROR_CODES,
  type PublicComment,
  type PublicCommentThread,
} from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { createCommentsRepository, type Comment, type CommentThreadState } from "@saas/db/pages";
import type { SqlExecutor } from "@saas/db/d1";
import { effectiveActorId, effectiveActorType, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { commentPublicId, orgPublicId, pagePublicId, parseCommentPublicId } from "../ids.js";
import { pageInTrash, pageNotFound, readSmallJsonObject, unavailable, withDatabase, type RouteContext } from "./shared.js";
import { writeCommentInbox } from "./inbox.js";

/** At most this many threads in one list, oldest first; the answer says how many there are in all. */
export const THREADS_LIST_MAX = 200;
/** Of each thread, at most this many comments in a list; `commentCount` says how many it holds. */
export const COMMENTS_PER_THREAD_LISTED = 100;
/** A thread takes at most this many comments, so no one can flood a page's list (KC-6 review). */
export const COMMENTS_PER_THREAD_MAX = 500;
/** The editor's block ids: UUIDs and `seed-<hex>`; nothing else is a block. */
const BLOCK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function commentNotFound(requestId: string): Response {
  return errorResponse(PAGE_ERROR_CODES.COMMENT_NOT_FOUND, "Comment not found", 404, requestId);
}

export function toPublicComment(c: Comment): PublicComment {
  return {
    id: commentPublicId(c.id),
    threadId: commentPublicId(c.threadId),
    blockId: c.blockId,
    author: c.author,
    authorType: c.authorType,
    body: c.deletedAt ? "" : c.body,
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt ? c.editedAt.toISOString() : null,
    deleted: c.deletedAt !== null,
  };
}

function toThreads(comments: Comment[], counts: Map<string, number>): PublicCommentThread[] {
  const threads = new Map<string, PublicCommentThread>();
  for (const c of comments) {
    let thread = threads.get(c.threadId);
    if (!thread) {
      // The list is ordered thread by thread, first comment first.
      thread = {
        id: commentPublicId(c.threadId),
        blockId: c.blockId,
        resolvedAt: null,
        resolvedBy: null,
        commentCount: counts.get(c.threadId) ?? 0,
        comments: [],
      };
      threads.set(c.threadId, thread);
    }
    if (c.id === c.threadId) {
      thread.blockId = c.blockId;
      thread.resolvedAt = c.resolvedAt ? c.resolvedAt.toISOString() : null;
      thread.resolvedBy = c.resolvedBy;
    }
    thread.comments.push(toPublicComment(c));
  }
  return [...threads.values()];
}

/** The comment body: trimmed, 1 to COMMENT_MAX_CHARS characters. */
function parseBody(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const body = value.trim();
  if (body.length === 0 || body.length > COMMENT_MAX_CHARS) return null;
  return body;
}

type CommentEventType = Extract<KeeperEventType, `comment.${string}`>;

async function appendCommentEvent(
  executor: SqlExecutor,
  ctx: RouteContext,
  type: CommentEventType,
  comment: Comment,
  pageTitle: string,
  description: string,
): Promise<boolean> {
  const result = await appendEventAboutPage(executor, { pageId: comment.pageId }, {
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: effectiveActorType(ctx.actor),
      actorId: effectiveActorId(ctx.actor),
      orgId: ctx.orgId,
      subjectKind: "comment",
      subjectId: comment.id,
      subjectName: pageTitle || "Untitled",
      requestId: ctx.requestId,
      // Ids only: comment text is people's words, not something webhooks or the audit log show.
      payload: {
        commentId: commentPublicId(comment.id),
        threadId: commentPublicId(comment.threadId),
        pageId: pagePublicId(comment.pageId),
        orgId: orgPublicId(ctx.orgId),
        blockId: comment.blockId,
      },
    },
    audit: { id: crypto.randomUUID(), category: "pages", description },
  });
  return result.ok;
}

// ── GET /pages/{id}/comments ─────────────────────────────────

export async function handleListComments(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const raw = new URL(ctx.request.url).searchParams.get("state") ?? "open";
  if (raw !== "open" && raw !== "resolved" && raw !== "all") {
    return validationError(requestId, { state: ["Must be open, resolved or all"] });
  }
  const state: CommentThreadState = raw;

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [allowed, inScope, page] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      repo.getPage(orgId, pageId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    const listed = await createCommentsRepository(executor).listThreads(
      orgId,
      pageId,
      state,
      THREADS_LIST_MAX,
      COMMENTS_PER_THREAD_LISTED,
    );
    if (!listed.ok) return unavailable(requestId);
    const threads = toThreads(listed.value.comments, listed.value.counts);
    return successResponse(
      { threads, threadCount: listed.value.threadCount, truncated: listed.value.threadCount > threads.length },
      requestId,
    );
  });
}

// ── POST /pages/{id}/comments ────────────────────────────────

export async function handleCreateComment(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const input = await readSmallJsonObject(ctx.request, requestId);
  if (input instanceof Response) return input;
  const body = parseBody(input.body);
  const fields: Record<string, string[]> = {};
  if (!body) fields.body = [`Must be 1 to ${COMMENT_MAX_CHARS} characters`];
  let threadUuid: Uuid | null = null;
  if (input.threadId !== undefined && input.threadId !== null) {
    threadUuid = typeof input.threadId === "string" ? parseCommentPublicId(input.threadId) : null;
    if (!threadUuid) fields.threadId = ["Must be a comment id"];
  } else if (typeof input.blockId !== "string" || !BLOCK_ID_RE.test(input.blockId)) {
    fields.blockId = ["Must be a block id"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (!(await isAllowed(bindings, actor, orgId, "page.comment", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.trashedAt) return pageInTrash(requestId);

    const comments = createCommentsRepository(executor);
    let blockId = typeof input.blockId === "string" ? input.blockId : "";
    let threadId: string;
    const id = crypto.randomUUID();
    if (threadUuid) {
      // A reply joins the thread on the thread's block.
      const thread = await comments.getComment(orgId, pageId, threadUuid);
      if (!thread.ok) return thread.error.kind === "not_found" ? commentNotFound(requestId) : unavailable(requestId);
      if (thread.value.threadId !== thread.value.id) {
        return validationError(requestId, { threadId: ["Must be a thread's first comment"] });
      }
      const held = await comments.countInThread(orgId, pageId, thread.value.id);
      if (!held.ok) return unavailable(requestId);
      if (held.value >= COMMENTS_PER_THREAD_MAX) {
        return errorResponse("thread_full", `A thread holds at most ${COMMENTS_PER_THREAD_MAX} comments`, 409, requestId);
      }
      blockId = thread.value.blockId;
      threadId = thread.value.id;
    } else {
      threadId = id;
    }

    const inserted = await comments.insertComment({
      id,
      orgId,
      pageId,
      blockId,
      threadId,
      author: effectiveActorId(actor),
      authorType: actor.agent ? "agent" : "user",
      body: body!,
      createdAt: new Date(),
    });
    if (!inserted.ok) return unavailable(requestId);
    await appendCommentEvent(
      executor,
      ctx,
      "comment.created",
      inserted.value,
      page.value.title,
      threadUuid ? `Replied to a comment on "${page.value.title || "Untitled"}"` : `Commented on "${page.value.title || "Untitled"}"`,
    );
    // KC-9: the people it mentions, and the thread's earlier participants.
    await writeCommentInbox(executor, ctx, bindings, pageId, inserted.value, threadUuid !== null, page.value.title);
    return successResponse({ comment: toPublicComment(inserted.value) }, requestId, 201);
  });
}

// ── PATCH /pages/{id}/comments/{cmt} ─────────────────────────

export async function handleUpdateComment(ctx: RouteContext, pageId: Uuid, commentPublic: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const input = await readSmallJsonObject(ctx.request, requestId);
  if (input instanceof Response) return input;
  const hasBody = input.body !== undefined;
  const hasResolved = input.resolved !== undefined;
  if (hasBody === hasResolved) return validationError(requestId, { body: ["Send either body or resolved"] });
  const body = hasBody ? parseBody(input.body) : null;
  if (hasBody && !body) return validationError(requestId, { body: [`Must be 1 to ${COMMENT_MAX_CHARS} characters`] });
  if (hasResolved && typeof input.resolved !== "boolean") return validationError(requestId, { resolved: ["Must be true or false"] });

  if (!(await isAllowed(bindings, actor, orgId, "page.comment", requestId, pageId))) return denied(requestId);
  const commentId = parseCommentPublicId(commentPublic);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    if (!commentId) return commentNotFound(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.trashedAt) return pageInTrash(requestId);
    const comments = createCommentsRepository(executor);
    const current = await comments.getComment(orgId, pageId, commentId);
    if (!current.ok) return current.error.kind === "not_found" ? commentNotFound(requestId) : unavailable(requestId);
    const now = new Date();

    if (hasBody) {
      // Only the author edits their words; a deleted comment stays deleted.
      if (current.value.author !== effectiveActorId(actor) || current.value.deletedAt) return commentNotFound(requestId);
      const edited = await comments.editComment(orgId, pageId, commentId, body!, now);
      if (!edited.ok) return edited.error.kind === "not_found" ? commentNotFound(requestId) : unavailable(requestId);
      return successResponse({ comment: toPublicComment(edited.value) }, requestId);
    }

    if (current.value.threadId !== current.value.id) {
      return validationError(requestId, { resolved: ["Resolve a thread through its first comment"] });
    }
    const resolve = input.resolved === true;
    if (Boolean(current.value.resolvedAt) === resolve) {
      return successResponse({ comment: toPublicComment(current.value), thread: threadOf(current.value) }, requestId);
    }
    const updated = await comments.setResolved(orgId, pageId, commentId, resolve ? effectiveActorId(actor) : null, resolve ? now : null);
    if (!updated.ok) return unavailable(requestId);
    await appendCommentEvent(
      executor,
      ctx,
      resolve ? "comment.resolved" : "comment.reopened",
      updated.value,
      page.value.title,
      `${resolve ? "Resolved" : "Reopened"} a comment thread on "${page.value.title || "Untitled"}"`,
    );
    return successResponse({ comment: toPublicComment(updated.value), thread: threadOf(updated.value) }, requestId);
  });
}

function threadOf(first: Comment): { id: string; resolvedAt: string | null; resolvedBy: string | null } {
  return {
    id: commentPublicId(first.id),
    resolvedAt: first.resolvedAt ? first.resolvedAt.toISOString() : null,
    resolvedBy: first.resolvedBy,
  };
}

// ── DELETE /pages/{id}/comments/{cmt} ────────────────────────

export async function handleDeleteComment(ctx: RouteContext, pageId: Uuid, commentPublic: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const [canComment, isOwnerOrAdmin] = await Promise.all([
    isAllowed(bindings, actor, orgId, "page.comment", requestId, pageId),
    // page.purge is held by owner and admin only: they may delete anyone's comment.
    // Moderating others' comments stays the workspace's owners' and admins'
    // (their workspace level, not a page grant; KS-4 review).
    actor.agent ? Promise.resolve(false) : isAllowed(bindings, actor, orgId, "page.purge", requestId),
  ]);
  if (!canComment) return denied(requestId);
  const commentId = parseCommentPublicId(commentPublic);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    if (!commentId) return commentNotFound(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.trashedAt) return pageInTrash(requestId);
    const comments = createCommentsRepository(executor);
    const current = await comments.getComment(orgId, pageId, commentId);
    if (!current.ok) return current.error.kind === "not_found" ? commentNotFound(requestId) : unavailable(requestId);
    if (current.value.author !== effectiveActorId(actor) && !isOwnerOrAdmin) return commentNotFound(requestId);
    const alreadyDeleted = current.value.deletedAt !== null;
    const deleted = await comments.deleteComment(orgId, pageId, commentId, new Date());
    if (!deleted.ok) return unavailable(requestId);
    if (!alreadyDeleted) {
      const own = current.value.author === effectiveActorId(actor);
      await appendCommentEvent(
        executor,
        ctx,
        "comment.deleted",
        deleted.value,
        page.value.title,
        own
          ? `Deleted a comment on "${page.value.title || "Untitled"}"`
          : `Deleted a comment by ${current.value.author} on "${page.value.title || "Untitled"}"`,
      );
    }
    return successResponse({ comment: toPublicComment(deleted.value) }, requestId);
  });
}
