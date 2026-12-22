// Databases (keeper-databases KD-2, design §2): a database is a page of kind
// `database`; its rows are pages of kind `row` under it.
//
//   GET    /databases/{id}                       the database: page, properties, views      read
//   GET    /databases/{id}/properties                                                         read
//   POST   /databases/{id}/properties            { name, type, config?, afterId? }            write
//   PATCH  /databases/{id}/properties/{prop}     { name?, config?, position? }               write
//   DELETE /databases/{id}/properties/{prop}     with its values, in one batch               write
//   GET    /databases/{id}/views                                                              read
//   POST   /databases/{id}/views                 { name, type, config? }                       write
//   PATCH  /databases/{id}/views/{view}          { name?, config?, position? }               write
//   DELETE /databases/{id}/views/{view}          not the last one                             write
//   POST   /databases/{id}/rows                  { title?, values?, afterId? }                 write
//   PATCH  /pages/{rowId}/values                 { [prop]: value | null }                      write
//
// Every route asks `requireDatabaseAccess`, the one function keeper-sharing
// replaces: until then, the workspace role (page.read to read, page.update to
// write) on the database page, and an agent's scope.

import {
  COMPUTED_PROPERTY_TYPES,
  DATABASE_ERROR_CODES,
  OPTION_COLORS,
  PROPERTY_TYPES,
  STATUS_GROUPS,
  VIEW_TYPES,
  type PropertyConfig,
  type PropertyType,
  type PropertyValue,
  type PublicDatabase,
  type PublicProperty,
  type PublicRow,
  type QueryDatabaseResponse,
  type PublicView,
  type SelectOption,
  type ViewConfig,
  type ViewType,
} from "@saas/contracts/databases";
import { createSqlExecutor, executeBatch, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import { checkValue, createDatabasesRepository, type DbProperty, type DbView, type ValueWrite } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, type Page, type PagesRepository } from "@saas/db/pages";
import { atLeast, resolveAccess } from "../access.js";
import { effectiveActorId, isMethodAllowedForAgent, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { seedDoc } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import {
  newOptionId,
  pagePublicId,
  parsePagePublicId,
  parsePropertyPublicId,
  parseViewPublicId,
  propertyPublicId,
  viewPublicId,
} from "../ids.js";
import { keyAfter, keyBetween } from "../positions.js";
import { compileQuery, decodeCursor, encodeCursor, fingerprint, InvalidFilter, type Compiled, type QueryProperty } from "../databases/query.js";
import { toPublicPage } from "../present.js";
import {
  createRelationProperty,
  deleteRelationStatements,
  planLinks,
  readRelationValue,
  relationCells,
  relationOf,
  updateRelationConfig,
} from "./relations.js";
import { appendPageEvent, pageInTrash, pageNotFound, readSmallJsonObject, unavailable, withDatabase, type RouteContext } from "./shared.js";

const NAME_MAX = 100;
const OPTIONS_MAX = 200;
const PROPERTIES_MAX = 100;
const VIEWS_MAX = 50;
const ROW_TITLE_MAX = 2000;

type Access = "read" | "write";

interface DatabaseContext {
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
  page: Page;
}

/**
 * The one access check of every database route (design §2). 404 for absent
 * and for not allowed alike; for a write, the database must not be in the
 * trash. keeper-sharing replaces the body with the page's effective access.
 */
export async function requireDatabaseAccess(
  ctx: RouteContext,
  databaseId: Uuid,
  access: Access,
  run: (db: DatabaseContext) => Promise<Response>,
): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (access === "write" && !isMethodAllowedForAgent(actor, "POST")) return denied(requestId);
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [allowed, inScope, page] = await Promise.all([
      isAllowed(bindings, actor, orgId, access === "read" ? "page.read" : "page.update", requestId, databaseId),
      isPageAllowedForAgent(repo, orgId, actor, databaseId),
      repo.getPage(orgId, databaseId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.kind !== "database") return pageNotFound(requestId);
    if (access === "write" && page.value.trashedAt) return pageInTrash(requestId);
    return run({ bindings, repo, executor, page: page.value });
  });
}

// ── Presenting ───────────────────────────────────────────────

function toPublicProperty(p: DbProperty): PublicProperty {
  return {
    id: propertyPublicId(p.id),
    databaseId: pagePublicId(p.databaseId),
    name: p.name,
    type: p.type,
    config: p.config,
    position: p.position,
  };
}

function toPublicView(v: DbView): PublicView {
  return {
    id: viewPublicId(v.id),
    databaseId: pagePublicId(v.databaseId),
    name: v.name,
    type: v.type,
    config: v.config,
    position: v.position,
  };
}

