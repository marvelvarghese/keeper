// keeper-knowledge KE-7 (design §6): two rows for one person or company become
// one.
//
//   GET  /pages/{row}/merge/{other}   the values that differ
//   POST /pages/{row}/merge/{other}   the other's values, notes and links go to the row; it goes to the trash
//
// Both are rows of one People or Companies, and the caller can edit both. They
// are never matched by name. Each step can be repeated: a merge that stopped
// half way is finished by asking again. A block or a comment that was copied
// has an id made from what it was copied from, so it is there once however
// often it is asked for, and one that is missing is copied again. The row that
// goes keeps its own notes and comments, and can be restored for as long as
// anything in the trash can. What would be lost without a word is refused.

import type { PropertyValue } from "@saas/contracts/databases";
import { COMPUTED_PROPERTY_TYPES, DERIVED_PROPERTY_TYPES } from "@saas/contracts/databases";
import { SHARE_ERROR_CODES, type MergePreviewResponse, type MergeRowsResponse } from "@saas/contracts/knowledge";
import type { PageBlockInput } from "@saas/contracts/pages";
import { executeBatch, type SqlExecutor } from "@saas/db/d1";
import { fills, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createSharingRepository, type PagesRepository } from "@saas/db/pages";
import { accessTo, atLeast, filterReadable, resolveAccess } from "../access.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { stableUuid } from "../automations/run.js";
import { appendBlocks } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { FillLater, hashOf, inProcess } from "../knowledge/fill.js";
import { keyedRowId } from "../knowledge/removed.js";
import { knownRow, type KnownRow } from "../knowledge/row.js";
import { cellText, isEmpty } from "../knowledge/values.js";
import { remindersChanged } from "../reminder-wake.js";
import { roomBroadcast } from "../room-broadcast.js";
import { syncedReferenceCheck } from "../synced-access.js";
import { handleUpdateValues } from "./databases.js";
import { handleGetContent } from "./doc.js";
import { handleDeletePage, handleUpdatePage } from "./pages.js";
import { handleChangeRelations, relationOf } from "./relations.js";
import { done, isChoices } from "./share.js";
import { readSmallJsonObject, withDatabase, type RouteContext } from "./shared.js";

/** Links moved in one merge; a row with more is too much for one request. */
const LINKS_MAX = 200;
/** How long the same two may not be merged the other way round. */
const OTHER_WAY_MS = 2 * 60_000;
/** Values written in one request, in characters of JSON: under what a small body may be. */
const VALUES_AT_ONCE = 12_000;

/** What is left when a link was refused: the other is still there, with all it had. */
const LINKS_LEFT = "Some links could not be moved, so the other one was kept. Try again.";

interface Merging {
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
  keep: KnownRow;
  other: KnownRow;
}

async function merging(ctx: RouteContext, keepId: Uuid, otherPublic: string, run: (m: Merging) => Promise<Response>): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const otherId = parsePagePublicId(otherPublic);
  if (actor.agent || actor.subjectType !== "user" || !otherId || otherId === keepId) return denied(requestId);
  const [a, b, mayDelete] = await Promise.all([accessTo(bindings, actor, orgId, keepId, requestId), accessTo(bindings, actor, orgId, otherId, requestId), isAllowed(bindings, actor, orgId, "page.delete", requestId, otherId)]);
  if (!atLeast(a, "edit") || !atLeast(b, "edit") || !mayDelete) return denied(requestId);
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [keep, other] = await Promise.all([knownRow(executor, repo, orgId, keepId), knownRow(executor, repo, orgId, otherId)]);
    if (!keep || !other || keep.databaseId !== other.databaseId) return denied(requestId);
    // Its notes would be open to other people than before.
    for (const row of [keep, other]) {
      const chain = await createSharingRepository(executor).chain(orgId, row.page.id as Uuid);
      if (!chain.ok) throw new FillLater();
      const own = chain.value.restrictedAt?.pageId === row.page.id || chain.value.grants.some((g) => g.pageId === row.page.id);
      if (own) return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, `${row.page.title || "Untitled"} is shared on its own. Make both open to the same people first.`, 409, requestId);
    }
    if (await fills.hasPagesInside(executor, orgId, otherId)) {
      return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, `${other.page.title || "Untitled"} has pages inside it. Move them out first.`, 409, requestId);
    }
    const m: Merging = { bindings, repo, executor, keep, other };
    const links = await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX + 1);
    if (links.into.length > LINKS_MAX || links.from.length > LINKS_MAX) return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, `${other.page.title || "Untitled"} is linked to too many rows to merge.`, 409, requestId);
    if (!(await canMoveLinks(ctx, m, links))) return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, "They are linked to pages you cannot change. Someone who can may merge them.", 409, requestId);
    return run(m);
  });
}

