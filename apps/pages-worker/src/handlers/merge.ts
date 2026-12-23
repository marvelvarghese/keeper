// keeper-knowledge KE-7 (design §6): two rows for one person or company become
// one.
//
//   GET  /pages/{row}/merge/{other}   the values that differ
//   POST /pages/{row}/merge/{other}   the other's values, notes and links go to the row; it goes to the trash
//
// Both are rows of one People or Companies, and the caller can edit both. They
// are never matched by name. Each step can be repeated: a merge that stopped
// half way is finished by asking again. The other's notes are copied whole, in
// their order, unless the page has all of them already, one after another; a
// line that both happen to have is in both places. The row that goes keeps its own
// notes, comments and files, and can be restored for as long as anything in
// the trash can; restoring it undoes what the merge remembered. What would be
// lost without a word is refused.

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
import { filePublicId, orgPublicId, pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { FillLater, inProcess } from "../knowledge/fill.js";
import { keyedRowId } from "../knowledge/removed.js";
import { knownRow, type KnownRow } from "../knowledge/row.js";
import { cellText, isEmpty } from "../knowledge/values.js";
import { remindersChanged } from "../reminder-wake.js";
import { roomBroadcast, roomSave } from "../room-broadcast.js";
import { syncedReferenceCheck } from "../synced-access.js";
import { handleUpdateValues } from "./databases.js";
import { handleGetContent } from "./doc.js";
import { handleDeletePage, handleUpdatePage } from "./pages.js";
import { handleChangeRelations, relationOf } from "./relations.js";
import { done, isChoices } from "./share.js";
import { readSmallJsonObject, withDatabase, type RouteContext } from "./shared.js";

/** Links moved in one merge; a row with more is too much for one request. */
const LINKS_MAX = 200;
/** Times it starts over when someone writes meanwhile. */
const ROUNDS_MAX = 4;
/** How long a merge may be under way before it counts as stopped. */
const UNDER_WAY_MS = 60_000;
/** Values written in one request, in bytes of JSON: under what a small body may be. */
const VALUES_AT_ONCE = 12_000;

/** What is left when a link was refused: the other is still there, with all it had. */
const LINKS_LEFT = "Some links could not be moved, so the other one was kept.";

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
        // Neither is the one of the other: they are becoming the same.
        const ids = links!.from.filter((l) => l.propertyId === property.id && l.targetId !== keep.page.id && l.targetId !== other.page.id).map((l) => l.targetId);
        return (await filterReadable(bindings, ctx.actor, ctx.orgId, ids, (id) => id, ctx.requestId)).map(pagePublicId);
      };
      out.push({ ...pair, mine: await one(mine), theirs: await one(theirs) });
    }
  }
  return out;
}

const day = (v: PropertyValue) => (v && typeof v === "object" && !Array.isArray(v) ? (v as { start: string }).start : "");

/** What the row that stays held, as JSON by column: when the choice was made, and what this merge wrote there since. */
interface Seen {
  chosen: Map<string, string>;
  wrote: Map<string, string>;
}

