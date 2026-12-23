// The live transcript's socket (KG-6, design §3).
//
//   GET …/meetings/{id}/live            Upgrade: websocket — the writer
//   GET …/meetings/{id}/live?role=viewer                    — read-only
//
// The writer needs `meeting.write` and a meeting that is `idle` or
// `recording` (an `idle` one moves to `recording`, as a first chunk upload
// moves it); a viewer needs `meeting.read`, in any state. Anything the actor
// may not see answers 404 as every meeting route does. Then the upgrade goes
// to the meeting's `MeetingSession` Durable Object, which answers the 101.
// Agents never reach this route (src/agent.ts answers 404).
//
// api-edge has already authenticated the token (from `Sec-WebSocket-Protocol`)
// and stripped it: the only subprotocol forwarded is `keeper.v1`.

import { MEETING_LIVE_PROTOCOL } from "@saas/contracts/meetings-live";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createLiveTranscriptRepository, createMeetingsRepository } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings, type MeetingRouteEnv } from "../authz.js";
import { errorResponse, validationError } from "../http.js";
import {
  LIVE_MEETING_HEADER,
  LIVE_ORG_HEADER,
  LIVE_ROLE_HEADER,
  LIVE_SUBJECT_HEADER,
  LIVE_SESSION_HOST,
} from "../live/session.js";
import { refusedByRule } from "../rules.js";
import { isUnrecorded, mayReadTranscript, turnedOff } from "../workspace-choices.js";
import { accessibleMeeting, noteRecorder, refusesRecording } from "./audio.js";
import { unavailable, type RouteContext } from "./meetings.js";

export async function handleLiveSession(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor, request, env } = ctx;
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse("upgrade_required", "This route takes a WebSocket upgrade", 426, requestId);
  }
  const roleParam = new URL(request.url).searchParams.get("role");
  if (roleParam !== null && roleParam !== "viewer" && roleParam !== "writer") {
    return validationError(requestId, { role: ["Must be viewer or writer"] });
  }
  const role = roleParam === "viewer" ? "viewer" : "writer";

  const bindings = requireBindings(env, requestId);
  if (bindings instanceof Response) return bindings;
  const sessions = env.MEETING_SESSION;
  if (!sessions) return unavailable(requestId);

  const action = role === "writer" ? "meeting.write" : "meeting.read";
  if (!(await isAllowed(bindings, actor, orgId, [action], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  const refused = await checkMeeting(ctx, bindings, meetingId, role);
  if (refused) return refused;

  const headers = new Headers({
    upgrade: "websocket",
    [LIVE_ORG_HEADER]: orgId,
    [LIVE_MEETING_HEADER]: meetingId,
    [LIVE_ROLE_HEADER]: role,
    [LIVE_SUBJECT_HEADER]: actor.subjectId,
  });
  const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  if (offered.includes(MEETING_LIVE_PROTOCOL)) headers.set("sec-websocket-protocol", MEETING_LIVE_PROTOCOL);

  const stub = sessions.get(sessions.idFromName(meetingId));
  try {
    return await stub.fetch(new Request(`${LIVE_SESSION_HOST}/live`, { method: "GET", headers }));
  } catch {
    return unavailable(requestId);
  }
}

/** Null if the socket may open; the refusal otherwise. */
async function checkMeeting(
  ctx: RouteContext,
  bindings: MeetingRouteEnv,
  meetingId: Uuid,
  role: "writer" | "viewer",
): Promise<Response | null> {
  const { requestId, orgId } = ctx;
  const executor = createSqlExecutor(bindings.db);
  try {
    const meeting = await accessibleMeeting(ctx, bindings, createMeetingsRepository(executor), meetingId, role === "writer" ? "write" : "read");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    // KW-4: a second writer is made a viewer, so neither may be someone the text is not for.
    if (!mayReadTranscript(meeting, ctx.actor.subjectId) && !(role === "writer" && isUnrecorded(meeting))) return turnedOff(requestId, "transcriptSharing");
    if (role === "writer") {
      const refused = refusesRecording(requestId, meeting);
      if (refused) return refused;
      const notAllowed = await refusedByRule(bindings.db, meeting, requestId);
      if (notAllowed) return notAllowed;
      // KW-4: noted before it starts, so that a recording never goes on with
      // nobody its text is for. Two may start at once: the first is the recorder.
      await noteRecorder(bindings.db, meeting, ctx.actor);
      if (meeting.transcriptPrivate) {
        const now = await createMeetingsRepository(executor).getMeetingById(orgId, meetingId);
        if (!now.ok || now.value.recordedBy === null) return unavailable(requestId);
        if (!mayReadTranscript(now.value, ctx.actor.subjectId)) return turnedOff(requestId, "transcriptSharing");
      }
      if (meeting.state === "idle") {
        const started = await createLiveTranscriptRepository(executor).startRecording(orgId, meetingId, new Date());
        if (!started.ok) return unavailable(requestId);
      }
    }
    return null;
  } catch {
    return unavailable(requestId);
  } finally {
    await executor.dispose();
  }
}
