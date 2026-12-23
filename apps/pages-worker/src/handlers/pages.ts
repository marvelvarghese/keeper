import { fills } from "@saas/db/databases";
import { executeBatch } from "@saas/db/d1";
import { recomputeAfter } from "../databases/compute.js";
import { COVER_PRESETS, PAGE_ERROR_CODES, PAGE_JSON_BODY_MAX_BYTES, isClientPageId, type PageBlockInput } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import type { Page, PagesResult, UpdatePageInput } from "@saas/db/pages";
import {
  effectiveActorId,
  isPageAllowedForAgent,
  isRootPageOfAgent,
  trimBreadcrumbForAgent,
} from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { accessTo, atLeast, filterReadable, nearestRestriction, resolveAccess, sectionAccess, subtreeAllowed } from "../access.js";
import { seedBlockIdForPage } from "@saas/blocks/seed";
import { seedDoc } from "../doc/merge.js";
import { roomSaved } from "../room-broadcast.js";
import { untouched } from "./untouched.js";
import { appendToPage, CONTENT_BODY_MAX_BYTES, mergeErrorResponse, pageChanged, readMarkdown } from "./doc.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parseFilePublicId, parsePagePublicId, parseTeamspacePublicId, teamspacePublicId } from "../ids.js";
import {
  decodeKeyCursor,
  decodePositionCursor,
  encodeKeyCursor,
  encodePositionCursor,
  parseLimit,
  parsePageParams,
} from "../pagination.js";
import { keyAfter, keyBetween } from "../positions.js";
import { isRestricted } from "../unnamed-events.js";
import { createDatabaseFor } from "./databases.js";
import { toPublicCrumb, toPublicLibraryPage, toPublicPage } from "../present.js";
import { sealCursor, unsealCursorParam } from "../cursor-seal.js";
import { rememberRemoved } from "../knowledge/removed.js";
import { recheckRooms } from "./sharing.js";
import {
  appendFileEvent,
  appendPageEvent,
  pageInTrash,
  pageLabel,
  pageNotFound,
  POSITION_ATTEMPTS,
  positionConflict,
  readJsonBody,
  readSmallJsonObject,
  resolveFileStore,
  unavailable,
  withDatabase,
  type RouteContext,
} from "./shared.js";

const TITLE_MAX = 500;
const ICON_MAX = 200;
const COVER_MAX = 500;
const VALID_COVER_PRESETS: ReadonlySet<string> = new Set(COVER_PRESETS);

type Fields = Record<string, string[]>;

/** A page id from a request body: `undefined` = absent, `null` = explicit null, `false` = malformed. */
function readPageId(value: unknown, nullable: boolean): Uuid | null | undefined | false {
  if (value === undefined) return undefined;
  if (value === null) return nullable ? null : false;
  if (typeof value !== "string") return false;
  return parsePagePublicId(value) ?? false;
}

/** A teamspace id from a request body: `undefined` = absent, `null` = the workspace section, `false` = malformed. */
function readTeamspaceId(value: unknown): Uuid | null | undefined | false {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") return false;
  return parseTeamspacePublicId(value) ?? false;
}

/** KT-2: an archived teamspace keeps its pages and takes no new ones at its top level. */
function teamspaceArchived(requestId: string): Response {
  return errorResponse("conflict", "The teamspace is archived", 409, requestId, { reason: "teamspace_archived" });
}

/** The write lost its sibling position to another writer: compute it again. */
function isPositionTaken(result: PagesResult<unknown>): boolean {
  return !result.ok && result.error.kind === "conflict" && result.error.entity === "position";
}

function readText(
  body: Record<string, unknown>,
  key: string,
  max: number,
  nullable: boolean,
  fields: Fields,
): string | null | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (value === null && nullable) return null;
  if (typeof value !== "string" || value.length > max) {
    fields[key] = [`Must be a string of at most ${max} characters${nullable ? ", or null" : ""}`];
    return undefined;
  }
  return value;
}

// ── POST /pages ──────────────────────────────────────────────

/** 409 for a client-chosen id that is taken otherwise: nothing about the page that holds it. */
function pageIdTaken(requestId: string): Response {
  return errorResponse("conflict", "This page id is already in use", 409, requestId);
}

/**
 * What a create with a client-chosen id (KN-1) answers when that id already
 * names `existing`, a page of this organization: the same create again — same
 * parent (at the top level, same teamspace), same title, a live page — is a replay and gets the page (200, no
 * second seed, no second place in the tree); anything else is a clash (409).
 */
function replayOrClash(existing: Page, parent: Uuid | null, teamspace: Uuid | null, title: string, requestId: string): Response {
  const same =
    existing.kind === "page" &&
    existing.trashedAt === null &&
    (existing.parentId ?? null) === parent &&
    (parent !== null || existing.teamspaceId === teamspace) &&
    existing.title === title;
  if (!same) return pageIdTaken(requestId);
  return successResponse({ page: toPublicPage(existing) }, requestId, 200);
}

