import type { PropertyType, PropertyValue } from "@saas/contracts/databases";
import type { KeeperEventType } from "@saas/contracts/keeper-events";
import { PAGE_ERROR_CODES, PAGE_JSON_BODY_MAX_BYTES } from "@saas/contracts/pages";
import { appendEventAboutPage, isUnnamed, UNNAMED, UNNAMED_RESTRICTED, type EventPlace } from "../unnamed-events.js";
import { createSqlExecutor, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import type { ValueWrite } from "@saas/db/databases";
import { createEventsRepository } from "@saas/db/events";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, isPageHidden, type Page, type PageFile, type PagesRepository } from "@saas/db/pages";
import type { ActorContext } from "../authz.js";
import { effectiveActorId, effectiveActorType } from "../agent-scope.js";
import type { Env } from "../env.js";
import { createR2FileStore, type FileStore } from "../files/store.js";
import { errorResponse, validationError } from "../http.js";
import { filePublicId, orgPublicId, pagePublicId, propertyPublicId } from "../ids.js";

/** What the router hands every organization-scoped handler. */
export interface RouteContext {
  request: Request;
  env: Env;
  requestId: string;
  actor: ActorContext;
  /** The organization from the path, decoded to its UUID. */
  orgId: Uuid;
  /** The request's execution context, for work that outlives the answer (KC-2's room broadcast). */
  execution?: ExecutionContext | undefined;
  /** KU-4: an automation makes this write, so it sets no other off. Set in process only, never from a request. */
  origin?: "automation";
  /** KU-4: the id of the row to add, so an automation's retry adds it once. In process only. */
  rowId?: Uuid;
  /** KH-4: that row's place among the database's rows, already worked out. In process only. */
  rowPosition?: string;
  /** KE-2: statements that land with the row's own write, or stop it: they run first. In process only. */
  withRow?: readonly SqlStatement[];
}

/**
 * A page that is not there. The body is the one `denied` answers with, byte
 * for byte, as projects-worker answers for a project: a caller who may not see
 * a page must not be able to tell it from one that does not exist.
 */
export function pageNotFound(requestId: string): Response {
  return errorResponse("not_found", "Not found", 404, requestId);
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

/** Attempts at a read-compute-write that lost its sibling position to another writer. */
export const POSITION_ATTEMPTS = 8;

export function positionConflict(requestId: string): Response {
  return errorResponse("conflict", "The order changed while this was being placed; try again", 409, requestId);
}

export type JsonBody =
  | { ok: true; value: Record<string, unknown>; bytes: number }
  | { ok: false; reason: "too_large" | "invalid" };

/**
 * Read a request body as a JSON object, holding it to `maxBytes`.
 *
 * Content-Length is only what the sender says: a chunked body has none, and
 * `request.json()` would buffer whatever arrives. So the declared length is
 * the fast refusal and the limit itself is enforced on the bytes: the body is
 * read chunk by chunk, counted, and abandoned the moment it passes the limit.
 */
export async function readJsonBody(request: Request, maxBytes: number): Promise<JsonBody> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return { ok: false, reason: "too_large" };
  if (!request.body) return { ok: false, reason: "invalid" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "invalid" };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "invalid" };
  return { ok: true, value: parsed as Record<string, unknown>, bytes: total };
}

/**
 * The JSON body of every route but the document merge: an object of at most
 * `PAGE_JSON_BODY_MAX_BYTES`, or the response that refuses it.
 */
export async function readSmallJsonObject(
  request: Request,
  requestId: string,
): Promise<Record<string, unknown> | Response> {
  const body = await readJsonBody(request, PAGE_JSON_BODY_MAX_BYTES);
  if (body.ok) return body.value;
  if (body.reason === "too_large") {
    return errorResponse("bad_request", "Payload too large", 413, requestId, {
      maxBytes: PAGE_JSON_BODY_MAX_BYTES,
    });
  }
  return validationError(requestId, { body: ["Request body must be a JSON object"] });
}

/** The catalogue's page and database events (KU-3: packages/contracts/src/keeper-events.ts). */
export type PageEventType = Extract<KeeperEventType, `page.${string}` | `database.${string}`>;

/**
 * KU-3: webhooks send an event's payload out of Keeper, so it does not name
 * what the workspace cannot open. True under a restricted page, in a closed or
 * private teamspace, and when that cannot be told: a purged page is gone, so
 * its place is not known.
 */
