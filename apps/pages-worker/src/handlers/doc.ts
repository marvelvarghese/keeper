import {
  PAGE_DOC_MAX_BYTES,
  PAGE_ERROR_CODES,
  PAGE_MARKDOWN_MAX_BYTES,
  type PageBlockInput,
} from "@saas/contracts/pages";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { MarkdownLimitError, parseSafeMarkdown, renderSafeMarkdown } from "@saas/blocks/markdown-guard";
import type { Uuid } from "@saas/db/ids";
import type { PagesRepository } from "@saas/db/pages";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv, type ActorContext } from "../authz.js";
import { base64ToBytes, bytesToBase64 } from "../base64.js";
import {
  appendBlocks,
  deleteBlock,
  ensureSeeded,
  loadDoc,
  mergeUpdate,
  readBlocks,
  readPageContent,
  readSyncedBlocks,
  projectState,
  replaceBlock,
  type MergeErrorCode,
} from "../doc/merge.js";
import { getEditor } from "../doc/editor.js";
import { executeBatch, type SqlExecutor } from "@saas/db/d1";
import { rebuildLinkStatements } from "@saas/db/pages";
import { errorResponse, successResponse, validationError } from "../http.js";
import { versionPublicId } from "../ids.js";
import { roomBroadcast, roomSaved } from "../room-broadcast.js";
import { remindersChanged } from "../reminder-wake.js";
import { syncedAccess, syncedReferenceCheck } from "../synced-access.js";
import { parseActions } from "@saas/contracts/actions";
import { parsePiece } from "@saas/contracts/pieces";
import { atLeast } from "../access.js";
import { uuidFromPublicId } from "@saas/db/ids";
import { emailMentions, mentionRecipients } from "./inbox.js";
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
export const MAX_UPDATE_BASE64_CHARS = Math.ceil(PAGE_DOC_MAX_BYTES / 3) * 4;
// The JSON body carries the update and a small state vector.
export const MAX_BODY_BYTES = MAX_UPDATE_BASE64_CHARS + 262_144;

export function docTooLarge(requestId: string): Response {
  return errorResponse(
    PAGE_ERROR_CODES.DOC_TOO_LARGE,
    `The document would exceed ${PAGE_DOC_MAX_BYTES} bytes`,
    413,
    requestId,
    { maxBytes: PAGE_DOC_MAX_BYTES },
  );
}

/** KH-4: the version a write is for, when it names one; false when that is not a version. */
export function readExpectedSeq(body: Record<string, unknown>): number | undefined | false {
  const seq = body.expectedSeq;
  if (seq === undefined || seq === null) return undefined;
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? seq : false;
}

export function pageChanged(requestId: string): Response {
  return errorResponse(PAGE_ERROR_CODES.PAGE_CHANGED, "The page has changed since", 409, requestId);
}

export function mergeErrorResponse(
  error: MergeErrorCode,
  requestId: string,
  details: Record<string, unknown> = {},
): Response {
  switch (error) {
    case "not_found":
      return pageNotFound(requestId);
    case "block_not_found":
      return errorResponse(PAGE_ERROR_CODES.BLOCK_NOT_FOUND, "Block not found", 404, requestId);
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
    case "schema_too_new":
      // KB-1: an app older than the page would delete blocks it cannot read.
      return errorResponse(
        PAGE_ERROR_CODES.SCHEMA_TOO_NEW,
        "This page was edited with a newer version of Keeper; reload to edit it",
        409,
        requestId,
        details,
      );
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
    // KS-1: links are not in kp_blocks' text, so the migration could not
    // backfill them. A page whose links are behind its document gets them
    // rebuilt here, after the answer.
    if (doc.value.seq > 0 && ctx.execution) {
      ctx.execution.waitUntil(rebuildLinksIfBehind(executor, orgId, pageId, doc.value.seq, doc.value.state));
    }
    // A page in the trash stays readable, so it can be looked at before it is
    // restored or deleted for good.
    return successResponse(
      { state: bytesToBase64(doc.value.state), seq: doc.value.seq, schemaVersion: doc.value.schemaVersion },
      requestId,
    );
  });
}

