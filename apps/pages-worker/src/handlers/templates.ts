// keeper-release KR-7: templates (design §5).
//
//   PUT    /pages/{id}/template      mark a page (edit access on it)
//   DELETE /pages/{id}/template      unmark it (edit access on it)
//   GET    /templates                the marked pages the caller can open
//   POST   /templates/{id}/use       { parentId?, title? } — copy it
//
// A use copies the template and its live sub-pages the caller can read (at
// most TEMPLATE_PAGES_MAX, else 413), parents first, into new pages: titles,
// icons, covers, documents, databases (properties, views, rows and their
// values) and the files the copies show. Every copy's document is written as
// its FIRST update — the template's blocks, rewritten, through the one merge
// function at expectedSeq 0 — never on top of a seed; a copy with no content
// is seeded at the end. Inside the copies, page links, inline databases,
// relation links and files that point into the template's subtree point at
// the copies; anything pointing outside it stays as it was. A copy keeps the
// privacy of the page it was made from, for the person copying (KR-15).

import type { KeeperEventType } from "@saas/contracts/keeper-events";
import { appendEventAboutPage, isRestricted, isUnnamed } from "../unnamed-events.js";
import { COMPUTED_PROPERTY_TYPES, DERIVED_PROPERTY_TYPES, type PropertyFilterGroup, type PropertyValue, type ViewConfig } from "@saas/contracts/databases";
import { FILE_URL_PREFIX, type PageBlockInput } from "@saas/contracts/pages";
import { TEMPLATE_ERROR_CODES, TEMPLATE_FILE_BYTES_MAX, TEMPLATE_FILES_MAX, TEMPLATE_PAGES_MAX, TEMPLATE_TITLE_MAX, type PublicTemplate } from "@saas/contracts/templates";
import { executeBatch, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository, relations, type DbProperty, type DbView, type NewProperty, type NewView, type ValueWrite } from "@saas/db/databases";
import { withheldSnapshotFiles } from "@saas/db/meetings";
import type { Uuid } from "@saas/db/ids";
import { restrictStatements } from "@saas/db/pages";
import type { Page, PagesRepository } from "@saas/db/pages";
import { atLeast, MAX_DEPTH, resolveAccess, SUBTREE_MAX, workspaceAccess } from "../access.js";
import { effectiveActorId, effectiveActorType, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { buildAppendBlocksUpdate, ensureSeeded, mergeUpdate, readPageContent, type MergeActor } from "../doc/merge.js";
import type { FileStore } from "../files/store.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import {
  filePublicId,
  orgPublicId,
  pagePublicId,
  parseFilePublicId,
  parsePagePublicId,
  parsePropertyPublicId,
  propertyPublicId,
  viewPublicId,
} from "../ids.js";
import { keyAfter } from "../positions.js";
import { toPublicPage } from "../present.js";
import {
  pageInTrash,
  pageLabel,
  pageNotFound,
  POSITION_ATTEMPTS,
  positionConflict,
  readSmallJsonObject,
  resolveFileStore,
  unavailable,
  withDatabase,
  type RouteContext,
  isHiddenFromWorkspace,
} from "./shared.js";
import type { GithubMode } from "@saas/db/databases";
import { githubMode, githubQueued } from "../github/links.js";

// ── Marking ──────────────────────────────────────────────────

interface TemplateRow {
  page_id: string;
  created_by: string;
  created_at: string;
  title: string;
  icon: string | null;
  kind: string;
}

function toPublicTemplate(row: TemplateRow): PublicTemplate {
  return {
    id: pagePublicId(row.page_id),
    title: String(row.title ?? ""),
    icon: row.icon ?? null,
    kind: String(row.kind),
    markedAt: String(row.created_at),
    markedBy: String(row.created_by),
  };
}

const TEMPLATE_SELECT = `SELECT t.page_id, t.created_by, t.created_at, p.title, p.icon, p.kind
  FROM kp_page_templates t JOIN kp_pages p ON p.id = t.page_id AND p.org_id = t.org_id`;

/** The checks marking and unmarking share: edit access, the agent's root, a live page or database. */
async function markable(ctx: RouteContext, pageId: Uuid, body: (repo: PagesRepository, executor: SqlExecutor, page: Page) => Promise<Response>): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) return denied(requestId);
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.trashedAt) return pageInTrash(requestId);
    if (page.value.kind === "row") return validationError(requestId, { page: ["A database row cannot be a template"] });
    return body(repo, executor, page.value);
  });
}

export function handleMarkTemplate(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  return markable(ctx, pageId, async (_repo, executor, page) => {
    const at = new Date().toISOString();
    const inserted = await executor.execute(
      `INSERT INTO kp_page_templates (page_id, org_id, created_by, created_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (page_id) DO NOTHING RETURNING page_id`,
      [pageId, ctx.orgId, effectiveActorId(ctx.actor), at],
    );
    const rows = (await executor.execute<Record<string, unknown>>(`${TEMPLATE_SELECT} WHERE t.org_id = $1 AND t.page_id = $2`, [ctx.orgId, pageId])).rows;
    const row = rows[0] as unknown as TemplateRow | undefined;
    if (!row) return unavailable(ctx.requestId);
    if (inserted.rowCount > 0) {
      await appendTemplateEvent(executor, ctx, "template.marked", page, `Marked ${pageLabel(page)} as a template`, {});
    }
    return successResponse({ template: toPublicTemplate(row) }, ctx.requestId);
  });
}

