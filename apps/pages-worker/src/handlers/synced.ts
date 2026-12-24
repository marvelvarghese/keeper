// keeper-blocks KB-4: synced block routes (design 3).
//
//   POST …/synced-blocks              make one on a page (edit on that page)
//   GET  …/synced-blocks/{id}         the block and the pages showing it that the caller may open
//   GET  …/synced-blocks/{id}/doc     its document (view on any live page showing it)
//   POST …/synced-blocks/{id}/doc     merge into it (edit on any live page showing it)
//
// Access is `syncedAccess` (synced-access.ts): lent by the live pages that
// show the block and the page it was made on. Anything the caller may not
// read answers 404, as every page route does.

import type { CreateSyncedBlockRequest, PageBlockInput } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { createSyncedRepository } from "@saas/db/pages";
import { atLeast } from "../access.js";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { base64ToBytes, bytesToBase64 } from "../base64.js";
import { firstSyncedUpdate, loadSyncedDoc, mergeSyncedUpdate } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, syncedPublicId } from "../ids.js";
import { syncedAccess } from "../synced-access.js";
import {
  BLOCK_WRITE_MAX_BYTES,
  MAX_BODY_BYTES,
  MAX_UPDATE_BASE64_CHARS,
  docTooLarge,
  mergeErrorResponse,
  validateBlockTree,
} from "./doc.js";
import { pageInTrash, readJsonBody, unavailable, withDatabase, type RouteContext } from "./shared.js";

function syncedNotFound(requestId: string): Response {
  return errorResponse("not_found", "Not found", 404, requestId);
}

function publicSynced(block: { id: string; originPageId: string; createdAt: string }) {
  return { id: syncedPublicId(block.id), originPageId: pagePublicId(block.originPageId), createdAt: block.createdAt };
}

function mergeActorOf(ctx: RouteContext) {
  return {
    subjectId: ctx.actor.subjectId,
    subjectType: ctx.actor.subjectType,
    agentConnectionId: ctx.actor.agent?.connectionId,
    via: ctx.actor.via,
  };
}

// ── POST /synced-blocks ──────────────────────────────────────

export async function handleCreateSyncedBlock(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const read = await readJsonBody(ctx.request, BLOCK_WRITE_MAX_BYTES);
  if (!read.ok) {
    return read.reason === "too_large" ? docTooLarge(requestId) : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const body = read.value as Partial<CreateSyncedBlockRequest>;
  const originPageId = typeof body.originPageId === "string" ? parsePagePublicId(body.originPageId) : null;
  if (!originPageId) return validationError(requestId, { originPageId: ["Must be a page id (pg_…)"] });
  let blocks: PageBlockInput[] = [];
  if (body.blocks !== undefined && body.blocks !== null) {
    if (!Array.isArray(body.blocks)) return validationError(requestId, { blocks: ["Must be an array of block objects"] });
    const err = validateBlockTree(body.blocks, 1, { count: 0 });
    if (err) return validationError(requestId, { blocks: [err] });
    // A synced block does not hold another (its references would be tracked nowhere).
    if (JSON.stringify(body.blocks).includes('"syncedBlock"')) {
      return validationError(requestId, { blocks: ["A synced block cannot hold another synced block"] });
    }
    blocks = body.blocks;
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, originPageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, originPageId))) return denied(requestId);
    const page = await repo.getPage(orgId, originPageId);
    if (!page.ok) return page.error.kind === "not_found" ? denied(requestId) : unavailable(requestId);
    if (page.value.trashedAt) return pageInTrash(requestId);

    const id = crypto.randomUUID() as Uuid;
    let update: Uint8Array;
    try {
      update = await firstSyncedUpdate(blocks);
    } catch {
      return validationError(requestId, { blocks: ["The blocks could not be built"] });
    }
    // kp_ tables keep the public id: `created_by` is text here, not a UUID.
    // eslint-disable-next-line no-restricted-syntax
    const created = await createSyncedRepository(executor).create({ id, orgId, originPageId, createdBy: actor.subjectId, now: new Date() });
    if (!created.ok) return unavailable(requestId);
    // The first document is written before the answer: every reader starts from one root.
    const merged = await mergeSyncedUpdate(executor, { orgId, syncedId: id, update, actor: mergeActorOf(ctx) });
    if (!merged.ok) return mergeErrorResponse(merged.error, requestId);
    return successResponse({ syncedBlock: publicSynced(created.value) }, requestId, 201);
  });
}

