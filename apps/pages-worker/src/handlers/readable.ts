// KG-17: POST /readable-pages — for another Worker that holds page ids of its
// own (meetings-worker's search) and must use only the ones the caller can
// open (since KT-2, its lists too). Many pages in one call, because each call to this Worker costs the
// caller's request several Worker invocations and it may make 32 in all.
//
// `{ pageIds }` answers the ids the caller may read, in the order given;
// `{ pageIds, content: true }` answers those pages' blocks as
// `GET /pages/{id}/content` does. A page left out is not explained. The edge
// has no such route: nothing outside reaches it.

import type { ReadablePageContentsResponse, ReadablePagesResponse } from "@saas/contracts/pages";
import { READABLE_CONTENTS_MAX, READABLE_PAGES_MAX } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { filterReadable, workspaceAccess } from "../access.js";
import { denied, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId } from "../ids.js";
import { readExpandedContent } from "./doc.js";
import { readJsonBody, withDatabase, type RouteContext } from "./shared.js";

const BODY_MAX_BYTES = 262_144;

export async function handleReadablePages(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const read = await readJsonBody(ctx.request, BODY_MAX_BYTES);
  if (!read.ok) return validationError(requestId, { body: ["Must be a JSON object"] });
  const body = (read.value ?? {}) as { pageIds?: unknown; content?: unknown };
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
    const pages: ReadablePageContentsResponse["pages"] = [];
    let failed = 0;
    for (const pageId of readable) {
      const content = await readExpandedContent({ bindings, executor, repo, actor, orgId, requestId }, pageId);
      if (content.ok) pages.push({ pageId: pagePublicId(pageId), blocks: content.value.blocks });
      else if (content.error !== "not_found") failed += 1;
    }
    return successResponse({ pages, failed } satisfies ReadablePageContentsResponse, requestId);
  });
}