export async function isHiddenFromWorkspace(executor: SqlExecutor, orgId: string, pageId: string): Promise<boolean> {
  return isPageHidden(executor, orgId, pageId).catch(() => true);
}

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
  /** For a page that is gone by now: whether it was restricted. */
  wasRestricted = false,
): Promise<boolean> {
  const hidden = type === "page.purged" || (await isHiddenFromWorkspace(executor, ctx.orgId, page.id));
  const result = await appendEventAboutPage(executor, { teamspaceId: page.teamspaceId, restricted: wasRestricted }, {
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: effectiveActorType(ctx.actor),
      actorId: effectiveActorId(ctx.actor),
      orgId: ctx.orgId,
      subjectKind: "page",
      subjectId: page.id,
      subjectName: page.title || "Untitled",
      requestId: ctx.requestId,
      // Public ids only: this payload is what webhooks and the audit log show.
      payload: {
        pageId: pagePublicId(page.id),
        orgId: orgPublicId(ctx.orgId),
        title: hidden ? null : page.title,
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

/** Property types whose old and new values `database.row.updated` carries: choices, never text. */
const CHOICE_TYPES: ReadonlySet<PropertyType> = new Set(["select", "status", "checkbox", "date", "person"]);

export interface RowChange {
  property: { id: string; type: PropertyType };
  from: PropertyValue;
  to: PropertyValue;
}

/** The writes that change something, against the row's values before them (KU-3). */
export function changedValues(before: ReadonlyMap<string, PropertyValue> | undefined, writes: readonly ValueWrite[]): RowChange[] {
  const out: RowChange[] = [];
  for (const { property, value } of writes) {
    const from = before?.get(property.id) ?? null;
    if (JSON.stringify(from) !== JSON.stringify(value)) out.push({ property, from, to: value });
  }
  return out;
}

/**
 * KU-3: a row's values changed. An event for webhooks, with no audit entry:
 * people edit cells all day, and the audit log is for what shapes the
 * workspace. Never fails the write it reports.
 */
export async function appendRowUpdated(executor: SqlExecutor, ctx: RouteContext, row: Page, changes: readonly RowChange[], linked: readonly string[] = []): Promise<void> {
  if (changes.length === 0 && linked.length === 0) return;
  const hidden = await isHiddenFromWorkspace(executor, ctx.orgId, row.id);
  const type: KeeperEventType = "database.row.updated";
  await createEventsRepository(executor)
    .appendEvent({
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: effectiveActorType(ctx.actor),
      actorId: effectiveActorId(ctx.actor),
      orgId: ctx.orgId,
      subjectKind: "page",
      subjectId: row.id,
      subjectName: (await isUnnamed(executor, ctx.orgId, { teamspaceId: row.teamspaceId })) ? UNNAMED : hidden ? UNNAMED_RESTRICTED : row.title || "Untitled",
      requestId: ctx.requestId,
      payload: {
        pageId: pagePublicId(row.id),
        rowId: pagePublicId(row.id),
        orgId: orgPublicId(ctx.orgId),
        title: hidden ? null : row.title,
        databaseId: row.databaseId ? pagePublicId(row.databaseId) : null,
        changedPropertyIds: [...changes.map((c) => c.property.id), ...linked].map(propertyPublicId),
        changes: hidden
          ? null
          : Object.fromEntries(
              changes.filter((c) => CHOICE_TYPES.has(c.property.type)).map((c) => [propertyPublicId(c.property.id), { from: c.from, to: c.to }]),
            ),
      },
    })
    .catch(() => undefined);
}

export function pageLabel(page: Page): string {
  return page.title ? `"${page.title}"` : "an untitled page";
}

export function resolveFileStore(env: Env): FileStore | null {
  if (env.FILE_STORE) return env.FILE_STORE;
  if (env.FILES) return createR2FileStore(env.FILES);
  return null;
}

export type FileEventType = Extract<KeeperEventType, `file.${string}`>;

export async function appendFileEvent(
  executor: SqlExecutor,
  ctx: RouteContext,
  type: FileEventType,
  file: PageFile,
  description: string,
  /** Its page, when that is already gone. */
  place?: EventPlace,
): Promise<boolean> {
  // A file is deleted with its page, which is gone by now.
  const hidden = type === "file.deleted" || (await isHiddenFromWorkspace(executor, ctx.orgId, file.pageId));
  const result = await appendEventAboutPage(executor, place ?? { pageId: file.pageId }, {
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: effectiveActorType(ctx.actor),
      actorId: effectiveActorId(ctx.actor),
      orgId: ctx.orgId,
      subjectKind: "file",
      subjectId: file.id,
      subjectName: file.name,
      requestId: ctx.requestId,
      // Public ids and display metadata only — never r2Key.
      payload: {
        fileId: filePublicId(file.id),
        pageId: pagePublicId(file.pageId),
        orgId: orgPublicId(ctx.orgId),
        name: hidden ? null : file.name,
        mime: file.mime,
        size: file.size,
        kind: file.kind,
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