/** The values to write to the row that stays, and those still to be chosen. A choice is about the value it was made for, not one written since. */
async function settle(ctx: RouteContext, m: Merging, choices: Record<string, "mine" | "theirs">, renamed: <T>(value: T) => T = (v) => v, seen?: Seen): Promise<{ write: Pair[]; open: Pair[]; found: Pair[] }> {
  const lastMet = (await fills.columnOfDatabase(m.executor, ctx.orgId, m.keep.databaseId, "lastMet")) ?? "";
  const [write, open]: [Pair[], Pair[]] = [[], []];
  const all = await pairs(ctx, m);
  for (const found of all) {
    const pair = { ...found, theirs: renamed(found.theirs) };
    if (isEmpty(pair.theirs) || JSON.stringify(pair.mine) === JSON.stringify(pair.theirs)) continue;
    const now = JSON.stringify(pair.mine);
    if (isEmpty(pair.mine) || seen?.wrote.get(pair.key) === now) write.push(pair);
    else if (pair.property?.id === lastMet) {
      if (day(pair.theirs) > day(pair.mine)) write.push(pair);
    } else if (choices[pair.key] === "theirs" && (!seen || seen.chosen.get(pair.key) === now)) write.push(pair);
    else if (choices[pair.key] !== "mine") open.push(pair);
  }
  return { write, open, found: all };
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

/** What a block says, whichever page it is on. */
const says = (b: PageBlockInput) => JSON.stringify(withoutIds(b));
const withoutIds = (b: PageBlockInput): unknown => ({ type: b.type, props: b.props ?? {}, content: b.content ?? [], children: (b.children ?? []).map(withoutIds) });

/**
 * The blocks to add to the page that stays, as new ones, and what each block of
 * the other is there. The page has all of them, one after another, or none
 * counts; `before` is how many a try that stopped set out to copy, all in one
 * write, when more may have been written on the other since. What this merge
 * itself copied is in `copied`: then only lines that are new or were changed.
 */
function toCopy(theirs: readonly PageBlockInput[], mine: readonly PageBlockInput[], before: number, ids: Map<string, string>, copied: ReadonlyMap<string, string> | null): PageBlockInput[] {
  const same = (from: PageBlockInput, to: PageBlockInput) => {
    if (from.id && to.id) ids.set(from.id, to.id);
    from.children?.forEach((c, i) => same(c, to.children![i]!));
  };
  const fresh = (b: PageBlockInput): PageBlockInput => {
    const id: string = crypto.randomUUID();
    if (b.id) ids.set(b.id, id);
    const { children, ...rest } = b;
    return { ...rest, id, ...(children?.length ? { children: children.map(fresh) } : {}) };
  };
  if (copied) return theirs.filter((b) => copied.get(b.id ?? "") !== says(b)).map(fresh);
  const [want, have] = [theirs.map(says), mine.map(says)];
  let [at, length] = [0, 0];
  for (let start = 0; start < have.length; start += 1) {
    let n = 0;
    while (n < want.length && have[start + n] === want[n]) n += 1;
    if (n > length) [at, length] = [start, n];
  }
  if (length < want.length && (before === 0 || length < before)) length = 0;
  theirs.slice(0, length).forEach((b, i) => same(b, mine[at + i]!));
  return theirs.slice(length).map(fresh);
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

  return merging(ctx, keepId, otherPublic, async (asked) => {
    const { bindings, repo, executor } = asked;
    const otherId = asked.other.page.id as Uuid;
    const cannot = (why: string) => errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, why, 409, requestId);
    const choose = (open: readonly Pair[]) => errorResponse(SHARE_ERROR_CODES.CHOOSE, "Choose which value to keep where the two differ", 409, requestId, { fields: open.map((p) => p.key) });
    // What it copies goes by other names there: a file or a reminder is one page's.
    const namesFor = async () => {
      const as = async (id: string) => (await stableUuid(`merge:${keepId}:${id}`)) as Uuid;
      const files = await Promise.all((await fills.filesOf(executor, orgId, otherId)).map(async (id) => ({ id, as: (await as(id)) as string })));
      const reminders = await Promise.all((await fills.remindersOf(executor, orgId, otherId)).map(async (r) => ({ ...r, as: `rem_${(await as(r.id)).replaceAll("-", "")}` })));
      const names = [...files.map((f) => [filePublicId(f.id as Uuid), filePublicId(f.as as Uuid)]), ...reminders.map((r) => [r.id, r.as])] as Array<[string, string]>;
      const renamed = <T>(value: T): T => (names.length === 0 ? value : (JSON.parse(names.reduce((text, [from, to]) => text.replaceAll(from, to), JSON.stringify(value))) as T));
      return { files, reminders, renamed };
    };
    // Asked before anything is begun.
    const first = await settle(ctx, asked, choices, (await namesFor()).renamed);
    if (first.open.length > 0) return choose(first.open);

    const notesOf = async (id: Uuid): Promise<PageBlockInput[]> => {
      const response = await handleGetContent({ ...ctx, request: new Request("https://pages.internal/merge", { method: "GET" }) }, id);
      if (!response.ok) throw new FillLater();
      const blocks = ((await response.json()) as { data: { blocks: PageBlockInput[] } }).data.blocks;
      while (blocks.length > 0 && isBlank(blocks.at(-1)!)) blocks.pop();
      return blocks;
    };
    const saved = async () => {
      if (!(await roomSave(ctx, orgPublicId(orgId), pagePublicId(otherId)))) throw new FillLater();
    };
    await saved();
    const before = await fills.beginMerge(executor, orgId, otherId, keepId, (await notesOf(otherId)).length, new Date(), new Date(Date.now() - UNDER_WAY_MS));
    if (before === null) return cannot("One of these is being merged already. Try again in a minute.");
    const seen: Seen = { chosen: new Map(first.found.map((f) => [f.key, JSON.stringify(f.mine)])), wrote: new Map() };
    const ids = new Map<string, string>();
    let copied: Map<string, string> | null = null;
    try {
      // Someone may be writing on either. What was copied is held against what is
      // there once the other is in the trash, where nothing can be written any
      // more; if it is not the same, the other comes back and it goes round again.
      for (let round = 0; round < ROUNDS_MAX; round += 1) {
        await saved();
        const state = await fills.stateOfRow(executor, orgId, otherId);
        const [keep, other] = await Promise.all([knownRow(executor, repo, orgId, keepId), knownRow(executor, repo, orgId, otherId)]);
        if (!keep || !other) return denied(requestId);
        const m: Merging = { ...asked, keep, other };
        const links = await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX);
        if (!(await canMoveLinks(ctx, m, links))) return cannot(LINKS_LEFT);
        const { files, reminders, renamed } = await namesFor();
        const { write, open } = await settle(ctx, m, choices, renamed, seen);
        if (open.length > 0) return choose(open);

        const notes = renamed(await notesOf(otherId));
        const missing = toCopy(notes, await notesOf(keepId), before, ids, copied);
        const newFiles = await fills.copyFiles(executor, orgId, keepId, files);
        if (missing.length > 0) {
          // All of them or none. People who are mentioned were told when it was written.
          const added = await appendBlocks(
            executor,
            { orgId, pageId: keepId, blocks: missing, actor: { subjectId: actor.subjectId, subjectType: actor.subjectType, via: actor.via } },
            { repo, onApplied: roomBroadcast(ctx), syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId), onReminders: remindersChanged(ctx) },
          );
          if (!added.ok) {
            if (added.error === "doc_too_large") {
              // Only what this request added: an earlier merge's are shown by the notes it copied.
              await fills.deleteFileCopies(executor, orgId, keepId, newFiles);
              if (round === 0) await executeBatch(executor, fills.undoMergeStatements(orgId, otherId));
              return cannot("The notes of both are too long for one page.");
            }
            throw new FillLater();
          }
        }
        copied = new Map(notes.map((b) => [b.id ?? "", says(b)]));
        // The writer's own came with the notes; other people's are theirs still.
        await fills.copyReminders(executor, orgId, keepId, reminders.map((r) => ({ ...r, blockId: ids.get(r.blockId) ?? r.blockId })), new Date());
        if (reminders.length > 0) remindersChanged(ctx)();

        if (!(await writeValues(ctx, m, write, seen.wrote, renamed))) continue;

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
        const keyIds = await Promise.all([asked.keep.key, keep.key, other.key].filter((k): k is string => k !== null).map((k) => keyedRowId(keep.databaseId, k)));
        await executeBatch(executor, fills.moveToRowStatements(orgId, otherId, keepId, comments, [...new Set(keyIds)]));

        await saved();
        if ((await fills.stateOfRow(executor, orgId, otherId)) !== state) continue;
        await done(handleDeletePage({ ...ctx, request: new Request("https://pages.internal/merge", { method: "DELETE" }) }, otherId));
        const stays = await repo.getPage(orgId, keepId);
        const left = (await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX)).into.some((l) => l.rowId !== otherId);
        if (stays.ok && !stays.value.trashedAt && !left && (await fills.stateOfRow(executor, orgId, otherId)) === state) {
          return successResponse({ pageId: pagePublicId(keepId) } satisfies MergeRowsResponse, requestId);
        }
        const back = await repo.restorePage(orgId, otherId, null);
        if (!back.ok) throw new FillLater();
      }
      return cannot("Someone is writing on one of these. Try again when they are done.");
    } finally {
      // Free to be asked for again; if even this fails, after a minute.
      await fills.endMerge(executor, orgId, otherId).catch(() => undefined);
    }
  });
}

