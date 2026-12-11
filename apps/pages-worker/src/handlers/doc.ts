import { PAGE_DOC_MAX_BYTES, PAGE_ERROR_CODES } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { base64ToBytes, bytesToBase64 } from "../base64.js";
import { ensureSeeded, loadDoc, mergeUpdate, readBlocks, type MergeErrorCode } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { toPublicBlock } from "../present.js";
import {
  pageInTrash,
  pageNotFound,
  readJsonBody,
  unavailable,
  withDatabase,
  type RouteContext,
} from "./shared.js";

// base64 grows bytes by 4/3; anything longer than this cannot decode to an
// update within the document limit, so it is refused before it is decoded.
const MAX_UPDATE_BASE64_CHARS = Math.ceil(PAGE_DOC_MAX_BYTES / 3) * 4;
// The JSON body carries the update and a small state vector.
const MAX_BODY_BYTES = MAX_UPDATE_BASE64_CHARS + 262_144;

function docTooLarge(requestId: string): Response {
  return errorResponse(
    PAGE_ERROR_CODES.DOC_TOO_LARGE,
    `The document would exceed ${PAGE_DOC_MAX_BYTES} bytes`,
    413,
    requestId,
    { maxBytes: PAGE_DOC_MAX_BYTES },
  );
}

function mergeErrorResponse(error: MergeErrorCode, requestId: string): Response {
  switch (error) {
    case "not_found":
      return pageNotFound(requestId);
    case "page_in_trash":
      return pageInTrash(requestId);
    case "doc_too_large":
      return docTooLarge(requestId);
    case "invalid_update":
      return validationError(requestId, { update: ["Must be a base64 Yjs update of a page document"] });
    case "invalid_state_vector":
      return validationError(requestId, { stateVector: ["Must be a base64 Yjs state vector"] });
    case "conflict":
      // Applying a Yjs update twice is harmless, so the caller just sends it again.
      return errorResponse("conflict", "The page is being written by others; send the update again", 409, requestId);
    default:
      return unavailable(requestId);
  }
}

// ── GET /pages/{id}/doc ──────────────────────────────────────

export async function handleGetDoc(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [allowed, inScope, doc] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      loadDoc(executor, { orgId, pageId }, { repo }),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!doc.ok) return mergeErrorResponse(doc.error, requestId);
    // A page in the trash stays readable, so it can be looked at before it is
    // restored or deleted for good.
    return successResponse({ state: bytesToBase64(doc.value.state), seq: doc.value.seq }, requestId);
  });
}

// ── POST /pages/{id}/doc — the merge ─────────────────────────

export async function handleMergeDoc(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  // Counted as it is read: a body that declares no length, or lies about it,
  // is cut off at the limit rather than buffered whole.
  const read = await readJsonBody(ctx.request, MAX_BODY_BYTES);
  if (!read.ok) {
    return read.reason === "too_large"
      ? docTooLarge(requestId)
      : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const body = read.value;

  if (typeof body.update !== "string" || body.update.length === 0) {
    return validationError(requestId, { update: ["Must be a base64 Yjs update"] });
  }
  if (body.update.length > MAX_UPDATE_BASE64_CHARS) return docTooLarge(requestId);
  const update = base64ToBytes(body.update);
  if (!update) return validationError(requestId, { update: ["Must be a base64 Yjs update"] });

  let stateVector: Uint8Array | undefined;
  if (body.stateVector !== undefined && body.stateVector !== null) {
    const decoded = typeof body.stateVector === "string" ? base64ToBytes(body.stateVector) : null;
    if (!decoded) return validationError(requestId, { stateVector: ["Must be a base64 Yjs state vector"] });
    stateVector = decoded;
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const mergeActor = {
      subjectId: actor.subjectId,
      subjectType: actor.subjectType,
      agentConnectionId: actor.agent?.connectionId,
    };
    const merged = await mergeUpdate(executor, { orgId, pageId, update, stateVector, actor: mergeActor }, { repo });
    if (!merged.ok) return mergeErrorResponse(merged.error, requestId);
    return successResponse(
      { seq: merged.value.seq, update: bytesToBase64(merged.value.update) },
      requestId,
    );
  });
}

// ── GET /pages/{id}/blocks ───────────────────────────────────

export async function handleListBlocks(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [allowed, inScope, page, blocks] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      repo.getPage(orgId, pageId),
      readBlocks(executor, { orgId, pageId }, { repo }),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (!blocks.ok) return unavailable(requestId);
    return successResponse(
      { blocks: blocks.value.blocks.map(toPublicBlock), seq: blocks.value.seq },
      requestId,
    );
  });
}

// ── POST /pages/{id}/seed ────────────────────────────────────

export async function handleSeedDoc(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const mergeActor = {
      subjectId: actor.subjectId,
      subjectType: actor.subjectType,
      agentConnectionId: actor.agent?.connectionId,
    };
    const seeded = await ensureSeeded(executor, { orgId, pageId, actor: mergeActor }, { repo });
    if (!seeded.ok) return mergeErrorResponse(seeded.error, requestId);
    return successResponse({ seq: seeded.value.seq }, requestId);
  });
}
