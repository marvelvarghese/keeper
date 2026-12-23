import {
  MEETING_TITLE_MAX_LENGTH,
  isClientMeetingId,
  type CreateMeetingResponse,
  type GetMeetingResponse,
  type ListMeetingsResponse,
  type MeetingFiledUnder,
  type MeetingPagePlace,
} from "@saas/contracts/meetings";
import { READABLE_PAGES_MAX, type CreatePageRequest } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createMeetingsRepository, type Meeting, type MeetingRef, type MeetingsRepository, type MeetingsResult } from "@saas/db/meetings";
import { agentListLimit } from "../agent.js";
import { eventBy, isAllowed, mayBeGuest, notFoundResponse, requireBindings, type ActorContext, type MeetingRouteEnv } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parseMeetingPublicId, pagePublicId, parsePagePublicId, teamspacePublicId } from "../ids.js";
import { canEditPage, canReadPage, createPage, filterReadable, readablePageIds, trashPage } from "../pages-client.js";
import { encodeTimeCursor, parseListParams } from "../pagination.js";
import { toPublicMeeting } from "../present.js";
import { openToGuests } from "../workspace-choices.js";
import { fileInSeries } from "./series.js";
import { parseMeetingCalendarEvent } from "../calendar-event.js";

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

/** 409 for a client-chosen meeting id taken otherwise: nothing about what holds it. */
function meetingIdTaken(requestId: string): Response {
  return errorResponse("conflict", "This meeting id is already in use", 409, requestId);
}

/**
 * KG-10, as KN-1's pages: a create with a client-chosen id that already names
 * `existing`, a meeting of this organization, is a replay when it attaches
 * the same page (200, the meeting as it is now); anything else is a clash.
 */
function replayOrClash(existing: Meeting, pageId: Uuid | null, requestId: string, viewer: string): Response {
  if (pageId === null || existing.pageId !== pageId) return meetingIdTaken(requestId);
  const data: CreateMeetingResponse = { meeting: toPublicMeeting(existing, viewer) };
  return successResponse(data, requestId, 200);
}

/**
 * KG-15: one meeting per member and calendar event. 204 when the event has
 * none yet; 409 naming the meeting that has it, so the app can open it.
 */
async function calendarEventTaken(repo: MeetingsRepository, ctx: RouteContext, key: string): Promise<Response> {
  const found = await repo.getMeetingByCalendarEvent(ctx.orgId, ctx.actor.subjectId, key);
  if (found.ok) {
    return errorResponse("conflict", "You already have a meeting for this event", 409, ctx.requestId, {
      meetingId: toPublicMeeting(found.value, ctx.actor.subjectId).id,
      pageId: pagePublicId(found.value.pageId),
    });
  }
  return found.error.kind === "not_found" ? new Response(null, { status: 204 }) : unavailable(ctx.requestId);
}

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
  // KG-10: a client-chosen id (a v4 UUID, so as unguessable as the server's)
  // and an existing page to attach — a meeting made offline, whose page the
  // outbox created first. Neither grants anything: access is checked below.
  let clientId: Uuid | null = null;
  if (body.id !== undefined) {
    clientId = isClientMeetingId(body.id) ? parseMeetingPublicId(body.id) : null;
    if (!clientId) fields.id = ["Must be a meeting id made from a version 4 UUID: mtg_ and 32 lowercase hex digits"];
  }
  let attachPage: Uuid | null = null;
  if (body.pageId !== undefined) {
    attachPage = typeof body.pageId === "string" ? parsePagePublicId(body.pageId) : null;
    if (!attachPage) fields.pageId = ["Must be a page id"];
    else if (body.id === undefined) fields.id = ["Required with pageId"];
    if (title !== undefined) fields.title = ["Not allowed with pageId: the page has its own title"];
    if (parentId !== undefined) fields.parentId = ["Not allowed with pageId: the page has its own place"];
  }
  // KG-15: the calendar event the meeting is for, with either kind of create.
  let calendar: { key: string; event: unknown } | undefined;
  if (body.calendarEvent !== undefined) {
    const parsed = parseMeetingCalendarEvent(body.calendarEvent);
    if (parsed.ok) calendar = { key: parsed.key, event: parsed.event };
    else fields.calendarEvent = [parsed.reason];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (attachPage && clientId) return attachMeeting(ctx, bindings, clientId, attachPage, calendar);

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId))) {
    return notFoundResponse(requestId);
  }

  if (clientId) {
    // The id is already a meeting: without a pageId this is no replay.
    const id = clientId;
    const taken = await withRepository(bindings.db, requestId, async (repo) => {
      const existing = await repo.getMeetingById(orgId, id);
      if (existing.ok) return meetingIdTaken(requestId);
      return existing.error.kind === "not_found" ? new Response(null, { status: 204 }) : unavailable(requestId);
    });
    if (taken.status !== 204) return taken;
  }
  if (calendar) {
    const key = calendar.key;
    const taken = await withRepository(bindings.db, requestId, (repo) => calendarEventTaken(repo, ctx, key));
    if (taken.status !== 204) return taken;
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
      id: clientId ?? (crypto.randomUUID() as Uuid),
      orgId,
      pageId: pageUuid,
      actor: actor.subjectId,
      createdAt: now,
      ...(calendar ? { calendarEvent: calendar } : {}),
      by: eventBy(ctx),
    });
    if (!inserted.ok) {
      // A client id taken meanwhile (here, or in another organization).
      if (inserted.error.kind === "conflict" && clientId) return meetingIdTaken(requestId);
      return inserted.error.kind === "conflict"
        ? errorResponse("conflict", "The meeting page changed while it was being created; try again", 409, requestId)
        : unavailable(requestId);
    }
    // KX-5: unless the caller said where.
    if (typeof parentId !== "string") await fileInSeries(ctx, bindings, inserted.value);
    const data: CreateMeetingResponse = { meeting: toPublicMeeting(inserted.value, actor.subjectId) };
    return successResponse(data, requestId, 201);
  });

  if (response.status !== 201) {
    await trashPage(bindings.pages, ctx.orgPublicId, created.page.id, actor, requestId);
  }
  return response;
}