// ── GET /synced-blocks/{id} ──────────────────────────────────

export async function handleGetSyncedBlock(ctx: RouteContext, syncedId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const access = await syncedAccess(bindings, executor, repo, actor, orgId, syncedId, requestId);
    if (!access || !atLeast(access.level, "view")) return syncedNotFound(requestId);
    const pages = [];
    for (const pageId of access.readablePageIds.slice(0, 50)) {
      const page = await repo.getPage(orgId, pageId);
      if (page.ok && !page.value.trashedAt) pages.push({ id: pagePublicId(pageId), title: page.value.title, icon: page.value.icon });
    }
    return successResponse({ syncedBlock: publicSynced(access.block), pages, canEdit: atLeast(access.level, "edit") }, requestId);
  });
}

// ── GET /synced-blocks/{id}/doc ──────────────────────────────

export async function handleGetSyncedDoc(ctx: RouteContext, syncedId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const access = await syncedAccess(bindings, executor, repo, actor, orgId, syncedId, requestId);
    if (!access || !atLeast(access.level, "view")) return syncedNotFound(requestId);
    const doc = await loadSyncedDoc(executor, { orgId, syncedId });
    if (!doc.ok) return mergeErrorResponse(doc.error, requestId);
    return successResponse({ state: bytesToBase64(doc.value.state), seq: doc.value.seq, schemaVersion: doc.value.schemaVersion }, requestId);
  });
}

// ── POST /synced-blocks/{id}/doc ─────────────────────────────

export async function handleMergeSyncedDoc(ctx: RouteContext, syncedId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const read = await readJsonBody(ctx.request, MAX_BODY_BYTES);
  if (!read.ok) {
    return read.reason === "too_large" ? docTooLarge(requestId) : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const body = read.value;
  if (typeof body.update !== "string" || body.update.length === 0) return validationError(requestId, { update: ["Must be a base64 Yjs update"] });
  if (body.update.length > MAX_UPDATE_BASE64_CHARS) return docTooLarge(requestId);
  const update = base64ToBytes(body.update);
  if (!update) return validationError(requestId, { update: ["Must be a base64 Yjs update"] });
  let stateVector: Uint8Array | undefined;
  if (body.stateVector !== undefined && body.stateVector !== null) {
    const decoded = typeof body.stateVector === "string" ? base64ToBytes(body.stateVector) : null;
    if (!decoded) return validationError(requestId, { stateVector: ["Must be a base64 Yjs state vector"] });
    stateVector = decoded;
  }
  let clientSchemaVersion = 1;
  if (body.schemaVersion !== undefined && body.schemaVersion !== null) {
    if (typeof body.schemaVersion !== "number" || !Number.isSafeInteger(body.schemaVersion) || body.schemaVersion < 1) {
      return validationError(requestId, { schemaVersion: ["Must be a positive integer"] });
    }
    clientSchemaVersion = body.schemaVersion;
  }

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const access = await syncedAccess(bindings, executor, repo, actor, orgId, syncedId, requestId);
    if (!access || !atLeast(access.level, "view")) return syncedNotFound(requestId);
    // Readable but not editable: the answer a read-only page gets (the app turns read-only).
    if (!atLeast(access.level, "edit")) return errorResponse("forbidden", "You can view this synced block but not edit it", 403, requestId);
    const merged = await mergeSyncedUpdate(executor, { orgId, syncedId, update, stateVector, actor: mergeActorOf(ctx), clientSchemaVersion });
    if (!merged.ok) {
      const details = merged.error === "schema_too_new" ? { schemaVersion: merged.schemaVersion, clientSchemaVersion } : {};
      return mergeErrorResponse(merged.error, requestId, details);
    }
    return successResponse({ seq: merged.value.seq, update: bytesToBase64(merged.value.update) }, requestId);
  });
}
