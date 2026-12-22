// Forms (keeper-databases-plus KA-7, design §1.4 and §2). A form is a view
// of a database (risk KA-H); its questions are database properties.
//
//   PUT    /databases/{id}/views/{view}/form-link       → { slug, url }   write; makes or returns the public link
//   DELETE /databases/{id}/views/{view}/form-link                         write; revokes it
//   POST   /databases/{id}/views/{view}/submissions     { answers }       a member submits (read access)
//   GET    /v1/internal/pages/forms/{slug}                                 api-edge only: the public form
//   POST   /v1/internal/pages/forms/{slug}/submissions  { answers }       api-edge only: a public submission
//
// The public side never reads a row: it reads the link, the database page,
// the view and the properties, and writes one new row. Answers are mapped to
// the form's questions only; any other key is ignored, so a submitter cannot
// set a property the form does not ask. A public form makes its rows as the
// form (`view_…`), counted against 1,000 a UTC day per form.

import {
  DATABASE_ERROR_CODES,
  FORM_TYPES,
  MEMBERS_ONLY_FORM_TYPES,
  type FormConfig,
  type FormLinkResponse,
  type FormQuestion,
  type PropertyType,
  type PublicForm,
} from "@saas/contracts/databases";
import { createSqlExecutor, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import { checkValue, createDatabasesRepository, type DbProperty, type DbView, type ValueWrite } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, settingOn, type Page, type PagesRepository } from "@saas/db/pages";
import { requireBindings, type ActorContext } from "../authz.js";
import { matchAutomations, matchLinked, runsQueued, type LinkChange } from "../automations/match.js";
import { recomputeAfter } from "../databases/compute.js";
import { seedDoc } from "../doc/merge.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parseViewPublicId, propertyPublicId, viewPublicId } from "../ids.js";
import { keyAfter } from "../positions.js";
import { INTERNAL_CALLER_HEADER, INTERNAL_HOST } from "./agent-connections.js";
import { requireDatabaseAccess } from "./databases.js";
import { planLinks, readRelationValue } from "./relations.js";
import { appendPageEvent, changedValues, pageNotFound, readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";
import { refusedBySetting } from "./workspace-settings.js";
import type { Env } from "../env.js";
import type { GithubMode } from "@saas/db/databases";
import { githubModeFor, githubQueued } from "../github/links.js";

/** Submissions a public form takes in one UTC day. */
export const DAILY_CAP = 1000;
const QUESTIONS_MAX = 50;
const SLUG_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export const SLUG_RE = /^[A-Za-z0-9_-]{24}$/;

// ── The config ──────────────────────────────────────────────

function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.length <= max ? v : null;
}

/** A form view's config, checked against the database's properties. Null when it cannot be one. */
export function normalizeFormConfig(raw: unknown, types: ReadonlyMap<string, PropertyType>): FormConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const access = c.access === undefined ? "members" : c.access;
  if (access !== "members" && access !== "public") return null;
  const title = text(c.title ?? "", 200);
  const description = text(c.description ?? "", 2000);
  const confirmation = text(c.confirmation ?? "", 500);
  if (title === null || description === null || confirmation === null) return null;
  const closedAt = c.closedAt === undefined || c.closedAt === null ? null : typeof c.closedAt === "string" && !Number.isNaN(Date.parse(c.closedAt)) ? c.closedAt : undefined;
  if (closedAt === undefined) return null;
  const list = c.questions === undefined ? [] : c.questions;
  if (!Array.isArray(list) || list.length > QUESTIONS_MAX) return null;
  const questions: FormQuestion[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") return null;
    const q = item as Record<string, unknown>;
    const id = q.propertyId;
    if (typeof id !== "string" || seen.has(id)) return null;
    const type = id === "title" ? "text" : types.get(id);
    if (!type || !FORM_TYPES.has(type)) return null;
    if (access === "public" && MEMBERS_ONLY_FORM_TYPES.has(type)) return null;
    const label = text(q.label ?? "", 200);
    const help = text(q.help ?? "", 500);
    if (label === null || help === null || (q.required !== undefined && typeof q.required !== "boolean")) return null;
    seen.add(id);
    questions.push({ propertyId: id, label, help, required: q.required === true });
  }
  return { title, description, questions, access, closedAt, confirmation };
}