/**
 * KG-10: make the meeting `meetingId` on the existing page `pageId` (created
 * by the outbox's `page.create` just before). The actor must be allowed to
 * write meetings and update pages, and pages-worker must let the actor edit
 * the page; otherwise 404, as for a page that does not exist. The page is
 * never trashed here: the client made it, and it holds the member's notes.
 */
async function attachMeeting(
  ctx: RouteContext,
  bindings: MeetingRouteEnv,
  meetingId: Uuid,
  pageId: Uuid,
  calendar: { key: string; event: unknown } | undefined,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write", "page.update"], requestId))) {
    return notFoundResponse(requestId);
  }
  const editable = await canEditPage(bindings.pages, ctx.orgPublicId, pagePublicId(pageId), actor, requestId);
  if (editable === null) return unavailable(requestId);
  if (!editable) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    // Already made (by this same create, the first time it was sent)?
    const existing = await repo.getMeetingById(orgId, meetingId);
    if (existing.ok) return replayOrClash(existing.value, pageId, requestId, actor.subjectId);
    if (existing.error.kind !== "not_found") return unavailable(requestId);
    // No one-per-event refusal here: this create comes through the outbox
    // (offline included), and a refusal would drop the audio recorded for it.
    // A second meeting for the same event is kept; the lookup answers the
    // newest. Only the online create below refuses a duplicate.

    const inserted = await repo.createMeeting({
      id: meetingId,
      orgId,
      pageId,
      actor: actor.subjectId,
      createdAt: new Date(),
      ...(calendar ? { calendarEvent: calendar } : {}),
      by: eventBy(ctx),
    });
    if (inserted.ok) {
      await fileInSeries(ctx, bindings, inserted.value);
      const data: CreateMeetingResponse = { meeting: toPublicMeeting(inserted.value, actor.subjectId) };
      return successResponse(data, requestId, 201);
    }
    if (inserted.error.kind !== "conflict") return unavailable(requestId);
    if (inserted.error.entity === "page") {
      // The page is in the trash, or not this organization's.
      return errorResponse("conflict", "The page cannot hold a meeting", 409, requestId);
    }
    // The id or the page was taken between the read and the insert: by this
    // same create sent twice at once (a replay), by another meeting on the
    // page, or by a meeting of another organization, which this one must
    // learn nothing of.
    const again = await repo.getMeetingById(orgId, meetingId);
    if (again.ok) return replayOrClash(again.value, pageId, requestId, actor.subjectId);
    return again.error.kind === "not_found" ? meetingIdTaken(requestId) : unavailable(requestId);
  });
}

// ── GET /meetings ────────────────────────────────────────────

const WINDOW_MAX_MS = 31 * 24 * 60 * 60 * 1000;

/** `from` and `to` (ISO-8601 instants, both or neither), `from` before `to`, at most 31 days apart. */
function parseWindow(
  url: URL,
): { ok: true; value: { from?: Date; to?: Date } } | { ok: false; field: string; reason: string } {
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  if (fromParam === null && toParam === null) return { ok: true, value: {} };
  if (fromParam === null || toParam === null) {
    return { ok: false, field: fromParam === null ? "from" : "to", reason: "Give both from and to" };
  }
  const from = new Date(fromParam);
  const to = new Date(toParam);
  if (Number.isNaN(from.getTime())) return { ok: false, field: "from", reason: "Must be an ISO-8601 instant" };
  if (Number.isNaN(to.getTime())) return { ok: false, field: "to", reason: "Must be an ISO-8601 instant" };
  if (to.getTime() <= from.getTime()) return { ok: false, field: "to", reason: "Must be after from" };
  if (to.getTime() - from.getTime() > WINDOW_MAX_MS) return { ok: false, field: "to", reason: "Must be at most 31 days after from" };
  return { ok: true, value: { from, to } };
}