export function handleUnmarkTemplate(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  return markable(ctx, pageId, async (_repo, executor, page) => {
    const removed = await executor.execute(`DELETE FROM kp_page_templates WHERE org_id = $1 AND page_id = $2 RETURNING page_id`, [ctx.orgId, pageId]);
    if (removed.rowCount > 0) {
      await appendTemplateEvent(executor, ctx, "template.unmarked", page, `Unmarked ${pageLabel(page)} as a template`, {});
    }
    return successResponse({ pageId: pagePublicId(pageId), unmarked: true }, ctx.requestId);
  });
}

/** At most this many templates are listed (each is checked by the access function). */
const LIST_MAX = 200;

export async function handleListTemplates(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const rows = (
      await executor.execute<Record<string, unknown>>(
        `${TEMPLATE_SELECT} WHERE t.org_id = $1 AND p.trashed_at IS NULL ORDER BY t.created_at DESC, t.page_id LIMIT ${LIST_MAX}`,
        [orgId],
      )
    ).rows as unknown as TemplateRow[];
    const levels = await resolveAccess(bindings, actor, orgId, rows.map((r) => r.page_id), requestId);
    const readable: TemplateRow[] = [];
    for (const row of rows) {
      if (!atLeast(levels.get(row.page_id) ?? "none", "view")) continue;
      if (!(await isPageAllowedForAgent(repo, orgId, actor, row.page_id as Uuid))) continue;
      readable.push(row);
    }
    return successResponse({ templates: readable.map(toPublicTemplate) }, requestId);
  });
}

// ── Using ────────────────────────────────────────────────────

interface SubtreeRow {
  id: string;
  parent_id: string | null;
  depth: number;
}

/** The template and its live descendants, parents first, up to SUBTREE_MAX + 1. */
async function liveSubtree(executor: SqlExecutor, orgId: Uuid, rootId: Uuid): Promise<SubtreeRow[]> {
  const rows = (
    await executor.execute<Record<string, unknown>>(
      `WITH RECURSIVE sub(id, parent_id, depth) AS (
         SELECT id, parent_id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NULL
         UNION ALL
         SELECT p.id, p.parent_id, sub.depth + 1 FROM kp_pages p JOIN sub ON p.parent_id = sub.id
          WHERE p.org_id = $1 AND p.trashed_at IS NULL
       )
       SELECT s.id, s.parent_id, s.depth FROM sub s JOIN kp_pages p ON p.id = s.id
        ORDER BY s.depth, p.position, s.id LIMIT ${SUBTREE_MAX + 1}`,
      [orgId, rootId],
    )
  ).rows;
  return rows.map((r) => ({ id: String(r.id), parent_id: r.parent_id == null ? null : String(r.parent_id), depth: Number(r.depth) }));
}

function tooLarge(requestId: string): Response {
  return errorResponse(
    TEMPLATE_ERROR_CODES.TEMPLATE_TOO_LARGE,
    `A template can copy at most ${TEMPLATE_PAGES_MAX} pages`,
    413,
    requestId,
    { max: TEMPLATE_PAGES_MAX },
  );
}

/** What maps the template's ids to the copies'. Keys and values are stored UUIDs. */
interface IdMaps {
  pages: Map<string, string>;
  properties: Map<string, string>;
  views: Map<string, string>;
  files: Map<string, string>;
}

/** Who a page is for. */
interface Audience {
  /** The restricted page, or the teamspace, that says so; "workspace" when it is for everyone in it. */
  at: string;
  /** Whom the pages below that were shared with. */
  below: ReadonlySet<string>;
  /** Whom that restricted page was shared with. */
  there: ReadonlySet<string>;
  /** It is on the web with a page above it, or itself; null for a database, which never is. */
  web: boolean | null;
}

/**
 * KR-15: who a page is for: `at` is the nearest restricted page of its chain
 * (itself included), or the teamspace when that is not open to everyone. A
 * restricted page shared with everyone in the workspace is for the workspace.
 */
async function audienceOf(executor: SqlExecutor, orgId: Uuid, pageId: Uuid): Promise<Audience> {
  const { rows } = await executor.execute<Record<string, unknown>>(
    `WITH RECURSIVE chain(page_id, parent_id, teamspace_id, kind, depth) AS (
       SELECT id, parent_id, teamspace_id, kind, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
       UNION ALL
       SELECT p.id, p.parent_id, p.teamspace_id, p.kind, c.depth + 1 FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
        WHERE c.depth < ${MAX_DEPTH})
     SELECT c.page_id, c.parent_id, c.teamspace_id, c.kind, t.access, r.page_id AS restricted,
            (SELECT json_group_array(g.principal) FROM kp_page_grants g WHERE g.org_id = $1 AND g.page_id = c.page_id) AS principals,
            EXISTS (SELECT 1 FROM kp_public_links l WHERE l.org_id = $1 AND l.page_id = c.page_id) AS link
       FROM chain c
       LEFT JOIN kp_teamspaces t ON t.org_id = $1 AND t.project_id = c.teamspace_id
       LEFT JOIN kp_page_restrictions r ON r.org_id = $1 AND r.page_id = c.page_id
      ORDER BY c.depth`,
    [orgId, pageId],
  );
  const principals = (row: Record<string, unknown>) => JSON.parse(String(row.principals)) as string[];
  const nearest = rows.findIndex((r) => r.restricted != null);
  const chain = nearest === -1 ? rows : rows.slice(0, nearest + 1);
  // A chain cut short has not shown who its top is for: the page stands alone.
  if (nearest === -1 && (rows.length === 0 || rows[rows.length - 1]!.parent_id != null)) return { at: `page:${pageId}`, below: new Set(), there: new Set(), web: false };
  const everyone = chain.some((row) => principals(row).includes("workspace"));
  const section = rows.find((r) => r.teamspace_id != null && r.access !== "open");
  const shared = (of: typeof rows) => new Set(of.flatMap(principals));
  // A published page shows the pages under it, not what is in a database.
  const pages = chain.findIndex((row) => row.kind !== "page");
  return {
    at: everyone || (nearest === -1 && !section) ? "workspace" : nearest === -1 ? `teamspace:${String(section!.teamspace_id)}` : `page:${String(rows[nearest]!.page_id)}`,
    below: shared(nearest === -1 ? chain : chain.slice(0, -1)),
    there: shared(nearest === -1 ? [] : chain.slice(-1)),
    web: pages === 0 ? null : (pages === -1 ? chain : chain.slice(0, pages)).some((row) => Number(row.link) === 1),
  };
}

