import type { Uuid } from "@saas/db/ids";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { filterReadable } from "../access.js";
import { sealCursor, unsealCursorParam } from "../cursor-seal.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { decodeTimeCursor, encodeTimeCursor, parseLimit, parsePageParams } from "../pagination.js";
import { keyAfter } from "../positions.js";
import { toPublicFavorite, toPublicPage, toPublicRecent } from "../present.js";
import {
  pageInTrash,
  pageNotFound,
  POSITION_ATTEMPTS,
  positionConflict,
  unavailable,
  withDatabase,
  type RouteContext,
} from "./shared.js";

// The trash, and the two per-member lists. Favorites and recents are keyed by
// the caller's own subject id: nobody reads or edits another member's.

const DEFAULT_RECENTS = 20;

// ── GET /trash ───────────────────────────────────────────────

export async function handleListTrash(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const url = new URL(ctx.request.url);
  // KS-6 (review L1): sealed, so it does not name the last trashed page read, which may be hidden.
  if (!(await unsealCursorParam(ctx.env, orgId, "trash", url))) return validationError(requestId, { cursor: ["Is not a cursor this list issued"] });
  const paging = parsePageParams(url, decodeTimeCursor);
  if (!paging.ok) return validationError(requestId, { [paging.field]: [paging.reason] });

  return withDatabase(bindings.db, requestId, async (repo) => {
    const rootPageId = actor.agent?.rootPageId ?? undefined;
    const [allowed, trash] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId),
      repo.listTrash(
        orgId,
        rootPageId ? { ...paging.value, rootPageId } : paging.value,
      ),
    ]);
    if (!allowed) return denied(requestId);
    if (!trash.ok) return unavailable(requestId);

    const cursor = trash.value.nextCursor
      ? await sealCursor(ctx.env, orgId, "trash", encodeTimeCursor(trash.value.nextCursor.at, trash.value.nextCursor.id))
      : null;
    // KS-4: only pages the caller may open.
    const items = await filterReadable(bindings, actor, orgId, trash.value.items, (p) => p.id, requestId);
    return Response.json(
      { data: { pages: items.map((p) => toPublicPage(p, rootPageId)) }, meta: { requestId, cursor } },
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

// ── GET /favorites ───────────────────────────────────────────

export async function handleListFavorites(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  return withDatabase(bindings.db, requestId, async (repo) => {
    const rootPageId = actor.agent?.rootPageId ?? undefined;
    const [allowed, favorites] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId),
      repo.listFavorites(orgId, actor.subjectId, rootPageId),
    ]);
    if (!allowed) return denied(requestId);
    if (!favorites.ok) return unavailable(requestId);
    const kept = await filterReadable(bindings, actor, orgId, favorites.value, (f) => f.page.id, requestId);
    return successResponse(
      { favorites: kept.map((f) => toPublicFavorite(f, rootPageId)) },
      requestId,
    );
  });
}

// ── PUT /favorites/{pageId} ──────────────────────────────────

export async function handlePutFavorite(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.trashedAt) return pageInTrash(requestId);

    // Two tabs of one member adding favorites at once compute the same end
    // position; the unique index refuses the second, which computes again.
    for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt++) {
      const last = await repo.lastFavoritePosition(orgId, actor.subjectId);
      if (!last.ok) return unavailable(requestId);
      // Idempotent: a page that is already a favorite keeps its place.
      const saved = await repo.putFavorite({
        orgId,
        userId: actor.subjectId,
        pageId,
        position: keyAfter(last.value),
        createdAt: new Date(),
      });
      if (saved.ok) {
        return successResponse(
          {
            favorite: {
              page: toPublicPage(page.value, actor.agent?.rootPageId),
              position: saved.value.position,
              createdAt: saved.value.createdAt.toISOString(),
            },
          },
          requestId,
        );
      }
      if (saved.error.kind !== "conflict") return unavailable(requestId);
    }
    return positionConflict(requestId);
  });
}

// ── DELETE /favorites/{pageId} ───────────────────────────────

export async function handleDeleteFavorite(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    // Idempotent: removing a page that is not a favorite is not an error.
    const removed = await repo.deleteFavorite(orgId, actor.subjectId, pageId);
    if (!removed.ok) return unavailable(requestId);
    return successResponse({ pageId: pagePublicId(pageId), removed: removed.value }, requestId);
  });
}

// ── GET /recents ─────────────────────────────────────────────

export async function handleListRecents(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const limit = parseLimit(new URL(ctx.request.url), DEFAULT_RECENTS);
  if (!limit.ok) return validationError(requestId, { [limit.field]: [limit.reason] });

  return withDatabase(bindings.db, requestId, async (repo) => {
    const rootPageId = actor.agent?.rootPageId ?? undefined;
    const [allowed, recents] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId),
      repo.listRecents(orgId, actor.subjectId, limit.value, rootPageId),
    ]);
    if (!allowed) return denied(requestId);
    if (!recents.ok) return unavailable(requestId);
    const kept = await filterReadable(bindings, actor, orgId, recents.value, (r) => r.page.id, requestId);
    return successResponse(
      { recents: kept.map((r) => toPublicRecent(r, rootPageId)) },
      requestId,
    );
  });
}