/**
 * How many more meetings are looked at, round by round, when too few of the
 * first ones are open to the caller. A round costs up to six of the 32 Worker
 * calls a request may make, so there are three at most.
 */
const LIST_FILL_SIZES = [READABLE_PAGES_MAX, READABLE_PAGES_MAX];

export async function handleListMeetings(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const params = parseListParams(new URL(ctx.request.url));
  if (!params.ok) return validationError(requestId, { [params.field]: [params.reason] });

  // The gate of the list: a member who may read meetings and pages. Which
  // meetings they see is decided page by page below (`visible`), by
  // pages-worker: a page may be restricted, or in a teamspace they are not in.
  // KX-4: someone with no role here may ask for the meeting of one page alone,
  // and is told of it when its transcript is open to guests and the page to them.
  const role = await isAllowed(bindings, actor, orgId, ["meeting.read", "page.read"], requestId);
  if (!role) {
    const only = parsePagePublicId(new URL(ctx.request.url).searchParams.get("pageId") ?? "");
    if (!only || !mayBeGuest(actor)) return notFoundResponse(requestId);
    return withRepository(bindings.db, requestId, async (repo) => {
      const found = await repo.getMeetingByPageId(orgId, only);
      if (!found.ok) return found.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
      if (!openToGuests(found.value) || !(await canReadPage(bindings.pages, ctx.orgPublicId, pagePublicId(only), actor, requestId))) return notFoundResponse(requestId);
      return successResponse({ meetings: [toPublicMeeting(found.value, actor.subjectId)], nextCursor: null } satisfies ListMeetingsResponse, requestId);
    });
  }

  // Those whose page the caller can open: for an agent, what its member can
  // open, inside the connection's root page. Null when pages-worker could not
  // say, which answers 503: an empty list would read as "there are none".
  const visible = <T extends { pageId: string }>(meetings: T[]): Promise<T[] | null> =>
    filterReadable(bindings.pages, ctx.orgPublicId, meetings, pagePublicId, actor, requestId);
  /** A list of zero or one: a meeting looked up by what it belongs to. */
  const zeroOrOne = async (found: MeetingsResult<Meeting>): Promise<Response> => {
    if (!found.ok && found.error.kind !== "not_found") return unavailable(requestId);
    const items = await visible(found.ok ? [found.value] : []);
    if (!items) return unavailable(requestId);
    return successResponse({ meetings: items.map((m) => toPublicMeeting(m, actor.subjectId)), nextCursor: null } satisfies ListMeetingsResponse, requestId);
  };

  const calendarParam = new URL(ctx.request.url).searchParams.get("calendarEvent");
  if (calendarParam !== null) {
    // KG-15: the actor's own meeting for a calendar event, zero or one.
    if (calendarParam.length === 0 || calendarParam.length > 1100 || !/^(google|microsoft):./.test(calendarParam)) {
      return validationError(requestId, { calendarEvent: ["Must be provider:eventId"] });
    }
    return withRepository(bindings.db, requestId, async (repo) =>
      zeroOrOne(await repo.getMeetingByCalendarEvent(orgId, actor.subjectId, calendarParam)),
    );
  }

  // KG-5: `?pageId=pg_…` finds the meeting a page holds (the app asks it of
  // every page it opens). The answer is a list of zero or one, never a 404, so
  // an ordinary page costs no error. Like GET /meetings/{id}, it includes a
  // meeting whose page is in the trash.
  const pageParam = new URL(ctx.request.url).searchParams.get("pageId");
  if (pageParam !== null) {
    const pageUuid = parsePagePublicId(pageParam);
    if (!pageUuid) return validationError(requestId, { pageId: ["Must be a page id"] });
    return withRepository(bindings.db, requestId, async (repo) => zeroOrOne(await repo.getMeetingByPageId(orgId, pageUuid)));
  }

  // KG-32: only what the caller made or recorded. An agent acts as its member,
  // so `actor.subjectId` is the member's.
  const mineParam = new URL(ctx.request.url).searchParams.get("mine");
  if (mineParam !== null && mineParam !== "1") return validationError(requestId, { mine: ["Must be 1"] });
  const mine = mineParam === "1" ? { mineOf: actor.subjectId } : {};

  // KG-24: a window by when the meeting happened, at most 31 days.
  const window = parseWindow(new URL(ctx.request.url));
  if (!window.ok) return validationError(requestId, { [window.field]: [window.reason] });

  return withRepository(bindings.db, requestId, async (repo) => {
    // KG-31: a page is filled with meetings the caller can open, and its
    // cursor is the last of them, given only when another follows. So neither
    // a short page nor a cursor (it holds a meeting's id and time) says that
    // hidden meetings exist. Only when the rounds run out on thousands of
    // meetings is a short page given with a cursor: better that than to lose
    // the older ones the caller can open.
    const limit = agentListLimit(actor, params.value.limit);
    const kept: MeetingRef[] = [];
    let cursor = params.value.cursor;
    let more = true;
    // KG-33: the pages above the first ones are asked about in the same call.
    const openParents = new Set<string>();
    const askedParents = new Set<string>();
    for (const size of [limit + 1, ...LIST_FILL_SIZES]) {
      const listed = await repo.listMeetingRefs(orgId, { ...window.value, ...mine, limit: size, cursor });
      if (!listed.ok) return unavailable(requestId);
      const above = [...new Set(listed.value.items.flatMap((m) => (m.parentPageId ? [m.parentPageId] : [])))];
      const together = listed.value.items.length + above.length <= READABLE_PAGES_MAX ? above : [];
      const readable = await readablePageIds(bindings.pages, ctx.orgPublicId, [...new Set([...listed.value.items.map((m) => m.pageId), ...together])].map(pagePublicId), actor, requestId);
      if (!readable) return unavailable(requestId);
      for (const id of together) {
        askedParents.add(id);
        if (readable.has(pagePublicId(id))) openParents.add(id);
      }
      const items = listed.value.items.filter((m) => readable.has(pagePublicId(m.pageId)));
      kept.push(...items);
      more = listed.value.more;
      if (kept.length > limit || !more) break;
      const read = listed.value.items.at(-1)!;
      cursor = { at: read.createdAt.toISOString(), id: read.id };
    }
    const shown = kept.slice(0, limit);
    const last = shown.at(-1);
    const meetings = await repo.listMeetingsByIds(orgId, shown.map((m) => m.id));
    if (!meetings.ok) return unavailable(requestId);

    // KG-32: the page each is filed under. A page can be open to someone who
    // cannot open the one above it, so that one is asked about too, and its
    // title is read only once it is known to be open to them.
    const parentOf = new Map(shown.flatMap((m) => (m.parentPageId ? [[m.id, m.parentPageId] as const] : [])));
    const parents = [...new Set(parentOf.values())];
    const rest = parents.filter((id) => !askedParents.has(id));
    const late = await readablePageIds(bindings.pages, ctx.orgPublicId, rest.map(pagePublicId), actor, requestId);
    if (!late) return unavailable(requestId);
    const open = new Set([...[...openParents].map(pagePublicId), ...late]);
    const titles = await repo.getPageTitles(orgId, parents.filter((id) => open.has(pagePublicId(id))));
    if (!titles.ok) return unavailable(requestId);
    // KG-33: where each page is, for the app's sidebar. Under a page the caller
    // cannot open it is nowhere, as `filedUnder` has it: neither says that
    // there is one. Not for an agent, whose root page's parent is kept from it.
    const places = actor.agent ? null : await repo.getPagePlaces(orgId, shown.map((m) => m.pageId));
    if (places && !places.ok) return unavailable(requestId);
    const placeOf = (pageId: string): { page?: MeetingPagePlace } => {
      const place = places?.value.get(pageId);
      if (!place) return {};
      const parentId = place.parentId ? pagePublicId(place.parentId) : null;
      const hidden = parentId !== null && !open.has(parentId);
      return {
        page: {
          parentId: hidden ? null : parentId,
          teamspaceId: place.teamspaceId && !hidden ? teamspacePublicId(place.teamspaceId) : null,
          icon: place.icon,
          hasChildren: place.hasChildren,
        },
      };
    };
    const filedUnder = (meetingId: string): MeetingFiledUnder | null => {
      const parent = parentOf.get(meetingId);
      const title = parent === undefined ? undefined : titles.value.get(parent);
      return parent === undefined || title === undefined ? null : { pageId: pagePublicId(parent), title };
    };
    return successResponse(
      {
        meetings: meetings.value.map((m) => ({ ...toPublicMeeting(m, actor.subjectId), filedUnder: filedUnder(m.id), ...placeOf(m.pageId) })),
        nextCursor: last && (kept.length > limit || more) ? encodeTimeCursor(last.createdAt.toISOString(), last.id) : null,
      } satisfies ListMeetingsResponse,
      requestId,
    );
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
    const data: GetMeetingResponse = { meeting: toPublicMeeting(found.value, actor.subjectId) };
    return successResponse(data, requestId);
  });
}