/** Whether a copy at the top of the workspace, or under `parent`, is for others than `source` is. */
async function isForOthers(executor: SqlExecutor, orgId: Uuid, source: Audience, parent: Uuid | null): Promise<boolean> {
  // An open template goes where the person copying puts it.
  if (source.at === "workspace") return false;
  const target = parent === null ? null : await audienceOf(executor, orgId, parent);
  return target === null || target.at !== source.at || (target.web === true && source.web === false) || addsTo(target.below, source);
}

function addsTo(people: Iterable<string>, source: Audience): boolean {
  return [...people].some((who) => !source.below.has(who) && !source.there.has(who));
}

/**
 * KR-22: whether a file of a page for `source` may be kept on one for
 * `target`: nobody can open the second who cannot open the first.
 */
function fileMayGo(source: Audience, target: Audience): boolean {
  if (target.web === true && source.web !== true) return false;
  if (source.at !== "workspace") return target.at === source.at && !addsTo(target.below, source);
  // Everyone in the workspace opens the first; a guest is not one of them.
  return !addsTo([...target.below, ...target.there].filter((who) => who.startsWith("email:")), source);
}

/** Those of the pages with a restriction of their own. */
async function restrictedAmong(executor: SqlExecutor, orgId: Uuid, ids: readonly string[]): Promise<Set<string>> {
  const { rows } = await executor.execute<{ page_id: string }>(
    `SELECT page_id FROM kp_page_restrictions WHERE org_id = $1 AND page_id IN (SELECT value FROM json_each($2))`,
    [orgId, JSON.stringify(ids)],
  );
  return new Set(rows.map((r) => r.page_id));
}