/** Values keyed by public property ids, stored values only. */
export function publicValues(values: Map<string, PropertyValue> | undefined): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const [id, value] of values ?? []) out[propertyPublicId(id)] = value;
  return out;
}

// ── Reading input ────────────────────────────────────────────

function readName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name.length > 0 && name.length <= NAME_MAX ? name : null;
}

/**
 * A property's config for its type: options get ids, colours and (status)
 * groups; unknown keys go. Null when it cannot be one.
 */
export function normalizeConfig(type: PropertyType, raw: unknown, previous: PropertyConfig = {}): PropertyConfig | null {
  const input = raw === undefined ? previous : raw;
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const c = input as Record<string, unknown>;
  const out: PropertyConfig = {};
  if (type === "select" || type === "multi_select" || type === "status") {
    const list = c.options === undefined ? (previous.options ?? []) : c.options;
    if (!Array.isArray(list) || list.length > OPTIONS_MAX) return null;
    const options: SelectOption[] = [];
    const names = new Set<string>();
    for (const item of list) {
      if (!item || typeof item !== "object") return null;
      const o = item as Record<string, unknown>;
      const name = readName(o.name);
      if (!name || names.has(name.toLowerCase())) return null;
      names.add(name.toLowerCase());
      const id = typeof o.id === "string" && /^opt_[0-9a-f]{32}$/.test(o.id) ? o.id : newOptionId();
      const color = OPTION_COLORS.includes(o.color as never) ? (o.color as SelectOption["color"]) : "default";
      const option: SelectOption = { id, name, color };
      if (type === "status") {
        option.group = STATUS_GROUPS.includes(o.group as never) ? (o.group as (typeof STATUS_GROUPS)[number]) : "To-do";
      }
      options.push(option);
    }
    if (type === "status") options.sort((a, b) => STATUS_GROUPS.indexOf(a.group!) - STATUS_GROUPS.indexOf(b.group!));
    out.options = options;
  }
  if (type === "number") {
    const f = c.numberFormat ?? previous.numberFormat;
    if (f !== undefined) {
      if (f !== "number" && f !== "percent" && f !== "currency") return null;
      out.numberFormat = f;
    }
  }
  if (type === "date") {
    const f = c.dateFormat ?? previous.dateFormat;
    if (f !== undefined) {
      if (f !== "relative" && f !== "short" && f !== "long" && f !== "iso") return null;
      out.dateFormat = f;
    }
  }
  return out;
}

/** A view's config, with property ids checked against the database's. */
function normalizeViewConfig(raw: unknown, properties: Set<string>): ViewConfig | null {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const out: ViewConfig = {};
  const isProp = (v: unknown) => typeof v === "string" && (properties.has(v) || v === "title");
  if (c.visible !== undefined) {
    if (!Array.isArray(c.visible) || c.visible.length > PROPERTIES_MAX || !c.visible.every(isProp)) return null;
    out.visible = [...new Set(c.visible as string[])];
  }
  if (c.widths !== undefined) {
    if (!c.widths || typeof c.widths !== "object") return null;
    const widths: Record<string, number> = {};
    for (const [k, v] of Object.entries(c.widths as Record<string, unknown>)) {
      if (!isProp(k) || typeof v !== "number" || v < 40 || v > 2000) return null;
      widths[k] = Math.round(v);
    }
    out.widths = widths;
  }
  for (const key of ["groupBy", "dateProperty"] as const) {
    if (c[key] !== undefined && c[key] !== null) {
      if (!isProp(c[key])) return null;
      out[key] = c[key] as string;
    }
  }
  for (const key of ["hideEmptyGroups", "wrap"] as const) {
    if (c[key] !== undefined) {
      if (typeof c[key] !== "boolean") return null;
      out[key] = c[key] as boolean;
    }
  }
  if (c.sorts !== undefined) {
    if (!Array.isArray(c.sorts) || c.sorts.length > 3) return null;
    const sorts: NonNullable<ViewConfig["sorts"]> = [];
    for (const s of c.sorts) {
      const so = s as { property?: unknown; direction?: unknown } | null;
      if (!so || !(isProp(so.property) || so.property === "created_time" || so.property === "last_edited_time")) return null;
      if (so.direction !== "asc" && so.direction !== "desc") return null;
      sorts.push({ property: so.property as string, direction: so.direction as "asc" | "desc" });
    }
    out.sorts = sorts;
  }
  if (c.filter !== undefined && c.filter !== null) {
    // Checked in full by the query (KD-3); stored as given, bounded in size.
    if (typeof c.filter !== "object" || JSON.stringify(c.filter).length > 16_384) return null;
    out.filter = c.filter as NonNullable<ViewConfig["filter"]>;
  }
  return out;
}

