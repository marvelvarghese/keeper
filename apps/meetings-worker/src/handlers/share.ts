// keeper-followup KX-4 (design §4): `POST …/meetings/{id}/share`.
//
// The page itself was given to each person by pages-worker (`PUT
// …/pages/{id}/grants`), with its checks, its emails and its audit entries:
// this route gives nobody anything. It keeps whether guests of the page read
// the transcript, and says how many people the notes went to.
//
// Only a member with full access on the page, never an agent or a key. A
// workspace that keeps transcripts to who recorded, or takes no guests, comes
// before the choice.

import { isEmailAddress } from "@saas/contracts/follow-ups";
import { SHARE_MEETING_PEOPLE_MAX, type ShareMeetingResponse } from "@saas/contracts/meetings";
import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import type { SqlStatement } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import type { Uuid } from "@saas/db/ids";
import { settingOn } from "@saas/db/pages";
import { eventBy, isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { meetingPublicId, orgPublicId, pagePublicId } from "../ids.js";
import { canSharePage } from "../pages-client.js";
import { toPublicMeeting } from "../present.js";
import { turnedOff } from "../workspace-choices.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

const BODY_MAX_BYTES = 64 * 1024;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;

/** As a grant stores them, or null when one is not a person. */
function principals(people: unknown): string[] | null {
  if (people === undefined) return [];
  if (!Array.isArray(people) || people.length > SHARE_MEETING_PEOPLE_MAX) return null;
  const out = new Set<string>();
  for (const person of people as unknown[]) {
    const { userId, email } = (person && typeof person === "object" ? person : {}) as Record<string, unknown>;
    if (typeof userId === "string" && USER_ID_RE.test(userId) && email === undefined) out.add(userId);
    else if (isEmailAddress(email) && userId === undefined) out.add(`email:${email.toLowerCase()}`);
    else return null;
  }
  return [...out];
}

export async function handleShareMeeting(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const people = principals(body.people);
  if (!people) return validationError(requestId, { people: [`Must be a list of at most ${SHARE_MEETING_PEOPLE_MAX}, each { userId } or { email }`] });
  const { transcript } = body;
  if (transcript !== undefined && typeof transcript !== "boolean") return validationError(requestId, { transcript: ["Must be a boolean"] });

  if (actor.subjectType !== "user" || actor.agent || !(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId))) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await repo.getMeetingById(orgId, meetingId);
    if (!meeting.ok) return meeting.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    const may = await canSharePage(bindings.pages, ctx.orgPublicId, pagePublicId(meeting.value.pageId), actor, requestId);
    if (may === null) return unavailable(requestId);
    if (!may) return notFoundResponse(requestId);
    if (transcript === true && meeting.value.transcriptPrivate) return turnedOff(requestId, "transcriptSharing");

    const changes = transcript !== undefined && transcript !== meeting.value.transcriptForGuests;
    const shared = await repo.shareMeeting({
      orgId,
      meetingId,
      principals: people,
      ...(changes ? { transcriptForGuests: transcript, record: audit(ctx, meetingId, meeting.value.pageId, transcript) } : {}),
      at: new Date(),
      by: eventBy(ctx),
    });
    if (!shared.ok) return unavailable(requestId);
    if (!shared.value) return errorResponse(PAGE_ERROR_CODES.TURNED_OFF, "This workspace does not share pages with guests", 403, requestId, { setting: "guestsAllowed" });
    const after = await repo.getMeetingById(orgId, meetingId);
    if (!after.ok) return unavailable(requestId);
    return successResponse({ meeting: toPublicMeeting(after.value, actor.subjectId) } satisfies ShareMeetingResponse, requestId);
  });
}

/** Who opened a transcript to people from outside, and who closed it. Without the page's name: not everyone who reads the log may know it. */
function audit(ctx: RouteContext, meetingId: Uuid, pageId: string, open: boolean): SqlStatement[] {
  return eventWithAuditStatements(
    {
      event: {
        id: crypto.randomUUID(),
        type: open ? "workspace.meeting_transcript.shared" : "workspace.meeting_transcript.unshared",
        version: 1,
        source: "meetings-worker",
        occurredAt: new Date(),
        actorType: ctx.actor.subjectType,
        actorId: ctx.actor.subjectId,
        orgId: ctx.orgId,
        subjectKind: "meeting",
        subjectId: meetingPublicId(meetingId),
        subjectName: null,
        requestId: ctx.requestId,
        payload: { orgId: orgPublicId(ctx.orgId), meetingId: meetingPublicId(meetingId), pageId: pagePublicId(pageId) },
      },
      audit: { id: crypto.randomUUID(), category: "security", description: open ? "Let guests of a page read its meeting's transcript" : "Closed a meeting's transcript to guests" },
    },
    // Only where this changes it: not said twice by two at once, nor when guests were turned off meanwhile.
    {
      where: `EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $${EVENT_PARAMS + 1} AND id = $${EVENT_PARAMS + 2} AND transcript_for_guests <> $${EVENT_PARAMS + 3})${open ? ` AND ${settingOn("guests_allowed", `$${EVENT_PARAMS + 1}`)}` : ""}`,
      params: [ctx.orgId, meetingId, open ? 1 : 0],
    },
  );
}
