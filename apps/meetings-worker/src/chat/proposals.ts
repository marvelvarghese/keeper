// What the chat proposed, applied and undone (keeper-chat KH-4, design §5).
// Applying is the member's own request: pages-worker decides it as it does any
// edit of theirs, and writes only while what it changes is still as they were
// shown. When it is not, nothing is written and the proposal is made again from
// what is there now, for them to look at. Undo is held to the same: it never
// takes back what someone did after.
//
// Everything written has an id chosen when it was proposed (blocks, the page,
// the rows), so applying again after a lost answer finds it and adds nothing.

import type { ChatProposalChange, ChatProposalOutcome, ChatProposalPart } from "@saas/contracts/chat";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { onlyWords, proposed } from "@saas/blocks/proposed";
import type { ActorContext } from "../authz.js";
import { chatWrites, childPages, getDatabase, readPage, type PagesCallResult } from "../pages-client.js";
import { peopleNamed, showValues } from "./values.js";

export interface ApplyContext {
  pages: Fetcher;
  orgPublicId: string;
  actor: ActorContext;
  requestId: string;
  /** The names of people by id, for values shown again. */
  names: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}

/** Null: it could not be told just now, and may be tried again. */
export type Result = { outcome: ChatProposalOutcome; part: ChatProposalPart } | null;

function without(part: ChatProposalPart, key: "moved" | "undo"): ChatProposalPart {
  const rest = { ...part };
  delete rest[key];
  return rest;
}

type Of<K extends ChatProposalChange["kind"]> = Extract<ChatProposalChange, { kind: K }>;

/** The blocks named, when they are on the page one after the other, in that order; else null. */
export function neighbours(blocks: readonly MarkdownBlock[], ids: readonly string[]): MarkdownBlock[] | null {
  const at = blocks.findIndex((b) => b.id === ids[0]);
  if (at >= 0) {
    const run = blocks.slice(at, at + ids.length);
    return run.length === ids.length && run.every((b, i) => b.id === ids[i]) ? run : null;
  }
  for (const block of blocks) {
    const found = block.children?.length ? neighbours(block.children, ids) : null;
    if (found) return found;
  }
  return null;
}

const holds = (blocks: readonly MarkdownBlock[], ids: ReadonlySet<string>): boolean => blocks.some((b) => (b.id !== undefined && ids.has(b.id)) || holds(b.children ?? [], ids));

/** Refused for good: closed to the member, gone, in the trash, or no longer what it takes. */
const refusedForGood = (result: Extract<PagesCallResult<unknown>, { ok: false }>): boolean => result.status !== null && result.status >= 400 && result.status < 500 && result.status !== 429;

export async function applyProposal(ctx: ApplyContext, part: ChatProposalPart): Promise<Result> {
  const { change } = part;
  const { pages, orgPublicId: org, actor, requestId } = ctx;
  const still = without(part, "moved");
  const done = (undo?: ChatProposalPart["undo"]): Result => ({ outcome: "done", part: { ...still, state: "applied", ...(undo ? { undo } : {}) } });
  const gone: Result = { outcome: "gone", part };

  switch (change.kind) {
    case "append":
    case "replace_blocks": {
      const wrote = await chatWrites.blocks(
        pages,
        org,
        change.pageId,
        { blocks: change.blocks, expectedSeq: change.seq, ...(change.kind === "replace_blocks" ? { replaceBlockIds: change.blockIds } : {}) },
        actor,
        requestId,
      );
      if (wrote.ok) return done(wrote.value.beforeVersionId ? { seq: wrote.value.seq, versionId: wrote.value.beforeVersionId } : undefined);
      if (wrote.code === "page_changed") return pageAsItIsNow(ctx, still, change);
      return refusedForGood(wrote) ? gone : null;
    }
    case "create_page": {
      const made = await chatWrites.createPage(
        pages,
        org,
        { id: change.pageId, title: change.title, ...(change.parentId ? { parentId: change.parentId } : { teamspaceId: change.teamspaceId }), ...(change.blocks.length > 0 ? { content: { blocks: change.blocks } } : {}) },
        actor,
        requestId,
      );
      if (!made.ok) return refusedForGood(made) ? gone : null;
      const page = await readPage(pages, org, change.pageId, actor, requestId);
      return done(page.ok ? { seq: page.value.seq } : undefined);
    }
    case "add_rows": {
      const wrote = await chatWrites.rows(pages, org, { databaseId: change.databaseId, add: change.rows.map(({ id, title, values }) => ({ id, title, values })) }, actor, requestId);
      if (!wrote.ok) return refusedForGood(wrote) ? gone : null;
      return done({ rows: wrote.value.rows.map(({ id, updatedAt }) => ({ id, updatedAt })) });
    }
    case "update_rows": {
      const wrote = await chatWrites.rows(pages, org, { databaseId: change.databaseId, update: change.rows.map(({ id, was, to }) => ({ id, was, to })) }, actor, requestId);
      if (!wrote.ok) return refusedForGood(wrote) ? gone : null;
      if (wrote.value.outcome === "done") return done({});
      const now = await rowsAsTheyAreNow(ctx, change, wrote.value.rows);
      return now && { outcome: "changed", part: { ...still, moved: true, change: now } };
    }
  }
}

