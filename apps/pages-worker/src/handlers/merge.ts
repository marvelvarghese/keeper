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
import { effectiveActorId } from "../agent-scope.js";
import { accessTo, atLeast, filterReadable, resolveAccess } from "../access.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { stableUuid } from "../automations/run.js";
import { recomputeAfter } from "../databases/compute.js";
import { appendBlocks, replaceBlock } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { filePublicId, orgPublicId, pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { FillLater, hashOf, inProcess } from "../knowledge/fill.js";
import { keyedRowId } from "../knowledge/removed.js";
import { knownRow, type KnownRow } from "../knowledge/row.js";
import { cellText, isEmpty } from "../knowledge/values.js";
import { remindersChanged } from "../reminder-wake.js";
import { roomBroadcast, roomSave } from "../room-broadcast.js";
import { syncedReferenceCheck } from "../synced-access.js";
import { handleUpdateValues } from "./databases.js";
import { handleGetContent } from "./doc.js";
import { handleDeletePage } from "./pages.js";
import { handleChangeRelations, relationOf } from "./relations.js";
import { isChoices } from "./share.js";
import { appendPageEvent, readSmallJsonObject, withDatabase, type RouteContext } from "./shared.js";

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

const UNDER_WAY = "One of these is being merged already. Try again in a minute.";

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
    const left = await fills.leftGoing(executor, orgId, otherId, keepId, new Date(Date.now() - UNDER_WAY_MS));
    if (left === "under way") return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, UNDER_WAY, 409, requestId);
    if (left === "stopped") await bringBack(ctx, repo, executor, otherId);
    const [keep, other] = await Promise.all([knownRow(executor, repo, orgId, keepId), knownRow(executor, repo, orgId, otherId)]);
    if (!keep || !other || keep.databaseId !== other.databaseId) return denied(requestId);
    const m: Merging = { bindings, repo, executor, keep, other };
    const why = await whyNot(ctx, m);
    if (why) return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, why, 409, requestId);
    return run(m);
  });
}

/** What would be lost, or open to other people, if the two were merged as they are now. */
async function whyNot(ctx: RouteContext, m: Merging): Promise<string | null> {
  const { executor, keep, other } = m;
  const name = (row: KnownRow) => row.page.title || "Untitled";
  // Its notes would be open to other people than before.
  for (const row of [keep, other]) {
    const chain = await createSharingRepository(executor).chain(ctx.orgId, row.page.id as Uuid);
    if (!chain.ok) throw new FillLater();
    const own = chain.value.restrictedAt?.pageId === row.page.id || chain.value.grants.some((g) => g.pageId === row.page.id);
    if (own) return `${name(row)} is shared on its own. Make both open to the same people first.`;
  }
  if (await fills.hasPagesInside(executor, ctx.orgId, other.page.id)) return `${name(other)} has pages inside it. Move them out first.`;
  const links = await fills.relationsOfRow(executor, ctx.orgId, other.page.id, LINKS_MAX + 1);
  if (links.into.length > LINKS_MAX || links.from.length > LINKS_MAX) return `${name(other)} is linked to too many rows to merge.`;
  if (!(await canMoveLinks(ctx, m, links))) return "They are linked to pages you cannot change. Someone who can may merge them.";
  return null;
}

/** Out of the trash again: not all of it was copied. Unlike a restore by hand, what the merge remembers stays, for the next try. */
async function bringBack(ctx: RouteContext, repo: PagesRepository, executor: SqlExecutor, otherId: Uuid): Promise<void> {
  if (!(await repo.restorePage(ctx.orgId, otherId, null)).ok) throw new FillLater();
  const page = await repo.getPage(ctx.orgId, otherId);
  if (!page.ok || page.value.trashedAt) throw new FillLater();
  await fills.setGoing(executor, ctx.orgId, otherId, false);
  if (!(await appendPageEvent(executor, ctx, "page.restored", page.value, "Restored a row from the trash: it changed while it was merged", { restoredCount: 1 }))) throw new FillLater();
  if (page.value.databaseId) await recomputeAfter(executor, ctx.orgId, [{ databaseId: page.value.databaseId, rowIds: [otherId] }]);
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

const isShown = (v: unknown): v is Record<string, string> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");

const day = (v: PropertyValue) => (v && typeof v === "object" && !Array.isArray(v) ? (v as { start: string }).start : "");

/** By column, as JSON: both values as they were when the choice was made, and what this merge wrote on the row that stays since. */
interface Seen {
  chosen: Map<string, string>;
  wrote: Map<string, string>;
}

const both = (p: Pair) => JSON.stringify([p.mine, p.theirs]);

/** The values to write to the row that stays, and those still to be chosen. A choice is about the values it was made for, not one written since. */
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
    } else if (seen && seen.chosen.get(pair.key) !== both(found)) open.push(pair);
    else if (choices[pair.key] === "theirs") write.push(pair);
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
      fields: await Promise.all(open.map(async (p) => ({ key: p.key, name: p.name, mine: await text(p, p.mine), theirs: await text(p, p.theirs), seen: await hashOf([p.mine, p.theirs]) }))),
    };
    return successResponse(data, ctx.requestId);
  });
}

