import {
  MEETING_TITLE_MAX_LENGTH,
  type CreateMeetingResponse,
  type GetMeetingResponse,
  type ListMeetingsResponse,
} from "@saas/contracts/meetings";
import type { CreatePageRequest } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createMeetingsRepository, type MeetingsRepository } from "@saas/db/meetings";
import { agentListLimit, filterToAgentScope } from "../agent.js";
import { isAllowed, notFoundResponse, requireBindings, type ActorContext } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId } from "../ids.js";
import { canReadPage, createPage, trashPage } from "../pages-client.js";
import { encodeTimeCursor, parseListParams } from "../pagination.js";
import { toPublicMeeting } from "../present.js";

/** What the router hands every handler. */
export interface RouteContext {
  request: Request;
  env: Env;
  requestId: string;
  actor: ActorContext;
  /** The organization from the path, decoded to its UUID. */
  orgId: Uuid;
  /** The organization's public id, as it came in the path (for pages-worker). */
  orgPublicId: string;
  /** Work that may outlive the response (the upload's background transcription). */
  waitUntil(promise: Promise<unknown>): void;
}

/** The create body is small: a title and a parent id. */
const CREATE_BODY_MAX_BYTES = 16 * 1024;

export function unavailable(requestId: string): Response {
  return errorResponse("internal_error", "Service unavailable", 503, requestId);
}

export async function withRepository(
  db: D1Database,
  requestId: string,
  body: (repo: MeetingsRepository) => Promise<Response>,
): Promise<Response> {
  const executor = createSqlExecutor(db);
  try {
    return await body(createMeetingsRepository(executor));
  } catch {
    return unavailable(requestId);
  } finally {
    await executor.dispose();
  }
}

/** A JSON object body of at most `maxBytes`, counted as it arrives; or the refusal. */
export async function readJsonObject(
  request: Request,
  requestId: string,
  maxBytes: number,
): Promise<Record<string, unknown> | Response> {
  const tooLarge = () => errorResponse("bad_request", "Payload too large", 413, requestId, { maxBytes });
  const invalid = () => validationError(requestId, { body: ["Request body must be a JSON object"] });

  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return tooLarge();
  // No body at all is an empty request: every field is optional.
  if (!request.body) return {};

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
        return tooLarge();
      }
      chunks.push(value);
    }
  } catch {
    return invalid();
  }
  if (total === 0) return {};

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
    return invalid();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid();
  return parsed as Record<string, unknown>;
}

/** `Meeting 2026-12-15`: the day the meeting was made, in UTC. */
export function defaultMeetingTitle(now: Date): string {
  return `Meeting ${now.toISOString().slice(0, 10)}`;
}

// ── POST /meetings ───────────────────────────────────────────

export async function handleCreateMeeting(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request, requestId, CREATE_BODY_MAX_BYTES);
  if (body instanceof Response) return body;

  const fields: Record<string, string[]> = {};
  const title = body.title;
  if (title !== undefined && (typeof title !== "string" || title.length > MEETING_TITLE_MAX_LENGTH)) {
    fields.title = [`Must be a string of at most ${MEETING_TITLE_MAX_LENGTH} characters`];
  }
  const parentId = body.parentId;
  if (parentId !== undefined && (typeof parentId !== "string" || !parsePagePublicId(parentId))) {
    fields.parentId = ["Must be a page id"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId))) {
    return notFoundResponse(requestId);
  }

  const now = new Date();
  const pageRequest: CreatePageRequest = {
    title: typeof title === "string" && title.trim().length > 0 ? title : defaultMeetingTitle(now),
  };
  if (typeof parentId === "string") pageRequest.parentId = parentId;

  // The page first, through pages-worker, as the actor: pages-worker decides
  // whether this actor may create a page there, and seeds its document. Its
  // refusal (a parent the actor cannot see, a parent in the trash) is the
  // answer to this request too.
  const created = await createPage(bindings.pages, ctx.orgPublicId, actor, requestId, pageRequest);
  if (!created.ok) return created.refused ?? unavailable(requestId);

  const pageUuid = parsePagePublicId(created.page.id);
  if (!pageUuid) return unavailable(requestId);

  // Then the row. If it cannot be written, the page goes to the trash, so a
  // failed create leaves no page that looks like a meeting and is not one.
  const response = await withRepository(bindings.db, requestId, async (repo) => {
    const inserted = await repo.createMeeting({
      id: crypto.randomUUID() as Uuid,
      orgId,
      pageId: pageUuid,
      actor: actor.subjectId,
      createdAt: now,
    });
    if (!inserted.ok) {
      return inserted.error.kind === "conflict"
        ? errorResponse("conflict", "The meeting page changed while it was being created; try again", 409, requestId)
        : unavailable(requestId);
    }
    const data: CreateMeetingResponse = { meeting: toPublicMeeting(inserted.value) };
    return successResponse(data, requestId, 201);
  });

  if (response.status !== 201) {
    await trashPage(bindings.pages, ctx.orgPublicId, created.page.id, actor, requestId);
  }
  return response;
}

