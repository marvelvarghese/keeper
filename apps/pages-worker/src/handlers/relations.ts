// Relations (keeper-databases-plus KA-2, design §1.1 and §2):
//
//   POST /databases/{id}/properties   { name, type: "relation", config: { targetDatabaseId, twoWay?, reverseName?, limit? } }
//                                      → { property, reverseProperty | null }
//   GET  /pages/{row}/relations/{prop}?cursor=   the linked rows the caller can read, and how many are hidden
//   PUT  /pages/{row}/relations/{prop}  { targetRowIds }      replace (links the caller cannot read are kept)
//   POST /pages/{row}/relations/{prop}  { add?, remove? }
//
// A relation property's value written through PATCH /pages/{row}/values or
// POST …/rows is a list of row ids, and means the same as PUT.
//
// Who may: reading needs read on the row and its database; linking needs
// edit on the row and its database, and read on every row linked (as in
// Notion, a link made from the other side shows in that row's cell too). A row the caller cannot read is
// never named: lists count it as hidden, writes keep its link untouched.

import {
  DATABASE_ERROR_CODES,
  RELATION_LIMITS,
  type CreateRelationConfig,
  type PropertyConfig,
  type PublicProperty,
  type RelatedRow,
  type RelationRowsResponse,
} from "@saas/contracts/databases";
import { createSqlExecutor, executeBatch, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository, insertPropertyStatement, relations, type DbProperty, type Relation, type RelationSide } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, type Page, type PagesRepository } from "@saas/db/pages";
import { atLeast, resolveAccess, type Level } from "../access.js";
import { effectiveActorId, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, parsePropertyPublicId, propertyPublicId } from "../ids.js";
import { keyAfter } from "../positions.js";
import { matchAutomations, matchLinked, runsQueued, type LinkChange } from "../automations/match.js";
import { recomputeAfter } from "../databases/compute.js";
import { requireDatabaseAccess } from "./databases.js";
import { appendRowUpdated, pageInTrash, pageNotFound, readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";

const PAGE_SIZE = 50;

// ── Which relation a property is ────────────────────────────

/** The relation a relation property belongs to, and which end its database is. Null when it is not one. */
export function relationOf(p: Pick<DbProperty, "id" | "databaseId" | "type" | "config">): { relation: Relation; side: RelationSide } | null {
  if (p.type !== "relation") return null;
  const target = p.config.targetDatabaseId ? parsePagePublicId(p.config.targetDatabaseId) : null;
  if (!target) return null;
  const other = p.config.reversePropertyId ? parsePropertyPublicId(p.config.reversePropertyId) : null;
  if (p.config.side === "reverse") {
    if (!other) return null;
    return { relation: { forwardId: other, sourceDatabaseId: target, reverseId: p.id, targetDatabaseId: p.databaseId }, side: "reverse" };
  }
  return { relation: { forwardId: p.id, sourceDatabaseId: p.databaseId, reverseId: other, targetDatabaseId: target }, side: "forward" };
}

/** The database on the other end, from this side. */
export function otherDatabase(r: { relation: Relation; side: RelationSide }): string {
  return r.side === "forward" ? r.relation.targetDatabaseId : r.relation.sourceDatabaseId;
}

// ── Reading pages and access ─────────────────────────────────

interface PageInfo {
  id: string;
  title: string;
  icon: string | null;
  kind: string;
  databaseId: string | null;
  trashed: boolean;
}

async function readPages(executor: SqlExecutor, orgId: string, ids: readonly string[]): Promise<Map<string, PageInfo>> {
  const out = new Map<string, PageInfo>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 500) {
    const rows = await executor.execute<Record<string, unknown>>(
      `SELECT id, title, icon, kind, database_id, trashed_at FROM kp_pages WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))`,
      [orgId, JSON.stringify(unique.slice(i, i + 500))],
    );
    for (const r of rows.rows) {
      out.set(String(r.id), {
        id: String(r.id),
        title: String(r.title ?? ""),
        icon: r.icon == null ? null : String(r.icon),
        kind: String(r.kind),
        databaseId: r.database_id == null ? null : String(r.database_id),
        trashed: r.trashed_at != null,
      });
    }
  }
  return out;
}

/**
 * The caller's view of rows on the other end: which they can read. An agent
 * confined to a subtree reads none of them unless their database is in it.
 */