const isBlank = (b: PageBlockInput) => b.type === "paragraph" && !b.children?.length && (!b.content || (Array.isArray(b.content) && b.content.length === 0));

/** What a block says, whichever page it is on. */
const hashOfBlock = (b: PageBlockInput) => hashOf(JSON.stringify(withoutIds(b)).replace(REMINDER_ID, "rem"));
const withoutIds = (b: PageBlockInput): unknown => ({ type: b.type, props: b.props ?? {}, content: b.content ?? [], children: (b.children ?? []).map(withoutIds) });

/** A reminder's id: one page's, so a copy has another. */
const REMINDER_ID = /rem_[0-9a-f]{32}/g;

interface Copying {
  /** To add at the end of the page, as new blocks. */
  missing: PageBlockInput[];
  /** Copies made by this same request, changed by nobody, whose original was changed since: the copy as it should be. */
  changed: Array<{ block: PageBlockInput; addInstead: () => void }>;
  /** Which block is the copy of which. */
  copied: fills.CopiedNotes;
}

/**
 * What has to happen to the page that stays for it to have the other's notes.
 * `ids` becomes what each block of the other is there. The first time the page
 * has all of them, one after another, or none counts; a line that both happen
 * to have is copied. After that `was` says which block is the copy of which.
 *
 * Nothing is ever taken off the page. A copy from an earlier request belongs to
 * whoever has seen it there: if its original was changed since, the new wording
 * is added, and if it no longer says what the original does, that is added too.
 * Only those in `justAdded` are changed in place, or left as someone made them.
 * `reminders` is where a second wording has a reminder of its own.
 */