export async function handleUseTemplate(ctx: RouteContext, templateId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;
  const fields: Record<string, string[]> = {};
  let parent: Uuid | null = null;
  if (body.parentId !== undefined && body.parentId !== null) {
    parent = typeof body.parentId === "string" ? parsePagePublicId(body.parentId) : null;
    if (!parent) fields.parentId = ["Must be a page id, or null for a top-level page"];
  }
  let title: string | undefined;
  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.length > TEMPLATE_TITLE_MAX) {
      fields.title = [`Must be a string of at most ${TEMPLATE_TITLE_MAX} characters`];
    } else title = body.title;
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  // Read access on the template, and a place to put the copy: edit on the
  // parent, or the workspace level at the top (the access function, as POST /pages).
  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId, templateId))) return denied(requestId);
  if (!(await isAllowed(bindings, actor, orgId, "page.create", requestId, parent ?? undefined))) return denied(requestId);

  const files = resolveFileStore(ctx.env);
  if (!files) return unavailable(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    // An agent confined to a root uses templates inside it, into pages inside it.
    if (actor.agent?.rootPageId) {
      if (!(await isPageAllowedForAgent(repo, orgId, actor, templateId))) return denied(requestId);
      if (!parent || !(await isPageAllowedForAgent(repo, orgId, actor, parent))) return denied(requestId);
    }
    const marked = (await executor.execute<Record<string, unknown>>(`SELECT page_id FROM kp_page_templates WHERE org_id = $1 AND page_id = $2`, [orgId, templateId])).rows;
    if (marked.length === 0) return pageNotFound(requestId);
    const template = await repo.getPage(orgId, templateId);
    if (!template.ok) return template.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (template.value.trashedAt) return pageNotFound(requestId);
    if (parent) {
      const parentPage = await repo.getPage(orgId, parent);
      if (!parentPage.ok) return parentPage.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
      if (parentPage.value.trashedAt) return pageInTrash(requestId, "The parent page is in the trash");
      if (parentPage.value.kind === "database") return validationError(requestId, { parentId: ["A copy cannot go inside a database"] });
    }

    // The pages to copy: the live subtree, less what the caller cannot read
    // (and what sits under it: a copy keeps its place under its parent's copy).
    const subtree = await liveSubtree(executor, orgId, templateId);
    if (subtree.length > SUBTREE_MAX) return tooLarge(requestId);
    const levels = await resolveAccess(bindings, actor, orgId, subtree.map((r) => r.id), requestId);
    // A page inside with a restriction of its own keeps one in the copy, for the
    // person copying (KE-8). So does the top (KR-15), when the copy would be for
    // others than the template is. As when somebody restricts a page, a member
    // holds it: for a guest or an API key what is restricted is not copied.
    const closing = async () => {
      const set = await restrictedAmong(executor, orgId, subtree.map((r) => r.id));
      if (await isForOthers(executor, orgId, await audienceOf(executor, orgId, templateId), parent)) set.add(templateId);
      else set.delete(templateId);
      return set;
    };
    const closed = await closing();
    const holds = actor.subjectType === "user" && (await workspaceAccess(bindings, actor, orgId, requestId)).member;
    const kept: SubtreeRow[] = [];
    const keptIds = new Set<string>();
    for (const row of subtree) {
      if (!atLeast(levels.get(row.id) ?? "none", "view")) continue;
      if (row.id !== templateId && (row.parent_id === null || !keptIds.has(row.parent_id))) continue;
      if (row.id !== templateId && closed.has(row.id) && !holds) continue;
      kept.push(row);
      keptIds.add(row.id);
    }
    if (!keptIds.has(templateId)) return denied(requestId);
    if (closed.has(templateId) && !holds) return errorResponse("forbidden", "Only members of the workspace can copy a restricted template", 403, requestId);
    if (kept.length > TEMPLATE_PAGES_MAX) return tooLarge(requestId);

    const originals = new Map<string, Page>();
    for (const row of kept) {
      const page = await repo.getPage(orgId, row.id as Uuid);
      if (!page.ok) return unavailable(requestId);
      originals.set(row.id, page.value);
    }

    const restriction = (row: SubtreeRow, id: Uuid) =>
      closed.has(row.id) ? { with: restrictStatements({ orgId, pageId: id, actor: actor.subjectId, grantId: crypto.randomUUID(), at: new Date() }) } : {};

    const maps: IdMaps = { pages: new Map(), properties: new Map(), views: new Map(), files: new Map() };
    for (const row of kept) maps.pages.set(row.id, crypto.randomUUID());

    // The databases among them, read before anything is written.
    const dbs = createDatabasesRepository(executor);
    const shapes = new Map<string, { inline: boolean; properties: DbProperty[]; views: DbView[] }>();
    for (const row of kept) {
      if (originals.get(row.id)!.kind !== "database") continue;
      const [database, properties, views] = await Promise.all([
        dbs.getDatabase(orgId, row.id),
        dbs.listProperties(orgId, row.id),
        dbs.listViews(orgId, row.id),
      ]);
      if (!database.ok) continue; // A database page without its row copies as a page would: no shape to copy.
      if (!properties.ok || !views.ok) return unavailable(requestId);
      shapes.set(row.id, { inline: database.value.inline, properties: properties.value, views: views.value });
    }
    const copiedProperties = planProperties(shapes, maps);

    const writer: MergeActor = { subjectId: actor.subjectId, subjectType: actor.subjectType, agentConnectionId: actor.agent?.connectionId };
    const actorId = effectiveActorId(actor);
    const topId = maps.pages.get(templateId)! as Uuid;
    let topMade = false;
    try {
      // 1. The pages, parents first; the top copy goes last under its parent.
      for (const row of kept) {
        const original = originals.get(row.id)!;
        const id = maps.pages.get(row.id)! as Uuid;
        if (row.id === templateId) {
          const made = await createTop(repo, orgId, id, parent, original, title ?? original.title, actorId, restriction(row, id));
          if (made !== "ok") return made === "position" ? positionConflict(requestId) : made === "parent_gone" ? pageInTrash(requestId, "The parent page is no longer available") : unavailable(requestId);
          topMade = true;
          continue;
        }
        const created = await repo.createPage({
          id,
          orgId,
          parentId: maps.pages.get(row.parent_id!)! as Uuid,
          kind: original.kind,
          title: original.title,
          icon: original.icon,
          position: original.position,
          actor: actorId,
          createdAt: new Date(),
          ...restriction(row, id),
          ...(original.databaseId ? { databaseId: (maps.pages.get(original.databaseId) ?? null) as Uuid | null } : {}),
        });
        if (!created.ok) throw new Error("create page");
      }

      // 2. The databases' shapes.
      for (const [databaseId, shape] of shapes) {
        const properties = copiedProperties.get(databaseId) ?? [];
        const views: NewView[] = shape.views.map((v) => ({
          id: maps.views.get(v.id)!,
          name: v.name,
          type: v.type,
          config: remapViewConfig(v.config, maps),
          position: v.position,
        }));
        const made = await dbs.createDatabase(orgId, maps.pages.get(databaseId)!, { inline: shape.inline, properties, views, now: new Date() });
        if (!made.ok) throw new Error("create database");
      }

      // 3. The files the copies show, so purging the template breaks no copy.
      const documents = new Map<string, unknown[]>();
      for (const row of kept) {
        const content = await readPageContent(executor, { orgId, pageId: row.id as Uuid }, { repo });
        if (!content.ok) throw new Error("read content");
        if (content.value.blocks.length > 0) documents.set(row.id, content.value.blocks);
      }
      const values = await readRowValues(dbs, orgId, kept, originals);
      // What was read is for whom it is for now: closed, moved or gone meanwhile, it is not copied.
      const now = await closing();
      const places = new Map((await liveSubtree(executor, orgId, templateId)).map((row) => [row.id, row.parent_id]));
      const readable = await resolveAccess(bindings, actor, orgId, [...keptIds], requestId);
      for (const row of kept) {
        const moved = !places.has(row.id) || (row.id !== templateId && places.get(row.id) !== row.parent_id);
        if (moved || (now.has(row.id) && !closed.has(row.id)) || !atLeast(readable.get(row.id) ?? "none", "view")) throw new Error("changed meanwhile");
      }
      const fileRefs = collectFileRefs(kept, originals, documents, values);
      await copyFiles(bindings, ctx, repo, executor, files, fileRefs, keptIds, maps, actorId);

      // 4. Covers (a file cover names its copy).
      for (const row of kept) {
        const cover = originals.get(row.id)!.cover;
        if (!cover) continue;
        const coverFile = cover.startsWith("file_") ? parseFilePublicId(cover) : null;
        // As everywhere it is shown: a file that is not copied is still named.
        const next = coverFile && maps.files.has(coverFile) ? filePublicId(maps.files.get(coverFile)!) : cover;
        const updated = await repo.updatePage(orgId, maps.pages.get(row.id)! as Uuid, { cover: next, actor: actorId, updatedAt: new Date() });
        if (!updated.ok) throw new Error("cover");
      }

      // 5. Row values and relation links.
      // KU-7: a copy's pull requests are looked up, but it sets nothing off.
      const looked = await copyValues(dbs, orgId, shapes, copiedProperties, values, originals, maps, (writes) => githubMode(ctx.env, bindings, actor, orgId, requestId, writes, "quiet"));
      githubQueued(ctx, looked ? "quiet" : undefined);
      await copyLinks(executor, orgId, shapes, maps);

      // 6. Documents: each copy's first update is its content, never on a seed.
      for (const row of kept) {
        const blocks = documents.get(row.id);
        const id = maps.pages.get(row.id)! as Uuid;
        if (blocks) {
          const rewritten = rewriteBlocks(blocks, maps) as PageBlockInput[];
          const update = await buildAppendBlocksUpdate(null, rewritten);
          const merged = await mergeUpdate(executor, { orgId, pageId: id, update, actor: writer }, { expectedSeq: 0, repo });
          if (merged.ok) continue;
          if (merged.error === "internal") throw new Error("merge");
        }
        const seeded = await ensureSeeded(executor, { orgId, pageId: id, actor: writer }, { repo });
        if (!seeded.ok && seeded.error === "internal") throw new Error("seed");
      }
    } catch (err) {
      // Half a copy is no copy: the top page goes to the trash, with what was made under it.
      if (topMade) await repo.trashPage(orgId, topId, new Date()).catch(() => null);
      if (err instanceof TooManyFiles) {
        return errorResponse(TEMPLATE_ERROR_CODES.TEMPLATE_TOO_LARGE, err.message, 413, requestId, {
          maxFiles: TEMPLATE_FILES_MAX,
          maxBytes: TEMPLATE_FILE_BYTES_MAX,
        });
      }
      return unavailable(requestId);
    }

    const top = await repo.getPage(orgId, topId);
    if (!top.ok) return unavailable(requestId);
    const from = (await isUnnamed(executor, orgId, { teamspaceId: template.value.teamspaceId })) ? "a template in a teamspace" : (await isRestricted(executor, orgId, templateId)) ? "a restricted template" : `the template ${pageLabel(template.value)}`;
    await appendTemplateEvent(executor, ctx, "template.used", top.value, `Created ${pageLabel(top.value)} from ${from}`, {
      templateId: pagePublicId(templateId),
      parentId: parent ? pagePublicId(parent) : null,
      copied: kept.length,
    });
    return successResponse({ page: toPublicPage(top.value, actor.agent?.rootPageId ?? null), copied: kept.length }, requestId, 201);
  });
}

