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
import type { PageOutsiders } from "@saas/contracts/pages";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { onlyWords, proposed } from "@saas/blocks/proposed";
import type { ActorContext } from "../authz.js";
import { chatWrites, getDatabase, readPage, type PagesCallResult, type ReadablePage } from "../pages-client.js";
import { peopleNamed, showValues } from "./values.js";

export interface ApplyContext {
  pages: Fetcher;
  orgPublicId: string;
  actor: ActorContext;
  requestId: string;
  /** The names of people by id, for values shown again; null when they could not be read. */
  names: (ids: readonly string[]) => Promise<ReadonlyMap<string, string> | null>;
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

/** Who from outside could read it, when anyone could. */
export const outside = (openTo: PageOutsiders | undefined): { openTo?: PageOutsiders } => (openTo && (openTo.public || openTo.guests) ? { openTo } : {});

/** Whether more people from outside can read it than the member was shown. */
const opened = (change: ChatProposalChange, now: PageOutsiders | undefined): boolean => (now?.public === true && !change.openTo?.public) || (now?.guests === true && !change.openTo?.guests);

/** The change with who can read it now. */
function readBy<C extends ChatProposalChange>(change: C, openTo: PageOutsiders | undefined): C {
  const rest = { ...change };
  delete rest.openTo;
  return { ...rest, ...outside(openTo) };
}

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
      const page = await readPage(pages, org, change.pageId, actor, requestId, true);
      if (!page.ok) return refusedForGood(page) ? gone : null;
      if (page.value.seq !== change.seq || opened(change, page.value.openTo)) return pageAsItIsNow(still, change, page.value);
      const wrote = await chatWrites.blocks(
        pages,
        org,
        change.pageId,
        { blocks: change.blocks, expectedSeq: change.seq, ...(change.kind === "replace_blocks" ? { replaceBlockIds: change.blockIds } : {}) },
        actor,
        requestId,
      );
      if (wrote.ok) return done(wrote.value.beforeVersionId ? { seq: wrote.value.seq, versionId: wrote.value.beforeVersionId } : undefined);
      if (wrote.code === "page_changed") {
        const now = await readPage(pages, org, change.pageId, actor, requestId, true);
        return now.ok ? pageAsItIsNow(still, change, now.value) : refusedForGood(now) ? gone : null;
      }
      return refusedForGood(wrote) ? gone : null;
    }
    case "create_page":
      return makePage(ctx, still, change);
    case "add_rows":
    case "update_rows": {
      // What a column or an option is called may have changed: then the member has not seen what this would write.
      const now = await rowsAsTheyRead(ctx, change);
      if (now === "gone") return gone;
      if (!now) return null;
      if (JSON.stringify([now.columns, wordsOf(now)]) !== JSON.stringify([change.columns, wordsOf(change)])) return { outcome: "changed", part: { ...still, moved: true, change: now } };
      if (change.kind === "add_rows") {
        const wrote = await chatWrites.rows(pages, org, { databaseId: change.databaseId, ...outside(change.openTo), add: change.rows.map(({ id, title, values }) => ({ id, title, values })) }, actor, requestId);
        if (!wrote.ok) return refusedForGood(wrote) ? gone : null;
        return wrote.value.outcome === "changed" ? { outcome: "changed", part: { ...still, moved: true, change: readBy(change, wrote.value.openTo) } } : done({});
      }
      const wrote = await chatWrites.rows(pages, org, { databaseId: change.databaseId, ...outside(change.openTo), update: change.rows.map(({ id, was, to }) => ({ id, was, to })) }, actor, requestId);
      if (!wrote.ok) return refusedForGood(wrote) ? gone : null;
      if (wrote.value.outcome === "done") return done({});
      // They read so already. Who wrote it is not known, so it is not taken back.
      if (wrote.value.outcome === "already") return done();
      const again = await rowsAsTheyRead(ctx, change, wrote.value.rows);
      return again === "gone" ? gone : again && { outcome: "changed", part: { ...still, moved: true, change: readBy(again, wrote.value.openTo) } };
    }
  }
}

/**
 * The page first, then what is on it: each is done once however often it is
 * asked for, so one that stopped in between goes on where it was.
 */
async function makePage(ctx: ApplyContext, part: ChatProposalPart, change: Of<"create_page">): Promise<Result> {
  const { pages, orgPublicId: org, actor, requestId } = ctx;
  const gone: Result = { outcome: "gone", part };
  const applied = (seq?: number): Result => ({ outcome: "done", part: { ...part, state: "applied", ...(seq === undefined ? {} : { undo: { seq } }) } });
  if (change.parentId) {
    const parent = await readPage(pages, org, change.parentId, actor, requestId, true);
    if (!parent.ok) return refusedForGood(parent) ? gone : null;
    if (opened(change, parent.value.openTo)) return { outcome: "changed", part: { ...part, moved: true, change: { ...readBy(change, parent.value.openTo), parentTitle: parent.value.title } } };
  }
  const made = await chatWrites.createPage(pages, org, { id: change.pageId, title: change.title, ...(change.parentId ? { parentId: change.parentId } : { teamspaceId: change.teamspaceId }) }, actor, requestId);
  // 409: it is there under another name or in another place by now, or was not made because its place in the list was taken.
  if (!made.ok && made.status !== 409) return refusedForGood(made) ? gone : null;
  // Twice when someone wrote on it in between, or this was asked for in two tabs at once.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const page = await readPage(pages, org, change.pageId, actor, requestId);
    if (!page.ok) return made.ok && refusedForGood(page) ? gone : null;
    if (page.value.trashed) return gone;
    const there = page.value.blocks as MarkdownBlock[];
    const { seq } = page.value;
    // Its first empty document, then ours: nobody else has written on it at 2.
    if (holds(there, idsOf(change.blocks))) return applied(seq === 2 ? seq : undefined);
    const untouched = seq <= 1;
    const wrote = await chatWrites.blocks(pages, org, change.pageId, { blocks: change.blocks, expectedSeq: seq, ...(untouched ? { replaceBlockIds: there.flatMap((b) => b.id ?? []) } : {}) }, actor, requestId);
    if (wrote.ok) return applied(untouched ? wrote.value.seq : undefined);
    if (wrote.code !== "page_changed") return refusedForGood(wrote) ? gone : null;
  }
  return null;
}

