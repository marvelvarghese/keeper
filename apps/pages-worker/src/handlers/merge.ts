// keeper-knowledge KE-7 (design §6): two rows for one person or company become
// one.
//
//   GET  /pages/{row}/merge/{other}   the values that differ
//   POST /pages/{row}/merge/{other}   the other's values, notes and links go to the row; it goes to the trash
//
// Both are rows of one People or Companies, and the caller can edit both. They
// are never matched by name. Each step can be repeated: a merge that stopped
// half way is finished by asking again, and copies nothing twice. The row that
// goes can be restored for as long as anything in the trash can.

import type { PropertyValue } from "@saas/contracts/databases";
import { COMPUTED_PROPERTY_TYPES, DERIVED_PROPERTY_TYPES } from "@saas/contracts/databases";
import { SHARE_ERROR_CODES, type MergePreviewResponse, type MergeRowsResponse } from "@saas/contracts/knowledge";
import type { PageBlockInput } from "@saas/contracts/pages";
import { executeBatch, type SqlExecutor } from "@saas/db/d1";
import { fills, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createSharingRepository, type PagesRepository } from "@saas/db/pages";
import { accessTo, atLeast, filterReadable } from "../access.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { FillLater, hashOf, inProcess } from "../knowledge/fill.js";
import { keyedRowId } from "../knowledge/removed.js";
import { knownRow, type KnownRow } from "../knowledge/row.js";
import { cellText, isEmpty } from "../knowledge/values.js";
import { handleUpdateValues } from "./databases.js";
import { handleAppendBlocks, handleGetContent } from "./doc.js";
import { handleDeletePage, handleUpdatePage } from "./pages.js";
import { handleChangeRelations, relationOf } from "./relations.js";
import { done, isChoices } from "./share.js";
import { readSmallJsonObject, withDatabase, type RouteContext } from "./shared.js";

/** Links moved in one merge; a row with more is too much for one request. */
const LINKS_MAX = 200;
/** Top-level blocks appended at a time. */
const BLOCKS_AT_ONCE = 50;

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
    return run({ bindings, repo, executor, keep, other });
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

/** Blocks as new ones: an id is one page's. */
const withoutIds = (blocks: readonly PageBlockInput[]): PageBlockInput[] => blocks.map(({ id: _id, children, ...block }) => ({ ...block, ...(children?.length ? { children: withoutIds(children) } : {}) }));

const isBlank = (b: PageBlockInput) => b.type === "paragraph" && !b.children?.length && (!b.content || (Array.isArray(b.content) && b.content.length === 0));

export async function handleMergeRows(ctx: RouteContext, keepId: Uuid, otherPublic: string): Promise<Response> {
  const { requestId, orgId } = ctx;
  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const { choices = {} } = body as { choices?: unknown };
  if (!isChoices(choices)) return validationError(requestId, { choices: ["Must say mine or theirs for each value"] });

  return merging(ctx, keepId, otherPublic, async (m) => {
    const { executor, keep, other } = m;
    const otherId = other.page.id as Uuid;
    const { write, open } = await settle(ctx, m, choices);
    if (open.length > 0) return errorResponse(SHARE_ERROR_CODES.CHOOSE, "Choose which value to keep where the two differ", 409, requestId, { fields: open.map((p) => p.key) });
    const links = await fills.relationsOfRow(executor, orgId, otherId, LINKS_MAX + 1);
    if (links.into.length > LINKS_MAX || links.from.length > LINKS_MAX) return errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, `${other.page.title || "Untitled"} is linked to too many rows to merge.`, 409, requestId);

    // Its notes, once: what was copied is remembered with the merge.
    const read = await handleGetContent({ ...ctx, request: new Request("https://pages.internal/merge", { method: "GET" }) }, otherId);
    if (!read.ok) throw new FillLater();
    const content = ((await read.json()) as { data: { blocks: PageBlockInput[] } }).data.blocks;
    while (content.length > 0 && isBlank(content.at(-1)!)) content.pop();
    const hash = await hashOf(content);
    if ((await fills.mergedBody(executor, orgId, otherId, keepId)) !== hash) {
      const blocks = withoutIds(content);
      for (let i = 0; i < blocks.length; i += BLOCKS_AT_ONCE) {
        const response = await handleAppendBlocks(inProcess(ctx, "POST", { blocks: blocks.slice(i, i + BLOCKS_AT_ONCE) }), keepId);
        // Too long for one page: nothing has been taken from the other.
        if (!response.ok) return response.status >= 500 ? Promise.reject(new FillLater()) : errorResponse(SHARE_ERROR_CODES.CANNOT_MERGE, "The notes of both are too long for one page.", 409, requestId);
      }
      await executeBatch(executor, fills.mergeStatements(orgId, otherId, keepId, other.key && other.key !== keep.key ? await keyedRowId(keep.databaseId, other.key) : null, hash, new Date()));
    }

    const values = Object.fromEntries(write.filter((p) => p.property).map((p) => [p.key, p.theirs]));
    if (Object.keys(values).length > 0) await done(handleUpdateValues(inProcess(ctx, "PATCH", values), keepId));
    const name = write.find((p) => !p.property);
    if (name) await done(handleUpdatePage(inProcess(ctx, "PATCH", { title: name.theirs }), keepId));

    // Rows that link to it link to the one that stays. One the caller cannot change keeps its link, to a row in the trash.
    for (const { propertyId, rowId } of links.into) {
      const response = await handleChangeRelations(inProcess(ctx, "POST", { add: [pagePublicId(keepId)], remove: [pagePublicId(otherId)] }), rowId as Uuid, propertyPublicId(propertyId));
      if (response.status >= 500) throw new FillLater();
    }
    const many = new Map<string, string[]>();
    for (const { propertyId, targetId } of links.from) {
      if (keep.properties.find((p) => p.id === propertyId)?.config.limit === "one" || targetId === keepId) continue;
      many.set(propertyId, [...(many.get(propertyId) ?? []), pagePublicId(targetId)]);
    }
    for (const [propertyId, add] of many) {
      for (let i = 0; i < add.length; i += 50) {
        const response = await handleChangeRelations(inProcess(ctx, "POST", { add: add.slice(i, i + 50) }), keepId, propertyPublicId(propertyId));
        if (response.status >= 500) throw new FillLater();
      }
    }
    await executeBatch(executor, fills.moveLinksStatements(orgId, otherId, keepId));
    await done(handleDeletePage({ ...ctx, request: new Request("https://pages.internal/merge", { method: "DELETE" }) }, otherId));
    return successResponse({ pageId: pagePublicId(keepId) } satisfies MergeRowsResponse, requestId);
  });
}
