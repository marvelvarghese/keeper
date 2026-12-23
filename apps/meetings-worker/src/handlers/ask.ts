// KG-17: `POST …/meeting-questions`, a question across the meetings the
// member can open (design §12).
//
// The search gives candidates by id. pages-worker says, in one call and as the
// member, which of their pages keeper-sharing's access function lets them
// open; the rest are dropped before anything is ranked. The pages of the best
// ones are then read through pages-worker, which decides again, and only then
// is a transcript read. The answer cites only meetings that were in it.
//
// Nothing in a response says that a meeting was dropped: a member asking
// about a restricted meeting gets the answer they would get if it were not
// there (up to CANDIDATES matches a search).

import {
  MEETING_ERROR_CODES,
  MEETING_LLM_TOKENS_METRIC,
  MEETING_QUESTION_MAX_LENGTH,
  type AskMeetingsResponse,
} from "@saas/contracts/meetings";
import { READABLE_CONTENTS_MAX } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingSearch, type MeetingCandidate, type MeetingsRepository } from "@saas/db/meetings";
import { ASK_MAX_MEETINGS, askPrompt, fuse, questionTerms, readAnswer, type AskMeeting } from "../ask/compose.js";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { meetingPublicId, pagePublicId } from "../ids.js";
import { NotesModelError, resolveNotesModel } from "../llm/model.js";
import { readablePageContents, readablePageIds } from "../pages-client.js";
import { readTranscript } from "./enhance.js";
import { mayReadTranscript, turnedOff } from "../workspace-choices.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

const BODY_MAX_BYTES = 8 * 1024;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Ids each search gives. High, because the ones the member cannot open are taken out after it. */
const CANDIDATES = 1000;
/** The member's latest meetings considered whatever their words. */
const LATEST = 10;
/**
 * Calls for page content one question may make. A request may make 32 Worker
 * invocations in all; a call to pages-worker costs six (itself, the roles and
 * four decisions).
 */
const CONTENT_ROUNDS = 2;

interface OpenMeeting {
  candidate: MeetingCandidate;
  meeting: AskMeeting;
}

/** The best of `candidates` the member can open, with their text; null when pages-worker or D1 failed. */
async function openMeetings(
  ctx: RouteContext,
  pages: Fetcher,
  repo: MeetingsRepository,
  candidates: readonly MeetingCandidate[],
): Promise<OpenMeeting[] | null> {
  const open: OpenMeeting[] = [];
  let failed = false;
  for (let round = 0; round < CONTENT_ROUNDS && open.length < ASK_MAX_MEETINGS; round++) {
    const batch = candidates.slice(round * READABLE_CONTENTS_MAX, (round + 1) * READABLE_CONTENTS_MAX);
    if (batch.length === 0) break;
    const contents = await readablePageContents(pages, ctx.orgPublicId, batch.map((c) => pagePublicId(c.pageId)), ctx.actor, ctx.requestId);
    if (!contents) {
      failed = true;
      break;
    }
    if (contents.failed > 0) failed = true;
    const read = await Promise.all(
      batch.map(async (candidate): Promise<OpenMeeting | null> => {
        const blocks = contents.blocks.get(pagePublicId(candidate.pageId));
        if (!blocks) return null;
        // Only now, with the page open to the member, is its transcript read.
        const transcript = mayReadTranscript(candidate, ctx.actor.subjectId) ? await readTranscript(repo, ctx.orgId, candidate.meetingId) : [];
        if (!transcript) {
          failed = true;
          return null;
        }
        let notesMarkdown = "";
        try {
          notesMarkdown = renderSafeMarkdown(blocks, { includeBlockIds: false }).trim();
        } catch {
          // A page past the renderer's limits: its transcript still counts.
        }
        if (notesMarkdown.length === 0 && !transcript.some((line) => line.text.trim().length > 0)) return null;
        return {
          candidate,
          meeting: { title: candidate.title, date: candidate.at.toISOString().slice(0, 10), notesMarkdown, transcript },
        };
      }),
    );
    for (const item of read) if (item && open.length < ASK_MAX_MEETINGS) open.push(item);
  }
  // Some pages failing is an answer from the rest; nothing but failures is not "no meetings".
  return open.length === 0 && failed ? null : open;
}

