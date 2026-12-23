// keeper-knowledge KE-2 (design §2): after a recording ends, the people in the
// calendar event go to the member's own People and Companies. pages-worker
// decides who counts and writes them, as the member; this side only says
// which meeting, and asks again until it is done.
//
// The sweeper runs it. Off unless KNOWLEDGE_FILL is "on": prod waits for the
// privacy page to say so (the epic's risk KE-A).

import { FILL_ATTENDEES_MAX, type FillKnowledgeRequest, type FillKnowledgeResponse, type MeetingPeopleResponse } from "@saas/contracts/knowledge";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingFillsRepository, type FillState, type Meeting, type MeetingToFill } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "./authz.js";
import { storedCalendarEvent } from "./calendar-event.js";
import type { Env } from "./env.js";
import type { RouteContext } from "./handlers/meetings.js";
import { methodNotAllowed, successResponse } from "./http.js";
import { generateRequestId, orgPublicId, pagePublicId } from "./ids.js";
import { fillKnowledge } from "./pages-client.js";

/** A meeting that ended longer ago is a past one: it waits for the member to agree. */
export const FILL_WITHIN_MS = 24 * 60 * 60_000;
export const FILL_MEETINGS_PER_SWEEP = 20;
const TRIES_MAX = 6;
/** Six rows a request, and 25 people with their companies at most. */
const PARTS_MAX = 12;

export function fillsPeople(env: Env): boolean {
  return env.KNOWLEDGE_FILL === "on" && Boolean(env.PAGES_WORKER);
}

function requestFor(meeting: MeetingToFill): FillKnowledgeRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(meeting.calendarEvent);
  } catch {
    return null;
  }
  const event = storedCalendarEvent(parsed);
  if (!event || event.attendees.length === 0 || event.attendees.length > FILL_ATTENDEES_MAX) return null;
  return {
    meetingPageId: pagePublicId(meeting.pageId),
    endedAt: meeting.endedAt,
    day: event.day ?? event.startsAt.slice(0, 10),
    attendees: event.attendees,
    ...(event.ownAddress ? { ownAddress: event.ownAddress } : {}),
    ...(meeting.past ? { past: true } : {}),
  };
}

/** Reads one meeting to its end. Null: not now. */
async function fillOne(env: Env, meeting: MeetingToFill): Promise<Exclude<FillKnowledgeResponse["status"], "more"> | null> {
  const request = requestFor(meeting);
  if (!request) return "done";
  for (let part = 0; part < PARTS_MAX; part += 1) {
    const result = await fillKnowledge(env.PAGES_WORKER!, orgPublicId(meeting.orgId), { subjectId: meeting.createdBy, subjectType: "user", email: null }, generateRequestId(), request);
    // A 404 may be a member who left, or a check that could not be made: a few more tries tell.
    if (!result.ok) return null;
    if (result.value.status !== "more") return result.value.status;
  }
  return null;
}

/**
 * KE-4: reads one meeting for people now, if it is due, so that its tasks can
 * be linked to them. The sweeper does it otherwise; trouble here is left to it.
 */
export async function fillBefore(env: Env, meeting: Meeting, now: Date): Promise<void> {
  if (!fillsPeople(env) || !env.PLATFORM_DB || !meeting.calendarEvent) return;
  try {
    const repo = createMeetingFillsRepository(createSqlExecutor(env.PLATFORM_DB));
    const due = await repo.due(new Date(now.getTime() - FILL_WITHIN_MS), now, 1, meeting.id);
    if (due[0] && (await fillOne(env, due[0])) === "done") await repo.record(due[0], "done", due[0].tries + 1, now, now);
  } catch {
    // The sweeper asks again.
  }
}

export async function fillPeople(env: Env, now: Date, outOfTime: () => boolean = () => false): Promise<number> {
  if (!fillsPeople(env) || !env.PLATFORM_DB) return 0;
  const repo = createMeetingFillsRepository(createSqlExecutor(env.PLATFORM_DB));
  let filled = 0;
  for (const meeting of await repo.due(new Date(now.getTime() - FILL_WITHIN_MS), now, FILL_MEETINGS_PER_SWEEP)) {
    if (outOfTime()) break;
    const status = await fillOne(env, meeting);
    const tries = meeting.tries + 1;
    const state: FillState = status ?? (tries >= TRIES_MAX ? "failed" : "waiting");
    // 2, 4, 8… minutes: an outage is not hammered, nor given up on in the first hour.
    await repo.record(meeting, state, tries, new Date(now.getTime() + 2 ** tries * 60_000), now);
    if (status === "done") filled += 1;
    if (state === "failed") {
      // eslint-disable-next-line no-console -- structured operational line; an id only
      console.warn(JSON.stringify({ level: "warn", msg: "meetings.fill.failed", meetingId: meeting.id }));
    }
  }
  return filled;
}

/** `GET …/meeting-people`: how many past meetings the member could use. `POST`: use them. Their own only. */
export async function handleMeetingPeople(ctx: RouteContext): Promise<Response> {
  const { request, requestId, orgId, actor, env } = ctx;
  if (request.method !== "GET" && request.method !== "POST") return methodNotAllowed(requestId);
  const bindings = requireBindings(env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  const none: MeetingPeopleResponse = { enabled: false, past: 0, waiting: 0 };
  if (!fillsPeople(env)) return successResponse(none, requestId);
  const repo = createMeetingFillsRepository(createSqlExecutor(bindings.db));
  if (request.method === "POST") await repo.usePast(orgId, actor.subjectId, new Date());
  return successResponse({ enabled: true, ...(await repo.counts(orgId, actor.subjectId)) } satisfies MeetingPeopleResponse, requestId);
}