/** The page moved on: the same change, over what is there now. */
async function pageAsItIsNow(ctx: ApplyContext, part: ChatProposalPart, change: Of<"append"> | Of<"replace_blocks">): Promise<Result> {
  const page = await readPage(ctx.pages, ctx.orgPublicId, change.pageId, ctx.actor, ctx.requestId);
  if (!page.ok) return refusedForGood(page) ? { outcome: "gone", part } : null;
  const blocks = page.value.blocks as MarkdownBlock[];
  // It is there: applied before, and the answer lost. What the page was before is in its history only.
  if (holds(blocks, new Set(change.blocks.flatMap((b) => b.id ?? [])))) return { outcome: "done", part: { ...part, state: "applied" } };
  const now = { title: page.value.title, seq: page.value.seq };
  if (change.kind === "append") return { outcome: "changed", part: { ...part, moved: true, change: { ...change, ...now } } };
  const before = neighbours(blocks, change.blockIds);
  if (!before || !onlyWords(before)) return { outcome: "gone", part };
  return { outcome: "changed", part: { ...part, moved: true, change: { ...change, ...now, before: proposed(before) } } };
}

async function rowsAsTheyAreNow(ctx: ApplyContext, change: Of<"update_rows">, now: readonly { id: string; title: string; was: Record<string, unknown> }[]): Promise<Of<"update_rows"> | null> {
  const [shape, names] = await Promise.all([getDatabase(ctx.pages, ctx.orgPublicId, change.databaseId, ctx.actor, ctx.requestId), ctx.names(peopleNamed(now.map((row) => row.was)))]);
  if (!shape.ok) return null;
  const { properties } = shape.value.database;
  return {
    ...change,
    rows: change.rows.map((row) => {
      const found = now.find((r) => r.id === row.id);
      return found ? { ...row, title: found.title, was: found.was, shownWas: showValues(properties, found.was, names) } : row;
    }),
  };
}

export async function undoProposal(ctx: ApplyContext, part: ChatProposalPart): Promise<Result> {
  const { change, undo } = part;
  const { pages, orgPublicId: org, actor, requestId } = ctx;
  const rest = without(part, "undo");
  const undone: Result = { outcome: "done", part: { ...rest, state: "undone" } };
  const changed: Result = { outcome: "changed", part };
  const gone: Result = { outcome: "gone", part };
  if (!undo) return gone;

  switch (change.kind) {
    case "append":
    case "replace_blocks": {
      if (!undo.versionId || undo.seq === undefined) return gone;
      const restored = await chatWrites.restore(pages, org, change.pageId, undo.versionId, undo.seq, actor, requestId);
      if (restored.ok) return undone;
      return restored.code === "page_changed" ? changed : refusedForGood(restored) ? gone : null;
    }
    case "create_page": {
      const [page, children] = await Promise.all([readPage(pages, org, change.pageId, actor, requestId), childPages(pages, org, change.pageId, actor, requestId)]);
      if (!page.ok) return refusedForGood(page) ? gone : null;
      if (page.value.trashed) return undone;
      if (!children.ok) return null;
      if (page.value.seq !== undo.seq || page.value.title !== change.title || children.value.pages.length > 0) return changed;
      const trashed = await chatWrites.trash(pages, org, change.pageId, actor, requestId);
      return trashed.ok ? undone : refusedForGood(trashed) ? gone : null;
    }
    case "add_rows": {
      if (!undo.rows?.length) return gone;
      const removed = await chatWrites.rows(pages, org, { databaseId: change.databaseId, remove: undo.rows }, actor, requestId);
      if (!removed.ok) return refusedForGood(removed) ? gone : null;
      return removed.value.outcome === "done" ? undone : changed;
    }
    case "update_rows": {
      const back = await chatWrites.rows(pages, org, { databaseId: change.databaseId, update: change.rows.map(({ id, was, to }) => ({ id, was: to, to: was })) }, actor, requestId);
      if (!back.ok) return refusedForGood(back) ? gone : null;
      return back.value.outcome === "done" ? undone : changed;
    }
  }
}