/**
 * `{ [prop_…]: value | null }` checked against the database's properties.
 * A Response when something is wrong: 422 `property_type_mismatch` naming
 * the property.
 */
interface ReadValues {
  writes: ValueWrite[];
  /** KA-2: relation values, each a replace of the row's links. */
  links: Array<{ property: DbProperty; ids: Uuid[] }>;
}

function readValues(raw: unknown, properties: DbProperty[], requestId: string): ReadValues | Response {
  if (raw === undefined) return { writes: [], links: [] };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return validationError(requestId, { values: ["Must be an object of property id to value"] });
  }
  const byPublic = new Map(properties.map((p) => [propertyPublicId(p.id), p]));
  const writes: ValueWrite[] = [];
  const links: ReadValues["links"] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const property = byPublic.get(key);
    if (!property) return validationError(requestId, { values: [`Unknown property ${key}`] });
    if (property.type === "relation") {
      const ids = readRelationValue(value, key, requestId);
      if (ids instanceof Response) return ids;
      links.push({ property, ids });
      continue;
    }
    if (value === null) {
      writes.push({ property, value: null });
      continue;
    }
    const checked = checkValue(property.type, property.config, value);
    if (!checked.ok) {
      return errorResponse(DATABASE_ERROR_CODES.PROPERTY_TYPE_MISMATCH, checked.reason, 422, requestId, {
        property: key,
        type: property.type,
      });
    }
    writes.push({ property, value: checked.value });
  }
  return { writes, links };
}

// ── Creating a database (from POST /pages) ───────────────────

/** The Status property and Table view a database starts with (design §1.3). */
export function defaultDatabaseShape() {
  const statusId = crypto.randomUUID();
  return {
    properties: [
      {
        id: statusId,
        name: "Status",
        type: "status" as const,
        config: {
          options: [
            { id: newOptionId(), name: "Not started", color: "gray" as const, group: "To-do" as const },
            { id: newOptionId(), name: "In progress", color: "blue" as const, group: "In progress" as const },
            { id: newOptionId(), name: "Done", color: "green" as const, group: "Complete" as const },
          ],
        },
        position: keyAfter(null),
      },
    ],
    views: [
      {
        id: crypto.randomUUID(),
        name: "Table",
        type: "table" as const,
        config: { visible: ["title", propertyPublicId(statusId)] },
        position: keyAfter(null),
      },
    ],
  };
}

/** Writes the kp_databases row and its first property and view, for a page just made of kind database. */
export async function createDatabaseFor(executor: SqlExecutor, orgId: Uuid, pageId: Uuid, inline: boolean): Promise<boolean> {
  const shape = defaultDatabaseShape();
  const created = await createDatabasesRepository(executor).createDatabase(orgId, pageId, {
    inline,
    now: new Date(),
    properties: shape.properties,
    views: shape.views,
  });
  return created.ok;
}

// ── GET /databases/{id} and the lists ────────────────────────

async function loadShape(executor: SqlExecutor, orgId: Uuid, databaseId: Uuid) {
  const dbs = createDatabasesRepository(executor);
  const [database, properties, views] = await Promise.all([
    dbs.getDatabase(orgId, databaseId),
    dbs.listProperties(orgId, databaseId),
    dbs.listViews(orgId, databaseId),
  ]);
  return { database, properties, views };
}

export function handleGetDatabase(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor, page }) => {
    const { database, properties, views } = await loadShape(executor, ctx.orgId, databaseId);
    if (!database.ok || !properties.ok || !views.ok) return unavailable(ctx.requestId);
    const out: PublicDatabase = {
      id: pagePublicId(page.id),
      title: page.title,
      icon: page.icon,
      inline: database.value.inline,
      properties: properties.value.map(toPublicProperty),
      views: views.value.map(toPublicView),
    };
    return successResponse({ database: out }, ctx.requestId);
  });
}

export function handleListProperties(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor }) => {
    const listed = await createDatabasesRepository(executor).listProperties(ctx.orgId, databaseId);
    if (!listed.ok) return unavailable(ctx.requestId);
    return successResponse({ properties: listed.value.map(toPublicProperty) }, ctx.requestId);
  });
}

export function handleListViews(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor }) => {
    const listed = await createDatabasesRepository(executor).listViews(ctx.orgId, databaseId);
    if (!listed.ok) return unavailable(ctx.requestId);
    return successResponse({ views: listed.value.map(toPublicView) }, ctx.requestId);
  });
}

// ── Properties ───────────────────────────────────────────────

function nameTaken(requestId: string): Response {
  return errorResponse("conflict", "A property with that name already exists", 409, requestId, { field: "name" });
}