async function toCopy(theirs: readonly PageBlockInput[], mine: readonly PageBlockInput[], was: fills.CopiedNotes | null, ids: Map<string, string>, justAdded: Set<string>, reminders: Map<string, string>): Promise<Copying> {
  const same = (from: PageBlockInput, to: PageBlockInput) => {
    if (from.id && to.id) ids.set(from.id, to.id);
    from.children?.forEach((c, i) => to.children?.[i] && same(c, to.children[i]!));
  };
  const fresh = (b: PageBlockInput, id: string = crypto.randomUUID()): PageBlockInput => {
    if (b.id) ids.set(b.id, id);
    const { children = [], ...rest } = b;
    const said = JSON.parse(JSON.stringify(rest).replace(REMINDER_ID, (r) => reminders.get(r) ?? r)) as PageBlockInput;
    return { ...said, id, children: children.map((c) => fresh(c)) };
  };
  const out: Copying = { missing: [], changed: [], copied: { ...was } };
  const add = (b: PageBlockInput, hash: string) => {
    const copy = fresh(b);
    justAdded.add(copy.id!);
    out.missing.push(copy);
    out.copied[b.id!] = [copy.id!, hash];
  };
  const hashes = await Promise.all(theirs.map(hashOfBlock));
  if (!was) {
    const [want, have] = [theirs, mine].map((blocks) => blocks.map((b) => JSON.stringify(withoutIds(b)))) as [string[], string[]];
    const at = have.findIndex((_, start) => want.every((w, n) => have[start + n] === w));
    theirs.forEach((b, i) => {
      if (at < 0) return add(b, hashes[i]!);
      same(b, mine[at + i]!);
      out.copied[b.id!] = [mine[at + i]!.id!, hashes[i]!];
    });
    return out;
  }
  const there = new Map<string, PageBlockInput>();
  const walk = (blocks: readonly PageBlockInput[]) => blocks.forEach((b) => (there.set(b.id ?? "", b), walk(b.children ?? [])));
  walk(mine);
  for (const [i, b] of theirs.entries()) {
    const [known, hash] = [was[b.id!], hashes[i]!];
    const copy = known && there.get(known[0]);
    const now = copy && (await hashOfBlock(copy));
    if (copy && (now === hash || (known[1] === hash && justAdded.has(known[0])))) {
      same(b, copy);
      out.copied[b.id!] = [known[0], hash];
    } else if (copy && now === known[1] && justAdded.has(known[0])) {
      out.changed.push({ block: fresh(b, known[0]), addInstead: () => add(b, hash) });
      out.copied[b.id!] = [known[0], hash];
    } else {
      if (copy) for (const r of JSON.stringify(b).match(REMINDER_ID) ?? []) if (!reminders.has(r)) reminders.set(r, `rem_${crypto.randomUUID().replaceAll("-", "")}`);
      add(b, hash);
    }
  }
  return out;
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
  const { choices = {}, seen: shown = {} } = body as { choices?: unknown; seen?: unknown };
  if (!isChoices(choices)) return validationError(requestId, { choices: ["Must say mine or theirs for each value"] });
  if (!isShown(shown)) return validationError(requestId, { seen: ["Must be what the preview said of each value"] });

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
    // The choice is about what the dialog showed, which may be a while ago.
    const other = await Promise.all(first.found.filter((p) => choices[p.key] && shown[p.key] !== undefined && !isEmpty(p.theirs) && JSON.stringify(p.mine) !== JSON.stringify(p.theirs)).map(async (p) => ((await hashOf([p.mine, p.theirs])) === shown[p.key] ? [] : [p])));
    const open = [...first.open, ...other.flat()];
    if (open.length > 0) return choose(open);

    const notesOf = async (id: Uuid): Promise<{ blocks: PageBlockInput[]; seq: number }> => {
      const response = await handleGetContent({ ...ctx, request: new Request("https://pages.internal/merge", { method: "GET" }) }, id);
      if (!response.ok) throw new FillLater();
      const { blocks, seq } = ((await response.json()) as { data: { blocks: PageBlockInput[]; seq: number } }).data;
      while (blocks.length > 0 && isBlank(blocks.at(-1)!)) blocks.pop();
      return { blocks, seq };
    };
    const roomSaved = (id: Uuid) => roomSave(ctx, orgPublicId(orgId), pagePublicId(id));
    const saved = async (...ids: Uuid[]) => {
      if (!(await Promise.all(ids.map(roomSaved))).every(Boolean)) throw new FillLater();
    };
    await saved(otherId);
    const begun = await fills.beginMerge(executor, orgId, otherId, keepId, new Date(), new Date(Date.now() - UNDER_WAY_MS));
    if (begun === null) return cannot(UNDER_WAY);
    const seen: Seen = { chosen: new Map(first.found.map((f) => [f.key, both(f)])), wrote: new Map() };
    const ids = new Map<string, string>();
    const justAdded = new Set<string>();
    const ownReminders = new Map<string, string>();
    const commentsAdded = new Set<string>();
    let { copied } = begun;
    let going = false;
    try {
      // Someone may be writing on either. What was copied is held against what is
      // there once the other is in the trash, where nothing more is stored; if it
      // is not the same, or the live room holds words it could no longer store,
      // the other comes back and it goes round again.
      const hadComments = new Set((await fills.commentsOf(executor, orgId, keepId)).map((c) => c.id));
      for (let round = 0; round < ROUNDS_MAX; round += 1) {
        await saved(otherId, keepId);
        const state = await fills.stateOfRow(executor, orgId, otherId);
        const [keep, other] = await Promise.all([knownRow(executor, repo, orgId, keepId), knownRow(executor, repo, orgId, otherId)]);
        if (!keep || !other) return denied(requestId);
        const m: Merging = { ...asked, keep, other };
        const why = await whyNot(ctx, m);
        if (why) return cannot(why);
        const links = await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX);
        const { files, reminders, renamed } = await namesFor();
        const { write, open } = await settle(ctx, m, choices, renamed, seen);
        if (open.length > 0) return choose(open);

        const notes = renamed((await notesOf(otherId)).blocks);
        const onKeep = await notesOf(keepId);
        const copying = await toCopy(notes, onKeep.blocks, copied, ids, justAdded, ownReminders);
        const newFiles = await fills.copyFiles(executor, orgId, keepId, files);
        const firstTime = copied === null;
        // People who are mentioned were told when it was written.
        const by = { orgId, pageId: keepId, actor: { subjectId: actor.subjectId, subjectType: actor.subjectType, via: actor.via } };
        const how = { repo, onApplied: roomBroadcast(ctx), syncedReferences: syncedReferenceCheck(bindings, executor, repo, actor, orgId, requestId), onReminders: remindersChanged(ctx) };
        let atSeq = onKeep.seq;
        for (const { block, addInstead } of copying.changed) {
          const replaced = await replaceBlock(executor, { ...by, blockId: block.id!, block, atSeq }, how);
          // Someone wrote on the page since it was read, or it is not a line that can be changed in place.
          if (!replaced.ok) addInstead();
          else atSeq = replaced.value.seq;
        }
        copied = copying.copied;
        await fills.setCopied(executor, orgId, otherId, copied);
        if (copying.missing.length > 0) {
          // All of them or none.
          const added = await appendBlocks(executor, { ...by, blocks: copying.missing }, how);
          if (!added.ok && added.error !== "doc_too_large") throw new FillLater();
          if (!added.ok) {
            // Only what this request added: an earlier merge's are shown by the notes it copied.
            if (firstTime) {
              await fills.deleteFileCopies(executor, orgId, keepId, newFiles);
              await executeBatch(executor, fills.undoMergeStatements(orgId, otherId));
            }
            return cannot("The notes of both are too long for one page.");
          }
        }
        // The writer's own came with the notes; other people's are theirs still.
        await fills.copyReminders(executor, orgId, keepId, reminders.map((r) => ({ ...r, as: ownReminders.get(r.as) ?? r.as, blockId: ids.get(r.blockId) ?? r.blockId })), new Date());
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
        await executeBatch(executor, fills.moveToRowStatements(orgId, otherId, keepId, comments, [...new Set(keyIds)], [...commentsAdded]));
        for (const c of comments) if (!hadComments.has(c.as.id)) commentsAdded.add(c.as.id);

        await saved(otherId);
        if ((await fills.stateOfRow(executor, orgId, otherId)) !== state) continue;
        await fills.setGoing(executor, orgId, otherId, true);
        const went = await handleDeletePage({ ...ctx, request: new Request("https://pages.internal/merge", { method: "DELETE" }) }, otherId);
        if (went.status >= 400 && went.status < 500) {
          // Someone else put it there, or may no longer let the caller: not ours to bring back.
          await fills.setGoing(executor, orgId, otherId, false);
          return cannot("The other one could not be put in the trash. It may be there already.");
        }
        going = true;
        if (!went.ok) throw new FillLater();
        const stays = await repo.getPage(orgId, keepId);
        const left = (await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX)).into.some((l) => l.rowId !== otherId);
        const all = stays.ok && !stays.value.trashedAt && !left && (await roomSaved(otherId)) && (await fills.stateOfRow(executor, orgId, otherId)) === state;
        if (all) await fills.setGoing(executor, orgId, otherId, false);
        else await bringBack(ctx, repo, executor, otherId);
        going = false;
        if (all) return successResponse({ pageId: pagePublicId(keepId) } satisfies MergeRowsResponse, requestId);
      }
      return cannot("Someone is writing on one of these. Try again when they are done.");
    } catch (error) {
      // If this fails as well, asking again brings it back.
      if (going && (await repo.getPage(orgId, otherId).then((p) => p.ok && p.value.trashedAt, () => null))) await bringBack(ctx, repo, executor, otherId).catch(() => undefined);
      throw error;
    } finally {
      // Free to be asked for again; if even this fails, after a minute.
      await fills.endMerge(executor, orgId, otherId).catch(() => undefined);
    }
  });
}