export async function handleAskMeetings(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const fields: Record<string, string[]> = {};
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (question.length === 0 || question.length > MEETING_QUESTION_MAX_LENGTH) {
    fields.question = [`Must be a question of 1 to ${MEETING_QUESTION_MAX_LENGTH} characters`];
  }
  if (body.day !== undefined && (typeof body.day !== "string" || !DAY_RE.test(body.day))) {
    fields.day = ["Must be YYYY-MM-DD, the member's own day"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const now = new Date();
  const today = typeof body.day === "string" ? body.day : now.toISOString().slice(0, 10);

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read", "page.read"], requestId))) return notFoundResponse(requestId);

  const model = resolveNotesModel(ctx.env);
  if (!model) {
    return errorResponse(
      MEETING_ERROR_CODES.LLM_NOT_CONFIGURED,
      "Questions are not set up in this environment: the LLM key MEETINGS_LLM_API_KEY is not set",
      503,
      requestId,
    );
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    // KW-4.
    const chosen = await repo.getWorkspacePrefs(orgId);
    if (!chosen.ok) return unavailable(requestId);
    if (!chosen.value.aiChat) return turnedOff(requestId, "aiChat");
    const terms = questionTerms(question);
    const executor = createSqlExecutor(bindings.db);
    let candidates: MeetingCandidate[];
    try {
      const search = createMeetingSearch(executor);
      const [spoken, written, latest] = await Promise.all([
        search.byTranscript(orgId, terms, CANDIDATES, undefined, actor.subjectId),
        search.byPage(orgId, terms, CANDIDATES),
        search.latest(orgId, CANDIDATES),
      ]);
      if (!spoken.ok || !written.ok || !latest.ok) return unavailable(requestId);
      const found = [...new Set([...written.value, ...spoken.value, ...latest.value].map((c) => pagePublicId(c.pageId)))];
      const readable = await readablePageIds(bindings.pages, ctx.orgPublicId, found, actor, requestId);
      if (!readable) return unavailable(requestId);
      const theirs = (list: readonly MeetingCandidate[]) => list.filter((c) => readable.has(pagePublicId(c.pageId)));
      // The latest meetings stand in for a question about time ("last week")
      // and for transcripts not indexed yet; a word that matches outranks them.
      candidates = fuse(
        [
          { items: theirs(written.value), weight: 1 },
          // KW-4: found by what was said, only for whom that may be read by.
          { items: theirs(spoken.value).filter((c) => mayReadTranscript(c, actor.subjectId)), weight: 1 },
          { items: theirs(latest.value).slice(0, LATEST), weight: 0.5 },
        ],
        (c) => c.meetingId,
      );
    } finally {
      await executor.dispose();
    }

    const open = await openMeetings(ctx, bindings.pages, repo, candidates);
    if (!open) return unavailable(requestId);
    const none: AskMeetingsResponse = { answer: null, sources: [] };
    if (open.length === 0) return successResponse(none, requestId);

    const record = (usage: { model: string; inputTokens: number; outputTokens: number }) =>
      repo.recordUsage(orgId, {
        id: crypto.randomUUID(),
        resourceId: "meeting-questions",
        metric: MEETING_LLM_TOKENS_METRIC,
        quantity: usage.inputTokens + usage.outputTokens,
        idempotencyKey: `${MEETING_LLM_TOKENS_METRIC}:ask:${crypto.randomUUID()}`,
        // Never the question, nor which meetings: usage is read by admins.
        metadata: { kind: "ask", model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
        at: now,
      });

    try {
      const output = await model.write(askPrompt(question, today, open.map((o) => o.meeting), terms));
      await record(output);
      const { answer, cited } = readAnswer(output.markdown, open.length);
      const data: AskMeetingsResponse = {
        answer,
        sources: cited.map((index, i) => {
          const { candidate, meeting } = open[index]!;
          return {
            n: i + 1,
            meetingId: meetingPublicId(candidate.meetingId),
            pageId: pagePublicId(candidate.pageId),
            title: candidate.title,
            date: meeting.date,
          };
        }),
      };
      return successResponse(data, requestId);
    } catch (err) {
      const failure = err instanceof NotesModelError ? err : null;
      if (failure?.usage) await record(failure.usage);
      // eslint-disable-next-line no-console -- structured operational line; a code only, never the question or a meeting
      console.warn(JSON.stringify({ level: "warn", msg: "meetings.ask.failed", requestId, error: failure?.runError ?? "provider_error" }));
      return errorResponse(MEETING_ERROR_CODES.ASK_FAILED, "The question could not be answered", 502, requestId, {
        reason: failure?.code ?? "provider_error",
      });
    }
  });
}
