// keeper-followup KX-5 (design §5): a recurring meeting goes where its last
// one was filed.
//
//   GET    …/meetings/{id}/series   the place its series remembers, and where this one is
//   PUT    …/meetings/{id}/series   remember where this one is, for the series
//   DELETE …/meetings/{id}/series   forget
//
// It is the maker's own, as the calendar event is (KG-15): anyone else gets
// `series: null`. A meeting is moved to its place once, when it is made, as
// its maker and through pages-worker, which decides whether they may: when
// they may not, or the place is gone, it stays where it was made.

import type { PublicPlace, SeriesResponse } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createMeetingSeriesRepository, type Meeting, type MeetingSeriesRepository, type MeetingsRepository, type PagePlace, type SeriesKey } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings, type ActorContext, type MeetingRouteEnv } from "../authz.js";
import { storedCalendarEvent } from "../calendar-event.js";
import { errorResponse, methodNotAllowed, successResponse } from "../http.js";
import { pagePublicId, parseTeamspacePublicId, teamspacePublicId } from "../ids.js";
import { listTeamspaces, movePage, pageAccess } from "../pages-client.js";
import { accessibleMeeting } from "./audio.js";
import { unavailable, withRepository, type RouteContext } from "./meetings.js";

/** The series a meeting's own event belongs to, in its maker's calendar. */
export function seriesOf(meeting: Pick<Meeting, "orgId" | "createdBy" | "calendarEvent">): SeriesKey | null {
  const event = storedCalendarEvent(meeting.calendarEvent);
  return event?.seriesId ? { orgId: meeting.orgId, userId: meeting.createdBy, key: `${event.provider}:${event.seriesId}` } : null;
}

const same = (a: PagePlace, b: PagePlace) => a.parentPageId === b.parentPageId && (a.parentPageId !== null || a.teamspaceId === b.teamspaceId);
/** The top of the workspace: where a meeting is made, and no place anybody chose. */
const isDefault = (p: PagePlace) => p.parentPageId === null && p.teamspaceId === null;

/**
 * Once it is made: to where its series goes. Never fails the create, and
 * leaves a page that is somewhere already. Best effort: what pages-worker
 * refuses, the meeting's page then says (`GET …/series`).
 */
export async function fileInSeries(ctx: RouteContext, bindings: MeetingRouteEnv, meeting: Meeting): Promise<void> {
  try {
    const series = seriesOf(meeting);
    if (!series || ctx.actor.agent || ctx.actor.subjectId !== meeting.createdBy) return;
    const repo = createMeetingSeriesRepository(createSqlExecutor(bindings.db));
    const place = await repo.get(series);
    if (!place || isDefault(place)) return;
    const now = await repo.placeOf(meeting.orgId, meeting.pageId);
    if (!now || !isDefault(now)) return;
    await movePage(
      bindings.pages,
      ctx.orgPublicId,
      pagePublicId(meeting.pageId),
      place.parentPageId ? { parentId: pagePublicId(place.parentPageId) } : { parentId: null, teamspaceId: teamspacePublicId(place.teamspaceId!) },
      ctx.actor,
      ctx.requestId,
    );
  } catch {
    // It stays where it was made.
  }
}

/** The place as its member may know it; null when it is gone, or they can put nothing there; "unknown" when that could not be asked. */
async function look(ctx: RouteContext, bindings: MeetingRouteEnv, repo: MeetingSeriesRepository, place: PagePlace, actor: ActorContext): Promise<PublicPlace | null | "unknown"> {
  if (place.parentPageId) {
    const id = pagePublicId(place.parentPageId);
    const access = await pageAccess(bindings.pages, ctx.orgPublicId, id, actor, ctx.requestId);
    if (!access.ok) return access.status === 404 ? null : "unknown";
    const { write, restricted, entries } = access.value;
    // `write` is false in the trash as well.
    if (!write) return null;
    const others = restricted === null || entries.some((e) => !("userId" in e.principal && e.principal.userId === actor.subjectId));
    return { pageId: id, teamspaceId: null, title: (await repo.titleOf(ctx.orgId, place.parentPageId)) ?? "", others };
  }
  const listed = await listTeamspaces(bindings.pages, ctx.orgPublicId, actor, ctx.requestId);
  if (!listed.ok) return "unknown";
  const space = listed.value.teamspaces.find((t) => parseTeamspacePublicId(t.id) === place.teamspaceId);
  if (!space || space.archivedAt || (space.level !== "edit" && space.level !== "full")) return null;
  return { pageId: null, teamspaceId: space.id, title: space.name, others: true };
}

export async function handleMeetingSeries(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { request, requestId, orgId, actor } = ctx;
  if (!["GET", "PUT", "DELETE"].includes(request.method)) return methodNotAllowed(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.subjectType !== "user" || actor.agent || !(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "read");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const series = meeting.createdBy === actor.subjectId ? seriesOf(meeting) : null;
    if (!series) return request.method === "GET" ? successResponse({ series: null } satisfies SeriesResponse, requestId) : notFoundResponse(requestId);
    const kept = createMeetingSeriesRepository(createSqlExecutor(bindings.db));

    if (request.method === "DELETE") await kept.delete(series);
    const at = await kept.placeOf(orgId, meeting.pageId);
    const here = at && !isDefault(at) ? await look(ctx, bindings, kept, at, actor) : null;
    if (here === "unknown") return unavailable(requestId);
    if (request.method === "PUT") {
      if (!at || !here) return errorResponse("conflict", "This meeting is not filed where another could go", 409, requestId);
      await kept.put(series, at, await chosenTemplate(repo, meeting), new Date());
    }

    const remembered = await kept.get(series);
    const place = remembered && at && same(remembered, at) && here ? here : remembered ? await look(ctx, bindings, kept, remembered, actor) : null;
    if (place === "unknown") return unavailable(requestId);
    const data: SeriesResponse = {
      series: {
        title: storedCalendarEvent(meeting.calendarEvent)?.title ?? meeting.title,
        here,
        place,
        state: !remembered ? "none" : !place ? "gone" : at && same(remembered, at) ? "here" : "elsewhere",
      },
    };
    return successResponse(data, requestId);
  });
}

/** The template this meeting's notes follow by a choice made for it. */
async function chosenTemplate(repo: MeetingsRepository, meeting: Meeting): Promise<string | null> {
  if (meeting.templateId || !meeting.calendarEventKey) return meeting.templateId;
  const events = await repo.listEventPrefs(meeting.orgId as Uuid, meeting.createdBy, [meeting.calendarEventKey]);
  return events.ok ? (events.value[0]?.templateId ?? null) : null;
}