interface Pair {
  key: string;
  name: string;
  property: DbProperty | null;
  mine: PropertyValue;
  theirs: PropertyValue;
}

/** Each value of both rows, a relation to one row as that row; one to many is not a choice, both sides' links stay. */
async function pairs(ctx: RouteContext, { bindings, executor, keep, other }: Merging): Promise<Pair[]> {
  const out: Pair[] = [{ key: "title", name: "Name", property: null, mine: keep.page.title, theirs: other.page.title }];
  const [mine, theirs] = await Promise.all([keep, other].map((r) => fills.relationsOfRow(executor, ctx.orgId, r.page.id, LINKS_MAX)));
  for (const property of keep.properties) {
    if (COMPUTED_PROPERTY_TYPES.has(property.type) || DERIVED_PROPERTY_TYPES.has(property.type)) continue;
    const pair = { key: propertyPublicId(property.id), name: property.name, property };
    if (property.type !== "relation") {
      out.push({ ...pair, mine: keep.values.get(property.id) ?? null, theirs: other.values.get(property.id) ?? null });
    } else if (relationOf(property)?.side === "forward" && property.config.limit === "one") {
      const one = async (links: typeof mine) => {
        const ids = links!.from.filter((l) => l.propertyId === property.id).map((l) => l.targetId);
        return (await filterReadable(bindings, ctx.actor, ctx.orgId, ids, (id) => id, ctx.requestId)).map(pagePublicId);
      };
      out.push({ ...pair, mine: await one(mine), theirs: await one(theirs) });
    }
  }
  return out;
}

const day = (v: PropertyValue) => (v && typeof v === "object" && !Array.isArray(v) ? (v as { start: string }).start : "");

/** The values to write to the row that stays, and those still to be chosen. */
async function settle(ctx: RouteContext, m: Merging, choices: Record<string, "mine" | "theirs">): Promise<{ write: Pair[]; open: Pair[] }> {
  const lastMet = (await fills.columnOfDatabase(m.executor, ctx.orgId, m.keep.databaseId, "lastMet")) ?? "";
  const [write, open]: [Pair[], Pair[]] = [[], []];
  for (const pair of await pairs(ctx, m)) {
    if (isEmpty(pair.theirs) || JSON.stringify(pair.mine) === JSON.stringify(pair.theirs)) continue;
    if (isEmpty(pair.mine)) write.push(pair);
    else if (pair.property?.id === lastMet) {
      if (day(pair.theirs) > day(pair.mine)) write.push(pair);
    } else if (choices[pair.key] === "theirs") write.push(pair);
    else if (choices[pair.key] !== "mine") open.push(pair);
  }
  return { write, open };
}