export async function handleCreateProperty(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const name = readName(body.name);
  const type = body.type as PropertyType;
  const fields: Record<string, string[]> = {};
  if (!name) fields.name = [`Must be 1 to ${NAME_MAX} characters`];
  if (!ACCEPTED_TYPES.includes(type)) fields.type = [`Must be one of ${ACCEPTED_TYPES.join(", ")}`];
  const config = ACCEPTED_TYPES.includes(type) && type !== "relation" ? normalizeConfig(type, body.config ?? {}) : null;
  if (ACCEPTED_TYPES.includes(type) && type !== "relation" && !config) fields.config = ["Is not a config for this type"];
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor, bindings, repo, page }) => {
    const dbs = createDatabasesRepository(executor);
    const listed = await dbs.listProperties(ctx.orgId, databaseId);
    if (!listed.ok) return unavailable(ctx.requestId);
    if (listed.value.length >= PROPERTIES_MAX) {
      return validationError(ctx.requestId, { name: [`A database holds at most ${PROPERTIES_MAX} properties`] });
    }
    const afterKey = typeof body.afterId === "string" ? parsePropertyPublicId(body.afterId) : null;
    const after = afterKey ? listed.value.find((p) => p.id === afterKey) : undefined;
    if (body.afterId !== undefined && !after) return validationError(ctx.requestId, { afterId: ["Must be a property of this database"] });
    const last = listed.value.at(-1)?.position ?? null;
    const next = after ? listed.value[listed.value.indexOf(after) + 1]?.position ?? null : null;
    const position = after ? (keyBetween(after.position, next) ?? keyAfter(after.position)) : keyAfter(last);
    if (type === "relation") {
      return createRelationProperty(ctx, bindings, repo, executor, {
        databaseId,
        databaseTitle: page.title || "Untitled",
        name: name!,
        position,
        config: body.config,
        existing: listed.value,
      });
    }
    const created = await dbs.insertProperty(
      ctx.orgId,
      databaseId,
      { id: crypto.randomUUID(), name: name!, type, config: config!, position },
      new Date(),
    );
    if (!created.ok) return created.error.kind === "conflict" ? nameTaken(ctx.requestId) : unavailable(ctx.requestId);
    return successResponse({ property: toPublicProperty(created.value) }, ctx.requestId, 201);
  });
}

export async function handleUpdateProperty(ctx: RouteContext, databaseId: Uuid, propertyPublic: string): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  if (body.type !== undefined) return validationError(ctx.requestId, { type: ["A property's type cannot change"] });
  const propertyId = parsePropertyPublicId(propertyPublic);

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor }) => {
    const dbs = createDatabasesRepository(executor);
    const listed = await dbs.listProperties(ctx.orgId, databaseId);
    if (!listed.ok) return unavailable(ctx.requestId);
    const current = listed.value.find((p) => p.id === propertyId);
    if (!current) return pageNotFound(ctx.requestId);
    const change: { name?: string; config?: PropertyConfig; position?: string } = {};
    const fields: Record<string, string[]> = {};
    if (body.name !== undefined) {
      const name = readName(body.name);
      if (!name) fields.name = [`Must be 1 to ${NAME_MAX} characters`];
      else change.name = name;
    }
    if (body.config !== undefined) {
      const config = current.type === "relation" ? updateRelationConfig(current.config, body.config) : normalizeConfig(current.type, body.config, current.config);
      if (!config) fields.config = ["Is not a config for this type"];
      else change.config = config;
    }
    if (body.position !== undefined) {
      if (typeof body.position !== "string" || body.position.length === 0 || body.position.length > 64) fields.position = ["Must be a position key"];
      else change.position = body.position;
    }
    if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);
    const updated = await dbs.updateProperty(ctx.orgId, databaseId, current.id, change, new Date());
    if (!updated.ok) return updated.error.kind === "conflict" ? nameTaken(ctx.requestId) : unavailable(ctx.requestId);
    if (change.config) {
      // Renamed or removed options: the values and their typed copies follow.
      const rewrite = dbs.optionRewriteStatements(ctx.orgId, databaseId, updated.value);
      if (rewrite.length > 0) {
        try {
          await executeBatch(executor, rewrite);
        } catch {
          return unavailable(ctx.requestId);
        }
      }
    }
    return successResponse({ property: toPublicProperty(updated.value) }, ctx.requestId);
  });
}

