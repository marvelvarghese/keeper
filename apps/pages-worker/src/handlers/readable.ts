// KG-17: POST /readable-pages — for another Worker that holds page ids of its
// own (meetings-worker's search) and must use only the ones the caller can
// open (since KT-2, its lists too). Many pages in one call, because each call to this Worker costs the
// caller's request several Worker invocations and it may make 32 in all.
//
// `{ pageIds }` answers the ids the caller may read, in the order given;
// `{ pageIds, content: true }` answers those pages' blocks as
// `GET /pages/{id}/content` does. A page left out is not explained. The edge
// has no such route: nothing outside reaches it.

import type { PageKind, ReadableDatabasesResponse, ReadablePageContentsResponse, ReadablePagesResponse } from "@saas/contracts/pages";
import { READABLE_CONTENTS_MAX, READABLE_DATABASES_MAX, READABLE_PAGES_MAX } from "@saas/contracts/pages";
import { createDatabasesRepository } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createSharingRepository } from "@saas/db/pages";
import { atLeast, filterReadable, resolveAccess, workspaceAccess } from "../access.js";
import { denied, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, parseTeamspacePublicId } from "../ids.js";
import { searchWords } from "../search.js";
import { readExpandedContent } from "./doc.js";
import { readJsonBody, unavailable, withDatabase, type RouteContext } from "./shared.js";

const BODY_MAX_BYTES = 262_144;

export async function handleReadablePages(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const read = await readJsonBody(ctx.request, BODY_MAX_BYTES);
  if (!read.ok) return validationError(requestId, { body: ["Must be a JSON object"] });
  const body = (read.value ?? {}) as { pageIds?: unknown; content?: unknown; forWrite?: unknown };
  const withContent = body.content === true;
  // An agent's meeting lists ask for ids (KT-2), which the access function
  // caps and confines like any page. None asks for the pages themselves here.
  if (actor.agent && withContent) return denied(requestId);
  const max = withContent ? READABLE_CONTENTS_MAX : READABLE_PAGES_MAX;
  const ids = Array.isArray(body.pageIds) ? body.pageIds.map((id) => (typeof id === "string" ? parsePagePublicId(id) : null)) : null;
  if (!ids || ids.length > max || ids.some((id) => id === null)) {
    return validationError(requestId, { pageIds: [`Must be at most ${max} page ids`] });
  }

  // Not a member, or the roles could not be read: refused, not "none of them".
  if ((await workspaceAccess(bindings, actor, orgId, requestId)).level === "none") return denied(requestId);
  const readable = await filterReadable(bindings, actor, orgId, ids as Uuid[], (id) => id, requestId);
  if (!withContent) return successResponse({ pageIds: readable.map(pagePublicId) } satisfies ReadablePagesResponse, requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    // KH-4: for a change that is about to be proposed.
    const levels = body.forWrite === true ? await resolveAccess(bindings, actor, orgId, readable, requestId) : null;
    const pages: ReadablePageContentsResponse["pages"] = [];
    let failed = 0;
    for (const pageId of readable) {
      const content = await readExpandedContent({ bindings, executor, repo, actor, orgId, requestId }, pageId);
      const page = content.ok ? await repo.getPage(orgId, pageId) : null;
      if (content.ok && page?.ok) {
        const { title, kind, databaseId, trashedAt } = page.value;
        pages.push({ pageId: pagePublicId(pageId), blocks: content.value.blocks, title, kind: kind as PageKind, databaseId: databaseId ? pagePublicId(databaseId) : null, seq: content.value.seq, trashed: trashedAt !== null, ...(levels ? { mayEdit: atLeast(levels.get(pageId) ?? "none", "edit"), openTo: await createSharingRepository(executor).outsiders(orgId, pageId) } : {}) });
      } else if (content.ok) failed += 1;
      else if (content.error !== "not_found") failed += 1;
    }
    return successResponse({ pages, failed } satisfies ReadablePageContentsResponse, requestId);
  });
}

/** Databases looked through, the last edited first. */
const DATABASES_SCANNED = 2_000;
const OPTIONS_SHOWN = 25;

/**
 * KH-2: the databases the caller may read, with what their rows hold, for the
 * chat to choose one to query. Access is decided before anything is matched,
 * and the answer says nothing of a database left out.
 */
export async function handleReadableDatabases(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.agent) return denied(requestId);
  const read = await readJsonBody(ctx.request, 4_096);
  if (!read.ok) return validationError(requestId, { body: ["Must be a JSON object"] });
  const body = (read.value ?? {}) as { query?: unknown; teamspaceId?: unknown };
  const teamspaceId = typeof body.teamspaceId === "string" ? parseTeamspacePublicId(body.teamspaceId) : null;
  if (body.teamspaceId !== undefined && !teamspaceId) return validationError(requestId, { teamspaceId: ["Must be a teamspace id"] });
  const words = typeof body.query === "string" ? searchWords(body.query.toLowerCase()) : [];
  if ((await workspaceAccess(bindings, actor, orgId, requestId)).level === "none") return denied(requestId);

  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    const rows = (
      await executor.execute<{ id: string; title: string | null }>(
        `SELECT id, title FROM kp_pages
          WHERE org_id = $1 AND kind = 'database' AND trashed_at IS NULL AND ($2 IS NULL OR teamspace_id = $2)
          ORDER BY updated_at DESC, id LIMIT ${DATABASES_SCANNED}`,
        [orgId, teamspaceId],
      )
    ).rows;
    const open = await filterReadable(bindings, actor, orgId, rows, (row) => row.id, requestId);
    const dbs = createDatabasesRepository(executor);
    const databases: ReadableDatabasesResponse["databases"] = [];
    let more = false;
    const holds = (name: string | null): boolean => words.some((w) => (name ?? "").toLowerCase().includes(w));
    const withProperty = new Set<string>();
    if (words.length > 0) {
      const props = await executor.execute<{ database_id: string; name: string }>(
        `SELECT database_id, name FROM kp_db_properties WHERE org_id = $1 AND database_id IN (SELECT value FROM json_each($2))`,
        [orgId, JSON.stringify(open.map((row) => row.id))],
      );
      for (const p of props.rows) if (holds(p.name)) withProperty.add(p.database_id);
    }
    // Those named by the query first; then those with a property it names.
    const named = words.length === 0 ? open : open.filter((row) => holds(row.title));
    const others = open.filter((row) => withProperty.has(row.id) && !named.includes(row));
    for (const row of [...named, ...others]) {
      if (databases.length === READABLE_DATABASES_MAX) {
        more = true;
        break;
      }
      const listed = await dbs.listProperties(orgId, row.id as Uuid);
      if (!listed.ok) return unavailable(requestId);
      databases.push({
        id: pagePublicId(row.id),
        title: row.title ?? "",
        properties: listed.value.map((p) => ({
          name: p.name,
          type: p.type,
          ...(p.config.options?.length ? { options: p.config.options.slice(0, OPTIONS_SHOWN).map((o) => o.name) } : {}),
        })),
      });
    }
    return successResponse({ databases, more } satisfies ReadableDatabasesResponse, requestId);
  });
}