const idsOf = (blocks: readonly { id?: string }[]): ReadonlySet<string> => new Set(blocks.flatMap((b) => b.id ?? []));

/** What the member read of the values that would be written. */
const wordsOf = (change: Of<"add_rows"> | Of<"update_rows">): unknown => change.rows.map((row) => change.columns.map(({ id }) => ("shown" in row ? row.shown : row.shownTo)[id] ?? null));

/** The page moved on: the same change, over what is there now. */
function pageAsItIsNow(part: ChatProposalPart, change: Of<"append"> | Of<"replace_blocks">, page: ReadablePage): Result {
  const blocks = page.blocks as MarkdownBlock[];
  // It is there: applied before, and the answer lost. What the page was before is in its history only.
  if (holds(blocks, idsOf(change.blocks))) return { outcome: "done", part: { ...part, state: "applied" } };
  const now = { title: page.title, seq: page.seq };
  if (change.kind === "append") return { outcome: "changed", part: { ...part, moved: true, change: { ...readBy(change, page.openTo), ...now } } };
  const before = neighbours(blocks, change.blockIds);
  if (!before || !onlyWords(before)) return { outcome: "gone", part };
  return { outcome: "changed", part: { ...part, moved: true, change: { ...readBy(change, page.openTo), ...now, before: proposed(before) } } };
}

/** The rows as their database calls things now, and, when given, with the values they hold. Null: could not be told. */
async function rowsAsTheyRead<C extends Of<"add_rows"> | Of<"update_rows">>(ctx: ApplyContext, change: C, now?: readonly { id: string; title: string; was: Record<string, unknown> }[]): Promise<C | "gone" | null> {
  const values = change.rows.flatMap((row): Record<string, unknown>[] => ("values" in row ? [row.values] : [row.was, row.to]));
  const [shape, names] = await Promise.all([getDatabase(ctx.pages, ctx.orgPublicId, change.databaseId, ctx.actor, ctx.requestId), ctx.names(peopleNamed([...values, ...(now ?? []).map((row) => row.was)]))]);
  if (!shape.ok) return refusedForGood(shape) ? "gone" : null;
  if (!names) return null;
  const { properties, title } = shape.value.database;
  const columns = change.columns.flatMap(({ id }) => properties.filter((p) => p.id === id).map(({ name }) => ({ id, name })));
  if (columns.length < change.columns.length) return "gone";
  const show = (of: Record<string, unknown>) => showValues(properties, of, names);
  const rows = change.rows.map((row) => {
    if ("values" in row) return { ...row, shown: show(row.values) };
    const found = now?.find((r) => r.id === row.id);
    const was = found?.was ?? row.was;
    return { ...row, title: found?.title ?? row.title, was, shownWas: show(was), shownTo: show(row.to) };
  });
  return { ...change, title, columns, rows } as C;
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
      if (restored.code !== "page_changed") return refusedForGood(restored) ? gone : null;
      // Changed, or undone already and the answer lost: then nothing of it is there, and what it replaced is.
      const page = await readPage(pages, org, change.pageId, actor, requestId);
      if (!page.ok) return refusedForGood(page) ? gone : null;
      const blocks = page.value.blocks as MarkdownBlock[];
      return !holds(blocks, idsOf(change.blocks)) && (change.kind === "append" || neighbours(blocks, change.blockIds)) ? undone : changed;
    }
    case "create_page": {
      if (undo.seq === undefined) return gone;
      const trashed = await chatWrites.trash(pages, org, change.pageId, { title: change.title, seq: undo.seq }, actor, requestId);
      if (trashed.ok || trashed.code === "page_in_trash") return undone;
      return trashed.code === "page_changed" ? changed : refusedForGood(trashed) ? gone : null;
    }
    case "add_rows": {
      const removed = await chatWrites.rows(pages, org, { databaseId: change.databaseId, remove: change.rows.map(({ id, title, values }) => ({ id, title, values })) }, actor, requestId);
      if (!removed.ok) return refusedForGood(removed) ? gone : null;
      return removed.value.outcome === "done" ? undone : changed;
    }
    case "update_rows": {
      const back = await chatWrites.rows(pages, org, { databaseId: change.databaseId, undo: true, update: change.rows.map(({ id, was, to }) => ({ id, was: to, to: was })) }, actor, requestId);
      if (!back.ok) return refusedForGood(back) ? gone : null;
      return back.value.outcome !== "changed" ? undone : changed;
    }
  }
}