export function handleDeleteProperty(ctx: RouteContext, databaseId: Uuid, propertyPublic: string): Promise<Response> {
  const propertyId = parsePropertyPublicId(propertyPublic);
  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor, bindings }) => {
    if (!propertyId) return pageNotFound(ctx.requestId);
    const dbs = createDatabasesRepository(executor);
    const listed = await dbs.listProperties(ctx.orgId, databaseId);
    if (!listed.ok) return unavailable(ctx.requestId);
    const property = listed.value.find((p) => p.id === propertyId);
    const relationDelete = property ? deleteRelationStatements(ctx.orgId, property) : null;
    const rel = property ? relationOf(property) : null;
    if (rel && rel.side === "forward" && rel.relation.reverseId) {
      // KA-2 review: it also removes the reverse property, so edit on that database too.
      const level = (await resolveAccess(bindings, ctx.actor, ctx.orgId, [rel.relation.targetDatabaseId], ctx.requestId)).get(rel.relation.targetDatabaseId);
      if (!atLeast(level ?? "none", "edit")) {
        return errorResponse("conflict", "Deleting this relation also removes it from the related database, which you cannot edit", 409, ctx.requestId);
      }
    }
    if (relationDelete) {
      try {
        await executeBatch(executor, relationDelete);
      } catch {
        return unavailable(ctx.requestId);
      }
      return successResponse({ id: propertyPublic, deleted: true }, ctx.requestId);
    }
    const deleted = await dbs.deleteProperty(ctx.orgId, databaseId, propertyId);
    if (!deleted.ok) return deleted.error.kind === "not_found" ? pageNotFound(ctx.requestId) : unavailable(ctx.requestId);
    return successResponse({ id: propertyPublic, deleted: true }, ctx.requestId);
  });
}

// ── Views ────────────────────────────────────────────────────

export async function handleCreateView(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const name = readName(body.name);
  const type = body.type as ViewType;
  const fields: Record<string, string[]> = {};
  if (!name) fields.name = [`Must be 1 to ${NAME_MAX} characters`];
  if (!VIEW_TYPES.includes(type)) fields.type = [`Must be one of ${VIEW_TYPES.join(", ")}`];
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor }) => {
    const dbs = createDatabasesRepository(executor);
    const [properties, views] = await Promise.all([dbs.listProperties(ctx.orgId, databaseId), dbs.listViews(ctx.orgId, databaseId)]);
    if (!properties.ok || !views.ok) return unavailable(ctx.requestId);
    if (views.value.length >= VIEWS_MAX) return validationError(ctx.requestId, { name: [`A database holds at most ${VIEWS_MAX} views`] });
    const config = normalizeViewConfig(body.config, new Set(properties.value.map((p) => propertyPublicId(p.id))));
    if (!config) return validationError(ctx.requestId, { config: ["Is not a view config for this database"] });
    const created = await dbs.insertView(
      ctx.orgId,
      databaseId,
      { id: crypto.randomUUID(), name: name!, type, config, position: keyAfter(views.value.at(-1)?.position ?? null) },
      new Date(),
    );
    if (!created.ok) return unavailable(ctx.requestId);
    return successResponse({ view: toPublicView(created.value) }, ctx.requestId, 201);
  });
}

export async function handleUpdateView(ctx: RouteContext, databaseId: Uuid, viewPublic: string): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const viewId = parseViewPublicId(viewPublic);
  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor }) => {
    if (!viewId) return pageNotFound(ctx.requestId);
    const dbs = createDatabasesRepository(executor);
    const change: { name?: string; config?: ViewConfig; position?: string } = {};
    const fields: Record<string, string[]> = {};
    if (body.name !== undefined) {
      const name = readName(body.name);
      if (!name) fields.name = [`Must be 1 to ${NAME_MAX} characters`];
      else change.name = name;
    }
    if (body.config !== undefined) {
      const properties = await dbs.listProperties(ctx.orgId, databaseId);
      if (!properties.ok) return unavailable(ctx.requestId);
      const config = normalizeViewConfig(body.config, new Set(properties.value.map((p) => propertyPublicId(p.id))));
      if (!config) fields.config = ["Is not a view config for this database"];
      else change.config = config;
    }
    if (body.position !== undefined) {
      if (typeof body.position !== "string" || body.position.length === 0 || body.position.length > 64) fields.position = ["Must be a position key"];
      else change.position = body.position;
    }
    if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);
    const updated = await dbs.updateView(ctx.orgId, databaseId, viewId, change, new Date());
    if (!updated.ok) return updated.error.kind === "not_found" ? pageNotFound(ctx.requestId) : unavailable(ctx.requestId);
    return successResponse({ view: toPublicView(updated.value) }, ctx.requestId);
  });
}

