// keeper-sharing KS-9 (design §2.3): publish a page to the web.
//
//   GET    …/pages/{id}/public-link        the page's link (view)
//   PUT    …/pages/{id}/public-link        publish, or set { indexable } (full, a person)
//   DELETE …/pages/{id}/public-link        unpublish (full, a person)
//   GET    /v1/public/pages/{slug}         the published page, no session
//   GET    /v1/public/pages/{slug}/{page}  a page below it in the published tree
//
// The public routes never read actor headers. They answer only what a
// visitor may see: the page's title, icon, preset cover, its HTML, its live
// unrestricted sub-pages, the breadcrumb within the tree and the indexing
// choice. No org id, actor, member name, comment, version or page outside
// the tree, and every answer carries X-Robots-Tag: noindex.

import { blocksToHtml } from "@saas/blocks/html";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import type {
  DeletePublicLinkResponse,
  PublicLinkResponse,
  PublicPageResponse,
  PublicTreePage,
} from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import {
  createPagesRepository,
  createPublicLinksRepository,
  type PublicLink,
  type PublishedPage,
} from "@saas/db/pages";
import { requireBindings } from "../authz.js";
import { workspaceAccess } from "../access.js";
import { readPageContent } from "../doc/merge.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { PUBLIC_SLUG_RE, newPublicSlug, pagePublicId, parsePagePublicId } from "../ids.js";
import { denied } from "../authz.js";
import { appendPageEvent, pageNotFound, unavailable, type RouteContext } from "./shared.js";
import { notAPerson, pageAt } from "./sharing.js";
import { refusedBySetting } from "./workspace-settings.js";

function toLinkBody(link: PublicLink | null): PublicLinkResponse {
  return { publicLink: link ? { slug: link.slug, indexable: link.indexable, createdAt: link.createdAt.toISOString() } : null };
}