/** Writes the values that come from the other. False when one of them was changed on the row that stays since it was read. */
async function writeValues(ctx: RouteContext, { executor, keep, other }: Merging, write: readonly Pair[], wrote: Map<string, string>, renamed: <T>(value: T) => T): Promise<boolean> {
  const keepId = keep.page.id as Uuid;
  let part: Record<string, PropertyValue> = {};
  let as: ReturnType<typeof fills.unchangedStatement>[] = [];
  const flush = async (): Promise<boolean> => {
    if (Object.keys(part).length === 0) return true;
    const response = await handleUpdateValues(inProcess(ctx, "PATCH", part, as), keepId);
    // A value changed since stops the write, which answers as a write that failed.
    if (!response.ok && response.status < 500) throw new FillLater();
    if (response.ok) for (const [key, value] of Object.entries(part)) wrote.set(key, JSON.stringify(value));
    [part, as] = [{}, []];
    return response.ok;
  };
  for (const { key, property, theirs } of write) {
    if (!property) continue;
    const relation = relationOf(property);
    if (relation) await fills.dropTrashedLinks(executor, ctx.orgId, relation, keepId);
    if (new TextEncoder().encode(JSON.stringify({ ...part, [key]: theirs })).length > VALUES_AT_ONCE && !(await flush())) return false;
    part[key] = theirs;
    const stored = keep.values.get(property.id) ?? null;
    if (!relation) as.push(fills.unchangedStatement(ctx.orgId, keepId, property.id, stored === null ? null : JSON.stringify(stored)));
  }
  if (!(await flush())) return false;
  const name = write.find((p) => !p.property);
  // An icon or a cover comes along where there is none; its file is a file of this page by now.
  const cover = other.page.cover && renamed(other.page.cover);
  const look = {
    ...(name ? { title: name.theirs } : {}),
    ...(!keep.page.icon && other.page.icon ? { icon: other.page.icon } : {}),
    ...(!keep.page.cover && cover && (cover.startsWith("preset:") || cover !== other.page.cover) ? { cover } : {}),
  };
  if (Object.keys(look).length > 0) await done(handleUpdatePage(inProcess(ctx, "PATCH", look), keepId));
  if (name) wrote.set(name.key, JSON.stringify(name.theirs));
  return true;
}