/** The top copy, last under its parent (or at the top level). */
async function createTop(
  repo: PagesRepository,
  orgId: Uuid,
  id: Uuid,
  parent: Uuid | null,
  original: Page,
  title: string,
  actorId: string,
  restriction: { with?: SqlStatement[] },
): Promise<"ok" | "position" | "parent_gone" | "error"> {
  for (let attempt = 0; attempt < POSITION_ATTEMPTS; attempt++) {
    const last = await repo.lastChildPosition(orgId, parent);
    if (!last.ok) return "error";
    const created = await repo.createPage({
      id,
      orgId,
      parentId: parent,
      kind: original.kind,
      title,
      icon: original.icon,
      position: keyAfter(last.value),
      actor: actorId,
      createdAt: new Date(),
      ...restriction,
    });
    if (created.ok) return "ok";
    if (created.error.kind === "conflict" && created.error.entity === "position") continue;
    return created.error.kind === "conflict" ? "parent_gone" : "error";
  }
  return "position";
}

// ── Databases ────────────────────────────────────────────────

/**
 * Each copied database's properties, with new ids (option ids kept, so values
 * copy as they are). A relation into the copy points at the copy, both sides;
 * a relation out of it stays, one-way and without links; the reverse side of
 * a relation whose forward side is not copied is left out. Rollups and
 * formulas are not made by any route yet and are left out.
 */
function planProperties(
  shapes: Map<string, { properties: DbProperty[]; views: DbView[] }>,
  maps: IdMaps,
): Map<string, NewProperty[]> {
  const keep = (p: DbProperty): boolean => {
    if (DERIVED_PROPERTY_TYPES.has(p.type)) return false;
    if (p.type !== "relation" || p.config.side !== "reverse") return true;
    const source = p.config.targetDatabaseId ? parsePagePublicId(p.config.targetDatabaseId) : null;
    const forward = p.config.reversePropertyId ? parsePropertyPublicId(p.config.reversePropertyId) : null;
    return Boolean(source && forward && shapes.has(source) && shapes.get(source)!.properties.some((f) => f.id === forward));
  };
  for (const shape of shapes.values()) {
    for (const p of shape.properties) if (keep(p)) maps.properties.set(p.id, crypto.randomUUID());
    for (const v of shape.views) maps.views.set(v.id, crypto.randomUUID());
  }
  const out = new Map<string, NewProperty[]>();
  for (const [databaseId, shape] of shapes) {
    const list: NewProperty[] = [];
    for (const p of shape.properties) {
      const id = maps.properties.get(p.id);
      if (!id) continue;
      let config = p.config;
      if (p.type === "relation") {
        const target = p.config.targetDatabaseId ? parsePagePublicId(p.config.targetDatabaseId) : null;
        const other = p.config.reversePropertyId ? parsePropertyPublicId(p.config.reversePropertyId) : null;
        const targetCopy = target ? maps.pages.get(target) : undefined;
        const otherCopy = other ? maps.properties.get(other) : undefined;
        if (target && targetCopy && shapes.has(target)) {
          config = { ...p.config, targetDatabaseId: pagePublicId(targetCopy), reversePropertyId: otherCopy ? propertyPublicId(otherCopy) : null };
        } else {
          config = { ...p.config, side: "forward", reversePropertyId: null };
        }
      }
      list.push({ id, name: p.name, type: p.type, config, position: p.position });
    }
    out.set(databaseId, list);
  }
  return out;
}

