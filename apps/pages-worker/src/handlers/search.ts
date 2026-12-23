// KS-2: GET /search — the workspace's pages by their full text — and
// GET /pages/{id}/backlinks — the live pages that link to a page.
//
// Who may read: a member of the workspace (page.read), as for its pages; an
// agent confined to a page tree sees only pages inside it. KS-4 replaces both
// checks with the one access function, page by page.

import type { BacklinksResponse, PublicSearchResult, SearchPagesResponse } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { atLeast, filterReadable, resolveAccess } from "../access.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { openCursor, sealCursor } from "../cursor-seal.js";
import { successResponse, validationError } from "../http.js";
import { parseTeamspacePublicId } from "../ids.js";
import { toPublicPage } from "../present.js";
import { SEARCH_MAX_OFFSET, bareWord, buildMatch, decodeSearchCursor, encodeSearchCursor, searchWords } from "../search.js";
import { pageNotFound, unavailable, withDatabase, type RouteContext } from "./shared.js";

export const SEARCH_PAGE_SIZE = 20;
/** Candidates read a round; up to three rounds fill a page when some are out of scope. */
const SEARCH_CANDIDATES = 60;
const SEARCH_ROUNDS = 3;
/** KG-32: the later rounds of a search that gives no cursor look further. */
const SEARCH_FAR_CANDIDATES = 300;
const BACKLINKS_MAX = 100;

export async function handleSearch(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const url = new URL(ctx.request.url);
  const q = url.searchParams.get("q") ?? "";
  if (q.length > 1000) return validationError(requestId, { q: ["Must be at most 1000 characters"] });
  const rawCursor = url.searchParams.get("cursor");
  // KR-19: sealed, as the other lists' cursors are.
  const opened = rawCursor === null ? null : await openCursor(ctx.env, orgId, "search", rawCursor);
  const start = rawCursor === null ? 0 : opened === null ? null : decodeSearchCursor(opened);
  if (start === null) return validationError(requestId, { cursor: ["Is not a cursor this search issued"] });

  // KH-2, for the chat: one teamspace's pages, and pages with any of the words
  // when none has them all.
  const rawTeamspace = url.searchParams.get("teamspace");
  const teamspaceId = rawTeamspace === null ? null : parseTeamspacePublicId(rawTeamspace);
  if (rawTeamspace !== null && !teamspaceId) return validationError(requestId, { teamspace: ["Must be a teamspace id"] });
  const orAny = url.searchParams.get("any") === "1" && rawCursor === null;

  // KG-32: only meetings' pages, the best 20 of them, in one page.
  const rawOnly = url.searchParams.get("only");
  if (rawOnly !== null && rawOnly !== "meetings") return validationError(requestId, { only: ["Must be meetings"] });
  const onlyMeetings = rawOnly === "meetings";
  if (onlyMeetings && rawCursor !== null) return validationError(requestId, { cursor: ["Not with only=meetings, which has one page"] });

  // KG-33: only pages the caller may change, to put another under one.
  const rawCan = url.searchParams.get("can");
  if (rawCan !== null && rawCan !== "edit") return validationError(requestId, { can: ["Must be edit"] });
  const needed = rawCan === "edit" ? "edit" : "view";
  const onePage = onlyMeetings || needed === "edit";
  if (needed === "edit" && rawCursor !== null) return validationError(requestId, { cursor: ["Not with can=edit, which has one page"] });

  return withDatabase(bindings.db, requestId, async (repo) => {
    if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return denied(requestId);
    let match = buildMatch(orgId, q);
    if (!match) return successResponse({ results: [], nextCursor: null } satisfies SearchPagesResponse, requestId);
    const firstWord = bareWord(searchWords(q)[0]!);
    const rootPageId = actor.agent?.rootPageId ?? null;

    const results: PublicSearchResult[] = [];
    let offset = start;
    let more = false;
    let rounds = SEARCH_ROUNDS;
    for (let round = 0; round < rounds && results.length < SEARCH_PAGE_SIZE; round += 1) {
      const candidates = onePage && offset > 0 ? SEARCH_FAR_CANDIDATES : SEARCH_CANDIDATES;
      const found = await repo.searchPages(orgId, match, candidates, offset, teamspaceId, { onlyMeetings, onlyPlainPages: needed === "edit" });
      if (!found.ok) return unavailable(requestId);
      // KS-4: only pages the caller may open.
      const levels = await resolveAccess(bindings, actor, orgId, found.value.map((h) => h.page.id), requestId);
      let used = 0;
      for (const hit of found.value) {
        used += 1;
        if (!atLeast(levels.get(hit.page.id) ?? "none", needed)) continue;
        if (rootPageId && !(await isPageAllowedForAgent(repo, orgId, actor, hit.page.id as Uuid))) continue;
        const block = await repo.firstBlockContaining(orgId, hit.page.id as Uuid, firstWord);
        results.push({
          page: toPublicPage(hit.page, rootPageId),
          snippet: hit.snippet,
          blockId: block.ok ? block.value : null,
        });
        if (results.length === SEARCH_PAGE_SIZE) break;
      }
      offset += used;
      // Another page, when one of these is for it, or when there are more to read.
      more = found.value.length === candidates;
      for (const hit of more ? [] : found.value.slice(used)) {
        if (!atLeast(levels.get(hit.page.id) ?? "none", "view")) continue;
        if (rootPageId && !(await isPageAllowedForAgent(repo, orgId, actor, hit.page.id as Uuid))) continue;
        more = true;
        break;
      }
      if (!more || round === rounds - 1) {
        // Nothing the caller can open has every word: once more, for any of them.
        const any = orAny && results.length === 0 && rounds === SEARCH_ROUNDS ? buildMatch(orgId, q, "any") : null;
        if (!any || any === match) break;
        match = any;
        offset = 0;
        more = false;
        rounds = round + 1 + SEARCH_ROUNDS;
      }
    }
    // KS-6 (review L3): a page of nothing the caller can open ends the search,
    // so a cursor never says that hidden pages matched.
    const next = !orAny && !onePage && more && results.length > 0 && offset <= SEARCH_MAX_OFFSET;
    const body: SearchPagesResponse = { results, nextCursor: next ? await sealCursor(ctx.env, orgId, "search", encodeSearchCursor(offset)) : null };
    return successResponse(body, requestId);
  });
}

export async function handleBacklinks(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  return withDatabase(bindings.db, requestId, async (repo) => {
    const [allowed, inScope, page] = await Promise.all([
      isAllowed(bindings, actor, orgId, "page.read", requestId, pageId),
      isPageAllowedForAgent(repo, orgId, actor, pageId),
      repo.getPage(orgId, pageId),
    ]);
    if (!allowed || !inScope) return denied(requestId);
    if (!page.ok) return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    const listed = await repo.listBacklinks(orgId, pageId, BACKLINKS_MAX);
    if (!listed.ok) return unavailable(requestId);
    const rootPageId = actor.agent?.rootPageId ?? null;
    const pages = [];
    for (const p of await filterReadable(bindings, actor, orgId, listed.value, (x) => x.id, requestId)) {
      if (rootPageId && !(await isPageAllowedForAgent(repo, orgId, actor, p.id as Uuid))) continue;
      pages.push(toPublicPage(p, rootPageId));
    }
    return successResponse({ pages } satisfies BacklinksResponse, requestId);
  });
}