// ── Slugs and links ─────────────────────────────────────────

/** 24 url-safe characters from the platform's random source (144 bits). */
export function newSlug(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => SLUG_CHARS[b & 63]).join("");
}

function linkUrl(slug: string): string {
  return `/f/${slug}`;
}

interface FormLink {
  slug: string;
  orgId: string;
  viewId: string;
  databaseId: string;
  revokedAt: string | null;
}

async function liveLinkOfView(executor: SqlExecutor, orgId: string, viewId: string): Promise<FormLink | null> {
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT slug, org_id, view_id, database_id, revoked_at FROM kp_form_links WHERE org_id = $1 AND view_id = $2 AND revoked_at IS NULL LIMIT 1`,
    [orgId, viewId],
  );
  const r = rows.rows[0];
  return r ? { slug: String(r.slug), orgId: String(r.org_id), viewId: String(r.view_id), databaseId: String(r.database_id), revokedAt: null } : null;
}

async function formView(executor: SqlExecutor, orgId: string, databaseId: string, viewId: string | null): Promise<DbView | null> {
  if (!viewId) return null;
  const views = await createDatabasesRepository(executor).listViews(orgId, databaseId);
  if (!views.ok) throw new Error("unavailable");
  return views.value.find((v) => v.id === viewId && v.type === "form") ?? null;
}

export function handlePutFormLink(ctx: RouteContext, databaseId: Uuid, viewPublic: string): Promise<Response> {
  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor, page }) => {
    let view: DbView | null;
    try {
      view = await formView(executor, ctx.orgId, databaseId, parseViewPublicId(viewPublic));
    } catch {
      return unavailable(ctx.requestId);
    }
    if (!view) return pageNotFound(ctx.requestId);
    if (view.config.form?.access !== "public") {
      return errorResponse("conflict", "Set the form to anyone with the link first", 409, ctx.requestId);
    }
    const existing = await liveLinkOfView(executor, ctx.orgId, view.id);
    if (existing) return successResponse<FormLinkResponse>({ slug: existing.slug, url: linkUrl(existing.slug) }, ctx.requestId);
    // KT-5: a form anyone can open is published too.
    const refused = await refusedBySetting(executor, ctx, "publishAllowed");
    if (refused) return refused;
    const slug = newSlug();
    let made: number;
    try {
      const res = await executor.execute(
        `INSERT INTO kp_form_links (slug, org_id, view_id, database_id, created_by, created_at)
         SELECT $1, $2, $3, $4, $5, $6 WHERE ${settingOn("publish_allowed", "$2")} RETURNING slug`,
        [slug, ctx.orgId, view.id, databaseId, ctx.actor.subjectId, new Date().toISOString()],
      );
      made = res.rows.length;
    } catch {
      return unavailable(ctx.requestId);
    }
    // Turned off since it was checked above.
    if (made === 0) return (await refusedBySetting(executor, ctx, "publishAllowed")) ?? unavailable(ctx.requestId);
    await appendPageEvent(executor, ctx, "database.form.published", page, `Shared the form ${view.name} with a public link`, { viewId: viewPublicId(view.id) });
    return successResponse<FormLinkResponse>({ slug, url: linkUrl(slug) }, ctx.requestId, 201);
  });
}

export function handleDeleteFormLink(ctx: RouteContext, databaseId: Uuid, viewPublic: string): Promise<Response> {
  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor, page }) => {
    const viewId = parseViewPublicId(viewPublic);
    if (!viewId) return pageNotFound(ctx.requestId);
    let revoked: number;
    try {
      const res = await executor.execute(
        `UPDATE kp_form_links SET revoked_at = $4 WHERE org_id = $1 AND database_id = $2 AND view_id = $3 AND revoked_at IS NULL RETURNING slug`,
        [ctx.orgId, databaseId, viewId, new Date().toISOString()],
      );
      revoked = res.rows.length;
    } catch {
      return unavailable(ctx.requestId);
    }
    if (revoked > 0) await appendPageEvent(executor, ctx, "database.form.unpublished", page, "Revoked the form's public link", { viewId: viewPublic });
    return successResponse({ revoked: revoked > 0 }, ctx.requestId);
  });
}

// ── Submitting ──────────────────────────────────────────────

interface Answers {
  title: string;
  writes: ValueWrite[];
  links: Array<{ property: DbProperty; ids: Uuid[] }>;
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
}

/** The answers to the form's questions, checked; any other key is ignored. A Response when refused. */
function readAnswers(form: FormConfig, properties: DbProperty[], raw: unknown, requestId: string): Answers | Response {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return validationError(requestId, { answers: ["Must be an object of question id to answer"] });
  const answers = raw as Record<string, unknown>;
  const byPublic = new Map(properties.map((p) => [propertyPublicId(p.id), p]));
  const out: Answers = { title: "", writes: [], links: [] };
  const missing: Record<string, string[]> = {};
  for (const q of form.questions) {
    const value = Object.prototype.hasOwnProperty.call(answers, q.propertyId) ? answers[q.propertyId] : undefined;
    if (isBlank(value)) {
      if (q.required) missing[q.propertyId] = ["An answer is required"];
      continue;
    }
    if (q.propertyId === "title") {
      if (typeof value !== "string" || value.length > 2000) return validationError(requestId, { title: ["Must be text"] });
      out.title = value;
      continue;
    }
    const property = byPublic.get(q.propertyId);
    // A question whose property is gone, or no longer askable, is skipped.
    if (!property || !FORM_TYPES.has(property.type)) continue;
    if (form.access === "public" && MEMBERS_ONLY_FORM_TYPES.has(property.type)) continue;
    if (property.type === "relation") {
      const ids = readRelationValue(value, q.propertyId, requestId);
      if (ids instanceof Response) return ids;
      out.links.push({ property, ids });
      continue;
    }
    const checked = checkValue(property.type, property.config, value);
    if (!checked.ok) {
      return errorResponse(DATABASE_ERROR_CODES.PROPERTY_TYPE_MISMATCH, checked.reason, 422, requestId, { property: q.propertyId, type: property.type });
    }
    out.writes.push({ property, value: checked.value });
  }
  if (Object.keys(missing).length > 0) return validationError(requestId, missing);
  return out;
}

function closed(requestId: string): Response {
  return errorResponse(DATABASE_ERROR_CODES.FORM_CLOSED, "This form is closed", 410, requestId);
}

/**
 * Makes the row a submission asks for. `link` is set for a public one (its
 * daily count is taken in the same request, before the row is made).
 */
async function submit(
  ctx: RouteContext,
  executor: SqlExecutor,
  repo: PagesRepository,
  database: Page,
  view: DbView,
  body: Record<string, unknown>,
  link: FormLink | null,
): Promise<Response> {
  const form = view.config.form;
  if (!form || (link && form.access !== "public")) return closed(ctx.requestId);
  if (form.closedAt && Date.parse(form.closedAt) <= Date.now()) return closed(ctx.requestId);
  const properties = await createDatabasesRepository(executor).listProperties(ctx.orgId, database.id);
  if (!properties.ok) return unavailable(ctx.requestId);
  const read = readAnswers(form, properties.value, body.answers, ctx.requestId);
  if (read instanceof Response) return read;

  const rowId = crypto.randomUUID() as Uuid;
  const linkStatements: SqlStatement[] = [];
  const linked: LinkChange[] = [];
  if (!link && read.links.length > 0) {
    const bindings = requireBindings(ctx.env, ctx.requestId);
    if (bindings instanceof Response) return bindings;
    for (const l of read.links) {
      const plan = await planLinks(ctx, bindings, repo, executor, l.property, rowId, { replace: l.ids });
      if (plan instanceof Response) return plan;
      linkStatements.push(...plan.statements);
      linked.push(plan.linked);
    }
  }

  if (link) {
    // The daily cap: one atomic statement counts this submission or refuses it.
    const day = new Date().toISOString().slice(0, 10);
    try {
      const counted = await executor.execute(
        `UPDATE kp_form_links SET day = $2, day_count = CASE WHEN day = $2 THEN day_count + 1 ELSE 1 END
         WHERE slug = $1 AND revoked_at IS NULL AND (day <> $2 OR day_count < $3) RETURNING day_count`,
        [link.slug, day, DAILY_CAP],
      );
      if (counted.rows.length === 0) {
        return errorResponse("rate_limited", "This form takes no more answers today", 429, ctx.requestId);
      }
    } catch {
      return unavailable(ctx.requestId);
    }
  }

  const last = await repo.lastChildPosition(ctx.orgId, database.id as Uuid);
  if (!last.ok) return unavailable(ctx.requestId);
  const by = link ? viewPublicId(view.id) : ctx.actor.subjectId;
  let runs: SqlStatement[];
  let github: GithubMode | undefined;
  try {
    const all = await createDatabasesRepository(executor).listProperties(ctx.orgId, database.id);
    if (!all.ok) return unavailable(ctx.requestId);
    const event = { databaseId: database.id, rowId, created: true, changes: changedValues(undefined, read.writes), relinked: read.links.map((l) => l.property.id), actor: by };
    runs = [...(await matchAutomations(executor, ctx, event, all.value)), ...(await matchLinked(executor, ctx, linked, by))];
    // Not for a public form: anyone could ask it what a private repository's pull requests are called.
    const asked = link ? null : requireBindings(ctx.env, ctx.requestId);
    if (asked && !(asked instanceof Response)) github = await githubModeFor(ctx, asked, read.writes);
  } catch {
    return unavailable(ctx.requestId);
  }
  const created = await repo.createPage({
    with: [...createDatabasesRepository(executor).valueStatements(ctx.orgId, database.id, rowId, read.writes, github), ...linkStatements, ...runs],
    id: rowId,
    orgId: ctx.orgId,
    parentId: database.id as Uuid,
    databaseId: database.id as Uuid,
    kind: "row",
    title: read.title.slice(0, 2000),
    icon: null,
    position: keyAfter(last.value),
    actor: by,
    createdAt: new Date(),
  });
  if (!created.ok) return unavailable(ctx.requestId);
  runsQueued(ctx, runs);
  githubQueued(ctx, github);
  await seedDoc(executor, { orgId: ctx.orgId, pageId: rowId, actor: { subjectId: link ? viewPublicId(view.id) : ctx.actor.subjectId, subjectType: link ? "form" : ctx.actor.subjectType } }, { repo }).catch(() => null);
  await recomputeAfter(executor, ctx.orgId, [{ databaseId: database.id, rowIds: [rowId] }]);
  await appendPageEvent(executor, ctx, "database.row.created", created.value, `${form.title || view.name}: a new answer`, {
    databaseId: pagePublicId(database.id),
    viewId: viewPublicId(view.id),
    via: "form",
  });
  // Never the row: a public submitter learns only that it was taken.
  return successResponse(link ? { submitted: true } : { submitted: true, id: pagePublicId(rowId) }, ctx.requestId, 201);
}

/** `POST /databases/{id}/views/{view}/submissions` — a member answers a members' (or public) form. */
export async function handleMemberSubmission(ctx: RouteContext, databaseId: Uuid, viewPublic: string): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  // A form is for people: an agent writes rows with create_row.
  if (ctx.actor.agent) return pageNotFound(ctx.requestId);
  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor, repo, page }) => {
    if (page.trashedAt) return closed(ctx.requestId);
    let view: DbView | null;
    try {
      view = await formView(executor, ctx.orgId, databaseId, parseViewPublicId(viewPublic));
    } catch {
      return unavailable(ctx.requestId);
    }
    if (!view) return pageNotFound(ctx.requestId);
    return submit(ctx, executor, repo, page, view, body, null);
  });
}

// ── The public side (api-edge only) ──────────────────────────

export const INTERNAL_FORM_RE = /^\/v1\/internal\/pages\/forms\/([^/]+)(\/submissions)?$/;

/** Only api-edge, on the internal host, may call the public form paths. */
export function isFromEdge(request: Request): boolean {
  return new URL(request.url).hostname === INTERNAL_HOST && request.headers.get(INTERNAL_CALLER_HEADER) === "api-edge";
}

/** The link, its form view, the database and the organization, or a 404/410. */
async function resolveLink(
  executor: SqlExecutor,
  slug: string,
  requestId: string,
): Promise<{ link: FormLink; view: DbView; database: Page; repo: PagesRepository } | Response> {
  if (!SLUG_RE.test(slug)) return errorResponse("not_found", "Not found", 404, requestId);
  const rows = await executor.execute<Record<string, unknown>>(
    `SELECT slug, org_id, view_id, database_id, revoked_at FROM kp_form_links WHERE slug = $1`,
    [slug],
  );
  const r = rows.rows[0];
  if (!r) return errorResponse("not_found", "Not found", 404, requestId);
  const link: FormLink = { slug, orgId: String(r.org_id), viewId: String(r.view_id), databaseId: String(r.database_id), revokedAt: r.revoked_at == null ? null : String(r.revoked_at) };
  if (link.revokedAt) return closed(requestId);
  const repo = createPagesRepository(executor);
  const db = await repo.getPage(link.orgId as Uuid, link.databaseId as Uuid);
  if (!db.ok || db.value.kind !== "database" || db.value.trashedAt) return closed(requestId);
  const view = await formView(executor, link.orgId, link.databaseId, link.viewId);
  if (!view || view.config.form?.access !== "public") return closed(requestId);
  return { link, view, database: db.value, repo };
}

function publicForm(form: FormConfig, view: DbView, properties: DbProperty[]): PublicForm {
  const byPublic = new Map(properties.map((p) => [propertyPublicId(p.id), p]));
  return {
    title: form.title || view.name,
    description: form.description,
    confirmation: form.confirmation,
    questions: form.questions.flatMap((q) => {
      if (q.propertyId === "title") return [{ id: "title", label: q.label || "Name", help: q.help, required: q.required, type: "text" as const }];
      const p = byPublic.get(q.propertyId);
      if (!p || !FORM_TYPES.has(p.type) || MEMBERS_ONLY_FORM_TYPES.has(p.type)) return [];
      const options = p.config.options?.map((o) => ({ id: o.id, name: o.name }));
      return [{ id: q.propertyId, label: q.label || p.name, help: q.help, required: q.required, type: p.type, ...(options ? { options } : {}) }];
    }),
  };
}

/** The anonymous actor a public submission writes as: the form itself. */
function formActor(view: DbView): ActorContext {
  return { subjectId: viewPublicId(view.id), subjectType: "form" };
}

export async function handleInternalForm(request: Request, env: Env, requestId: string, slug: string, submissions: boolean): Promise<Response> {
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (submissions ? request.method !== "POST" : request.method !== "GET") return errorResponse("method_not_allowed", "Method not allowed", 405, requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const found = await resolveLink(executor, slug, requestId);
    if (found instanceof Response) return found;
    const { link, view, database, repo } = found;
    const properties = await createDatabasesRepository(executor).listProperties(link.orgId, link.databaseId);
    if (!properties.ok) return unavailable(requestId);
    const form = view.config.form!;
    if (!submissions) {
      if (form.closedAt && Date.parse(form.closedAt) <= Date.now()) return closed(requestId);
      return successResponse(publicForm(form, view, properties.value), requestId);
    }
    const body = await readSmallJsonObject(request, requestId);
    if (body instanceof Response) return body;
    const ctx: RouteContext = { request, env, requestId, actor: formActor(view), orgId: link.orgId as Uuid };
    return await submit(ctx, executor, repo, database, view, body, link);
  } catch {
    return unavailable(requestId);
  } finally {
    await executor.dispose();
  }
}