/** The search row and links from the stored document, when `kp_search_docs.links_seq` is behind `seq`. Never throws. */
export async function rebuildLinksIfBehind(
  executor: SqlExecutor,
  orgId: Uuid,
  pageId: Uuid,
  seq: number,
  state: Uint8Array,
): Promise<boolean> {
  try {
    const row = await executor.execute<{ links_seq: number }>(`SELECT links_seq FROM kp_search_docs WHERE page_id = $1`, [pageId]);
    const at = row.rows[0] ? Number(row.rows[0].links_seq) : 0;
    if (at >= seq) return false;
    const blocks = projectState(await getEditor(), state);
    // Aborts, writing nothing, when a merge moved the document on meanwhile.
    await executeBatch(executor, rebuildLinkStatements(orgId, pageId, blocks, seq));
    return true;
  } catch {
    return false;
  }
}

// ── GET /pages/{id}/access ───────────────────────────────────

/**
 * KC-2: what the actor may do with the page, for sync-worker's room ticket.
 * 404 when the actor may not read it (as every page route answers), else
 * `{ read: true, write }`, where write is page.update and, for a page in the
 * trash, false: the room must not take edits the merge would refuse.
 */
export async function handleGetAccess(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  return withDatabase(bindings.db, requestId, async (repo) => {
    const [canRead, canUpdate, inScope, page] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isAllowed(bindings, actor, orgId, "page.update", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      repo.getPage(orgId, pageId),
    ]);
    if (!canRead || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    const agentMayWrite = !actor.agent || actor.agent.access === "write";
    const write = canUpdate && agentMayWrite && !page.value.trashedAt;
    return successResponse({ read: true, write }, requestId);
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

  // KB-1: the app's editor schema version. An app from before the field
  // sends none and is taken as version 1, the version it was built with.
  let clientSchemaVersion = 1;
  if (body.checkpoint !== undefined && typeof body.checkpoint !== "boolean") {
    return validationError(requestId, { checkpoint: ["Must be true or false"] });
  }
  if (body.schemaVersion !== undefined && body.schemaVersion !== null) {
    if (
      typeof body.schemaVersion !== "number" ||
      !Number.isSafeInteger(body.schemaVersion) ||
      body.schemaVersion < 1
    ) {
      return validationError(requestId, { schemaVersion: ["Must be a positive integer"] });
    }
    clientSchemaVersion = body.schemaVersion;
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const mergeActor = {
      subjectId: actor.subjectId,
      subjectType: actor.subjectType,
      agentConnectionId: actor.agent?.connectionId,
      via: actor.via,
    };
    const merged = await mergeUpdate(
      executor,
      { orgId, pageId, update, stateVector, actor: mergeActor, clientSchemaVersion },
      {
        repo,
        onApplied: roomBroadcast(ctx),
        syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId),
        onReminders: remindersChanged(ctx),
        mentionRecipients: mentionRecipients(ctx, pageId),
        onMentionItems: emailMentions(ctx, pageId),
        // KC-13: a save the person asked for makes its own checkpoint.
        checkpoint: body.checkpoint === true,
      },
    );
    if (!merged.ok) {
      const details =
        merged.error === "schema_too_new"
          ? { schemaVersion: merged.schemaVersion, clientSchemaVersion }
          : {};
      return mergeErrorResponse(merged.error, requestId, details);
    }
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
      via: actor.via,
    };
    const seeded = await ensureSeeded(executor, { orgId, pageId, actor: mergeActor }, { repo });
    if (!seeded.ok) return mergeErrorResponse(seeded.error, requestId);
    return successResponse({ seq: seeded.value.seq }, requestId);
  });
}

// ── GET /pages/{id}/content ──────────────────────────────────

/** A page's blocks for a caller already allowed to read it. */
export async function readExpandedContent(
  deps: { bindings: PageRouteEnv; executor: SqlExecutor; repo: PagesRepository; actor: ActorContext; orgId: Uuid; requestId: string },
  pageId: Uuid,
): ReturnType<typeof readPageContent> {
  const { bindings, executor, repo, actor, orgId, requestId } = deps;
  const content = await readPageContent(executor, { orgId, pageId }, { repo });
  if (!content.ok) return content;
  // KB-4: a synced block carries its content (`syncedContent`) when the
  // caller may read it, and `syncedAccess: "none"` when not.
  await expandSyncedBlocks(content.value.blocks, async (syncedId) => {
    const access = await syncedAccess(bindings, executor, repo, actor, orgId, syncedId, requestId);
    if (!access || !atLeast(access.level, "view")) return null;
    const read = await readSyncedBlocks(executor, { orgId, syncedId });
    return read.ok ? read.value : null;
  });
  return content;
}