export function handleDeleteView(ctx: RouteContext, databaseId: Uuid, viewPublic: string): Promise<Response> {
  const viewId = parseViewPublicId(viewPublic);
  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor }) => {
    if (!viewId) return pageNotFound(ctx.requestId);
    const dbs = createDatabasesRepository(executor);
    const views = await dbs.listViews(ctx.orgId, databaseId);
    if (!views.ok) return unavailable(ctx.requestId);
    if (!views.value.some((v) => v.id === viewId)) return pageNotFound(ctx.requestId);
    if (views.value.length === 1) return errorResponse("conflict", "A database keeps at least one view", 409, ctx.requestId);
    const deleted = await dbs.deleteView(ctx.orgId, databaseId, viewId);
    if (!deleted.ok) return unavailable(ctx.requestId);
    return successResponse({ id: viewPublic, deleted: true }, ctx.requestId);
  });
}

// ── Rows and values ──────────────────────────────────────────

export async function handleCreateRow(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const title = body.title === undefined ? "" : typeof body.title === "string" ? body.title.slice(0, ROW_TITLE_MAX) : null;
  if (title === null) return validationError(ctx.requestId, { title: ["Must be text"] });

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ repo, executor, bindings }) => {
    const dbs = createDatabasesRepository(executor);
    const properties = await dbs.listProperties(ctx.orgId, databaseId);
    if (!properties.ok) return unavailable(ctx.requestId);
    const read = readValues(body.values, properties.value, ctx.requestId);
    if (read instanceof Response) return read;
    const writes = read.writes;

    // KA-2 review: links are checked before the row exists, so a refused one makes no row.
    const rowId = crypto.randomUUID() as Uuid;
    const linkStatements: SqlStatement[] = [];
    for (const link of read.links) {
      const plan = await planLinks(ctx, bindings, repo, executor, link.property, rowId, { replace: link.ids });
      if (plan instanceof Response) return plan;
      linkStatements.push(...plan.statements);
    }

    let position: string;
    const afterId = typeof body.afterId === "string" ? parsePagePublicId(body.afterId) : null;
    if (body.afterId !== undefined) {
      const after = afterId ? await repo.getPage(ctx.orgId, afterId) : null;
      if (!after || !after.ok || after.value.parentId !== databaseId || after.value.trashedAt) {
        return validationError(ctx.requestId, { afterId: ["Must be a row of this database"] });
      }
      const next = await repo.nextSiblingPosition(ctx.orgId, databaseId, after.value.position);
      if (!next.ok) return unavailable(ctx.requestId);
      position = keyBetween(after.value.position, next.value) ?? keyAfter(after.value.position);
    } else {
      const last = await repo.lastChildPosition(ctx.orgId, databaseId);
      if (!last.ok) return unavailable(ctx.requestId);
      position = keyAfter(last.value);
    }
    const created = await repo.createPage({
      id: rowId,
      orgId: ctx.orgId,
      parentId: databaseId,
      databaseId,
      kind: "row",
      title,
      icon: null,
      position,
      actor: effectiveActorId(ctx.actor),
      createdAt: new Date(),
    });
    if (!created.ok) {
      return created.error.kind === "conflict" ? errorResponse("conflict", "Try again", 409, ctx.requestId) : unavailable(ctx.requestId);
    }
    if (writes.length > 0) {
      const written = await dbs.writeValues(ctx.orgId, databaseId, rowId, writes);
      if (!written.ok) return unavailable(ctx.requestId);
    }
    if (linkStatements.length > 0) {
      try {
        await executeBatch(executor, linkStatements);
      } catch {
        return unavailable(ctx.requestId);
      }
    }
    await seedDoc(
      executor,
      {
        orgId: ctx.orgId,
        pageId: rowId,
        actor: { subjectId: ctx.actor.subjectId, subjectType: ctx.actor.subjectType, agentConnectionId: ctx.actor.agent?.connectionId },
      },
      { repo },
    ).catch(() => null);
    await appendPageEvent(executor, ctx, "page.created", created.value, "Added a row", { databaseId: pagePublicId(databaseId) });
    const values = await dbs.readValues(ctx.orgId, [rowId]);
    const filled: { rowId: string; values: Record<string, PropertyValue>; relations?: Record<string, { total: number; hidden: number }> } = {
      rowId,
      values: values.ok ? publicValues(values.value.get(rowId)) : {},
    };
    const related = await fillRelations(ctx, bindings, repo, executor, properties.value, [filled]);
    return successResponse(
      { page: toPublicPage(created.value), values: filled.values, ...(filled.relations ? { relations: filled.relations } : {}), ...(related ? { related } : {}) },
      ctx.requestId,
      201,
    );
  });
}