/** A `prop_…` reference into the copy's property, null when it is not copied; anything else (the title) as it is. */
function remapPropertyRef(ref: string, maps: IdMaps): string | null {
  if (!ref.startsWith("prop_")) return ref;
  const id = parsePropertyPublicId(ref);
  const copy = id ? maps.properties.get(id) : undefined;
  return copy ? propertyPublicId(copy) : null;
}

function remapFilter(group: PropertyFilterGroup, maps: IdMaps): PropertyFilterGroup | null {
  const out: PropertyFilterGroup = {};
  for (const key of ["and", "or"] as const) {
    const list = group[key];
    if (!list) continue;
    const mapped: NonNullable<PropertyFilterGroup["and"]> = [];
    for (const item of list) {
      if ("property" in item && typeof item.property === "string") {
        const property = remapPropertyRef(item.property, maps);
        if (property !== null) mapped.push({ ...item, property });
      } else {
        const inner = remapFilter(item as PropertyFilterGroup, maps);
        if (inner) mapped.push(inner);
      }
    }
    out[key] = mapped;
  }
  return out.and || out.or ? out : null;
}

/** A view's config with every property it names moved to the copy's (design: visible, sorts, filters, groupBy). */
export function remapViewConfig(config: ViewConfig, maps: IdMaps): ViewConfig {
  const out: ViewConfig = { ...config };
  if (config.visible) out.visible = config.visible.map((r) => remapPropertyRef(r, maps)).filter((r): r is string => r !== null);
  if (config.sorts) {
    out.sorts = config.sorts.flatMap((s) => {
      const property = remapPropertyRef(s.property, maps);
      return property === null ? [] : [{ ...s, property }];
    });
  }
  if (config.filter) {
    const filter = remapFilter(config.filter, maps);
    if (filter) out.filter = filter;
    else delete out.filter;
  }
  for (const key of ["groupBy", "dateProperty"] as const) {
    const value = config[key];
    if (value === undefined) continue;
    const mapped = remapPropertyRef(value, maps);
    if (mapped === null) delete out[key];
    else out[key] = mapped;
  }
  if (config.widths) {
    const widths: Record<string, number> = {};
    for (const [ref, width] of Object.entries(config.widths)) {
      const mapped = remapPropertyRef(ref, maps);
      if (mapped !== null) widths[mapped] = width;
    }
    out.widths = widths;
  }
  return out;
}

async function readRowValues(
  dbs: ReturnType<typeof createDatabasesRepository>,
  orgId: Uuid,
  kept: SubtreeRow[],
  originals: Map<string, Page>,
): Promise<Map<string, Map<string, PropertyValue>>> {
  const rowIds = kept.filter((r) => originals.get(r.id)!.kind === "row").map((r) => r.id);
  if (rowIds.length === 0) return new Map();
  const read = await dbs.readValues(orgId, rowIds);
  if (!read.ok) throw new Error("values");
  return read.value;
}

async function copyValues(
  dbs: ReturnType<typeof createDatabasesRepository>,
  orgId: Uuid,
  shapes: Map<string, { properties: DbProperty[] }>,
  copiedProperties: Map<string, NewProperty[]>,
  values: Map<string, Map<string, PropertyValue>>,
  originals: Map<string, Page>,
  maps: IdMaps,
  modeFor: (writes: readonly ValueWrite[]) => Promise<GithubMode | undefined>,
): Promise<boolean> {
  let looked = false;
  for (const [rowId, byProperty] of values) {
    const row = originals.get(rowId)!;
    const databaseId = row.databaseId;
    if (!databaseId || !shapes.has(databaseId)) continue;
    const originalsById = new Map(shapes.get(databaseId)!.properties.map((p) => [p.id, p]));
    const copiesById = new Map((copiedProperties.get(databaseId) ?? []).map((p) => [p.id, p]));
    const writes: ValueWrite[] = [];
    for (const [propertyId, value] of byProperty) {
      const property = originalsById.get(propertyId);
      if (!property || value === null) continue;
      // Links are copied as links; computed and derived values are not stored values.
      if (property.type === "relation" || COMPUTED_PROPERTY_TYPES.has(property.type) || DERIVED_PROPERTY_TYPES.has(property.type)) continue;
      const copy = copiesById.get(maps.properties.get(propertyId) ?? "");
      if (!copy) continue;
      let next: Exclude<PropertyValue, null> = value;
      if (property.type === "files" && Array.isArray(value)) {
        next = value.map((ref) => {
          const id = parseFilePublicId(ref);
          const mapped = id ? maps.files.get(id) : undefined;
          return mapped ? filePublicId(mapped) : ref;
        });
      }
      writes.push({ property: { id: copy.id, type: copy.type, config: copy.config }, value: next });
    }
    if (writes.length === 0) continue;
    const github = await modeFor(writes);
    looked ||= github !== undefined;
    const written = await dbs.writeValues(orgId, maps.pages.get(databaseId)!, maps.pages.get(rowId)!, writes, github);
    if (!written.ok) throw new Error("write values");
  }
  return looked;
}