async function readCreateBody(request: Request, requestId: string): Promise<Record<string, unknown> | Response> {
  const read = await readJsonBody(request, CONTENT_BODY_MAX_BYTES);
  const tooLarge = (maxBytes: number) => errorResponse("bad_request", "Payload too large", 413, requestId, { maxBytes });
  if (!read.ok) {
    return read.reason === "too_large" ? tooLarge(CONTENT_BODY_MAX_BYTES) : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  if (read.value.content === undefined && read.bytes > PAGE_JSON_BODY_MAX_BYTES) return tooLarge(PAGE_JSON_BODY_MAX_BYTES);
  return read.value;
}

export async function handleCreatePage(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  // KU-1: `content` makes the body bigger than any other create; without it
  // the usual limit still holds.
  const body = await readCreateBody(ctx.request, requestId);
  if (body instanceof Response) return body;

  const fields: Fields = {};
  // A client-chosen id (KN-1): a v4 UUID, so it is as unguessable as one the
  // server makes. It grants nothing: the parent decides, below, as always.
  let clientId: Uuid | null = null;
  if (body.id !== undefined) {
    clientId = isClientPageId(body.id) ? parsePagePublicId(body.id) : null;
    if (!clientId) fields.id = ["Must be a page id made from a version 4 UUID: pg_ and 32 lowercase hex digits"];
  }
  const title = readText(body, "title", TITLE_MAX, false, fields) ?? "";
  const icon = readText(body, "icon", ICON_MAX, true, fields) ?? null;
  const parentId = readPageId(body.parentId, true);
  if (parentId === false) fields.parentId = ["Must be a page id, or null for a top-level page"];
  const teamspaceId = readTeamspaceId(body.teamspaceId);
  if (teamspaceId === false) fields.teamspaceId = ["Must be a teamspace id, or null for the workspace section"];
  else if (teamspaceId && parentId) fields.teamspaceId = ["Only for a top-level page; a page is in its parent's teamspace"];
  const afterId = readPageId(body.afterId, false);
  if (afterId === false) fields.afterId = ["Must be a page id"];
  // KD-2: a database too; a row is made by POST /databases/{id}/rows.
  if (body.kind !== undefined && body.kind !== "page" && body.kind !== "database") {
    fields.kind = ["Must be page or database"];
  }
  const kind: "page" | "database" = body.kind === "database" ? "database" : "page";
  if (body.inline !== undefined && typeof body.inline !== "boolean") fields.inline = ["Must be true or false"];
  if (kind === "database" && clientId) fields.id = ["A database's id is chosen by the server"];
  // KU-1: read before anything is written, so Markdown that cannot be a page
  // never leaves an empty one behind.
  let content: PageBlockInput[] = [];
  if (body.content !== undefined && body.content !== null) {
    const parsed = readMarkdown((body.content as { markdown?: unknown }).markdown);
    if (!parsed.ok) fields["content.markdown"] = [parsed.message];
    else if (kind === "database") fields.content = ["A database has no content"];
    else content = parsed.blocks;
  }
  if (Object.keys(fields).length > 0 || parentId === false || teamspaceId === false || afterId === false) {
    return validationError(requestId, fields);
  }
  const parent: Uuid | null = parentId ?? null;
  const teamspace: Uuid | null = parent ? null : (teamspaceId ?? null);

  // KS-4 review: under a parent, edit on that parent (a restriction there
  // decides, and a guest with edit there may); at the top, the level of the
  // section it goes to (KT-2): the workspace's, or the teamspace's.
  if (parent) {
    if (!(await isAllowed(bindings, actor, orgId, "page.create", requestId, parent))) return denied(requestId);
  } else {
    const section = await sectionAccess(bindings, actor, orgId, teamspace, requestId);
    if (!atLeast(section.level, "edit")) return denied(requestId);
    if (section.teamspace?.archivedAt) return teamspaceArchived(requestId);
  }

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (actor.agent?.rootPageId) {
      if (!parent || !(await isPageAllowedForAgent(repo, orgId, actor, parent))) {
        return denied(requestId);
      }
    }
    if (clientId) {
      // Already made (by this same create, the first time it was sent)?
      const existing = await repo.getPage(orgId, clientId);
      if (existing.ok) return replayOrClash(existing.value, parent, teamspace, title, requestId);
      if (existing.error.kind !== "not_found") return unavailable(requestId);
    }
    if (parent) {
      const parentPage = await repo.getPage(orgId, parent);
      if (!parentPage.ok) {
        return parentPage.error.kind === "not_found"
          ? pageNotFound(requestId)
          : unavailable(requestId);
      }
      if (parentPage.value.trashedAt) return pageInTrash(requestId, "The parent page is in the trash");
    }

    // Read the neighbours, compute a position, insert. Another writer can
    // take that position between the read and the insert; the unique index on
    // (parent, position) then refuses this one, and it reads and computes again.
    let created: PagesResult<Page> | null = null;
    for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt++) {
      let position: string;
      if (afterId) {
        const after = await repo.getPage(orgId, afterId);
        if (!after.ok && after.error.kind !== "not_found") return unavailable(requestId);
        if (!after.ok || after.value.trashedAt || after.value.parentId !== parent || (!parent && after.value.teamspaceId !== teamspace)) {
          return validationError(requestId, { afterId: ["Must be a page under the same parent"] });
        }
        const next = await repo.nextSiblingPosition(orgId, parent, after.value.position, teamspace);
        if (!next.ok) return unavailable(requestId);
        position = keyBetween(after.value.position, next.value) ?? keyAfter(after.value.position);
      } else {
        const last = await repo.lastChildPosition(orgId, parent, teamspace);
        if (!last.ok) return unavailable(requestId);
        position = keyAfter(last.value);
      }

      created = await repo.createPage({
        id: clientId ?? (crypto.randomUUID() as Uuid),
        orgId,
        parentId: parent,
        teamspaceId: teamspace,
        kind,
        title,
        icon,
        position,
        actor: effectiveActorId(actor),
        createdAt: new Date(),
      });
      if (created.ok || !isPositionTaken(created)) break;
    }
    if (!created) return unavailable(requestId);
    if (!created.ok && created.error.kind === "conflict" && created.error.entity === "page") {
      // The id was taken between the read above and the insert: by this same
      // create sent twice at once (a replay), or by another page. Or it is
      // taken in another organization, which this one must learn nothing of.
      if (!clientId) return unavailable(requestId);
      const existing = await repo.getPage(orgId, clientId);
      if (existing.ok) return replayOrClash(existing.value, parent, teamspace, title, requestId);
      return existing.error.kind === "not_found" ? pageIdTaken(requestId) : unavailable(requestId);
    }
    if (!created.ok) {
      if (isPositionTaken(created)) return positionConflict(requestId);
      // The parent was trashed or removed between the check and the insert.
      return created.error.kind === "conflict"
        ? pageInTrash(requestId, "The parent page is no longer available")
        : unavailable(requestId);
    }

    // KD-2: a database gets its kp_databases row, a Status property and a
    // Table view. Without them it is no database: the page goes back out.
    if (kind === "database") {
      const made = await createDatabaseFor(executor, orgId, created.value.id as Uuid, body.inline === true);
      if (!made) {
        await repo.trashPage(orgId, created.value.id as Uuid, new Date()).catch(() => null);
        return unavailable(requestId);
      }
    }

    // Every reader of the new page must start from the same document root
    // (see seedDoc). Best effort: without it the page is still valid, empty.
    // Before the audit event, not after: if the audit write fails this answers
    // 503, and the page it leaves behind is then at least a complete one.
    await seedDoc(
      executor,
      {
        orgId,
        pageId: created.value.id as Uuid,
        actor: {
          subjectId: actor.subjectId,
          subjectType: actor.subjectType,
          agentConnectionId: actor.agent?.connectionId,
        },
      },
      { repo },
    ).catch(() => null);

    // KU-1: the content takes the place of the seed's empty paragraph. If it
    // cannot be written the page goes to the trash, and the caller is told.
    if (content.length > 0) {
      const id = created.value.id as Uuid;
      const written = await appendToPage(ctx, bindings, repo, executor, {
        pageId: id,
        blocks: content,
        replaceBlockIds: [seedBlockIdForPage(pagePublicId(id))],
      });
      if (!written.ok) {
        await repo.trashPage(orgId, id, new Date()).catch(() => null);
        return mergeErrorResponse(written.error, requestId);
      }
    }

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.created",
      created.value,
      `Created ${pageLabel(created.value)}`,
      { parentId: parent ? pagePublicId(parent) : null, ...(created.value.teamspaceId ? { teamspaceId: teamspacePublicId(created.value.teamspaceId) } : {}) },
    );
    if (!audited) return unavailable(requestId);

    return successResponse({ page: toPublicPage(created.value) }, requestId, 201);
  });
}

