// keeper-knowledge KE-3 (design §3): what a person or company is linked to.
//
//   GET    /pages/{row}/linked            meetings and the pages that mention it, newest first     read
//   DELETE /pages/{row}/linked/{page}     takes a link away for good; the page is not touched       write
//
// Meetings are written when their people are (kp_row_page_links, KE-2);
// mentions are read from the pages' own links (kp_links), so writing @Ada is
// all it takes. A link a person removed is remembered, and is not put back by
// the next save or the next read of the meeting.
//
// Every page in the list is one the reader can open. That others are left out
// is not said: how many meetings someone else had with a person is theirs.

import type { LinkedKind, LinkedPagesResponse, RemoveLinkResponse } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { fills } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { Page, PagesRepository } from "@saas/db/pages";
import { filterReadable } from "../access.js";
import { isMethodAllowedForAgent, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings, type PageRouteEnv } from "../authz.js";
import { successResponse } from "../http.js";
import { pagePublicId, parsePagePublicId, teamspacePublicId } from "../ids.js";
import { knownRow, sameKey, type KnownRow } from "../knowledge/row.js";
import { toPublicPage } from "../present.js";
import { pageInTrash, pageNotFound, unavailable, withDatabase, type RouteContext } from "./shared.js";

export const LINKED_MAX = 100;

/** Runs `body` with the row, when it is one and the caller may; 404 otherwise. */
async function withRow(ctx: RouteContext, rowId: Uuid, write: boolean, body: (at: { repo: PagesRepository; executor: SqlExecutor; bindings: PageRouteEnv }, row: Page) => Promise<Response>): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (write && !isMethodAllowedForAgent(actor, "DELETE")) return denied(requestId);
  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const [allowed, inScope, page] = await Promise.all([
      isAllowed(bindings, actor, orgId, write ? "page.update" : "page.read", requestId, rowId),
      isPageAllowedForAgent(repo, orgId, actor, rowId),
      repo.getPage(orgId, rowId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (page.value.kind !== "row" || !page.value.databaseId) return pageNotFound(requestId);
    if (write && page.value.trashedAt) return pageInTrash(requestId);
    return body({ repo, executor, bindings }, page.value);
  });
}

export function handleListLinked(ctx: RouteContext, rowId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  return withRow(ctx, rowId, false, async ({ repo, executor, bindings }, row) => {
    // Rows of other databases have their backlinks, as every page has.
    const known = row.trashedAt ? null : await knownRow(executor, repo, orgId, rowId);
    if (!known && !(await fills.holdsPeopleOrCompanies(executor, orgId, row.databaseId!))) return successResponse({ listed: false, links: [] } satisfies LinkedPagesResponse, requestId);
    const found = await fills.linkedPages(executor, orgId, rowId, LINKED_MAX * 2);
    const readable = await filterReadable(bindings, actor, orgId, found, (l) => l.page.id, requestId);
    const rootPageId = actor.agent?.rootPageId ?? null;
    const links: LinkedPagesResponse["links"] = [];
    for (const { page, kind, at } of readable) {
      if (links.length === LINKED_MAX) break;
      if (rootPageId && !(await isPageAllowedForAgent(repo, orgId, actor, page.id as Uuid))) continue;
      links.push({ page: toPublicPage(page, rootPageId), kind: kind as LinkedKind, at });
    }
    return successResponse({ listed: true, ...(known ? { about: await about(ctx, bindings, executor, repo, known) } : {}), links } satisfies LinkedPagesResponse, requestId);
  });
}

/** KE-7: where the caller shared it, and the rows it may be merged with. Shares are told to the row's owner only. */
async function about({ orgId, actor, requestId }: RouteContext, bindings: PageRouteEnv, executor: SqlExecutor, repo: PagesRepository, row: KnownRow): Promise<NonNullable<LinkedPagesResponse["about"]>> {
  const own = !actor.agent && row.owners.includes(actor.subjectId);
  const shares = own ? await filterReadable(bindings, actor, orgId, await fills.sharesOf(executor, orgId, row.page.id), (s) => s.id, requestId) : [];
  const same: Array<{ pageId: string; title: string }> = [];
  for (const id of await filterReadable(bindings, actor, orgId, actor.agent ? [] : await sameKey(executor, orgId, row), (i) => i, requestId)) {
    const page = await repo.getPage(orgId, id);
    if (page.ok) same.push({ pageId: pagePublicId(id), title: page.value.title });
  }
  return { role: row.role, databaseId: pagePublicId(row.databaseId), own, shares: shares.map((s) => ({ teamspaceId: teamspacePublicId(s.teamspaceId), pageId: pagePublicId(s.id), title: s.title })), same };
}

export function handleRemoveLink(ctx: RouteContext, rowId: Uuid, pagePublic: string): Promise<Response> {
  const pageId = parsePagePublicId(pagePublic);
  return withRow(ctx, rowId, true, async ({ executor }, row) => {
    if (!pageId || !(await fills.holdsPeopleOrCompanies(executor, ctx.orgId, row.databaseId!))) return pageNotFound(ctx.requestId);
    // Said the same whether or not there was such a page or link: it tells nothing about it.
    await fills.removeLink(executor, ctx.orgId, rowId, pageId, new Date());
    return successResponse({ pageId: pagePublicId(pageId), removed: true } satisfies RemoveLinkResponse, ctx.requestId);
  });
}