/** `PATCH /pages/{rowId}/values` — the row's database decides who may. */
export async function handleUpdateValues(ctx: RouteContext, rowId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  // KS-4 review: who may edit the row is decided before anything about it is
  // said, so its id answers the same 404 whether or not it exists.
  if (!(await isAllowed(bindings, ctx.actor, ctx.orgId, "page.update", ctx.requestId, rowId))) return denied(ctx.requestId);
  const row = await createPagesRepository(createSqlExecutor(bindings.db)).getPage(ctx.orgId, rowId);
  if (!row.ok) return row.error.kind === "not_found" ? pageNotFound(ctx.requestId) : unavailable(ctx.requestId);
  if (row.value.kind !== "row" || !row.value.databaseId) return pageNotFound(ctx.requestId);
  if (row.value.trashedAt) return pageInTrash(ctx.requestId);
  const databaseId = row.value.databaseId as Uuid;

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor, bindings, repo }) => {
    const dbs = createDatabasesRepository(executor);
    const properties = await dbs.listProperties(ctx.orgId, databaseId);
    if (!properties.ok) return unavailable(ctx.requestId);
    const read = readValues(body, properties.value, ctx.requestId);
    if (read instanceof Response) return read;
    const { writes } = read;
    if (writes.length === 0 && read.links.length === 0) return validationError(ctx.requestId, { body: ["Send at least one property value"] });
    const linkStatements: SqlStatement[] = [];
    for (const link of read.links) {
      const plan = await planLinks(ctx, bindings, repo, executor, link.property, rowId, { replace: link.ids });
      if (plan instanceof Response) return plan;
      linkStatements.push(...plan.statements);
    }
    const now = new Date().toISOString();
    try {
      await executeBatch(executor, [
        ...dbs.valueStatements(ctx.orgId, databaseId, rowId, writes),
        ...linkStatements,
        {
          text: `UPDATE kp_pages SET updated_at = $3, updated_by = $4 WHERE org_id = $1 AND id = $2`,
          params: [ctx.orgId, rowId, now, effectiveActorId(ctx.actor)],
        },
      ]);
    } catch {
      return unavailable(ctx.requestId);
    }
    const values = await dbs.readValues(ctx.orgId, [rowId]);
    const out = values.ok ? publicValues(values.value.get(rowId)) : {};
    const filled: { rowId: string; values: typeof out; relations?: Record<string, { total: number; hidden: number }> } = { rowId, values: out };
    const related = await fillRelations(ctx, bindings, repo, executor, properties.value, [filled]);
    return successResponse(
      { id: pagePublicId(rowId), values: out, ...(filled.relations ? { relations: filled.relations } : {}), ...(related ? { related } : {}) },
      ctx.requestId,
    );
  });
}

/** Types the API accepts on a property today; computed ones take no value. */
export const WRITABLE_TYPES = PROPERTY_TYPES.filter((t) => !COMPUTED_PROPERTY_TYPES.has(t));

/** Types a property may be made of today: rollup and formula arrive with KA-3. */
export const ACCEPTED_TYPES: readonly PropertyType[] = PROPERTY_TYPES.filter((t) => t !== "rollup" && t !== "formula");

/**
 * KA-2: a relation's stored value is its count; the API shows the linked rows
 * the caller can read instead, with `relations[prop]` saying how many there
 * are and how many of the first shown are hidden. Returns the titles.
 */
async function fillRelations(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  properties: DbProperty[],
  rows: Array<{ rowId: string; values: Record<string, PropertyValue>; relations?: Record<string, { total: number; hidden: number }> }>,
): Promise<QueryDatabaseResponse["related"]> {
  const rels = properties.filter((p) => relationOf(p));
  if (rels.length === 0) return undefined;
  let cells;
  try {
    cells = await relationCells(ctx, bindings, repo, executor, rels, rows.map((r) => r.rowId));
  } catch {
    cells = null;
  }
  for (const row of rows) {
    for (const p of rels) {
      const key = propertyPublicId(p.id);
      const total = typeof row.values[key] === "number" ? (row.values[key] as number) : 0;
      delete row.values[key];
      if (total === 0) continue;
      const shown = cells?.values.get(row.rowId)?.get(p.id) ?? [];
      if (shown.length > 0) row.values[key] = shown;
      row.relations = { ...(row.relations ?? {}), [key]: { total, hidden: cells?.hidden.get(row.rowId)?.get(p.id) ?? 0 } };
    }
  }
  return cells?.related ?? {};
}

// ── POST /databases/{id}/query (KD-3, design §1.2) ────────────

const QUERY_DEFAULT_LIMIT = 100;

