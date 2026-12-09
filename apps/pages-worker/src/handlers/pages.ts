import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import type { UpdatePageInput } from "@saas/db/pages";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { seedDoc } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId } from "../ids.js";
import { decodePositionCursor, encodePositionCursor, parsePageParams } from "../pagination.js";
import { keyAfter, keyBetween } from "../positions.js";
import { toPublicCrumb, toPublicPage } from "../present.js";
import {
  appendPageEvent,
  pageInTrash,
  pageLabel,
  pageNotFound,
  readJsonObject,
  unavailable,
  withDatabase,
  type RouteContext,
} from "./shared.js";

const TITLE_MAX = 500;
const ICON_MAX = 200;
const COVER_MAX = 500;

type Fields = Record<string, string[]>;

/** A page id from a request body: `undefined` = absent, `null` = explicit null, `false` = malformed. */
function readPageId(value: unknown, nullable: boolean): Uuid | null | undefined | false {
  if (value === undefined) return undefined;
  if (value === null) return nullable ? null : false;
  if (typeof value !== "string") return false;
  return parsePagePublicId(value) ?? false;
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

export async function handleCreatePage(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request);
  if (!body) return validationError(requestId, { body: ["Request body must be a JSON object"] });

  const fields: Fields = {};
  const title = readText(body, "title", TITLE_MAX, false, fields) ?? "";
  const icon = readText(body, "icon", ICON_MAX, true, fields) ?? null;
  const parentId = readPageId(body.parentId, true);
  if (parentId === false) fields.parentId = ["Must be a page id, or null for a top-level page"];
  const afterId = readPageId(body.afterId, false);
  if (afterId === false) fields.afterId = ["Must be a page id"];
  if (body.kind !== undefined && body.kind !== "page") {
    fields.kind = ["Only a page of kind \"page\" can be created"];
  }
  if (Object.keys(fields).length > 0 || parentId === false || afterId === false) {
    return validationError(requestId, fields);
  }
  const parent: Uuid | null = parentId ?? null;

  if (!(await isAllowed(bindings, actor, orgId, "page.create", requestId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (parent) {
      const parentPage = await repo.getPage(orgId, parent);
      if (!parentPage.ok) {
        return parentPage.error.kind === "not_found"
          ? pageNotFound(requestId, "Parent page not found")
          : unavailable(requestId);
      }
      if (parentPage.value.trashedAt) return pageInTrash(requestId, "The parent page is in the trash");
    }

    let position: string;
    if (afterId) {
      const after = await repo.getPage(orgId, afterId);
      if (!after.ok && after.error.kind !== "not_found") return unavailable(requestId);
      if (!after.ok || after.value.trashedAt || after.value.parentId !== parent) {
        return validationError(requestId, { afterId: ["Must be a page under the same parent"] });
      }
      const next = await repo.nextSiblingPosition(orgId, parent, after.value.position);
      if (!next.ok) return unavailable(requestId);
      position = keyBetween(after.value.position, next.value) ?? keyAfter(after.value.position);
    } else {
      const last = await repo.lastChildPosition(orgId, parent);
      if (!last.ok) return unavailable(requestId);
      position = keyAfter(last.value);
    }

    const created = await repo.createPage({
      id: crypto.randomUUID() as Uuid,
      orgId,
      parentId: parent,
      kind: "page",
      title,
      icon,
      position,
      actor: actor.subjectId,
      createdAt: new Date(),
    });
    if (!created.ok) {
      // The parent was trashed or removed between the check and the insert.
      return created.error.kind === "conflict"
        ? pageInTrash(requestId, "The parent page is no longer available")
        : unavailable(requestId);
    }

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.created",
      created.value,
      `Created ${pageLabel(created.value)}`,
      { parentId: parent ? pagePublicId(parent) : null },
    );
    if (!audited) return unavailable(requestId);

    // Every reader of the new page must start from the same document root
    // (see seedDoc). Best effort: without it the page is still valid, empty.
    await seedDoc(executor, { orgId, pageId: created.value.id as Uuid, actor }, { repo }).catch(() => null);

    return successResponse({ page: toPublicPage(created.value) }, requestId, 201);
  });
}

// ── GET /pages?parent=<id|root> ──────────────────────────────