// ── GET /pages?parent=<id|root> ──────────────────────────────

/**
 * `GET /pages?all=1` (KG-23): every page the member can open, flat, sorted by
 * last edit or title, filtered to the member's own pages or one top-level
 * page, paged by an opaque (sort key, id) cursor.
 */
async function listLibrary(
  ctx: RouteContext,
  url: URL,
  bindings: Exclude<ReturnType<typeof requireBindings>, Response>,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const fields: Fields = {};
  // KS-6 (review H1): the cursor is sealed; it names no page.
  if (!(await unsealCursorParam(ctx.env, orgId, "library", url))) return validationError(requestId, { cursor: ["Is not a cursor this list issued"] });
  const sortParam = url.searchParams.get("sort") ?? "edited";
  if (sortParam !== "edited" && sortParam !== "title") fields.sort = ["Must be edited or title"];
  const limit = parseLimit(url);
  if (!limit.ok) fields[limit.field] = [limit.reason];
  const mine = url.searchParams.get("mine");
  if (mine !== null && mine !== "1") fields.mine = ["Must be 1 when given"];
  const rootParam = url.searchParams.get("root");
  const rootId = rootParam === null ? undefined : parsePagePublicId(rootParam);
  if (rootId === null) fields.root = ["Must be a page id"];
  const cursorParam = url.searchParams.get("cursor");
  const after = cursorParam === null ? undefined : decodeKeyCursor(cursorParam);
  if (after === null) fields.cursor = ["Is not a cursor this list issued"];
  if (Object.keys(fields).length > 0 || !limit.ok) return validationError(requestId, fields);
  const sort = sortParam as "edited" | "title";

  return withDatabase(bindings.db, requestId, async (repo) => {
    const confinedTo = actor.agent?.rootPageId ?? undefined;
    const [allowed, listed] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId),
      repo.listLibrary(orgId, {
        sort,
        limit: limit.value + 1,
        ...(after ? { after } : {}),
        ...(mine === "1" ? { createdBy: effectiveActorId(actor) } : {}),
        ...(rootId ? { rootId } : {}),
        ...(confinedTo ? { confinedTo } : {}),
      }),
    ]);
    if (!allowed) return denied(requestId);
    if (!listed.ok) return unavailable(requestId);
    const rows = listed.value.slice(0, limit.value);
    const last = rows[rows.length - 1];
    const cursor = listed.value.length > limit.value && last ? await sealCursor(ctx.env, orgId, "library", encodeKeyCursor(last.sortKey, last.id)) : null;
    const readable = await filterReadable(bindings, actor, orgId, rows, (p) => p.id, requestId);
    // KS-6 (review M1): a top-level page the caller cannot open is not named;
    // the page stands as its own root.
    const roots = await resolveAccess(bindings, actor, orgId, [...new Set(readable.map((p) => p.rootId))], requestId);
    const pages = readable.map((p) =>
      atLeast(roots.get(p.rootId) ?? "none", "view") ? toPublicLibraryPage(p, confinedTo) : { ...toPublicLibraryPage(p, confinedTo), root: { id: pagePublicId(p.id), title: p.title } },
    );
    return Response.json(
      { data: { pages }, meta: { requestId, cursor } },
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

export async function handleListPages(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const url = new URL(ctx.request.url);
  if (url.searchParams.get("all") === "1") return listLibrary(ctx, url, bindings);
  const rawQuery = url.searchParams.get("q");
  if (rawQuery !== null) {
    const query = rawQuery.trim();
    if (query.length > 200) {
      return validationError(requestId, { q: ["Must be at most 200 characters"] });
    }
    const rawLimit = url.searchParams.get("limit");
    let searchLimit = 20;
    if (rawLimit !== null) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
        return validationError(requestId, { limit: ["Must be an integer between 1 and 20"] });
      }
      searchLimit = parsed;
    }
    if (query.length === 0) {
      return withDatabase(bindings.db, requestId, async () => {
        if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return denied(requestId);
        return Response.json(
          { data: { pages: [] }, meta: { requestId, cursor: null } },
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });
    }
    return withDatabase(bindings.db, requestId, async (repo) => {
      const confinedRoot = actor.agent?.rootPageId ?? undefined;
      const [allowed, results] = await Promise.all([
        isAllowed(bindings, actor, orgId, "page.read", requestId),
        repo.searchPagesByTitle(
          orgId,
          query,
          confinedRoot ? { limit: searchLimit, rootPageId: confinedRoot } : { limit: searchLimit },
        ),
      ]);
      if (!allowed) return denied(requestId);
      if (!results.ok) return unavailable(requestId);
      return Response.json(
        {
          data: {
            pages: (await filterReadable(bindings, actor, orgId, results.value, (p) => p.id, requestId)).map((p) =>
              toPublicPage(p, actor.agent?.rootPageId),
            ),
          },
          meta: { requestId, cursor: null },
        },
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
  }

  if (!(await unsealCursorParam(ctx.env, orgId, "children", url))) return validationError(requestId, { cursor: ["Is not a cursor this list issued"] });
  const paging = parsePageParams(url, decodePositionCursor);
  if (!paging.ok) return validationError(requestId, { [paging.field]: [paging.reason] });

  const parentParam = url.searchParams.get("parent");
  let parent: Uuid | null = null;
  if (parentParam !== null && parentParam !== "root") {
    parent = parsePagePublicId(parentParam);
    if (!parent) return pageNotFound(requestId);
  }
  // KT-2: one section of the top level. A teamspace the caller cannot read, or
  // that does not exist, lists nothing: the two look the same.
  const teamspaceParam = url.searchParams.get("teamspace");
  let teamspaceFilter: { teamspaceId?: Uuid | null } = {};
  if (teamspaceParam !== null) {
    if (parent) return validationError(requestId, { teamspace: ["Only with parent=root"] });
    const teamspaceId = teamspaceParam === "none" ? null : parseTeamspacePublicId(teamspaceParam);
    if (teamspaceParam !== "none" && !teamspaceId) return validationError(requestId, { teamspace: ["Must be a teamspace id, or none"] });
    teamspaceFilter = { teamspaceId };
  }
  // KG-33: the app's tree. A meeting at the top of the workspace's own section
  // is under Meetings there, not among the pages; and a page that holds a
  // meeting says so. Without it the answer is what it always was.
  const meetingsParam = url.searchParams.get("meetings");
  if (meetingsParam !== null && meetingsParam !== "filed") return validationError(requestId, { meetings: ["Must be filed"] });
  const filedMeetings = meetingsParam === "filed";

  return withDatabase(bindings.db, requestId, async (repo) => {
    const confinedRoot = actor.agent?.rootPageId ?? null;
    if (confinedRoot && parent === null) {
      const [allowed, rootPage] = await Promise.all([
        isAllowed(bindings, actor, orgId, "page.read", requestId),
        repo.getPage(orgId, confinedRoot),
      ]);
      if (!allowed) return denied(requestId);
      if (!rootPage.ok && rootPage.error.kind !== "not_found") return unavailable(requestId);
      // KS-6 (review M2): the root is listed only when the member may open it.
      const opens = rootPage.ok && atLeast(await accessTo(bindings, actor, orgId, confinedRoot, requestId), "view");
      const items =
        rootPage.ok && opens && !rootPage.value.trashedAt ? [toPublicPage(rootPage.value, confinedRoot)] : [];
      return Response.json(
        { data: { pages: items }, meta: { requestId, cursor: null } },
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    // The authorization round trip and the reads do not depend on each other;
    // the rows are simply discarded on a deny.
    // KS-4: a parent's children need the parent readable, and each is kept
    // only when the caller may open it.
    const [allowed, inScope, parentPage, children] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, parent ?? undefined),
      parent ? isPageAllowedForAgent(repo, orgId, actor, parent) : true,
      parent ? repo.getPage(orgId, parent) : null,
      repo.listChildren(orgId, parent, { ...paging.value, ...teamspaceFilter, filedMeetings }),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (parentPage && !parentPage.ok) {
      return parentPage.error.kind === "not_found"
        ? pageNotFound(requestId)
        : unavailable(requestId);
    }
    if (!children.ok) return unavailable(requestId);

    // KS-6 (review L1): sealed, so it does not name the last child read, which may be hidden.
    const cursor = children.value.nextCursor
      ? await sealCursor(ctx.env, orgId, "children", encodePositionCursor(children.value.nextCursor.position, children.value.nextCursor.id))
      : null;
    return Response.json(
      {
        data: {
          pages: (await filterReadable(bindings, actor, orgId, children.value.items, (p) => p.id, requestId)).map((p) =>
            toPublicPage(p, actor.agent?.rootPageId),
          ),
        },
        meta: { requestId, cursor },
      },
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

// ── GET /pages/{id} ──────────────────────────────────────────

export async function handleGetPage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  return withDatabase(bindings.db, requestId, async (repo) => {
    const [allowed, inScope, page, ancestors] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      repo.getPage(orgId, pageId),
      repo.getAncestors(orgId, pageId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (!ancestors.ok) return unavailable(requestId);

    // Opening a page is what fills a person's "recents". Best effort: a
    // failed bookkeeping write must not fail the read.
    if (actor.subjectType === "user" && !actor.agent && !page.value.trashedAt) {
      await repo.touchRecent(orgId, actor.subjectId, pageId, new Date());
    }

    // KS-4: the breadcrumb stops below the nearest ancestor the caller cannot open.
    const levels = await resolveAccess(bindings, actor, orgId, ancestors.value.map((c) => c.id), requestId);
    const readable: typeof ancestors.value = [];
    for (let i = ancestors.value.length - 1; i >= 0; i -= 1) {
      const crumb = ancestors.value[i]!;
      if (!atLeast(levels.get(crumb.id) ?? "none", "view")) break;
      readable.unshift(crumb);
    }
    const visibleCrumbs = trimBreadcrumbForAgent(actor, readable);
    return successResponse(
      {
        page: toPublicPage(page.value, actor.agent?.rootPageId),
        breadcrumb: visibleCrumbs.map(toPublicCrumb),
      },
      requestId,
    );
  });
}

// ── PATCH /pages/{id} ────────────────────────────────────────

export async function handleUpdatePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;

  const fields: Fields = {};
  const title = readText(body, "title", TITLE_MAX, false, fields);
  const icon = readText(body, "icon", ICON_MAX, true, fields);
  const cover = readText(body, "cover", COVER_MAX, true, fields);
  let coverFileId: Uuid | null = null;
  if (typeof cover === "string") {
    if (cover.startsWith("preset:")) {
      const preset = cover.slice("preset:".length);
      if (!VALID_COVER_PRESETS.has(preset)) {
        fields.cover = [`Cover preset must be one of: ${COVER_PRESETS.join(", ")}`];
      }
    } else {
      const parsed = parseFilePublicId(cover);
      if (!parsed) {
        fields.cover = ["Cover must be null, a preset:<name>, or a file_<32hex> id"];
      } else {
        coverFileId = parsed;
      }
    }
  }
  const parentId = readPageId(body.parentId, true);
  if (parentId === false) fields.parentId = ["Must be a page id, or null for the top level"];
  // KT-2: the top of another section. With parentId null, or alone.
  const teamspaceId = readTeamspaceId(body.teamspaceId);
  if (teamspaceId === false) fields.teamspaceId = ["Must be a teamspace id, or null for the workspace section"];
  else if (teamspaceId !== undefined && parentId) fields.teamspaceId = ["Only for the top level; a page is in its parent's teamspace"];
  const afterId = readPageId(body.afterId, false);
  if (afterId === false) fields.afterId = ["Must be a page id"];
  const beforeId = readPageId(body.beforeId, false);
  if (beforeId === false) fields.beforeId = ["Must be a page id"];
  if (afterId && beforeId) fields.beforeId = ["Send afterId or beforeId, not both"];
  if (Object.keys(fields).length > 0 || parentId === false || teamspaceId === false || afterId === false || beforeId === false) {
    return validationError(requestId, fields);
  }
  if (
    title === undefined &&
    icon === undefined &&
    cover === undefined &&
    parentId === undefined &&
    teamspaceId === undefined &&
    !afterId &&
    !beforeId
  ) {
    return validationError(requestId, { body: ["Nothing to change"] });
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (current.value.trashedAt) return pageInTrash(requestId);
    // KT-2 review: a row lives in its database, whose queries show it by
    // `database_id`. Anywhere else, its page and its row would answer to
    // different people.
    if (current.value.kind === "row") {
      const why = ["A row stays in its database"];
      if (teamspaceId !== undefined) return validationError(requestId, { teamspaceId: why });
      if (parentId !== undefined && parentId !== current.value.databaseId) return validationError(requestId, { parentId: why });
    }

    if (coverFileId) {
      const file = await repo.getFile(orgId, coverFileId);
      if (!file.ok) {
        return file.error.kind === "not_found"
          ? validationError(requestId, { cover: ["Cover file must exist in this workspace"] })
          : unavailable(requestId);
      }
      if (
        !(await isPageAllowedForAgent(repo, orgId, actor, file.value.pageId as Uuid)) ||
        // KS-4 review: a cover is a file of a page the caller may open.
        !(await isAllowed(bindings, actor, orgId, "page.read", requestId, file.value.pageId as Uuid))
      ) {
        return validationError(requestId, { cover: ["Cover file must exist in this workspace"] });
      }
    }

    const targetParent: Uuid | null =
      parentId !== undefined ? parentId : teamspaceId !== undefined ? null : (current.value.parentId as Uuid | null);
    // KT-2: the section it lands in: its new parent's, the one named, or its
    // own (moving a sub-page "to the top" keeps it in its teamspace).
    const fromSection = current.value.teamspaceId as Uuid | null;
    let toSection: Uuid | null = teamspaceId !== undefined ? teamspaceId : fromSection;
    const moving = targetParent !== current.value.parentId || (targetParent === null && toSection !== fromSection);
    const repositioning = moving || afterId !== undefined || beforeId !== undefined;

    // KS-4 review: a move needs edit on where it lands (the section's level at
    // the top), the anchor it lands beside readable, and full on the page when
    // it crosses a restriction: leaving or entering one changes who can open
    // it. KT-2: so does crossing from one section to another, and that changes
    // it for every page below, so it needs full on all of them.
    let crossesRestriction = false;
    if (moving) {
      if (targetParent) {
        if (!(await isAllowed(bindings, actor, orgId, "page.create", requestId, targetParent))) return denied(requestId);
        const parentPage = await repo.getPage(orgId, targetParent);
        if (!parentPage.ok) return parentPage.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
        toSection = parentPage.value.teamspaceId as Uuid | null;
      } else {
        const section = await sectionAccess(bindings, actor, orgId, toSection, requestId);
        if (!atLeast(section.level, "edit")) return denied(requestId);
        if (section.teamspace?.archivedAt && toSection !== fromSection) return teamspaceArchived(requestId);
      }
      const [from, to] = await Promise.all([
        nearestRestriction(bindings, orgId, current.value.parentId),
        nearestRestriction(bindings, orgId, targetParent),
      ]);
      if (from === "unknown" || to === "unknown") return unavailable(requestId);
      const changesSection = toSection !== fromSection;
      crossesRestriction = from !== to || changesSection;
      if (crossesRestriction && !(await isAllowed(bindings, actor, orgId, "page.purge", requestId, pageId))) return denied(requestId);
      if (changesSection && !(await subtreeAllowed(bindings, actor, orgId, pageId, "all", "full", requestId))) {
        return errorResponse("conflict", "Some pages inside this one are not yours to move to another teamspace", 409, requestId);
      }
    }
    for (const anchor of [afterId, beforeId]) {
      if (anchor && anchor !== pageId && !(await isAllowed(bindings, actor, orgId, "page.read", requestId, anchor))) {
        return validationError(requestId, { [anchor === afterId ? "afterId" : "beforeId"]: ["Must be another page under the target parent"] });
      }
    }

    if (repositioning && isRootPageOfAgent(actor, pageId)) {
      return denied(requestId);
    }
    if (actor.agent?.rootPageId && moving) {
      if (!targetParent || !(await isPageAllowedForAgent(repo, orgId, actor, targetParent))) {
        return denied(requestId);
      }
    }

    if (moving && targetParent) {
      if (targetParent === pageId) {
        return errorResponse(PAGE_ERROR_CODES.PAGE_CYCLE, "A page cannot be moved under itself", 409, requestId);
      }
      const parentPage = await repo.getPage(orgId, targetParent);
      if (!parentPage.ok) {
        return parentPage.error.kind === "not_found"
          ? pageNotFound(requestId)
          : unavailable(requestId);
      }
      if (parentPage.value.trashedAt) return pageInTrash(requestId, "The parent page is in the trash");
      const cycle = await repo.isSelfOrDescendant(orgId, pageId, targetParent);
      if (!cycle.ok) return unavailable(requestId);
      if (cycle.value) {
        return errorResponse(
          PAGE_ERROR_CODES.PAGE_CYCLE,
          "A page cannot be moved under one of its own descendants",
          409,
          requestId,
        );
      }
    }

    // Where it lands among its (new) siblings: read the neighbours, compute a
    // position, write. If another writer took that position meanwhile the
    // unique index refuses the write, and this reads and computes again.
    const anchorId = afterId ?? beforeId;
    let updated: PagesResult<Page> | null = null;
    for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt++) {
      let position: string | undefined;
      if (anchorId) {
        const field = afterId ? "afterId" : "beforeId";
        const anchor = anchorId === pageId ? null : await repo.getPage(orgId, anchorId);
        if (anchor && !anchor.ok && anchor.error.kind !== "not_found") return unavailable(requestId);
        if (!anchor || !anchor.ok || anchor.value.trashedAt || anchor.value.parentId !== targetParent || anchor.value.teamspaceId !== toSection) {
          return validationError(requestId, { [field]: ["Must be another page under the target parent"] });
        }
        const at = anchor.value.position;
        const neighbour = afterId
          ? await repo.nextSiblingPosition(orgId, targetParent, at, toSection)
          : await repo.previousSiblingPosition(orgId, targetParent, at, toSection);
        if (!neighbour.ok) return unavailable(requestId);
        const between = afterId ? keyBetween(at, neighbour.value) : keyBetween(neighbour.value, at);
        // No key between them: the anchor moved between the two reads.
        if (!between) continue;
        position = between;
      } else if (moving) {
        const last = await repo.lastChildPosition(orgId, targetParent, toSection);
        if (!last.ok) return unavailable(requestId);
        position = keyAfter(last.value);
      }

      const input: UpdatePageInput = { actor: effectiveActorId(actor), updatedAt: new Date() };
      if (title !== undefined && title !== null) input.title = title;
      if (icon !== undefined) input.icon = icon;
      if (cover !== undefined) input.cover = cover;
      if (moving) {
        input.parentId = targetParent;
        input.section = { from: fromSection, to: toSection };
      }
      if (position !== undefined) input.position = position;

      updated = await repo.updatePage(orgId, pageId, input);
      if (updated.ok || !isPositionTaken(updated)) break;
    }
    if (!updated || isPositionTaken(updated)) return positionConflict(requestId);
    if (!updated.ok) {
      // The guarded statement matched nothing: the page was trashed, or the
      // tree changed so that this move would now close a loop.
      return updated.error.kind === "conflict"
        ? errorResponse("conflict", "The page changed while it was being updated; try again", 409, requestId)
        : unavailable(requestId);
    }

    // A move between parents is audited; a rename or a reorder among the same
    // siblings is not.
    if (moving) {
      const audited = await appendPageEvent(
        executor,
        ctx,
        "page.moved",
        updated.value,
        `Moved ${pageLabel(updated.value)}`,
        {
          fromParentId: current.value.parentId ? pagePublicId(current.value.parentId) : null,
          toParentId: targetParent ? pagePublicId(targetParent) : null,
          ...(toSection !== fromSection
            ? { fromTeamspaceId: fromSection ? teamspacePublicId(fromSection) : null, toTeamspaceId: toSection ? teamspacePublicId(toSection) : null }
            : {}),
        },
      );
      if (!audited) return unavailable(requestId);
    }

    if (title !== undefined) {
      // KA-3: a row's title, or the row going or coming back, reaches the rollups and formulas that read it.
      if (updated.value.kind === "row" && updated.value.databaseId) await recomputeAfter(executor, orgId, [{ databaseId: updated.value.databaseId, rowIds: [pageId] }]);
    }
    // KS-6 (review L2): who may open it changed, so its rooms (and those below) re-check now.
    if (crossesRestriction) await recheckRooms(ctx, bindings, pageId);
    return successResponse({ page: toPublicPage(updated.value, actor.agent?.rootPageId) }, requestId);
  });
}

// ── DELETE /pages/{id}  and  DELETE /pages/{id}?permanent=1 ──

export async function handleDeletePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const permanent = new URL(ctx.request.url).searchParams.get("permanent");
  if (permanent === "1" || permanent === "true") return purgePage(ctx, pageId);
  return trashPage(ctx, pageId);
}

async function trashPage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.delete", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (isRootPageOfAgent(actor, pageId)) return denied(requestId);
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (current.value.trashedAt) return pageInTrash(requestId, "The page is already in the trash");
    // KH-4: `?untouchedSince=<its document's version>&title=`: only while it is as it was made.
    const params = new URL(ctx.request.url).searchParams;
    const since = params.get("untouchedSince");
    if (since !== null) {
      if (!/^\d{1,9}$/.test(since)) return validationError(requestId, { untouchedSince: ["Must be a version of the page's document"] });
      if (!(await roomSaved(ctx))) return unavailable(requestId);
      const now = await repo.getPage(orgId, pageId);
      if (!now.ok) return unavailable(requestId);
      if (!(await untouched(repo, executor, orgId, now.value, { title: params.get("title") ?? "", seq: Number(since) }))) return pageChanged(requestId);
    }
    // KS-4 review: the trash takes every live page under this one.
    if (!(await subtreeAllowed(bindings, actor, orgId, pageId, "live", "edit", requestId))) return errorResponse("conflict", "Some pages inside this one are not yours to change", 409, requestId);

    const trashed = await repo.trashPage(orgId, pageId, new Date());
    if (!trashed.ok) {
      return trashed.error.kind === "conflict"
        ? pageInTrash(requestId, "The page is already in the trash")
        : unavailable(requestId);
    }
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return unavailable(requestId);

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.trashed",
      page.value,
      `Moved ${pageLabel(page.value)} to the trash`,
      { trashedCount: trashed.value },
    );
    if (!audited) return unavailable(requestId);

    // KA-3: a row's title, or the row going or coming back, reaches the rollups and formulas that read it.
    if (page.value.kind === "row" && page.value.databaseId) await recomputeAfter(executor, orgId, [{ databaseId: page.value.databaseId, rowIds: [pageId] }]);
    return successResponse({ page: toPublicPage(page.value), trashedCount: trashed.value }, requestId);
  });
}

