// A page's history (keeper-collab KC-4, design §4).
//
//   GET  /pages/{id}/versions?cursor=&limit=     page.read    newest first, 50 a page
//   GET  /pages/{id}/versions/{ver}              page.read    { version, state }
//   POST /pages/{id}/versions/{ver}/restore      page.update  { seq, versionId }   ?expectedSeq= (KH-4)
//
// With expectedSeq a restore is the chat's Undo: it also leaves the page alone
// when a block it would take away has a comment.
//
// Versions are written by the merge (doc/merge.ts): an autosave at most every
// ten minutes per person, and one for every agent write, internal write and
// restore, each holding the state after it. A confined agent sees only the
// versions of pages in its tree; a read-only one cannot restore (the router
// refuses its POST).

import { PAGE_ERROR_CODES, type PublicPageVersion } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import type { PageVersionSummary } from "@saas/db/pages";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { base64ToBytes } from "../base64.js";
import { restoreVersion } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parseVersionPublicId, versionPublicId } from "../ids.js";
import { decodeTimeCursor, encodeTimeCursor } from "../pagination.js";
import { roomBroadcast, roomSaved } from "../room-broadcast.js";
import { remindersChanged } from "../reminder-wake.js";
import { syncedReferenceCheck } from "../synced-access.js";
import { emailMentions, mentionRecipients } from "./inbox.js";
import { pageInTrash, pageNotFound, unavailable, withDatabase, type RouteContext } from "./shared.js";
import { mergeErrorResponse, pageChanged, readExpectedSeq } from "./doc.js";
import { commentedBlocks } from "./untouched.js";

export const VERSIONS_PAGE_SIZE = 50;
const MAX_LIMIT = 100;

function versionNotFound(requestId: string): Response {
  return errorResponse(PAGE_ERROR_CODES.VERSION_NOT_FOUND, "Version not found", 404, requestId);
}

function toPublicVersion(row: PageVersionSummary): PublicPageVersion {
  return {
    id: versionPublicId(row.id),
    actor: row.actor,
    actorType: row.actorType === "agent" ? "agent" : row.actorType === "user" ? "user" : "service",
    reason: row.reason as PublicPageVersion["reason"],
    via: row.via,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function handleListVersions(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const url = new URL(ctx.request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? VERSIONS_PAGE_SIZE : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return validationError(requestId, { limit: [`Must be an integer from 1 to ${MAX_LIMIT}`] });
  }
  const rawCursor = url.searchParams.get("cursor");
  const cursor = rawCursor === null ? undefined : decodeTimeCursor(rawCursor);
  if (cursor === null) return validationError(requestId, { cursor: ["Is not a cursor this list issued"] });

  return withDatabase(bindings.db, requestId, async (repo) => {
    const [allowed, inScope, page] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      repo.getPage(orgId, pageId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);

    const listed = await repo.listPageVersions(
      orgId,
      pageId,
      limit + 1,
      cursor ? { createdAt: cursor.at, id: cursor.id } : undefined,
    );
    if (!listed.ok) return unavailable(requestId);
    const rows = listed.value.slice(0, limit);
    const last = rows.at(-1);
    const next = listed.value.length > limit && last ? encodeTimeCursor(last.createdAt.toISOString(), last.id) : null;
    return Response.json(
      { data: { versions: rows.map(toPublicVersion), nextCursor: next }, meta: { requestId, cursor: next } },
      { status: 200 },
    );
  });
}

export async function handleGetVersion(ctx: RouteContext, pageId: Uuid, versionPublic: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const versionId = parseVersionPublicId(versionPublic);

  return withDatabase(bindings.db, requestId, async (repo) => {
    const [allowed, inScope] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!versionId) return versionNotFound(requestId);
    const version = await repo.getPageVersion(orgId, pageId, versionId);
    if (!version.ok) return version.error.kind === "not_found" ? versionNotFound(requestId) : unavailable(requestId);
    const { stateB64, ...summary } = version.value;
    return successResponse({ version: toPublicVersion(summary), state: stateB64 }, requestId);
  });
}

export async function handleRestoreVersion(ctx: RouteContext, pageId: Uuid, versionPublic: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const versionId = parseVersionPublicId(versionPublic);
  const given = new URL(ctx.request.url).searchParams.get("expectedSeq");
  const expectedSeq = readExpectedSeq({ expectedSeq: given === null ? undefined : /^\d+$/.test(given) ? Number(given) : given });
  if (expectedSeq === false) return validationError(requestId, { expectedSeq: ["Must be a version of the page's document"] });

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    if (!versionId) return versionNotFound(requestId);
    const version = await repo.getPageVersion(orgId, pageId, versionId);
    if (!version.ok) return version.error.kind === "not_found" ? versionNotFound(requestId) : unavailable(requestId);
    const state = base64ToBytes(version.value.stateB64);
    if (!state) return unavailable(requestId);
    if (expectedSeq !== undefined && !(await roomSaved(ctx))) return unavailable(requestId);
    const asShown = expectedSeq === undefined ? {} : { expectedSeq, commented: await commentedBlocks(executor, orgId, pageId) };

    const restored = await restoreVersion(
      executor,
      {
        orgId,
        pageId,
        versionState: state,
        actor: {
          subjectId: actor.subjectId,
          subjectType: actor.subjectType,
          agentConnectionId: actor.agent?.connectionId,
          via: actor.via,
        },
      },
      { repo, ...asShown, onApplied: roomBroadcast(ctx),
        syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId),
        onReminders: remindersChanged(ctx), mentionRecipients: mentionRecipients(ctx, pageId), onMentionItems: emailMentions(ctx, pageId) },
    );
    if (!restored.ok) {
      if (expectedSeq !== undefined && restored.error === "conflict") return pageChanged(requestId);
      return restored.error === "page_in_trash" ? pageInTrash(requestId) : mergeErrorResponse(restored.error, requestId);
    }
    return successResponse(
      {
        seq: restored.value.seq,
        versionId: restored.value.versionId ? versionPublicId(restored.value.versionId) : null,
      },
      requestId,
    );
  });
}
