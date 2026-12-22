// KG-17: `POST …/meeting-questions`, a question across the meetings the
// member can open (design §12).
//
// The search gives candidates by id only. Each candidate's page is then read
// through pages-worker as the member (`GET …/pages/{id}/content`), which
// decides with keeper-sharing's access function: a page it does not answer
// 200 for is dropped there, and its title, notes and transcript are never
// read for the prompt. The answer cites only meetings that were in it.
//
// Nothing in a response says that a meeting was dropped: a member asking
// about a restricted meeting gets the answer they would get if it were not
// there.

import {
  MEETING_ERROR_CODES,
  MEETING_LLM_TOKENS_METRIC,
  MEETING_QUESTION_MAX_LENGTH,
  type AskMeetingsResponse,
} from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingSearch, type MeetingCandidate, type MeetingsRepository } from "@saas/db/meetings";
import { ASK_MAX_MEETINGS, askPrompt, fuse, questionTerms, readAnswer, type AskMeeting } from "../ask/compose.js";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { meetingPublicId, pagePublicId } from "../ids.js";
import { NotesModelError, resolveNotesModel } from "../llm/model.js";
import { getPageContent } from "../pages-client.js";
import { readTranscript } from "./enhance.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

const BODY_MAX_BYTES = 8 * 1024;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Candidates each search gives. */
const CANDIDATES = 40;
const LATEST = 10;
/** Pages asked of pages-worker for one question, and how many at once. */
const PAGE_CHECKS_MAX = 60;
const PAGE_CHECKS_AT_ONCE = 6;

interface OpenMeeting {
  candidate: MeetingCandidate;
  meeting: AskMeeting;
}

/** The best candidates the member can open, with their text; null when pages-worker or D1 failed. */
async function openMeetings(
  ctx: RouteContext,
  pages: Fetcher,
  repo: MeetingsRepository,
  candidates: readonly MeetingCandidate[],
): Promise<OpenMeeting[] | null> {
  const open: OpenMeeting[] = [];
  let failed = false;
  const checked = candidates.slice(0, PAGE_CHECKS_MAX);
  for (let i = 0; i < checked.length && open.length < ASK_MAX_MEETINGS; i += PAGE_CHECKS_AT_ONCE) {
    const read = await Promise.all(
      checked.slice(i, i + PAGE_CHECKS_AT_ONCE).map(async (candidate): Promise<OpenMeeting | null> => {
        const content = await getPageContent(pages, ctx.orgPublicId, pagePublicId(candidate.pageId), ctx.actor, ctx.requestId);
        if (!content.ok) {
          if (content.status === null || content.status >= 500) failed = true;
          return null;
        }
        // Only now, with the page open to the member, is its transcript read.
        const transcript = await readTranscript(repo, ctx.orgId, candidate.meetingId);
        if (!transcript) {
          failed = true;
          return null;
        }
        let notesMarkdown = "";
        try {
          notesMarkdown = renderSafeMarkdown(content.value.blocks, { includeBlockIds: false }).trim();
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
    const terms = questionTerms(question);
    const executor = createSqlExecutor(bindings.db);
    let candidates: MeetingCandidate[];
    try {
      const search = createMeetingSearch(executor);
      const [spoken, written, latest] = await Promise.all([
        search.byTranscript(orgId, terms, CANDIDATES),
        search.byPage(orgId, terms, CANDIDATES),
        search.latest(orgId, LATEST),
      ]);
      if (!spoken.ok || !written.ok || !latest.ok) return unavailable(requestId);
      // The latest meetings stand in for a question about time ("last week")
      // and for transcripts not indexed yet; a word that matches outranks them.
      candidates = fuse(
        [
          { items: written.value, weight: 1 },
          { items: spoken.value, weight: 1 },
          { items: latest.value, weight: 0.5 },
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
