import {
  SPEAKER_KEY_PATTERN,
  SPEAKER_NAME_MAX_LENGTH,
  type DeleteTranscriptResponse,
  type NameSpeakerResponse,
} from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createSnapshotsRepository } from "@saas/db/meetings";
import { resolveAudioStore } from "../audio/store.js";
import { deleteGivenUpAudio } from "../final-pass.js";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { toPublicMeeting } from "../present.js";
import { deleteGoneSnapshots } from "../snapshots/files.js";
import { cleanLine } from "../text.js";
import { mayReadTranscript, turnedOff } from "../workspace-choices.js";
import { accessibleMeeting } from "./audio.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

// KV-4: what a member does with a transcript once it exists. Both need
// `meeting.write` and a page the member can edit; a member who can only read
// the page, and anyone else, gets the 404 every route here gives. Agents
// cannot call them (agent.ts lists no such route).

const NAME_BODY_MAX_BYTES = 2_000;

/** `PUT …/meetings/{id}/speakers/{key}` `{ name }` */
export async function handleNameSpeaker(ctx: RouteContext, meetingId: Uuid, key: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!SPEAKER_KEY_PATTERN.test(key)) return validationError(requestId, { key: ["Must be me, them or s1, s2…"] });
  const body = await readJsonObject(ctx.request, requestId, NAME_BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  if (body.name !== null && typeof body.name !== "string") return validationError(requestId, { name: ["Must be a name or null"] });
  const name = body.name === null ? null : cleanLine(body.name);
  if (name !== null && (name.length === 0 || name.length > SPEAKER_NAME_MAX_LENGTH)) {
    return validationError(requestId, { name: [`Must be 1 to ${SPEAKER_NAME_MAX_LENGTH} characters`] });
  }
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    // KW-4: the names are the transcript's, and come back in the answer.
    if (!mayReadTranscript(meeting, actor.subjectId)) return turnedOff(requestId, "transcriptSharing");
    const named = await repo.nameSpeaker(orgId, meetingId, key, name, "member", new Date());
    if (!named.ok) return unavailable(requestId);
    const names = await repo.listSpeakerNames(orgId, meetingId);
    if (!names.ok) return unavailable(requestId);
    const data: NameSpeakerResponse = { speakers: names.value.map((n) => ({ key: n.key, name: n.name })) };
    return successResponse(data, requestId);
  });
}

/** `DELETE …/meetings/{id}/transcript` */
export async function handleDeleteTranscript(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    // Deleted already: the same answer, and the time it first went.
    const deleted = await repo.deleteTranscript(orgId, meetingId, new Date());
    if (!deleted.ok) return unavailable(requestId);
    if (deleted.value === "unfinished") {
      return errorResponse("conflict", "The transcript is not finished", 409, requestId, { state: meeting.state });
    }
    // KV-8: audio still kept goes with it; what cannot be deleted now, the sweeper does.
    const store = resolveAudioStore(ctx.env);
    if (store) await deleteGivenUpAudio(repo, store, new Date(), { orgId, meetingId });
    // KY-1: and the pictures of what was shown; the same.
    // KY-2: from the notes as well.
    await deleteGoneSnapshots(ctx.env, createSnapshotsRepository(createSqlExecutor(bindings.db)), requestId, new Date(), { orgId, meetingId, by: actor.subjectId });
    const after = await repo.getMeetingById(orgId, meetingId);
    if (!after.ok) return unavailable(requestId);
    const data: DeleteTranscriptResponse = { meeting: toPublicMeeting(after.value, actor.subjectId) };
    return successResponse(data, requestId);
  });
}