export async function handleListPages(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const url = new URL(ctx.request.url);
  const paging = parsePageParams(url, decodePositionCursor);
  if (!paging.ok) return validationError(requestId, { [paging.field]: [paging.reason] });

  const parentParam = url.searchParams.get("parent");
  let parent: Uuid | null = null;
  if (parentParam !== null && parentParam !== "root") {
    parent = parsePagePublicId(parentParam);
    if (!parent) return pageNotFound(requestId, "Parent page not found");
  }

  return withDatabase(bindings.db, requestId, async (repo) => {
    // The authorization round trip and the reads do not depend on each other;
    // the rows are simply discarded on a deny.
    const [allowed, parentPage, children] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId),
      parent ? repo.getPage(orgId, parent) : null,
      repo.listChildren(orgId, parent, paging.value),
    ]);
    if (!allowed) return denied(requestId);
    if (parentPage && !parentPage.ok) {
      return parentPage.error.kind === "not_found"
        ? pageNotFound(requestId, "Parent page not found")
        : unavailable(requestId);
    }
    if (!children.ok) return unavailable(requestId);

    const cursor = children.value.nextCursor
      ? encodePositionCursor(children.value.nextCursor.position, children.value.nextCursor.id)
      : null;
    return Response.json(
      { data: { pages: children.value.items.map(toPublicPage) }, meta: { requestId, cursor } },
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
    const [allowed, page, ancestors] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      repo.getPage(orgId, pageId),
      repo.getAncestors(orgId, pageId),
    ]);
    if (!allowed) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (!ancestors.ok) return unavailable(requestId);

    // Opening a page is what fills a person's "recents". Best effort: a
    // failed bookkeeping write must not fail the read.
    if (actor.subjectType === "user" && !page.value.trashedAt) {
      await repo.touchRecent(orgId, actor.subjectId, pageId, new Date());
    }

    return successResponse(
      { page: toPublicPage(page.value), breadcrumb: ancestors.value.map(toPublicCrumb) },
      requestId,
    );
  });
}

// ── PATCH /pages/{id} ────────────────────────────────────────

export async function handleUpdatePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request);
  if (!body) return validationError(requestId, { body: ["Request body must be a JSON object"] });

  const fields: Fields = {};
  const title = readText(body, "title", TITLE_MAX, false, fields);
  const icon = readText(body, "icon", ICON_MAX, true, fields);
  const cover = readText(body, "cover", COVER_MAX, true, fields);
  const parentId = readPageId(body.parentId, true);
  if (parentId === false) fields.parentId = ["Must be a page id, or null for the top level"];
  const afterId = readPageId(body.afterId, false);
  if (afterId === false) fields.afterId = ["Must be a page id"];
  const beforeId = readPageId(body.beforeId, false);
  if (beforeId === false) fields.beforeId = ["Must be a page id"];
  if (afterId && beforeId) fields.beforeId = ["Send afterId or beforeId, not both"];
  if (Object.keys(fields).length > 0 || parentId === false || afterId === false || beforeId === false) {
    return validationError(requestId, fields);
  }
  if (
    title === undefined &&
    icon === undefined &&
    cover === undefined &&
    parentId === undefined &&
    !afterId &&
    !beforeId
  ) {
    return validationError(requestId, { body: ["Nothing to change"] });
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (current.value.trashedAt) return pageInTrash(requestId);

    const targetParent: Uuid | null =
      parentId !== undefined ? parentId : (current.value.parentId as Uuid | null);
    const moving = targetParent !== current.value.parentId;

    if (moving && targetParent) {
      if (targetParent === pageId) {
        return errorResponse(PAGE_ERROR_CODES.PAGE_CYCLE, "A page cannot be moved under itself", 409, requestId);
      }
      const parentPage = await repo.getPage(orgId, targetParent);
      if (!parentPage.ok) {
        return parentPage.error.kind === "not_found"
          ? pageNotFound(requestId, "Parent page not found")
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

    // Where it lands among its (new) siblings.
    let position: string | undefined;
    const anchorId = afterId ?? beforeId;
    if (anchorId) {
      const field = afterId ? "afterId" : "beforeId";
      const anchor = anchorId === pageId ? null : await repo.getPage(orgId, anchorId);
      if (anchor && !anchor.ok && anchor.error.kind !== "not_found") return unavailable(requestId);
      if (!anchor || !anchor.ok || anchor.value.trashedAt || anchor.value.parentId !== targetParent) {
        return validationError(requestId, { [field]: ["Must be another page under the target parent"] });
      }
      const at = anchor.value.position;
      const neighbour = afterId
        ? await repo.nextSiblingPosition(orgId, targetParent, at)
        : await repo.previousSiblingPosition(orgId, targetParent, at);
      if (!neighbour.ok) return unavailable(requestId);
      const between = afterId ? keyBetween(at, neighbour.value) : keyBetween(neighbour.value, at);
      if (!between) return unavailable(requestId);
      position = between;
    } else if (moving) {
      const last = await repo.lastChildPosition(orgId, targetParent);
      if (!last.ok) return unavailable(requestId);
      position = keyAfter(last.value);
    }

    const input: UpdatePageInput = { actor: actor.subjectId, updatedAt: new Date() };
    if (title !== undefined && title !== null) input.title = title;
    if (icon !== undefined) input.icon = icon;
    if (cover !== undefined) input.cover = cover;
    if (moving) input.parentId = targetParent;
    if (position !== undefined) input.position = position;

    const updated = await repo.updatePage(orgId, pageId, input);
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
        },
      );
      if (!audited) return unavailable(requestId);
    }

    return successResponse({ page: toPublicPage(updated.value) }, requestId);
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
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (current.value.trashedAt) return pageInTrash(requestId, "The page is already in the trash");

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

    return successResponse({ page: toPublicPage(page.value), trashedCount: trashed.value }, requestId);
  });
}

