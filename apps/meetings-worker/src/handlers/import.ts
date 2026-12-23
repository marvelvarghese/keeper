// A transcript made elsewhere becomes a meeting (keeper-transcripts KV-7).
//
//   POST …/meeting-imports  { text, title? }
//
// The text is read first, so one that cannot be read makes nothing. Then the
// page is made through pages-worker, as for any meeting, and the meeting with
// its transcript in one batch; if that fails, the page goes to the trash. The
// meeting is finished from the start: Enhance, search and Ask work on it, and
// no notes are written until the member asks. Never an agent's (router.ts).

import {
  IMPORT_TRANSCRIPT_MAX_BYTES,
  MEETING_TITLE_MAX_LENGTH,
  type CreateMeetingResponse,
} from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createSpeechRepository } from "@saas/db/meetings";
import { eventBy, isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parsePagePublicId } from "../ids.js";
import { parseTranscript } from "../import/parse.js";
import { hideNumbers } from "../hide-numbers.js";
import { createPage, trashPage } from "../pages-client.js";
import { withoutNumbers } from "../transcription.js";
import { toPublicMeeting } from "../present.js";
import { cleanLine } from "../text.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

/** The text as JSON: line breaks and quotes are escaped there. */
const BODY_MAX_BYTES = IMPORT_TRANSCRIPT_MAX_BYTES * 2;

export async function handleImportTranscript(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId))) return notFoundResponse(requestId);

  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const { text, title } = body;
  if (title !== undefined && (typeof title !== "string" || title.length > MEETING_TITLE_MAX_LENGTH)) {
    return validationError(requestId, { title: [`Must be a string of at most ${MEETING_TITLE_MAX_LENGTH} characters`] });
  }
  if (typeof text !== "string") return validationError(requestId, { text: ["Must be a string"] });
  const refused = (reason: string) => errorResponse("validation_failed", reason, 422, requestId, { fields: { text: [reason] } });
  if (new TextEncoder().encode(text).byteLength > IMPORT_TRANSCRIPT_MAX_BYTES) return refused("It is larger than 2 MB");
  const parsed = parseTranscript(text);
  if (!parsed.ok) return refused(parsed.reason);

  // KW-5: someone who dialled in is named by their number.
  const hide = await createSpeechRepository(createSqlExecutor(bindings.db)).hidesNumbers(orgId, [actor.subjectId]);
  if (!hide.ok) return unavailable(requestId);
  const transcript = hide.value
    ? {
        segments: withoutNumbers(parsed.value.segments),
        speakers: parsed.value.speakers.map(({ key, name }) => ({ key, name: hideNumbers([name])[0]! })),
      }
    : parsed.value;

  const created = await createPage(bindings.pages, ctx.orgPublicId, actor, requestId, {
    title: cleanLine(title ?? "") || "Imported transcript",
  });
  if (!created.ok) return created.refused ?? unavailable(requestId);
  const pageId = parsePagePublicId(created.page.id);
  if (!pageId) return unavailable(requestId);

  const id = crypto.randomUUID() as Uuid;
  const response = await withRepository(bindings.db, requestId, async (repo) => {
    const made = await repo.importMeeting({ id, orgId, pageId, actor: actor.subjectId, at: new Date(), by: eventBy(ctx), ...transcript });
    if (!made.ok || !made.value) return unavailable(requestId);
    const meeting = await repo.getMeetingById(orgId, id);
    if (!meeting.ok) return unavailable(requestId);
    const data: CreateMeetingResponse = { meeting: toPublicMeeting(meeting.value, actor.subjectId) };
    return successResponse(data, requestId, 201);
  });
  if (response.status !== 201) await trashPage(bindings.pages, ctx.orgPublicId, created.page.id, actor, requestId);
  return response;
}