// ── GET /meetings ────────────────────────────────────────────

export async function handleListMeetings(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const params = parseListParams(new URL(ctx.request.url));
  if (!params.ok) return validationError(requestId, { [params.field]: [params.reason] });

  // Page access is organization-wide today (`page.read` on the workspace), so
  // a caller who may read meetings and pages may open every live meeting page
  // of the workspace. Both are checked: the list never answers on the meeting
  // action alone. When per-page sharing lands this filter must narrow with it.
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read", "page.read"], requestId))) {
    return notFoundResponse(requestId);
  }

  // KG-5: `?pageId=pg_…` finds the meeting a page holds (the app asks it of
  // every page it opens). The answer is a list of zero or one, never a 404, so
  // an ordinary page costs no error. Like GET /meetings/{id}, it includes a
  // meeting whose page is in the trash, and asks pages-worker whether the
  // actor may open the page.
  const pageParam = new URL(ctx.request.url).searchParams.get("pageId");
  if (pageParam !== null) {
    const pageUuid = parsePagePublicId(pageParam);
    if (!pageUuid) return validationError(requestId, { pageId: ["Must be a page id"] });
    return withRepository(bindings.db, requestId, async (repo) => {
      const found = await repo.getMeetingByPageId(orgId, pageUuid);
      const none: ListMeetingsResponse = { meetings: [], nextCursor: null };
      if (!found.ok) {
        return found.error.kind === "not_found" ? successResponse(none, requestId) : unavailable(requestId);
      }
      const readable = await canReadPage(
        bindings.pages,
        ctx.orgPublicId,
        pagePublicId(found.value.pageId),
        actor,
        requestId,
      );
      if (!readable) return successResponse(none, requestId);
      const data: ListMeetingsResponse = { meetings: [toPublicMeeting(found.value)], nextCursor: null };
      return successResponse(data, requestId);
    });
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const limit = agentListLimit(actor, params.value.limit);
    const listed = await repo.listMeetings(orgId, { ...params.value, limit });
    if (!listed.ok) return unavailable(requestId);
    const { nextCursor } = listed.value;
    // KG-9: a confined agent sees only meetings under its root page. The
    // cursor still walks every meeting, so a page may hold fewer than `limit`.
    const items = await filterToAgentScope(bindings.db, orgId, actor, listed.value.items);
    if (!items) return unavailable(requestId);
    const data: ListMeetingsResponse = {
      meetings: items.map(toPublicMeeting),
      nextCursor: nextCursor ? encodeTimeCursor(nextCursor.at, nextCursor.id) : null,
    };
    return successResponse(data, requestId);
  });
}

// ── GET /meetings/{id} ───────────────────────────────────────

export async function handleGetMeeting(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const found = await repo.getMeetingById(orgId, meetingId);
    if (!found.ok) {
      return found.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    }
    // Access to a meeting is access to its page: pages-worker is asked, as
    // the actor, and anything but 200 is a meeting this actor cannot see.
    const readable = await canReadPage(
      bindings.pages,
      ctx.orgPublicId,
      pagePublicId(found.value.pageId),
      actor,
      requestId,
    );
    if (!readable) return notFoundResponse(requestId);
    const data: GetMeetingResponse = { meeting: toPublicMeeting(found.value) };
    return successResponse(data, requestId);
  });
}
