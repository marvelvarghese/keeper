// keeper-knowledge KE-6 (design §5): `POST …/meeting-briefs`, what the member's
// own notes say before a meeting: who is coming, the last time, the tasks
// still open with them, and at most three points, each with its page.
//
// Who, last time and tasks are read each time, as the member. Only the points
// are kept: written once for an invite, in the background, and again when the
// invite changes. A point is shown only while the member can open its page.

import type { MarkdownBlock } from "@saas/blocks/markdown";
import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import { MEETING_LLM_TOKENS_METRIC, MEETING_TITLE_MAX_LENGTH } from "@saas/contracts/meetings";
import { BRIEF_EARLIER_MAX, type BriefSourcesResponse, type MeetingBriefResponse } from "@saas/contracts/knowledge";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingBriefsRepository, type BriefKey, type Meeting, type MeetingBriefsRepository, type MeetingsRepository } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings, type ActorContext } from "../authz.js";
import { SOURCES_MAX, inviteHash, pointsPrompt, readPoints, storedPoints, type BriefSource } from "../brief/compose.js";
import { PAGES_MAX, aboutOf, firstNames, isRelated, keyOf, openFrom, readLines, topicWords, unfinished, type MeetingAbout } from "../brief/remember.js";
import { parseMeetingCalendarEvent, storedCalendarEvent } from "../calendar-event.js";
import { readNotes } from "../day/compose.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { memberFirstNames } from "../enhance/todos.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { resolveNotesModel, type NotesModel } from "../llm/model.js";
import { briefSources } from "../pages-client.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

/** Points the model writes for a member in a day. */
export const BRIEF_WRITES_PER_DAY = 30;
/** While a try is this young, its points are on their way. */
const WRITING_MS = 60_000;
/** A try that left nothing is made again after this. */
const RETRY_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** KE-9: the member's own meetings looked through for the earlier ones. */
const LOOKBACK_MS = 180 * DAY_MS;
const LOOKED_THROUGH = 200;
const TOPICS_MAX = 3;
/** Kept this long after the meeting began. */
export const BRIEF_KEEP_MS = 30 * DAY_MS;