export async function handleGetContent(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  // KU-1: `markdown` is the public form; without a format, the editor's own
  // blocks, for the workers that render them themselves (mcp, meetings).
  const params = new URL(ctx.request.url).searchParams;
  const format = params.get("format") ?? "blocks";
  if (format !== "markdown" && format !== "blocks") {
    return validationError(requestId, { format: ["Must be markdown"] });
  }

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [allowed, inScope] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    const content = await readExpandedContent({ bindings, executor, repo, actor, orgId, requestId }, pageId);
    if (!content.ok) return mergeErrorResponse(content.error, requestId);
    if (format === "markdown") {
      const markdown = renderSafeMarkdown(content.value.blocks as MarkdownBlock[], {
        includeBlockIds: params.get("blockIds") === "1",
      });
      return successResponse({ markdown, seq: content.value.seq }, requestId);
    }
    return successResponse({ blocks: content.value.blocks, seq: content.value.seq }, requestId);
  });
}

// ── POST /pages/{id}/content (KU-1) ──────────────────────────

/** The JSON around the Markdown, and its escapes. */
export const CONTENT_BODY_MAX_BYTES = PAGE_MARKDOWN_MAX_BYTES * 2;

/** Markdown from a request as blocks, or what is wrong with it. An empty text is no blocks. */
export function readMarkdown(value: unknown): { ok: true; blocks: PageBlockInput[] } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: "Must be a string of Markdown" };
  if (new TextEncoder().encode(value).byteLength > PAGE_MARKDOWN_MAX_BYTES) {
    return { ok: false, message: `Must be at most ${PAGE_MARKDOWN_MAX_BYTES} bytes` };
  }
  let blocks: PageBlockInput[];
  try {
    blocks = value.trim() === "" ? [] : (parseSafeMarkdown(value) as PageBlockInput[]);
  } catch (err) {
    return { ok: false, message: err instanceof MarkdownLimitError ? err.message : "Could not be read as Markdown" };
  }
  const wrong = validateBlockTree(blocks, 1, { count: 0 });
  return wrong ? { ok: false, message: wrong } : { ok: true, blocks };
}

/** Append blocks to a page the caller was already allowed to edit: what every content write does. */
export async function appendToPage(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  { expectedSeq, ...input }: { pageId: Uuid; blocks: PageBlockInput[]; afterBlockId?: string | undefined; replaceBlockIds?: string[] | undefined; expectedSeq?: number | undefined },
): ReturnType<typeof appendBlocks> {
  const { actor, orgId, requestId } = ctx;
  return appendBlocks(
    executor,
    {
      orgId,
      ...input,
      actor: {
        subjectId: actor.subjectId,
        subjectType: actor.subjectType,
        agentConnectionId: actor.agent?.connectionId,
        via: actor.via,
      },
    },
    {
      repo,
      ...(expectedSeq === undefined ? {} : { expectedSeq }),
      onApplied: roomBroadcast(ctx),
      syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId),
      onReminders: remindersChanged(ctx),
      mentionRecipients: mentionRecipients(ctx, input.pageId),
      onMentionItems: emailMentions(ctx, input.pageId),
    },
  );
}

export async function handleAppendContent(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const read = await readJsonBody(ctx.request, CONTENT_BODY_MAX_BYTES);
  if (!read.ok) {
    return read.reason === "too_large"
      ? docTooLarge(requestId)
      : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const { markdown, after } = read.value;
  const parsed = readMarkdown(markdown);
  if (!parsed.ok) return validationError(requestId, { markdown: [parsed.message] });
  if (parsed.blocks.length === 0) return validationError(requestId, { markdown: ["Must not be empty"] });
  if (after !== undefined && after !== null && (typeof after !== "string" || after.length === 0)) {
    return validationError(requestId, { after: ["Must be a block id"] });
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const res = await appendToPage(ctx, bindings, repo, executor, {
      pageId,
      blocks: parsed.blocks,
      afterBlockId: (after as string | undefined | null) ?? undefined,
    });
    if (!res.ok) return mergeErrorResponse(res.error, requestId);
    return successResponse({ seq: res.value.seq, blockIds: res.value.blockIds }, requestId, 201);
  });
}

