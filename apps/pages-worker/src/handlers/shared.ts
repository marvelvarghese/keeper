import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, type Page, type PagesRepository } from "@saas/db/pages";
import type { ActorContext } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse } from "../http.js";
import { orgPublicId, pagePublicId } from "../ids.js";

/** What the router hands every organization-scoped handler. */
export interface RouteContext {
  request: Request;
  env: Env;
  requestId: string;
  actor: ActorContext;
  /** The organization from the path, decoded to its UUID. */
  orgId: Uuid;
}

export function pageNotFound(requestId: string, message = "Page not found"): Response {
  return errorResponse(PAGE_ERROR_CODES.PAGE_NOT_FOUND, message, 404, requestId);
}

export function pageInTrash(
  requestId: string,
  message = "The page is in the trash",
  details?: Record<string, unknown>,
): Response {
  return errorResponse(PAGE_ERROR_CODES.PAGE_IN_TRASH, message, 409, requestId, details);
}

export function unavailable(requestId: string): Response {
  return errorResponse("internal_error", "Service unavailable", 503, requestId);
}

/** Run a handler body against the database; anything thrown answers 503. */
export async function withDatabase(
  db: D1Database,
  requestId: string,
  body: (repo: PagesRepository, executor: SqlExecutor) => Promise<Response>,
): Promise<Response> {
  const executor = createSqlExecutor(db);
  try {
    return await body(createPagesRepository(executor), executor);
  } catch {
    return unavailable(requestId);
  } finally {
    await executor.dispose();
  }
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}

export type PageEventType =
  | "page.created"
  | "page.moved"
  | "page.trashed"
  | "page.restored"
  | "page.purged";

/**
 * Append a page event and its audit entry (one atomic batch inside the events
 * repository). Only the tree-shaping writes are audited — never a document
 * merge, which happens every few seconds while someone types.
 */
export async function appendPageEvent(
  executor: SqlExecutor,
  ctx: RouteContext,
  type: PageEventType,
  page: Page,
  description: string,
  payload: Record<string, unknown> = {},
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
      subjectKind: "page",
      subjectId: page.id,
      subjectName: page.title || "Untitled",
      requestId: ctx.requestId,
      // Public ids only: this payload is what webhooks and the audit log show.
      payload: {
        pageId: pagePublicId(page.id),
        orgId: orgPublicId(ctx.orgId),
        title: page.title,
        ...payload,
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

export function pageLabel(page: Page): string {
  return page.title ? `"${page.title}"` : "an untitled page";
}