async function purgePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.purge", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (isRootPageOfAgent(actor, pageId)) return denied(requestId);
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    const notInTrash = () =>
      errorResponse("conflict", "Only a page in the trash can be deleted permanently", 409, requestId);
    if (!current.value.trashedAt) return notInTrash();
    if (actor.agent?.rootPageId && current.value.trashedRoot !== pageId) {
      return denied(requestId);
    }
    // KS-4 review: a purge deletes the trashed subtree for good: full on all of it.
    if (!(await subtreeAllowed(bindings, actor, orgId, pageId, "trashed", "full", requestId))) return errorResponse("conflict", "Some pages inside this one are not yours to change", 409, requestId);

    // Asked now: after the purge there is nothing left to ask about.
    const [wasRestricted, heldRestricted] = await Promise.all([isRestricted(executor, orgId, pageId), isRestricted(executor, orgId, pageId, true)]);
    await rememberRemoved(executor, orgId, pageId);
    const purged = await repo.purgePageWithFiles(orgId, pageId);
    if (!purged.ok) return purged.error.kind === "conflict" ? notInTrash() : unavailable(requestId);

    if (purged.value.deletedFiles.length > 0) {
      const store = resolveFileStore(ctx.env);
      if (store) {
        await store
          .delete(purged.value.deletedFiles.map((file) => file.r2Key))
          .catch(() => undefined);
      }
      for (const file of purged.value.deletedFiles) {
        await appendFileEvent(
          executor,
          ctx,
          "file.deleted",
          file,
          `Deleted file "${file.name}" with purged page`,
          { teamspaceId: current.value.teamspaceId, restricted: heldRestricted },
        ).catch(() => false);
      }
    }

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.purged",
      current.value,
      `Permanently deleted ${pageLabel(current.value)}`,
      { purgedCount: purged.value.purgedCount },
      wasRestricted,
    );
    if (!audited) return unavailable(requestId);

    return successResponse(
      { id: pagePublicId(pageId), purgedCount: purged.value.purgedCount },
      requestId,
    );
  });
}