/** The links of every relation copied into the copy: both rows must be copies. */
async function copyLinks(executor: SqlExecutor, orgId: Uuid, shapes: Map<string, { properties: DbProperty[] }>, maps: IdMaps): Promise<void> {
  const now = new Date().toISOString();
  for (const [databaseId, shape] of shapes) {
    for (const p of shape.properties) {
      if (p.type !== "relation" || p.config.side === "reverse") continue;
      const forwardCopy = maps.properties.get(p.id);
      const target = p.config.targetDatabaseId ? parsePagePublicId(p.config.targetDatabaseId) : null;
      if (!forwardCopy || !target || !shapes.has(target)) continue;
      const rows = (
        await executor.execute<Record<string, unknown>>(
          `SELECT row_id, target_row_id, position FROM kp_row_relations WHERE org_id = $1 AND property_id = $2`,
          [orgId, p.id],
        )
      ).rows;
      const links = rows
        .map((r) => ({ r: maps.pages.get(String(r.row_id)), t: maps.pages.get(String(r.target_row_id)), p: String(r.position) }))
        .filter((l): l is { r: string; t: string; p: string } => Boolean(l.r && l.t));
      if (links.length === 0) continue;
      const reverse = p.config.reversePropertyId ? parsePropertyPublicId(p.config.reversePropertyId) : null;
      const relation: relations.Relation = {
        forwardId: forwardCopy,
        sourceDatabaseId: maps.pages.get(databaseId)!,
        reverseId: reverse ? (maps.properties.get(reverse) ?? null) : null,
        targetDatabaseId: maps.pages.get(target)!,
      };
      const statements: SqlStatement[] = [
        {
          text: `INSERT INTO kp_row_relations (org_id, property_id, row_id, target_row_id, position, created_at)
                 SELECT $1, $2, json_extract(value, '$.r'), json_extract(value, '$.t'), json_extract(value, '$.p'), $3
                   FROM json_each($4)`,
          params: [orgId, forwardCopy, now, JSON.stringify(links)],
        },
        ...relations.countStatements(orgId, relation, "forward", links.map((l) => l.r)),
        ...relations.countStatements(orgId, relation, "reverse", links.map((l) => l.t)),
      ];
      await executeBatch(executor, statements);
    }
  }
}

// ── Files ────────────────────────────────────────────────────

/** file UUID → the template pages that show it, in copy order. */
function collectFileRefs(
  kept: SubtreeRow[],
  originals: Map<string, Page>,
  documents: Map<string, unknown[]>,
  values: Map<string, Map<string, PropertyValue>>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (fileId: string | null, pageId: string) => {
    if (!fileId) return;
    const list = out.get(fileId) ?? [];
    if (!list.includes(pageId)) list.push(pageId);
    out.set(fileId, list);
  };
  for (const row of kept) {
    const cover = originals.get(row.id)!.cover;
    if (cover?.startsWith("file_")) add(parseFilePublicId(cover), row.id);
    walkStrings(documents.get(row.id), (s) => {
      if (s.startsWith(FILE_URL_PREFIX)) add(parseFilePublicId(s.slice(FILE_URL_PREFIX.length)), row.id);
    });
    for (const value of values.get(row.id)?.values() ?? []) {
      if (Array.isArray(value)) for (const ref of value) if (typeof ref === "string" && ref.startsWith("file_")) add(parseFilePublicId(ref), row.id);
    }
  }
  return out;
}

function walkStrings(value: unknown, visit: (s: string) => void): void {
  if (typeof value === "string") visit(value);
  else if (Array.isArray(value)) for (const item of value) walkStrings(item, visit);
  else if (value && typeof value === "object") for (const item of Object.values(value)) walkStrings(item, visit);
}

class TooManyFiles extends Error {}

/**
 * Copies each file a copied page shows: the R2 object under a new key and its
 * kp_files row, owned by the copy of the page that owns it (or the first copy
 * that shows it). A file of a page the caller cannot open, or one already
 * deleted, is not copied: the reference stays as it was. So does one of a page
 * outside the template that is for other people than the copy (KR-22): those
 * who can open that page still see the file.
 */
