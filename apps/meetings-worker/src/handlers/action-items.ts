// keeper-knowledge KE-4 (design §4): the action items of a meeting's notes and
// the tasks they become.
//
//   GET  /meetings/{id}/action-items            each item in the notes, and whether it is a task already
//   POST /meetings/{id}/action-items { keys }   adds these to the tasks database
//
// The items are read from the page as it is now, not from what Enhance wrote:
// one the member rewrote is offered as they wrote it, one they deleted is not
// offered. Which database, and what is already there, is pages-worker's.

import type { ActionItemInput, ActionItemsResponse, FillTasksRequest, FillTasksResponse } from "@saas/contracts/knowledge";
import type { Uuid } from "@saas/db/ids";
import type { Meeting } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { storedCalendarEvent } from "../calendar-event.js";
import { dueDay } from "../enhance/due.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { actionItems, isMine, memberFirstNames } from "../enhance/todos.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { fillTasks, getPageContent, type PagesCallResult } from "../pages-client.js";
import { accessibleMeeting } from "./audio.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

export const ACTION_ITEMS_MAX = 100;

/** The day of the meeting for its member, as near as is known. */
export function meetingDay(meeting: Meeting): string {
  const event = storedCalendarEvent(meeting.calendarEvent);
  return event?.day ?? (meeting.startedAt ?? meeting.createdAt).toISOString().slice(0, 10);
}

/** The notes' items as pages-worker takes them. `me`: "Me" is the caller, who recorded it. */
export function tasksIn(markdown: string, day: string, firstNames: readonly string[], me: boolean): ActionItemInput[] {
  return actionItems(markdown)
    .slice(0, ACTION_ITEMS_MAX)
    .map(({ owner, task, ms }) => ({ owner, task, ms, mine: isMine(owner, firstNames, me), due: dueDay(task, day) }));
}

/** An item's words, to name it by: the same item the next time it is asked about. */
const keyOf = (item: ActionItemInput) => `${item.owner}: ${item.task}`.toLowerCase().replace(/\s+/g, " ");

export async function handleActionItems(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor, request } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  let keys: Set<string> | null = null;
  let names: string[] = [];
  if (request.method === "POST") {
    const body = await readJsonObject(request, requestId, 64 * 1024);
    if (body instanceof Response) return body;
    if (!Array.isArray(body.keys) || body.keys.length === 0 || body.keys.length > ACTION_ITEMS_MAX || !body.keys.every((k) => typeof k === "string")) {
      return validationError(requestId, { keys: ["Must name at least one item"] });
    }
    keys = new Set(body.keys as string[]);
    if (Array.isArray(body.names)) names = body.names.filter((n): n is string => typeof n === "string").slice(0, 5);
  } else {
    names = new URL(request.url).searchParams.getAll("name").slice(0, 5);
  }
  if (actor.agent || actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "read");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const pageId = pagePublicId(meeting.pageId);
    const content = await getPageContent(bindings.pages, ctx.orgPublicId, pageId, actor, requestId);
    if (!content.ok) return content.status === 404 ? notFoundResponse(requestId) : unavailable(requestId);
    const items = tasksIn(
      renderSafeMarkdown(content.value.blocks, { includeBlockIds: false }),
      meetingDay(meeting),
      memberFirstNames(names, actor.email),
      meeting.recordedBy === actor.subjectId,
    );
    if (items.length === 0) return successResponse({ place: null, items: [] } satisfies ActionItemsResponse, requestId);
    const add: FillTasksRequest["add"] = keys ? items.flatMap((item, i) => (keys.has(keyOf(item)) ? [i] : [])) : "none";
    const filled: PagesCallResult<FillTasksResponse> = await fillTasks(bindings.pages, ctx.orgPublicId, actor, requestId, { meetingPageId: pageId, items, add });
    if (!filled.ok) return filled.status === 404 ? notFoundResponse(requestId) : unavailable(requestId);
    const { place, states } = filled.value;
    const data: ActionItemsResponse = { place, items: items.map((item, i) => ({ ...item, key: keyOf(item), state: states[i] ?? "new" })) };
    return successResponse(data, requestId);
  });
}