export function handleMergePreview(ctx: RouteContext, keepId: Uuid, otherPublic: string): Promise<Response> {
  return merging(ctx, keepId, otherPublic, async (m) => {
    const { open } = await settle(ctx, m, {});
    const ids = open.flatMap((p) => (p.property?.type === "person" ? [...(p.mine as string[]), ...(p.theirs as string[])] : []));
    const people = new Map([...((await readUsers(ctx.env, [...new Set(ids)], ctx.requestId)) ?? [])].map(([id, u]) => [id, u.name]));
    const text = async ({ property }: Pair, value: PropertyValue): Promise<string> => {
      if (!property) return String(value);
      if (property.type !== "relation") return cellText(property, value, people) ?? "";
      const page = await m.repo.getPage(ctx.orgId, parsePagePublicId((value as string[])[0]!)!);
      return page.ok ? page.value.title || "Untitled" : "";
    };
    const data: MergePreviewResponse = {
      keep: { pageId: pagePublicId(m.keep.page.id), title: m.keep.page.title },
      other: { pageId: pagePublicId(m.other.page.id), title: m.other.page.title },
      fields: await Promise.all(open.map(async (p) => ({ key: p.key, name: p.name, mine: await text(p, p.mine), theirs: await text(p, p.theirs) }))),
    };
    return successResponse(data, ctx.requestId);
  });
}

const isBlank = (b: PageBlockInput) => b.type === "paragraph" && !b.children?.length && (!b.content || (Array.isArray(b.content) && b.content.length === 0));

/** The blocks as they are on the page that stays, and what became of each block's id. An edited block is another block. */
async function asCopies(blocks: readonly PageBlockInput[], keepId: Uuid, otherId: Uuid): Promise<{ copies: PageBlockInput[]; ids: Map<string, string> }> {
  const ids = new Map<string, string>();
  const copy = async (block: PageBlockInput, content: string, place: string): Promise<PageBlockInput> => {
    const id = await stableUuid(`merge:${keepId}:${otherId}:${content}:${block.id ?? place}`);
    if (block.id) ids.set(block.id, id);
    const { children, ...rest } = block;
    return { ...rest, id, ...(children?.length ? { children: await Promise.all(children.map((c, i) => copy(c, content, `${place}.${i}`))) } : {}) };
  };
  const copies = await Promise.all(blocks.map(async (b, i) => copy(b, await hashOf(b), String(i))));
  return { copies, ids };
}

/** Whether the caller can open every row either is linked to, and change every row that links to the other: a link they cannot move would be lost. */
async function canMoveLinks(ctx: RouteContext, { bindings, executor, keep, other }: Merging, links: Awaited<ReturnType<typeof fills.relationsOfRow>>): Promise<boolean> {
  const own = await fills.relationsOfRow(executor, ctx.orgId, keep.page.id, LINKS_MAX);
  const targets = [...new Set([...links.from, ...own.from].map((l) => l.targetId))];
  const sources = [...new Set(links.into.map((l) => l.rowId))].filter((id) => id !== other.page.id);
  const levels = await resolveAccess(bindings, ctx.actor, ctx.orgId, [...targets, ...sources], ctx.requestId);
  return targets.every((id) => atLeast(levels.get(id) ?? "none", "view")) && sources.every((id) => atLeast(levels.get(id) ?? "none", "edit"));
}