async function purgePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.purge", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    const notInTrash = () =>
      errorResponse("conflict", "Only a page in the trash can be deleted permanently", 409, requestId);
    if (!current.value.trashedAt) return notInTrash();

    const purged = await repo.purgePage(orgId, pageId);
    if (!purged.ok) return purged.error.kind === "conflict" ? notInTrash() : unavailable(requestId);

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.purged",
      current.value,
      `Permanently deleted ${pageLabel(current.value)}`,
      { purgedCount: purged.value },
    );
    if (!audited) return unavailable(requestId);

    return successResponse({ id: pagePublicId(pageId), purgedCount: purged.value }, requestId);
  });
}

// ── POST /pages/{id}/restore ─────────────────────────────────

export async function handleRestorePage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.delete", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const current = await repo.getPage(orgId, pageId);
    if (!current.ok) return current.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    const notInTrash = () => errorResponse("conflict", "The page is not in the trash", 409, requestId);
    if (!current.value.trashedAt) return notInTrash();
    if (current.value.trashedRoot && current.value.trashedRoot !== pageId) {
      // It went to the trash as part of a larger subtree; that is what restores.
      return pageInTrash(requestId, "The page was trashed with an enclosing page; restore that page", {
        trashedRoot: pagePublicId(current.value.trashedRoot),
      });
    }

    // If the place it lived is gone or still in the trash, it comes back at
    // the top level rather than hanging off a page nobody can open.
    let moveToTop: { position: string } | null = null;
    if (current.value.parentId) {
      const parentPage = await repo.getPage(orgId, current.value.parentId as Uuid);
      if (!parentPage.ok && parentPage.error.kind !== "not_found") return unavailable(requestId);
      if (!parentPage.ok || parentPage.value.trashedAt) {
        const last = await repo.lastChildPosition(orgId, null);
        if (!last.ok) return unavailable(requestId);
        moveToTop = { position: keyAfter(last.value) };
      }
    }

    const restored = await repo.restorePage(orgId, pageId, moveToTop);
    if (!restored.ok) return restored.error.kind === "conflict" ? notInTrash() : unavailable(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return unavailable(requestId);

    const audited = await appendPageEvent(
      executor,
      ctx,
      "page.restored",
      page.value,
      `Restored ${pageLabel(page.value)} from the trash`,
      { restoredCount: restored.value },
    );
    if (!audited) return unavailable(requestId);

    return successResponse({ page: toPublicPage(page.value), restoredCount: restored.value }, requestId);
  });
}