export async function readableRows(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  databaseId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  if (!(await isPageAllowedForAgent(repo, ctx.orgId, ctx.actor, databaseId as Uuid))) return new Set();
  const levels = await resolveAccess(bindings, ctx.actor, ctx.orgId, ids, ctx.requestId);
  return new Set(ids.filter((id) => atLeast(levels.get(id) ?? "none", "view")));
}

function related(p: PageInfo): RelatedRow {
  return { id: pagePublicId(p.id), title: p.title, icon: p.icon };
}

// ── Creating a relation property ─────────────────────────────

const NAME_MAX = 100;

function uniqueName(wanted: string, taken: readonly DbProperty[]): string {
  const names = new Set(taken.map((p) => p.name.toLowerCase()));
  if (!names.has(wanted.toLowerCase())) return wanted;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${wanted.slice(0, NAME_MAX - 6)} ${n}`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  return `${wanted.slice(0, NAME_MAX - 37)} ${crypto.randomUUID()}`;
}

/**
 * Makes a relation property on `databaseId` (whose write access the caller
 * already has), and for a two-way relation its reverse on the target, in one
 * batch.
 */
export async function createRelationProperty(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  input: { databaseId: Uuid; databaseTitle: string; name: string; position: string; config: unknown; existing: DbProperty[] },
): Promise<Response> {
  const c = (input.config ?? {}) as Partial<CreateRelationConfig>;
  const fields: Record<string, string[]> = {};
  const targetId = typeof c.targetDatabaseId === "string" ? parsePagePublicId(c.targetDatabaseId) : null;
  if (!targetId) fields.config = ["targetDatabaseId must be a database id"];
  if (c.limit !== undefined && c.limit !== "one" && c.limit !== "many") fields.config = ["limit must be one or many"];
  if (c.twoWay !== undefined && typeof c.twoWay !== "boolean") fields.config = ["twoWay must be true or false"];
  if (c.reverseName !== undefined && (typeof c.reverseName !== "string" || c.reverseName.trim().length === 0 || c.reverseName.length > NAME_MAX)) {
    fields.config = [`reverseName must be 1 to ${NAME_MAX} characters`];
  }
  const self = targetId === input.databaseId;
  if (self && c.twoWay === true) fields.config = ["A relation to the same database is one-way"];
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);
  const twoWay = c.twoWay === true;

  // The target: a live database of this workspace the caller can read (or edit, to add the reverse).
  const target = await repo.getPage(ctx.orgId, targetId!);
  const needed: Level = twoWay ? "edit" : "view";
  const level = target.ok ? ((await resolveAccess(bindings, ctx.actor, ctx.orgId, [targetId!], ctx.requestId)).get(targetId!) ?? "none") : "none";
  const inScope = target.ok && (await isPageAllowedForAgent(repo, ctx.orgId, ctx.actor, targetId!));
  if (!target.ok || target.value.kind !== "database" || target.value.trashedAt || !atLeast(level, needed) || !inScope) {
    return validationError(ctx.requestId, { config: [twoWay ? "targetDatabaseId must be a database you can edit" : "targetDatabaseId must be a database you can read"] });
  }

  const dbs = createDatabasesRepository(executor);
  const targetProps = self ? { ok: true as const, value: input.existing } : await dbs.listProperties(ctx.orgId, targetId!);
  if (!targetProps.ok) return unavailable(ctx.requestId);
  if (twoWay && targetProps.value.length >= 100) return validationError(ctx.requestId, { config: ["The target database holds 100 properties already"] });

  const forwardId = crypto.randomUUID();
  const reverseId = twoWay ? crypto.randomUUID() : null;
  const limit = c.limit ?? "many";
  const forwardConfig: PropertyConfig = {
    targetDatabaseId: pagePublicId(targetId!),
    reversePropertyId: reverseId ? propertyPublicId(reverseId) : null,
    side: "forward",
    limit,
  };
  const now = new Date().toISOString();
  const statements: SqlStatement[] = [
    insertPropertyStatement(ctx.orgId, input.databaseId, { id: forwardId, name: input.name, type: "relation", config: forwardConfig, position: input.position }, now),
  ];
  let reverse: PublicProperty | null = null;
  if (reverseId) {
    const reverseConfig: PropertyConfig = {
      targetDatabaseId: pagePublicId(input.databaseId),
      reversePropertyId: propertyPublicId(forwardId),
      side: "reverse",
      limit: "many",
    };
    const name = uniqueName((c.reverseName ?? input.databaseTitle).replace(/\s+/g, " ").trim().slice(0, NAME_MAX) || "Related", targetProps.value);
    const position = keyAfter(targetProps.value.at(-1)?.position ?? null);
    statements.push(insertPropertyStatement(ctx.orgId, targetId!, { id: reverseId, name, type: "relation", config: reverseConfig, position }, now));
    reverse = { id: propertyPublicId(reverseId), databaseId: pagePublicId(targetId!), name, type: "relation", config: reverseConfig, position };
  }
  try {
    await executeBatch(executor, statements);
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(err.message)) {
      return errorResponse("conflict", "A property with that name already exists", 409, ctx.requestId, { field: "name" });
    }
    return unavailable(ctx.requestId);
  }
  const property: PublicProperty = {
    id: propertyPublicId(forwardId),
    databaseId: pagePublicId(input.databaseId),
    name: input.name,
    type: "relation",
    config: forwardConfig,
    position: input.position,
  };
  return successResponse({ property, reverseProperty: reverse }, ctx.requestId, 201);
}

/** The statements that delete a relation property: its links and, for the forward side, the reverse property too. */
export function deleteRelationStatements(orgId: string, p: DbProperty): SqlStatement[] | null {
  const r = relationOf(p);
  if (!r) return null;
  const { relation, side } = r;
  if (side === "forward") {
    const ids = JSON.stringify([relation.forwardId, ...(relation.reverseId ? [relation.reverseId] : [])]);
    return [
      relations.deleteLinksStatement(orgId, relation.forwardId),
      { text: `DELETE FROM kp_row_values WHERE org_id = $1 AND property_id IN (SELECT value FROM json_each($2))`, params: [orgId, ids] },
      { text: `DELETE FROM kp_db_properties WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))`, params: [orgId, ids] },
    ];
  }
  // The reverse side goes alone; the forward keeps its links and becomes one-way.
  return [
    { text: `DELETE FROM kp_row_values WHERE org_id = $1 AND property_id = $2`, params: [orgId, p.id] },
    { text: `DELETE FROM kp_db_properties WHERE org_id = $1 AND id = $2`, params: [orgId, p.id] },
    {
      text: `UPDATE kp_db_properties SET config = json_set(config, '$.reversePropertyId', NULL), updated_at = $3 WHERE org_id = $1 AND id = $2`,
      params: [orgId, relation.forwardId, new Date().toISOString()],
    },
  ];
}

/** A relation property's config after a PATCH: only its limit changes. */
export function updateRelationConfig(previous: PropertyConfig, raw: unknown): PropertyConfig | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (c.limit === undefined) return previous;
  if (c.limit !== "one" && c.limit !== "many") return null;
  if (previous.side === "reverse" && c.limit === "one") return null;
  return { ...previous, limit: c.limit };
}

// ── Writing links ───────────────────────────────────────────

/** The statements of a link change, and the rows on the other end it touches (whose rollups follow). */
type Plan = { statements: SqlStatement[]; touched: { databaseId: string; rowIds: string[] }; /** Whether the links differ afterwards (KU-3). */ changed: boolean; /** The rows on the other end that gain or lose this link (KU-4). */ linked: LinkChange } | Response;

function readIds(raw: unknown, field: string, requestId: string): Uuid[] | Response {
  if (!Array.isArray(raw) || raw.length > RELATION_LIMITS.perRequest || !raw.every((v) => typeof v === "string")) {
    return validationError(requestId, { [field]: [`Must be a list of at most ${RELATION_LIMITS.perRequest} row ids`] });
  }
  const out: Uuid[] = [];
  for (const v of raw as string[]) {
    const id = parsePagePublicId(v);
    if (!id) return validationError(requestId, { [field]: [`${v.slice(0, 40)} is not a row id`] });
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Checks rows to link: each a live row of the other database that the caller
 * can read. One 422 names every row that is not (as the caller wrote it).
 */
async function checkTargets(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  otherDatabaseId: string,
  ids: readonly Uuid[],
): Promise<Response | null> {
  if (ids.length === 0) return null;
  const pages = await readPages(executor, ctx.orgId, ids);
  const readable = await readableRows(ctx, bindings, repo, otherDatabaseId, ids);
  const bad = ids.filter((id) => {
    const p = pages.get(id);
    return !p || p.kind !== "row" || p.databaseId !== otherDatabaseId || p.trashed || !readable.has(id);
  });
  if (bad.length === 0) return null;
  return errorResponse(DATABASE_ERROR_CODES.RELATION_TARGET_MISMATCH, "Some rows are not rows of the related database", 422, ctx.requestId, {
    ids: bad.map(pagePublicId),
  });
}

/** Every link of a row on this side (up to the cap, and a little past it to notice). */
async function allLinks(executor: SqlExecutor, orgId: string, relation: Relation, side: RelationSide, rowId: string) {
  return relations.listLinks(executor, orgId, relation, side, rowId, RELATION_LIMITS.linksPerRow * 5, 0);
}

/**
 * The statements that make a row's links be `wanted` (plus any the caller
 * cannot read, which stay), or that add and remove. A Response when refused.
 */
export async function planLinks(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  property: DbProperty,
  rowId: Uuid,
  change: { replace: Uuid[] } | { add: Uuid[]; remove: Uuid[] },
): Promise<Plan> {
  const r = relationOf(property);
  if (!r) return pageNotFound(ctx.requestId);
  const { relation, side } = r;
  const other = otherDatabase(r);
  const adding = "replace" in change ? change.replace : change.add;
  const refused = await checkTargets(ctx, bindings, repo, executor, other, adding);
  if (refused) return refused;

  const current = await allLinks(executor, ctx.orgId, relation, side, rowId);
  const currentIds = current.map((l) => l.id);
  // KA-2 review: a link the caller cannot see stays — one to a row they
  // cannot read, and one to a trashed row (it shows again on restore).
  const [readable, currentPages] = await Promise.all([readableRows(ctx, bindings, repo, other, currentIds), readPages(executor, ctx.orgId, currentIds)]);
  const visible = (id: string) => readable.has(id) && currentPages.get(id)?.trashed === false;
  let add: Uuid[];
  let remove: string[];
  if ("replace" in change) {
    // Visible links are replaced wholesale, so the order given is the order kept.
    remove = currentIds.filter(visible);
    add = change.replace;
  } else {
    const removing = new Set<string>(change.remove);
    remove = currentIds.filter((id) => removing.has(id) && visible(id));
    add = change.add.filter((id) => !currentIds.includes(id) || removing.has(id));
  }
  const kept = currentIds.filter((id) => !remove.includes(id));
  const total = kept.length + add.filter((id) => !kept.includes(id)).length;
  if (side === "forward" && property.config.limit === "one" && total > 1) {
    return validationError(ctx.requestId, { targetRowIds: ["This relation links to one row"] });
  }
  if (total > RELATION_LIMITS.linksPerRow) {
    return validationError(ctx.requestId, { targetRowIds: [`A row links to at most ${RELATION_LIMITS.linksPerRow} rows`] });
  }

  let positioned: Array<{ id: string; position: string }>;
  if (side === "forward") {
    let last = kept.length > 0 ? current.filter((l) => kept.includes(l.id)).reduce((m, l) => (l.position > m ? l.position : m), "") || null : null;
    positioned = add.map((id) => {
      last = keyAfter(last);
      return { id, position: last };
    });
  } else {
    // KA-2 review: from the reverse side each source row gains a link, so its
    // own limit and cap hold, and the link goes after its last one.
    const newSources = add.filter((id) => !kept.includes(id));
    const forward = (await createDatabasesRepository(executor).listProperties(ctx.orgId, relation.sourceDatabaseId));
    if (!forward.ok) return unavailable(ctx.requestId);
    const forwardProperty = forward.value.find((p) => p.id === relation.forwardId);
    const max = forwardProperty?.config.limit === "one" ? 1 : RELATION_LIMITS.linksPerRow;
    const counts = await relations.linkCounts(executor, ctx.orgId, relation, "forward", newSources);
    const full = newSources.filter((id) => (counts.get(id) ?? 0) + 1 > max);
    if (full.length > 0) {
      return validationError(ctx.requestId, {
        targetRowIds: [max === 1 ? "Those rows link to one row already" : `Those rows link to ${RELATION_LIMITS.linksPerRow} rows already`],
      });
    }
    const lasts = await relations.lastPositions(executor, ctx.orgId, relation.forwardId, add);
    positioned = add.map((id) => ({ id, position: keyAfter(lasts.get(id) ?? null) }));
  }
  return {
    statements: relations.linkStatements(ctx.orgId, relation, side, rowId, { add: positioned, remove }, new Date()),
    touched: { databaseId: other, rowIds: [...new Set([...add, ...remove])] },
    linked: {
      databaseId: other,
      propertyId: side === "forward" ? relation.reverseId : relation.forwardId,
      rowIds: [...add.filter((id) => !currentIds.includes(id)), ...remove.filter((id) => !(add as string[]).includes(id))],
    },
    changed: total !== currentIds.length || add.some((id) => !currentIds.includes(id)),
  };
}

// ── The routes ──────────────────────────────────────────────

interface RowContext {
  row: Page;
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
  property: DbProperty;
}

/** The row, its database, and the relation property: the checks every relations route makes. */
async function withRowRelation(
  ctx: RouteContext,
  rowId: Uuid,
  propertyPublic: string,
  access: "read" | "write",
  run: (c: RowContext) => Promise<Response>,
): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, ctx.actor, ctx.orgId, access === "read" ? "page.read" : "page.update", ctx.requestId, rowId))) return denied(ctx.requestId);
  const executor = createSqlExecutor(bindings.db);
  const repo = createPagesRepository(executor);
  const row = await repo.getPage(ctx.orgId, rowId);
  if (!row.ok) return row.error.kind === "not_found" ? pageNotFound(ctx.requestId) : unavailable(ctx.requestId);
  if (row.value.kind !== "row" || !row.value.databaseId) return pageNotFound(ctx.requestId);
  if (access === "write" && row.value.trashedAt) return pageInTrash(ctx.requestId);
  const databaseId = row.value.databaseId as Uuid;
  return requireDatabaseAccess(ctx, databaseId, access, async () => {
    const properties = await createDatabasesRepository(executor).listProperties(ctx.orgId, databaseId);
    if (!properties.ok) return unavailable(ctx.requestId);
    const propertyId = parsePropertyPublicId(propertyPublic);
    const property = properties.value.find((p) => p.id === propertyId && p.type === "relation");
    if (!property || !relationOf(property)) return pageNotFound(ctx.requestId);
    return run({ bindings, repo, executor, property, row: row.value });
  });
}

async function listPage(ctx: RouteContext, c: RowContext, rowId: Uuid, offset: number): Promise<RelationRowsResponse | null> {
  const r = relationOf(c.property)!;
  const links = await relations.listLinks(c.executor, ctx.orgId, r.relation, r.side, rowId, PAGE_SIZE + 1, offset);
  const pageLinks = links.slice(0, PAGE_SIZE);
  const ids = pageLinks.map((l) => l.id);
  const pages = await readPages(c.executor, ctx.orgId, ids);
  const readable = await readableRows(ctx, c.bindings, c.repo, otherDatabase(r), ids);
  const rows: RelatedRow[] = [];
  let hidden = 0;
  for (const id of ids) {
    const p = pages.get(id);
    if (!p || p.trashed) continue; // a trashed row's link waits for its restore (risk KA-I)
    if (readable.has(id)) rows.push(related(p));
    else hidden += 1;
  }
  return { rows, hidden, nextCursor: links.length > PAGE_SIZE ? String(offset + PAGE_SIZE) : null };
}

export function handleGetRelations(ctx: RouteContext, rowId: Uuid, propertyPublic: string): Promise<Response> {
  const url = new URL(ctx.request.url);
  const cursor = url.searchParams.get("cursor");
  const offset = cursor === null ? 0 : Number(cursor);
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
    return Promise.resolve(validationError(ctx.requestId, { cursor: ["Is not a cursor of this list"] }));
  }
  return withRowRelation(ctx, rowId, propertyPublic, "read", async (c) => {
    const page = await listPage(ctx, c, rowId, offset);
    return page ? successResponse(page, ctx.requestId) : unavailable(ctx.requestId);
  });
}

async function writeLinks(ctx: RouteContext, rowId: Uuid, propertyPublic: string, mode: "replace" | "change"): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  let change: { replace: Uuid[] } | { add: Uuid[]; remove: Uuid[] };
  if (mode === "replace") {
    const ids = readIds(body.targetRowIds, "targetRowIds", ctx.requestId);
    if (ids instanceof Response) return ids;
    change = { replace: ids };
  } else {
    const add = readIds(body.add ?? [], "add", ctx.requestId);
    if (add instanceof Response) return add;
    const remove = readIds(body.remove ?? [], "remove", ctx.requestId);
    if (remove instanceof Response) return remove;
    if (add.length === 0 && remove.length === 0) return validationError(ctx.requestId, { body: ["Send add or remove"] });
    change = { add, remove };
  }
  return withRowRelation(ctx, rowId, propertyPublic, "write", async (c) => {
    const plan = await planLinks(ctx, c.bindings, c.repo, c.executor, c.property, rowId, change);
    if (plan instanceof Response) return plan;
    let runs: SqlStatement[] = [];
    try {
      if (plan.changed) {
        const properties = await createDatabasesRepository(c.executor).listProperties(ctx.orgId, c.property.databaseId);
        if (!properties.ok) return unavailable(ctx.requestId);
        runs = await matchAutomations(c.executor, ctx, { databaseId: c.property.databaseId, rowId, created: false, changes: [], relinked: [c.property.id] }, properties.value);
        runs.push(...(await matchLinked(c.executor, ctx, [plan.linked])));
      }
      await executeBatch(c.executor, [
        ...plan.statements,
        {
          text: `UPDATE kp_pages SET updated_at = $3, updated_by = $4 WHERE org_id = $1 AND id = $2`,
          params: [ctx.orgId, rowId, new Date().toISOString(), effectiveActorId(ctx.actor)],
        },
        ...runs,
      ]);
    } catch {
      return unavailable(ctx.requestId);
    }
    runsQueued(ctx, runs);
    await recomputeAfter(c.executor, ctx.orgId, [{ databaseId: c.property.databaseId, rowIds: [rowId] }, plan.touched]);
    if (plan.changed) await appendRowUpdated(c.executor, ctx, c.row, [], [c.property.id]);
    const page = await listPage(ctx, c, rowId, 0);
    return page ? successResponse(page, ctx.requestId) : unavailable(ctx.requestId);
  });
}

export function handleReplaceRelations(ctx: RouteContext, rowId: Uuid, propertyPublic: string): Promise<Response> {
  return writeLinks(ctx, rowId, propertyPublic, "replace");
}

export function handleChangeRelations(ctx: RouteContext, rowId: Uuid, propertyPublic: string): Promise<Response> {
  return writeLinks(ctx, rowId, propertyPublic, "change");
}

// ── A relation value in PATCH …/values and POST …/rows ───────

/** Reads `[pg_…]` (or null to clear) as a replace. */
export function readRelationValue(raw: unknown, key: string, requestId: string): Uuid[] | Response {
  if (raw === null) return [];
  return readIds(raw, `values.${key}`.slice(0, 64), requestId);
}

// ── The query's cells ───────────────────────────────────────

export interface RelationCells {
  /** rowId → property id → the readable linked rows' public ids, in order. */
  values: Map<string, Map<string, string[]>>;
  /** rowId → property id → hidden among the first shown. */
  hidden: Map<string, Map<string, number>>;
  related: Record<string, RelatedRow>;
}

/** The first links of each row for every relation property, with titles, dropping what the caller cannot read. */
export async function relationCells(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  properties: DbProperty[],
  rowIds: string[],
): Promise<RelationCells> {
  const out: RelationCells = { values: new Map(), hidden: new Map(), related: {} };
  const rels = properties.map((p) => ({ p, r: relationOf(p) })).filter((x): x is { p: DbProperty; r: NonNullable<ReturnType<typeof relationOf>> } => x.r !== null);
  if (rels.length === 0 || rowIds.length === 0) return out;
  const firsts = await Promise.all(rels.map(({ r }) => relations.firstLinks(executor, ctx.orgId, r.relation, r.side, rowIds, RELATION_LIMITS.shownPerCell)));
  const byDatabase = new Map<string, Set<string>>();
  rels.forEach(({ r }, i) => {
    const set = byDatabase.get(otherDatabase(r)) ?? new Set<string>();
    for (const list of firsts[i]!.values()) for (const id of list) set.add(id);
    byDatabase.set(otherDatabase(r), set);
  });
  const all = [...new Set([...byDatabase.values()].flatMap((s) => [...s]))];
  const pages = await readPages(executor, ctx.orgId, all);
  const readable = new Set<string>();
  for (const [db, ids] of byDatabase) for (const id of await readableRows(ctx, bindings, repo, db, [...ids])) readable.add(id);
  rels.forEach(({ p }, i) => {
    for (const [rowId, list] of firsts[i]!) {
      const shown: string[] = [];
      let hidden = 0;
      for (const id of list) {
        const page = pages.get(id);
        if (!page || page.trashed) continue;
        if (!readable.has(id)) {
          hidden += 1;
          continue;
        }
        shown.push(pagePublicId(id));
        out.related[pagePublicId(id)] = related(page);
      }
      const v = out.values.get(rowId) ?? new Map<string, string[]>();
      v.set(p.id, shown);
      out.values.set(rowId, v);
      const h = out.hidden.get(rowId) ?? new Map<string, number>();
      h.set(p.id, hidden);
      out.hidden.set(rowId, h);
    }
  });
  return out;
}