export const BLOCK_WRITE_MAX_BYTES = 262_144;
const BLOCK_WRITE_MAX_COUNT = 200;
const BLOCK_WRITE_MAX_DEPTH = 20;

export function validateBlockTree(
  nodes: unknown[],
  depth: number,
  counter: { count: number },
): string | null {
  if (depth > BLOCK_WRITE_MAX_DEPTH) {
    return `Blocks may be nested at most ${BLOCK_WRITE_MAX_DEPTH} levels deep`;
  }
  for (const node of nodes) {
    if (
      node === null ||
      typeof node !== "object" ||
      Array.isArray(node) ||
      typeof (node as { type?: unknown }).type !== "string" ||
      (node as { type: string }).type.length === 0
    ) {
      return "Every block must be an object with a non-empty type";
    }
    // KB-6: a button an agent writes must carry actions the app would run.
    if ((node as { type: string }).type === "button") {
      const actions = ((node as { props?: Record<string, unknown> }).props ?? {}).actions;
      const parsed = parseActions(actions === undefined ? "" : actions);
      if (!parsed.ok) return `A button's actions are not valid: ${parsed.error}`;
    }
    // KQ-2: and a piece settings the app would draw.
    if ((node as { type: string }).type === "piece") {
      const props = (node as { props?: Record<string, unknown> }).props ?? {};
      const parsed = parsePiece(props.kind, props.spec ?? "");
      if (!parsed.ok) return `A piece's settings are not valid: ${parsed.error}`;
    }
    counter.count += 1;
    if (counter.count > BLOCK_WRITE_MAX_COUNT) {
      return `At most ${BLOCK_WRITE_MAX_COUNT} blocks may be written in one request`;
    }
    const children = (node as { children?: unknown }).children;
    if (children !== undefined) {
      if (!Array.isArray(children)) {
        return "Block children must be an array";
      }
      const err = validateBlockTree(children, depth + 1, counter);
      if (err) return err;
    }
  }
  return null;
}

// ── POST /pages/{id}/blocks ──────────────────────────────────

export async function handleAppendBlocks(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const read = await readJsonBody(ctx.request, BLOCK_WRITE_MAX_BYTES);
  if (!read.ok) {
    return read.reason === "too_large"
      ? docTooLarge(requestId)
      : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const body = read.value;
  if (!Array.isArray(body.blocks) || body.blocks.length === 0) {
    return validationError(requestId, { blocks: ["Must be a non-empty array of block objects"] });
  }
  const treeErr = validateBlockTree(body.blocks, 1, { count: 0 });
  if (treeErr) {
    return validationError(requestId, { blocks: [treeErr] });
  }
  let afterBlockId: string | undefined;
  if (body.afterBlockId !== undefined && body.afterBlockId !== null) {
    if (typeof body.afterBlockId !== "string" || body.afterBlockId.length === 0) {
      return validationError(requestId, { afterBlockId: ["Must be a non-empty block id"] });
    }
    afterBlockId = body.afterBlockId;
  }
  let replaceBlockIds: string[] | undefined;
  if (body.replaceBlockIds !== undefined && body.replaceBlockIds !== null) {
    const ids = body.replaceBlockIds;
    if (
      !Array.isArray(ids) ||
      ids.length > BLOCK_WRITE_MAX_COUNT ||
      ids.some((id) => typeof id !== "string" || id.length === 0 || id.length > 128)
    ) {
      return validationError(requestId, {
        replaceBlockIds: [`Must be an array of at most ${BLOCK_WRITE_MAX_COUNT} block ids`],
      });
    }
    replaceBlockIds = ids as string[];
  }
  const expectedSeq = readExpectedSeq(body);
  if (expectedSeq === false) return validationError(requestId, { expectedSeq: ["Must be a version of the page's document"] });

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    if (expectedSeq !== undefined && !(await roomSaved(ctx))) return unavailable(requestId);
    const res = await appendToPage(ctx, bindings, repo, executor, {
      pageId,
      blocks: body.blocks as PageBlockInput[],
      afterBlockId,
      replaceBlockIds,
      expectedSeq,
    });
    if (!res.ok) return expectedSeq !== undefined && res.error === "conflict" ? pageChanged(requestId) : mergeErrorResponse(res.error, requestId);
    const version = (id: string | null | undefined) => (id ? versionPublicId(id) : null);
    return successResponse(
      { seq: res.value.seq, blockIds: res.value.blockIds, versionId: version(res.value.versionId), beforeVersionId: version(res.value.beforeVersionId) },
      requestId,
      201,
    );
  });
}