export async function handleQueryDatabase(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const limit = body.limit === undefined ? QUERY_DEFAULT_LIMIT : body.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return validationError(ctx.requestId, { limit: ["Must be an integer from 1 to 100"] });
  }
  if (body.count !== undefined && typeof body.count !== "boolean") return validationError(ctx.requestId, { count: ["Must be true or false"] });

  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor, bindings, repo }) => {
    const dbs = createDatabasesRepository(executor);
    const properties = await dbs.listProperties(ctx.orgId, databaseId);
    if (!properties.ok) return unavailable(ctx.requestId);

    let filter: unknown = body.filter;
    let sorts: unknown = body.sorts;
    if (body.viewId !== undefined) {
      const viewId = typeof body.viewId === "string" ? parseViewPublicId(body.viewId) : null;
      const views = await dbs.listViews(ctx.orgId, databaseId);
      if (!views.ok) return unavailable(ctx.requestId);
      const view = views.value.find((v) => v.id === viewId);
      if (!view) return validationError(ctx.requestId, { viewId: ["Must be a view of this database"] });
      filter = view.config.filter;
      sorts = view.config.sorts;
    }

    const queryProps: QueryProperty[] = properties.value.map((p) => {
      const r = relationOf(p);
      return { id: p.id, publicId: propertyPublicId(p.id), type: p.type, ...(r ? { relation: { forwardId: r.relation.forwardId, side: r.side } } : {}) };
    });
    let compiled: Compiled;
    try {
      compiled = compileQuery(filter, sorts, queryProps, 2);
    } catch (err) {
      if (err instanceof InvalidFilter) {
        return errorResponse(DATABASE_ERROR_CODES.INVALID_FILTER, err.message, 422, ctx.requestId, { path: err.path });
      }
      throw err;
    }
    const print = fingerprint(filter, sorts);
    let offset = 0;
    if (body.cursor !== undefined) {
      const decoded = typeof body.cursor === "string" ? decodeCursor(body.cursor, print) : null;
      if (decoded === null) return validationError(ctx.requestId, { cursor: ["Is not a cursor of this query"] });
      offset = decoded;
    }

    // INDEXED BY: the planner otherwise takes the organization-wide
    // (org_id, trashed_at) index, which walks every page of the workspace.
    const scope = `WHERE r.org_id = $1 AND r.database_id = $2 AND r.kind = 'row' AND r.trashed_at IS NULL`;
    const params = [ctx.orgId, databaseId, ...compiled.params];
    const limitAt = params.length + 1;
    let rows: Array<Record<string, unknown>>;
    let total: number | undefined;
    try {
      const result = await executor.execute<Record<string, unknown>>(
        `SELECT r.id, r.title, r.icon, r.created_at, r.created_by, r.updated_at, r.position
         FROM kp_pages r INDEXED BY kp_pages_database_rows_idx${compiled.joins}
         ${scope}${compiled.where}
         ORDER BY ${compiled.orderBy}
         LIMIT $${limitAt} OFFSET $${limitAt + 1}`,
        [...params, limit + 1, offset],
      );
      rows = result.rows;
      if (body.count === true) {
        const counted = await executor.execute<Record<string, unknown>>(
          `SELECT COUNT(*) AS n FROM kp_pages r INDEXED BY kp_pages_database_rows_idx${compiled.joins} ${scope}${compiled.where}`,
          params,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
    } catch {
      return unavailable(ctx.requestId);
    }
    const page = rows.slice(0, limit);
    const values = await dbs.readValues(ctx.orgId, page.map((r) => String(r.id)));
    if (!values.ok) return unavailable(ctx.requestId);
    const computed = properties.value.filter((p) => COMPUTED_PROPERTY_TYPES.has(p.type));
    const out: Array<PublicRow & { rowId: string }> = page.map((r) => {
      const v = publicValues(values.value.get(String(r.id)));
      for (const p of computed) {
        v[propertyPublicId(p.id)] =
          p.type === "created_time" ? String(r.created_at) : p.type === "last_edited_time" ? String(r.updated_at) : [String(r.created_by)];
      }
      return {
        rowId: String(r.id),
        id: pagePublicId(String(r.id)),
        title: String(r.title ?? ""),
        icon: r.icon == null ? null : String(r.icon),
        createdAt: String(r.created_at),
        createdBy: String(r.created_by),
        updatedAt: String(r.updated_at),
        position: String(r.position),
        values: v,
      };
    });
    const related = await fillRelations(ctx, bindings, repo, executor, properties.value, out);
    const nextCursor = rows.length > limit ? encodeCursor(offset + limit, print) : null;
    const data: QueryDatabaseResponse = {
      rows: out.map(({ rowId: _rowId, ...row }) => row),
      nextCursor,
      ...(total !== undefined ? { total } : {}),
      ...(related ? { related } : {}),
    };
    return successResponse(data, ctx.requestId);
  });
}
