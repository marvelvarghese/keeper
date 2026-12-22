// keeper-blocks KB-7: GET /v1/organizations/{org}/reminders?mine=1 — the
// caller's own scheduled reminders, soonest first. Only "mine": nobody lists
// another person's reminders, and an agent connection has none.

import { createRemindersRepository } from "@saas/db/pages";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { withDatabase, type RouteContext } from "./shared.js";

export async function handleListReminders(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (ctx.request.method !== "GET") return errorResponse("method_not_allowed", "Method not allowed", 405, requestId);
  if (new URL(ctx.request.url).searchParams.get("mine") !== "1") return validationError(requestId, { mine: ["Only your own reminders can be listed: pass mine=1"] });
  if (actor.agent || actor.subjectType !== "user") return denied(requestId);
  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return denied(requestId);
  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    const list = await createRemindersRepository(executor).listMine(orgId, actor.subjectId, 100);
    if (!list.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    return successResponse(
      { reminders: list.value.map((r) => ({ id: r.id, pageId: pagePublicId(r.pageId), blockId: r.blockId, dueAt: r.dueAt })) },
      requestId,
    );
  });
}
