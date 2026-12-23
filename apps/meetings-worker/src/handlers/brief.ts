// keeper-knowledge KE-6 (design §5): `POST …/meeting-briefs`, what the member's
// own notes say before a meeting: who is coming, the last time, the tasks
// still open with them, and at most three points, each with its page.
//
// Who, last time and tasks are read each time, as the member. Only the points
// are kept: written once for an invite, in the background, and again when the
// invite changes. A point is shown only while the member can open its page.

import { MEETING_LLM_TOKENS_METRIC } from "@saas/contracts/meetings";
import type { BriefSourcesResponse, MeetingBriefResponse } from "@saas/contracts/knowledge";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingBriefsRepository, type BriefKey, type MeetingBriefsRepository, type MeetingsRepository } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { SOURCES_MAX, inviteHash, pointsPrompt, readPoints, storedPoints, type BriefSource } from "../brief/compose.js";
import { parseMeetingCalendarEvent } from "../calendar-event.js";
import { readNotes } from "../day/compose.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { resolveNotesModel, type NotesModel } from "../llm/model.js";
import { briefSources, filterReadable, getPageContent } from "../pages-client.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

/** Points the model writes for a member in a day. */
export const BRIEF_WRITES_PER_DAY = 30;
/** While a try is this young, its points are on their way. */
const WRITING_MS = 60_000;
/** A try that left nothing is made again after this. */
const RETRY_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const LOOKBACK_MS = 60 * DAY_MS;
/** Kept this long after the meeting began. */
export const BRIEF_KEEP_MS = 30 * DAY_MS;

const alike = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function handleMeetingBrief(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, requestId, 128 * 1024);
  if (body instanceof Response) return body;
  const parsed = parseMeetingCalendarEvent(body.event);
  if (!parsed.ok) return validationError(requestId, { event: [parsed.reason] });
  const { event, key: eventKey } = parsed;
  if (actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, ["meeting.read", "page.read"], requestId))) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const now = new Date();
    const briefs = createMeetingBriefsRepository(createSqlExecutor(bindings.db));
    const key: BriefKey = { orgId, member: actor.subjectId, eventKey };
    const hash = await inviteHash(event);
    // KW-4: with AI notes off no model is asked, and points it wrote before are
    // not shown; they are kept, and shown again once it is on. Not known: none is asked.
    const chosen = await repo.getWorkspacePrefs(orgId);
    const off = chosen.ok && !chosen.value.aiNotes;
    const stored = await briefs.get(key);
    const kept = !off && stored?.inviteHash === hash ? storedPoints(stored.points) : null;
    const exceptPageId = typeof body.pageId === "string" ? body.pageId : undefined;
    const asked = await briefSources(bindings.pages, ctx.orgPublicId, actor, requestId, {
      attendees: event.attendees,
      before: event.startsAt,
      ...(event.ownAddress ? { ownAddress: event.ownAddress } : {}),
      ...(exceptPageId ? { exceptPageId } : {}),
      ...(body.ask === true ? { ask: true } : {}),
      ...(kept?.length ? { pages: [...new Set(kept.map((p) => p.pageId))] } : {}),
    });
    if (!asked.ok) return asked.status === 404 ? notFoundResponse(requestId) : unavailable(requestId);
    const about = asked.value;
    if (!about.outside && body.ask !== true) return successResponse({ brief: null } satisfies MeetingBriefResponse, requestId);

    const meetings = about.meetings.length > 0 ? about.meetings : await sameTitleMeetings(ctx, bindings.pages, repo, event, exceptPageId);
    if (!meetings) return unavailable(requestId);
    const sources: BriefSource[] = [];
    for (const m of meetings.slice(0, SOURCES_MAX)) {
      const content = await getPageContent(bindings.pages, ctx.orgPublicId, m.pageId, actor, requestId);
      if (content.ok) sources.push({ pageId: m.pageId, title: m.title, date: m.at.slice(0, 10), notes: renderSafeMarkdown(content.value.blocks, { includeBlockIds: false }) });
    }

    let writing = !off && kept === null && stored?.inviteHash === hash && now.getTime() - Date.parse(stored.claimedAt) < WRITING_MS;
    const model = chosen.ok && !off ? resolveNotesModel(ctx.env) : null;
    const written = sources.filter((s) => s.notes.trim() !== "");
    if (kept === null && !writing && model && written.length > 0 && (await briefs.writesSince(orgId, actor.subjectId, new Date(now.getTime() - DAY_MS))) < BRIEF_WRITES_PER_DAY) {
      if (await briefs.claim(key, hash, event.startsAt, now, new Date(now.getTime() - RETRY_MS))) {
        ctx.waitUntil(writePoints(ctx, repo, briefs, model, key, hash, event.title, about, written));
        writing = true;
      }
    }

    const last = meetings[0];
    const titles = new Map(about.pages.map((p) => [p.pageId, p.title]));
    const data: MeetingBriefResponse = {
      brief: {
        people: about.people,
        lastTime: last ? { ...last, decisions: readNotes(sources.find((s) => s.pageId === last.pageId)?.notes ?? "").decisions } : null,
        tasks: about.tasks,
        points: (kept ?? []).flatMap((p) => (titles.has(p.pageId) ? [{ ...p, title: titles.get(p.pageId)! }] : [])),
        writing,
      },
    };
    return successResponse(data, requestId);
  });
}