export async function handleMergeRows(ctx: RouteContext, keepId: Uuid, otherPublic: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const { choices = {} } = body as { choices?: unknown };
  if (!isChoices(choices)) return validationError(requestId, { choices: ["Must say mine or theirs for each value"] });

  return merging(ctx, keepId, otherPublic, async (m) => {
    const { bindings, repo, executor, keep, other } = m;
    const otherId = other.page.id as Uuid;
    const cannot = (why: string) => errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, why, 409, requestId);
    const { write, open } = await settle(ctx, m, choices);
    if (open.length > 0) return errorResponse(SHARE_ERROR_CODES.CHOOSE, "Choose which value to keep where the two differ", 409, requestId, { fields: open.map((p) => p.key) });
    const links = await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX + 1);

    const read = await handleGetContent({ ...ctx, request: new Request("https://pages.internal/merge", { method: "GET" }) }, otherId);
    const there = await handleGetContent({ ...ctx, request: new Request("https://pages.internal/merge", { method: "GET" }) }, keepId);
    if (!read.ok || !there.ok) throw new FillLater();
    const blocksOf = async (response: Response) => ((await response.json()) as { data: { blocks: PageBlockInput[] } }).data.blocks;
    const content = await blocksOf(read);
    while (content.length > 0 && isBlank(content.at(-1)!)) content.pop();
    const { copies, ids } = await asCopies(content, keepId, otherId);
    const present = new Set((await blocksOf(there)).map((b) => b.id));
    const missing = copies.filter((b) => !present.has(b.id));

    if (!(await fills.beginMerge(executor, orgId, otherId, keepId, new Date(), new Date(Date.now() - OTHER_WAY_MS)))) return cannot("These two are being merged the other way round. Try again in a few minutes.");
    if (missing.length > 0) {
      // All of them or none. People who are mentioned were told when it was written.
      const added = await appendBlocks(
        executor,
        { orgId, pageId: keepId, blocks: missing, actor: { subjectId: actor.subjectId, subjectType: actor.subjectType, via: actor.via } },
        { repo, onApplied: roomBroadcast(ctx), syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId), onReminders: remindersChanged(ctx) },
      );
      if (!added.ok) {
        if (added.error === "doc_too_large") return cannot("The notes of both are too long for one page.");
        throw new FillLater();
      }
    }

    let part: Record<string, PropertyValue> = {};
    const flush = async () => {
      if (Object.keys(part).length > 0) await done(handleUpdateValues(inProcess(ctx, "PATCH", part), keepId));
      part = {};
    };
    for (const p of write.filter((w) => w.property)) {
      if (JSON.stringify({ ...part, [p.key]: p.theirs }).length > VALUES_AT_ONCE) await flush();
      part[p.key] = p.theirs;
    }
    await flush();
    const name = write.find((p) => !p.property);
    if (name) await done(handleUpdatePage(inProcess(ctx, "PATCH", { title: name.theirs }), keepId));

    // Rows that link to it link to the one that stays; never that one to itself.
    const change = async (rowId: Uuid, propertyId: string, change: { add?: string[]; remove?: string[] }): Promise<boolean> => {
      const response = await handleChangeRelations(inProcess(ctx, "POST", change), rowId, propertyPublicId(propertyId));
      if (response.status >= 500) throw new FillLater();
      return response.ok;
    };
    for (const { propertyId, rowId } of links.into) {
      if (rowId === otherId) continue;
      if (!(await change(rowId as Uuid, propertyId, { ...(rowId === keepId ? {} : { add: [pagePublicId(keepId)] }), remove: [pagePublicId(otherId)] }))) return cannot(LINKS_LEFT);
    }
    const many = new Map<string, string[]>();
    for (const { propertyId, targetId } of links.from) {
      if (keep.properties.find((p) => p.id === propertyId)?.config.limit === "one" || targetId === keepId || targetId === otherId) continue;
      many.set(propertyId, [...(many.get(propertyId) ?? []), pagePublicId(targetId)]);
    }
    for (const [propertyId, add] of many) {
      for (let i = 0; i < add.length; i += 50) if (!(await change(keepId, propertyId, { add: add.slice(i, i + 50) }))) return cannot(LINKS_LEFT);
    }

    const copyId = (id: string) => stableUuid(`merge:${keepId}:${id}`);
    const comments = await Promise.all((await fills.commentsOf(executor, orgId, otherId)).map(async (c) => ({ ...c, as: { id: await copyId(c.id), threadId: await copyId(c.threadId), blockId: ids.get(c.blockId) ?? c.blockId } })));
    const keyIds = await Promise.all([keep.key, other.key].filter((k): k is string => k !== null).map((k) => keyedRowId(keep.databaseId, k)));
    await executeBatch(executor, fills.moveToRowStatements(orgId, otherId, keepId, comments, keyIds));
    await done(handleDeletePage({ ...ctx, request: new Request("https://pages.internal/merge", { method: "DELETE" }) }, otherId));
    return successResponse({ pageId: pagePublicId(keepId) } satisfies MergeRowsResponse, requestId);
  });
}