/** An optional small JSON object body; `{}` when there is none. */
async function optionalJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > 4096) return null;
  if (text.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── The member's routes ──────────────────────────────────────

export async function handleGetPublicLink(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  const at = await pageAt(ctx, bindings, pageId, "view");
  if (at instanceof Response) return at;
  const link = await createPublicLinksRepository(createSqlExecutor(bindings.db)).get(ctx.orgId, pageId);
  if (!link.ok) return unavailable(ctx.requestId);
  return successResponse(toLinkBody(link.value), ctx.requestId);
}

export async function handlePutPublicLink(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  // Publishing is a person's act: never an agent connection or an API key (design §5).
  if (notAPerson(actor)) return denied(requestId);
  const body = await optionalJson(ctx.request);
  if (!body) return validationError(requestId, { body: ["Must be a JSON object or empty"] });
  if (body.indexable !== undefined && typeof body.indexable !== "boolean")
    return validationError(requestId, { indexable: ["Must be true or false"] });
  const at = await pageAt(ctx, bindings, pageId, "full");
  if (at instanceof Response) return at;
  // (review) Putting a workspace's page on the web is a member's act, as restricting is.
  if (!(await workspaceAccess(bindings, actor, orgId, requestId)).member)
    return errorResponse("forbidden", "Only members of the workspace can publish a page", 403, requestId);
  if (at.page.kind !== "page")
    return validationError(requestId, { page: ["Only a page can be published; databases and rows cannot"] });
  if (at.page.trashedAt) return errorResponse("conflict", "The page is in the trash", 409, requestId);

  const executor = createSqlExecutor(bindings.db);
  const links = createPublicLinksRepository(executor);
  const before = await links.get(orgId, pageId);
  if (!before.ok) return unavailable(requestId);
  // KT-5: with publishing turned off there is no new link, and one that is
  // there is not opened to search engines. Closing it to them is still allowed.
  if (!before.value || (body.indexable === true && !before.value.indexable)) {
    const refused = await refusedBySetting(executor, ctx, "publishAllowed");
    if (refused) return refused;
  }
  // (KT-5 review) A link that is there is changed, never made again: it may
  // have been removed since it was read. Both writes check the setting too.
  const indexable = typeof body.indexable === "boolean" ? body.indexable : (before.value?.indexable ?? false);
  const written = before.value
    ? await links.setIndexable(orgId, pageId, indexable)
    : await links.put({ orgId, pageId, slug: newPublicSlug(), indexable, actor: actor.subjectId, at: new Date() });
  if (!written.ok && written.error.kind !== "not_found") return unavailable(requestId);
  if (!written.ok || !written.value) {
    const refused = await refusedBySetting(executor, ctx, "publishAllowed");
    if (refused) return refused;
    return before.value ? errorResponse("conflict", "The page was unpublished meanwhile", 409, requestId) : pageNotFound(requestId);
  }
  if (!before.value)
    await appendPageEvent(executor, ctx, "page.published", at.page, `Published ${at.page.title || "Untitled"} to the web`, { indexable: written.value.indexable });
  return successResponse(toLinkBody(written.value), requestId);
}

export async function handleDeletePublicLink(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (notAPerson(actor)) return denied(requestId);
  const at = await pageAt(ctx, bindings, pageId, "full");
  if (at instanceof Response) return at;
  const executor = createSqlExecutor(bindings.db);
  const removed = await createPublicLinksRepository(executor).remove(orgId, pageId);
  if (!removed.ok) return unavailable(requestId);
  if (removed.value)
    await appendPageEvent(executor, ctx, "page.unpublished", at.page, `Unpublished ${at.page.title || "Untitled"}`, {});
  const response: DeletePublicLinkResponse = { removed: removed.value };
  return successResponse(response, requestId);
}

// ── The public route ─────────────────────────────────────────

// (review) Kept 60 seconds by the edge only (s-maxage); a visitor's browser
// asks again, so an unpublished page is gone within a minute, not two.
export const PUBLIC_CACHE_CONTROL = "public, max-age=0, s-maxage=60";
const PUBLIC_HEADERS = {
  "content-type": "application/json",
  "x-robots-tag": "noindex",
  "cache-control": PUBLIC_CACHE_CONTROL,
} as const;

function publicNotFound(requestId: string): Response {
  const res = errorResponse("not_found", "Not found", 404, requestId);
  res.headers.set("x-robots-tag", "noindex");
  res.headers.set("cache-control", PUBLIC_CACHE_CONTROL);
  return res;
}

function treePage(p: PublishedPage): PublicTreePage {
  return { id: pagePublicId(p.id), title: p.title, icon: p.icon };
}

/** Every page id a block names, to look up the titles of inline databases. */
function databaseIds(blocks: MarkdownBlock[], out: Set<string> = new Set()): Set<string> {
  for (const b of blocks) {
    if (b?.type === "database" && typeof b.props?.databaseId === "string") out.add(b.props.databaseId);
    if (Array.isArray(b?.children)) databaseIds(b.children, out);
  }
  return out;
}

/** `GET /v1/public/pages/{slug}` and `…/{slug}/{pageId}` (`rest` is what follows the prefix): no session, no actor read. */
export async function handlePublicPage(env: Env, requestId: string, rest: string): Promise<Response> {
  const parts = rest.split("/");
  if (parts.length > 2) return publicNotFound(requestId);
  const slug = parts[0]!;
  const pagePublic = parts.length === 2 ? parts[1]! : null;
  if (!PUBLIC_SLUG_RE.test(slug)) return publicNotFound(requestId);
  // (review) A malformed sub-page id costs no query.
  const parsedTarget = pagePublic === null ? null : parsePagePublicId(pagePublic);
  if (pagePublic !== null && !parsedTarget) return publicNotFound(requestId);
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const links = createPublicLinksRepository(executor);
  const link = await links.bySlug(slug);
  if (!link.ok) return unavailable(requestId);
  if (!link.value) return publicNotFound(requestId);
  const tree = await links.tree(link.value.orgId, link.value.pageId);
  if (!tree.ok) return unavailable(requestId);
  const byId = new Map(tree.value.map((p) => [p.id, p]));
  const rootId = link.value.pageId;
  let targetId: string = rootId;
  if (parsedTarget) {
    if (!byId.has(parsedTarget)) return publicNotFound(requestId);
    targetId = parsedTarget;
  }
  const target = byId.get(targetId);
  if (!target) return publicNotFound(requestId);

  const repo = createPagesRepository(executor);
  const content = await readPageContent(executor, { orgId: link.value.orgId as Uuid, pageId: targetId as Uuid }, { repo });
  if (!content.ok) return unavailable(requestId);
  const blocks = content.value.blocks as MarkdownBlock[];

  // An inline database shows its title only when it is a live, unrestricted
  // database on a published page (review: never another page's title).
  const dbPublics = [...databaseIds(blocks)];
  const dbUuids = new Map<string, string>();
  for (const dbPublic of dbPublics) {
    const id = parsePagePublicId(dbPublic);
    if (id) dbUuids.set(id, dbPublic);
  }
  const dbRows = await links.databaseTitles(link.value.orgId, [...dbUuids.keys()], [...byId.keys()]);
  if (!dbRows.ok) return unavailable(requestId);
  const dbTitles = new Map([...dbRows.value].map(([id, title]) => [dbUuids.get(id)!, title]));

  const href = (id: string) => (id === rootId ? `/s/${slug}` : `/s/${slug}/${pagePublicId(id)}`);
  const titles = new Map(tree.value.map((p) => [pagePublicId(p.id), p.title || "Untitled"]));
  const html = blocksToHtml(blocks, {
    pageHref: (pageId) => {
      const id = parsePagePublicId(pageId);
      return id && byId.has(id) ? href(id) : null;
    },
    // A page outside the tree is not named; an inline database shows its
    // title only when it is a live, unrestricted database on the tree.
    pageTitle: (pageId) => {
      const db = dbTitles.get(pageId);
      if (db !== undefined) return `${db || "Untitled"} (not published)`;
      if (dbPublics.includes(pageId)) return "Database (not published)";
      return titles.get(pageId) ?? "Page not published";
    },
    // Keeper files stay private (no public file route yet); member names too.
    fileHref: () => null,
    anonymousMentions: true,
  });

  const breadcrumb: PublicTreePage[] = [];
  const seen = new Set<string>([target.id]);
  for (let p = target.parentId ? byId.get(target.parentId) : undefined; p && !seen.has(p.id); p = p.parentId ? byId.get(p.parentId) : undefined) {
    seen.add(p.id);
    breadcrumb.unshift(treePage(p));
  }
  const body: PublicPageResponse = {
    slug,
    page: { ...treePage(target), cover: target.cover?.startsWith("preset:") ? target.cover : null },
    html,
    children: tree.value.filter((p) => p.parentId === targetId).map(treePage),
    breadcrumb,
    indexable: link.value.indexable,
  };
  return new Response(JSON.stringify({ data: body, meta: { requestId, cursor: null } }), { status: 200, headers: PUBLIC_HEADERS });
}