// ── POST /pages/{id}/restore ─────────────────────────────────

export async function handleRestorePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.delete", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (isRootPageOfAgent(actor, pageId)) return denied(requestId);
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const notInTrash = () => errorResponse("conflict", "The page is not in the trash", 409, requestId);
    // KS-4 review: a restore brings back every page trashed with this one.
    if (!(await subtreeAllowed(bindings, actor, orgId, pageId, "trashedWith", "edit", requestId))) return errorResponse("conflict", "Some pages inside this one are not yours to change", 409, requestId);

    // Read, decide where the page comes back, write — and the write checks the
    // decision (see restorePage). If the parent was trashed or restored in
    // between, or the top-level position was taken, nothing was written:
    // read and decide again.
    let restoredCount: number | null = null;
    for (let attempt = 0; attempt < POSITION_ATTEMPTS && restoredCount === null; attempt++) {
      const current = await repo.getPage(orgId, pageId);
      if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
      if (!current.value.trashedAt) return notInTrash();
      if (current.value.trashedRoot && current.value.trashedRoot !== pageId) {
        // It went to the trash as part of a larger subtree; that is what restores.
        // KS-4 review: the enclosing page is named only to a caller who may open it.
        const canSeeRoot = await isAllowed(bindings, actor, orgId, "page.read", requestId, current.value.trashedRoot as Uuid);
        return pageInTrash(
          requestId,
          "The page was trashed with an enclosing page; restore that page",
          canSeeRoot ? { trashedRoot: pagePublicId(current.value.trashedRoot) } : undefined,
        );
      }

      // If the place it lived is gone or still in the trash, it comes back at
      // the top level of its own section (KT-2) rather than hanging off a page nobody can open.
      let moveToTop: { position: string } | null = null;
      if (current.value.parentId) {
        const parentPage = await repo.getPage(orgId, current.value.parentId as Uuid);
        if (!parentPage.ok && parentPage.error.kind !== "not_found") return unavailable(requestId);
        if (!parentPage.ok || parentPage.value.trashedAt) {
          // A confined agent cannot restore a page out to the workspace top level.
          if (actor.agent?.rootPageId) return denied(requestId);
          // KS-4 review: coming back at the top is a move there: the section's
          // level to land, and full on the page if it leaves a restriction.
          const section = current.value.teamspaceId as Uuid | null;
          if (!atLeast((await sectionAccess(bindings, actor, orgId, section, requestId)).level, "edit")) {
            return errorResponse("conflict", "Its place is gone and you cannot add pages at the top level", 409, requestId);
          }
          const above = await nearestRestriction(bindings, orgId, current.value.parentId);
          if (above === "unknown") return unavailable(requestId);
          if (above !== null && !(await isAllowed(bindings, actor, orgId, "page.purge", requestId, pageId))) {
            return errorResponse("conflict", "Its place is gone and it would leave a restricted page; ask someone with full access", 409, requestId);
          }
          const last = await repo.lastChildPosition(orgId, null, section);
          if (!last.ok) return unavailable(requestId);
          moveToTop = { position: keyAfter(last.value) };
        }
      }

      const restored = await repo.restorePage(orgId, pageId, moveToTop);
      if (restored.ok) restoredCount = restored.value;
      else if (restored.error.kind !== "conflict") return unavailable(requestId);
    }
    if (restoredCount === null) {
      return errorResponse("conflict", "The page changed while it was being restored; try again", 409, requestId);
    }
    // KE-7: a row that was merged into another stands for itself again.
    // What is left of a merge counts for nothing while the row is live, so a failure here costs nothing.
    await executeBatch(executor, fills.undoMergeStatements(orgId, pageId)).catch(() => undefined);

    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return unavailable(requestId);

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.restored",
      page.value,
      `Restored ${pageLabel(page.value)} from the trash`,
      { restoredCount },
    );
    if (!audited) return unavailable(requestId);

    // KA-3: a row's title, or the row going or coming back, reaches the rollups and formulas that read it.
    if (page.value.kind === "row" && page.value.databaseId) await recomputeAfter(executor, orgId, [{ databaseId: page.value.databaseId, rowIds: [pageId] }]);
    return successResponse({ page: toPublicPage(page.value), restoredCount }, requestId);
  });
}