/** With nobody known: the member's own earlier meetings of the same name, as Your day has it. Null: could not be read. */
async function sameTitleMeetings(ctx: RouteContext, pages: Fetcher, repo: MeetingsRepository, event: { title: string; startsAt: string }, exceptPageId: string | undefined): Promise<BriefSourcesResponse["meetings"] | null> {
  const before = new Date(event.startsAt);
  const listed = await repo.listMeetings(ctx.orgId, { limit: 100, cursor: null, from: new Date(before.getTime() - LOOKBACK_MS), to: before });
  if (!listed.ok) return null;
  const same = listed.value.items.filter((m) => m.createdBy === ctx.actor.subjectId && m.state === "ready" && alike(m.title, event.title) && pagePublicId(m.pageId) !== exceptPageId);
  const readable = await filterReadable(pages, ctx.orgPublicId, same.slice(0, 5), pagePublicId, ctx.actor, ctx.requestId);
  return readable && readable.map((m) => ({ pageId: pagePublicId(m.pageId), title: m.title, at: (m.startedAt ?? m.createdAt).toISOString() }));
}

async function writePoints(
  ctx: RouteContext,
  repo: MeetingsRepository,
  briefs: MeetingBriefsRepository,
  model: NotesModel,
  key: BriefKey,
  hash: string,
  title: string,
  about: BriefSourcesResponse,
  sources: readonly BriefSource[],
): Promise<void> {
  try {
    const output = await model.write(pointsPrompt(title, about.people.map((p) => p.name ?? p.email), sources));
    await briefs.save(key, hash, JSON.stringify(readPoints(output.markdown, sources)));
    await repo.recordUsage(ctx.orgId, {
      id: crypto.randomUUID(),
      resourceId: "meeting_brief",
      metric: MEETING_LLM_TOKENS_METRIC,
      quantity: output.inputTokens + output.outputTokens,
      idempotencyKey: `${MEETING_LLM_TOKENS_METRIC}:brief:${crypto.randomUUID()}`,
      metadata: { kind: "meeting_brief", model: output.model, inputTokens: output.inputTokens, outputTokens: output.outputTokens },
      at: new Date(),
    });
  } catch {
    // Without points the rest of the brief stands; they are tried again later.
    // eslint-disable-next-line no-console -- structured operational line; no names, no notes
    console.warn(JSON.stringify({ level: "warn", msg: "meetings.brief.points_failed", requestId: ctx.requestId }));
  }
}