export async function handleMeetingBrief(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, requestId, 128 * 1024);
  if (body instanceof Response) return body;
  // KE-9: a meeting made by hand has a title, and no invite.
  const byHand = body.event === undefined && typeof body.title === "string" && body.title.trim() !== "" ? body.title.trim() : null;
  if (byHand && byHand.length > MEETING_TITLE_MAX_LENGTH) return validationError(requestId, { title: [`Must be at most ${MEETING_TITLE_MAX_LENGTH} characters`] });
  const parsed = byHand ? null : parseMeetingCalendarEvent(body.event);
  if (parsed && !parsed.ok) return validationError(requestId, { event: [parsed.reason] });
  const event = parsed?.event ?? null;
  const names = Array.isArray(body.names) ? body.names.filter((n): n is string => typeof n === "string").slice(0, 5) : [];
  if (actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, ["meeting.read", "page.read"], requestId))) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const now = new Date();
    const title = event?.title ?? byHand!;
    const before = event?.startsAt ?? now.toISOString();
    const exceptPageId = typeof body.pageId === "string" ? body.pageId : undefined;
    const briefs = createMeetingBriefsRepository(createSqlExecutor(bindings.db));
    const key: BriefKey | null = parsed ? { orgId, member: actor.subjectId, eventKey: parsed.key } : null;
    const hash = event ? await inviteHash(event) : "";
    // KW-4: with AI notes off, or not known to be on, no model is asked, and
    // points it wrote before are not shown; they are kept for when it is on.
    const [chosen, stored, listed] = await Promise.all([
      repo.getWorkspacePrefs(orgId),
      key ? briefs.get(key) : null,
      repo.listMeetings(orgId, { limit: LOOKED_THROUGH, cursor: null, from: new Date(now.getTime() - LOOKBACK_MS), mineOf: actor.subjectId }),
    ]);
    if (!listed.ok) return unavailable(requestId);
    const next = aboutOf(title, event, [actor.email]);
    const earlier = earlierMeetings(listed.value.items, next, { actor, before, now, exceptPageId, eventKey: parsed?.key ?? null });
    let off = !chosen.ok || !chosen.value.aiNotes;
    const wrote = !off && stored?.inviteHash === hash ? storedPoints(stored.points) : null;

    const asked = await briefSources(bindings.pages, ctx.orgPublicId, actor, requestId, {
      attendees: event?.attendees ?? [],
      before,
      ...(event?.ownAddress ? { ownAddress: event.ownAddress } : {}),
      ...(exceptPageId ? { exceptPageId } : {}),
      // Who they are is wanted for colleagues too, in case something was left open with them.
      ask: true,
      ...(wrote?.length ? { pages: [...new Set(wrote.map((p) => p.pageId))] } : {}),
      earlier: earlier.map((e) => ({ pageId: pagePublicId(e.meeting.pageId), at: e.at, recorded: e.meeting.state !== "idle" })),
      topics: topicsOf(next, event),
    });
    if (!asked.ok) return asked.status === 404 ? notFoundResponse(requestId) : unavailable(requestId);
    const about = asked.value;
    const wanted = about.outside || body.ask === true;
    // A model reads notes only before meeting someone from outside, or when asked to.
    off ||= !wanted;
    const kept = off ? null : wrote;

    const { meetings, notes = [], near = [] } = about;
    const plain = await repo.listTodosFrom(orgId, actor.subjectId, notes.map((n) => rowId(n.pageId)));
    const todos = plain.ok ? [...plain.value.map((t) => ({ pageId: pagePublicId(t.sourcePageId!), text: t.text, done: t.doneAt !== null })), ...(about.todos ?? [])] : null;
    const mine = memberFirstNames(names, actor.email);
    const recordedBy = new Map(listed.value.items.map((m) => [pagePublicId(m.pageId), m.recordedBy]));
    const open = openFrom(
      notes.map((n) => ({ pageId: n.pageId, title: n.title, at: n.at, lines: readLines(n.blocks as MarkdownBlock[]), me: recordedBy.get(n.pageId) === actor.subjectId })),
      todos,
      mine,
      // By the invite, by the member's People, and by the title of one made by hand ("Vijay").
      new Set([...next.names, ...firstNames(about.people.map((p) => p.name)), ...(event ? [] : topicWords(title))].filter((n) => !mine.includes(n))),
    );
    const unfinishedPages = near.flatMap((p) => {
      const why = unfinished(readLines(p.blocks as MarkdownBlock[]));
      return why ? [{ pageId: p.pageId, title: p.title, why }] : [];
    });
    if (!wanted && open.promised.length + open.waiting.length + open.questions.length + unfinishedPages.length + about.tasks.length === 0) {
      return successResponse({ brief: null } satisfies MeetingBriefResponse, requestId);
    }

    const sources: BriefSource[] = notes.slice(0, SOURCES_MAX).map((n) => ({ pageId: n.pageId, title: n.title, date: n.at.slice(0, 10), notes: renderSafeMarkdown(n.blocks as MarkdownBlock[], { includeBlockIds: false }) }));
    let writing = !off && kept === null && stored?.inviteHash === hash && now.getTime() - Date.parse(stored.claimedAt) < WRITING_MS;
    const model = off || !key ? null : resolveNotesModel(ctx.env);
    const written = sources.filter((s) => s.notes.trim() !== "");
    if (key && kept === null && !writing && model && written.length > 0 && (await briefs.writesSince(orgId, actor.subjectId, new Date(now.getTime() - DAY_MS))) < BRIEF_WRITES_PER_DAY) {
      if (await briefs.claim(key, hash, before, now, new Date(now.getTime() - RETRY_MS))) {
        ctx.waitUntil(writePoints(ctx, repo, briefs, model, key, hash, title, about, written));
        writing = true;
      }
    }

    const last = meetings[0];
    const titles = new Map(about.pages.map((p) => [p.pageId, p.title]));
    const said = new Set(open.promised.map((p) => keyOf(p.text)));
    const data: MeetingBriefResponse = {
      brief: {
        people: about.people,
        ...open,
        unfinished: unfinishedPages.slice(0, PAGES_MAX),
        lastTime: last ? { ...last, decisions: readNotes(sources.find((s) => s.pageId === last.pageId)?.notes ?? "").decisions } : null,
        // One the notes have as the member's own is there already.
        tasks: about.tasks.filter((t) => !said.has(keyOf(t.title))),
        points: (kept ?? []).flatMap((p) => (titles.has(p.pageId) ? [{ ...p, title: titles.get(p.pageId)! }] : [])),
        writing,
      },
    };
    return successResponse(data, requestId);
  });
}

/** The member's own meetings that were with the same people, of the same series or about the same, newest first. */
function earlierMeetings(
  items: readonly Meeting[],
  next: MeetingAbout,
  at: { actor: ActorContext; before: string; now: Date; exceptPageId: string | undefined; eventKey: string | null },
): Array<{ meeting: Meeting; at: string }> {
  return items
    .flatMap((meeting) => {
      // Who was invited is shown to whoever made the meeting, and told to nobody else.
      if (meeting.createdBy !== at.actor.subjectId || pagePublicId(meeting.pageId) === at.exceptPageId) return [];
      if (at.eventKey && meeting.calendarEventKey === at.eventKey) return [];
      const event = storedCalendarEvent(meeting.calendarEvent);
      const when = meeting.startedAt?.toISOString() ?? event?.startsAt ?? meeting.createdAt.toISOString();
      if (when >= at.before || (meeting.state === "idle" && when >= at.now.toISOString())) return [];
      return isRelated(next, aboutOf(meeting.title, event, [at.actor.email])) ? [{ meeting, at: when }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, BRIEF_EARLIER_MAX);
}

/** What to look for the member's pages by: who is coming when they are few, else what the title says. */
function topicsOf(next: MeetingAbout, event: MeetingCalendarEvent | null): string[] {
  if (!event) return topicWords(next.title).slice(0, TOPICS_MAX);
  if (next.names.size > TOPICS_MAX) return [];
  const full = event.attendees.flatMap((a) => (a.name && !a.name.includes("@") ? [a.name.trim()] : []));
  return [...next.names].map((first) => full.find((n) => n.toLowerCase().startsWith(first)) ?? first);
}

/** `pg_<32 hex>` as the UUID it stands for. */
const rowId = (id: string) => id.slice(3).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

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