async function copyFiles(
  bindings: PageRouteEnv,
  ctx: RouteContext,
  repo: PagesRepository,
  executor: SqlExecutor,
  store: FileStore,
  refs: Map<string, string[]>,
  keptIds: Set<string>,
  maps: IdMaps,
  actorId: string,
): Promise<void> {
  if (refs.size === 0) return;
  const found = new Map<string, Awaited<ReturnType<PagesRepository["getFile"]>>>();
  for (const fileId of refs.keys()) found.set(fileId, await repo.getFile(ctx.orgId, fileId as Uuid));
  // KY-1: a picture of a recording kept to who recorded it goes into no copy.
  const withheld = await withheldSnapshotFiles(executor, ctx.orgId, [...refs.keys()], ctx.actor.subjectId);
  const owners = [...found.values()].flatMap((f) => (f.ok && !keptIds.has(f.value.pageId) ? [f.value.pageId] : []));
  const levels = owners.length > 0 ? await resolveAccess(bindings, ctx.actor, ctx.orgId, owners, ctx.requestId) : new Map();
  // Which files the caller may copy: on a copied page, or on a page they can
  // open — and, for an agent confined to a root, inside it, as the files
  // route would require before handing it over.
  const eligible: string[] = [];
  const homes = new Map<string, Uuid>();
  const audiences = new Map<string, Audience>();
  const audience = async (pageId: string): Promise<Audience> => {
    const known = audiences.get(pageId) ?? (await audienceOf(executor, ctx.orgId, pageId as Uuid));
    audiences.set(pageId, known);
    return known;
  };
  const top = maps.pages.get([...keptIds][0]!)!;
  let bytes = 0;
  for (const fileId of refs.keys()) {
    const file = found.get(fileId)!;
    if (!file.ok || file.value.deletedAt || withheld.has(fileId)) continue;
    if (keptIds.has(file.value.pageId)) homes.set(fileId, maps.pages.get(file.value.pageId)! as Uuid);
    else {
      if (!atLeast(levels.get(file.value.pageId) ?? "none", "view")) continue;
      if (ctx.actor.agent?.rootPageId && !(await isPageAllowedForAgent(repo, ctx.orgId, ctx.actor, file.value.pageId as Uuid))) continue;
      // One copy of the file serves every page that shows it: it goes on one
      // that is for the same people as the whole copy, when there is one.
      const shownOn = refs.get(fileId)!.map((id) => maps.pages.get(id)! as Uuid);
      const { at } = await audience(top);
      const open: Uuid[] = [];
      for (const id of shownOn) if ((await audience(id)).at === at) open.push(id);
      const source = await audience(file.value.pageId);
      for (const id of open.length > 0 ? open : shownOn) {
        if (!fileMayGo(source, await audience(id))) continue;
        homes.set(fileId, id);
        break;
      }
      if (!homes.has(fileId)) continue;
    }
    eligible.push(fileId);
    bytes += file.value.size;
  }
  if (eligible.length > TEMPLATE_FILES_MAX || bytes > TEMPLATE_FILE_BYTES_MAX) {
    throw new TooManyFiles(
      `A template can bring at most ${TEMPLATE_FILES_MAX} files and ${TEMPLATE_FILE_BYTES_MAX / (1024 * 1024)} MB of them`,
    );
  }
  for (const fileId of eligible) {
    const file = found.get(fileId)!;
    if (!file.ok) continue;
    const object = await store.get(file.value.r2Key);
    if (!object) continue;
    const id = crypto.randomUUID() as Uuid;
    const r2Key = `files/${ctx.orgId}/${id}`;
    await store.put(r2Key, object.body, object.size, file.value.mime);
    const owner = homes.get(fileId)!;
    const created = await repo.createFile({
      id,
      orgId: ctx.orgId,
      pageId: owner,
      r2Key,
      name: file.value.name,
      mime: file.value.mime,
      size: file.value.size,
      kind: file.value.kind,
      actor: actorId,
      createdAt: new Date(),
    });
    if (!created.ok) {
      await store.delete([r2Key]).catch(() => undefined);
      throw new Error("create file");
    }
    maps.files.set(fileId, id);
  }
}

// ── Documents ────────────────────────────────────────────────

/**
 * The template's blocks for a copy: new block ids, and every page, database,
 * view and file id of the template's subtree moved to its copy's. Ids of
 * anything outside the subtree are left as they are.
 */
export function rewriteBlocks(blocks: unknown[], maps: IdMaps): unknown[] {
  const publicMap = new Map<string, string>();
  for (const [from, to] of maps.pages) publicMap.set(pagePublicId(from), pagePublicId(to));
  for (const [from, to] of maps.views) publicMap.set(viewPublicId(from), viewPublicId(to));
  for (const [from, to] of maps.files) publicMap.set(filePublicId(from), filePublicId(to));
  const rewriteString = (s: string): string => {
    const exact = publicMap.get(s);
    if (exact) return exact;
    if (s.startsWith(FILE_URL_PREFIX)) {
      const mapped = publicMap.get(s.slice(FILE_URL_PREFIX.length));
      if (mapped) return `${FILE_URL_PREFIX}${mapped}`;
    }
    return s;
  };
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return rewriteString(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(record)) out[key] = visit(inner);
      // A block (it has an id and children): a new id, so no two pages share one.
      if (typeof record.id === "string" && Array.isArray(record.children) && typeof record.type === "string") out.id = crypto.randomUUID();
      return out;
    }
    return value;
  };
  return blocks.map(visit);
}

// ── Events ───────────────────────────────────────────────────

async function appendTemplateEvent(
  executor: SqlExecutor,
  ctx: RouteContext,
  type: Extract<KeeperEventType, `template.${string}`>,
  page: Page,
  description: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const hidden = await isHiddenFromWorkspace(executor, ctx.orgId, page.id);
  const result = await appendEventAboutPage(executor, { teamspaceId: page.teamspaceId }, {
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: effectiveActorType(ctx.actor),
      actorId: effectiveActorId(ctx.actor),
      orgId: ctx.orgId,
      subjectKind: "page",
      subjectId: page.id,
      subjectName: page.title || "Untitled",
      requestId: ctx.requestId,
      payload: { pageId: pagePublicId(page.id), orgId: orgPublicId(ctx.orgId), title: hidden ? null : page.title, ...payload },
    },
    audit: { id: crypto.randomUUID(), category: "pages", description },
  });
  return result.ok;
}