/** Writes the values that come from the other. False when one of them was changed on the row that stays since it was read. */
async function writeValues(ctx: RouteContext, { repo, executor, keep, other }: Merging, write: readonly Pair[], wrote: Map<string, string>, renamed: <T>(value: T) => T): Promise<boolean> {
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
  for (const { key, property, mine, theirs } of write) {
    if (!property) continue;
    const relation = relationOf(property);
    if (relation) await fills.dropTrashedLinks(executor, ctx.orgId, relation, keepId);
    if (new TextEncoder().encode(JSON.stringify({ ...part, [key]: theirs })).length > VALUES_AT_ONCE && !(await flush())) return false;
    part[key] = theirs;
    const stored = keep.values.get(property.id) ?? null;
    if (relation) as.push(fills.unchangedLinksStatement(ctx.orgId, keepId, property.id, ((mine ?? []) as string[]).map((id) => parsePagePublicId(id)!), [keepId, other.page.id]));
    else as.push(fills.unchangedStatement(ctx.orgId, keepId, property.id, stored === null ? null : JSON.stringify(stored)));
  }
  if (!(await flush())) return false;
  const name = write.find((p) => !p.property);
  // An icon or a cover comes along where there is none; its file is a file of this page by now.
  const cover = other.page.cover && renamed(other.page.cover);
  const look = {
    ...(name ? { title: other.page.title } : {}),
    ...(!keep.page.icon && other.page.icon ? { icon: other.page.icon } : {}),
    ...(!keep.page.cover && cover && (cover.startsWith("preset:") || cover !== other.page.cover) ? { cover } : {}),
  };
  if (Object.keys(look).length > 0) {
    const was = { ...("title" in look ? { title: keep.page.title } : {}), ...("icon" in look ? { icon: keep.page.icon } : {}), ...("cover" in look ? { cover: keep.page.cover } : {}) };
    const written = await repo.updatePage(ctx.orgId, keepId, { ...look, was, actor: effectiveActorId(ctx.actor), updatedAt: new Date() });
    if (!written.ok && written.error.kind !== "conflict") throw new FillLater();
    if (!written.ok) return false;
    if (name) await recomputeAfter(executor, ctx.orgId, [{ databaseId: keep.databaseId, rowIds: [keepId] }]);
  }
  if (name) wrote.set(name.key, JSON.stringify(name.theirs));
  return true;
}