// ── PATCH /pages/{id}/blocks/{blockId} ───────────────────────

export async function handleUpdateBlock(
  ctx: RouteContext,
  pageId: Uuid,
  blockId: string,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const read = await readJsonBody(ctx.request, BLOCK_WRITE_MAX_BYTES);
  if (!read.ok) {
    return read.reason === "too_large"
      ? docTooLarge(requestId)
      : validationError(requestId, { body: ["Request body must be a JSON object"] });
  }
  const blockErr = validateBlockTree([read.value.block], 1, { count: 0 });
  if (blockErr) {
    return validationError(requestId, { block: [blockErr] });
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const mergeActor = {
      subjectId: actor.subjectId,
      subjectType: actor.subjectType,
      agentConnectionId: actor.agent?.connectionId,
      via: actor.via,
    };
    const res = await replaceBlock(
      executor,
      { orgId, pageId, blockId, block: read.value.block as PageBlockInput, actor: mergeActor },
      { repo, onApplied: roomBroadcast(ctx),
        syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId),
        onReminders: remindersChanged(ctx), mentionRecipients: mentionRecipients(ctx, pageId), onMentionItems: emailMentions(ctx, pageId) },
    );
    if (!res.ok) return mergeErrorResponse(res.error, requestId);
    return successResponse({ seq: res.value.seq }, requestId);
  });
}

// ── DELETE /pages/{id}/blocks/{blockId} ──────────────────────

export async function handleDeleteBlock(
  ctx: RouteContext,
  pageId: Uuid,
  blockId: string,
): Promise<Response> {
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
      via: actor.via,
    };
    const res = await deleteBlock(
      executor,
      { orgId, pageId, blockId, actor: mergeActor },
      { repo, onApplied: roomBroadcast(ctx), syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId), onReminders: remindersChanged(ctx) },
    );
    if (!res.ok) return mergeErrorResponse(res.error, requestId);
    return successResponse({ seq: res.value.seq }, requestId);
  });
}

/** At most this many synced blocks are expanded in one page's content. */
const SYNCED_EXPAND_MAX = 20;

/**
 * KB-4: give each `syncedBlock` in `blocks` (top level and nested) its
 * content as `syncedContent`, or `syncedAccess: "none"` when `load` answers
 * null. In place; one load per synced id.
 */
export async function expandSyncedBlocks(
  blocks: unknown[],
  load: (syncedId: Uuid) => Promise<unknown[] | null>,
): Promise<void> {
  const found: Array<Record<string, unknown>> = [];
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const b of list) {
      if (typeof b !== "object" || b === null) continue;
      const block = b as Record<string, unknown>;
      if (block.type === "syncedBlock") found.push(block);
      walk(block.children);
    }
  };
  walk(blocks);
  const cache = new Map<string, Promise<unknown[] | null>>();
  for (const block of found.slice(0, SYNCED_EXPAND_MAX)) {
    const props = (block.props ?? {}) as Record<string, unknown>;
    const id = typeof props.syncedId === "string" ? (uuidFromPublicId(props.syncedId, "syn") as Uuid | null) : null;
    if (!id) {
      block.syncedAccess = "none";
      continue;
    }
    if (!cache.has(id)) cache.set(id, load(id).catch(() => null));
    const content = await cache.get(id)!;
    if (content) block.syncedContent = content;
    else block.syncedAccess = "none";
  }
}
