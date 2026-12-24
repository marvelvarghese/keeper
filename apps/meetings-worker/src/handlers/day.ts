import { MEETING_LLM_TOKENS_METRIC, type DayRequest, type DayResponse } from "@saas/contracts/meetings";
import type { Meeting, MeetingsRepository } from "@saas/db/meetings";
import type { Uuid } from "@saas/db/ids";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import {
  briefSystemPrompt,
  briefUserMessage,
  describeChanges,
  hashInputs,
  linkSentence,
  linkTargets,
  readModelBrief,
  readNotes,
  templateBrief,
  type DayEvent,
  type DayInputs,
  type DayMeeting,
  type DayNext,
} from "../day/compose.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { successResponse, validationError } from "../http.js";
import { meetingPublicId, pagePublicId } from "../ids.js";
import { resolveNotesModel } from "../llm/model.js";
import { filterReadable, getPageContent, myTasks } from "../pages-client.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

// KG-28: `POST …/day`, the member's day on Home. The app sends its day, its
// offset from UTC and today's calendar events (it reads the calendar); this
// adds the member's open to-dos, yesterday's meetings and what was decided the
// last time the next meeting met. The brief is written again only when that
// changed, and each change is kept for the member to read.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const EVENTS_MAX = 40;
const BODY_MAX_BYTES = 32 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_MS = 31 * DAY_MS;
const PAGE_READS_MAX = 4;
/** Model-written briefs a member gets a day; the template writes the rest. */
export const MODEL_WRITES_PER_DAY = 30;

/** The sentences of a stored brief, or null when it cannot be read (it is then written again). */
function readStoredSentences(brief: string): string[] | null {
  try {
    const parsed = JSON.parse(brief) as { sentences?: unknown };
    if (!Array.isArray(parsed.sentences) || !parsed.sentences.every((s) => typeof s === "string")) return null;
    return parsed.sentences as string[];
  } catch {
    return null;
  }
}

function readEvents(value: unknown): DayEvent[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > EVENTS_MAX) return null;
  const events: DayEvent[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) return null;
    const e = raw as Record<string, unknown>;
    if (typeof e.key !== "string" || e.key.length > 1100 || typeof e.title !== "string" || e.title.length > 300) return null;
    if (typeof e.startsAt !== "string" || typeof e.endsAt !== "string") return null;
    if (Number.isNaN(new Date(e.startsAt).getTime()) || Number.isNaN(new Date(e.endsAt).getTime())) return null;
    const others = typeof e.others === "number" && Number.isInteger(e.others) && e.others >= 0 ? e.others : 0;
    events.push({ key: e.key, title: e.title, startsAt: new Date(e.startsAt).toISOString(), endsAt: new Date(e.endsAt).toISOString(), others });
  }
  return events;
}

/** The page's notes as Markdown, read as the member; null when it cannot be read. */
async function notesOf(ctx: RouteContext, pages: Fetcher, meeting: Meeting): Promise<ReturnType<typeof readNotes> | null> {
  const content = await getPageContent(pages, ctx.orgPublicId, pagePublicId(meeting.pageId), ctx.actor, ctx.requestId);
  if (!content.ok) return null;
  return readNotes(renderSafeMarkdown(content.value.blocks, { includeBlockIds: false }));
}

/** `pg_<32 hex>` as the UUID it stands for. */
const rowId = (id: string) => id.slice(3).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export async function handleDay(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const request = body as Partial<DayRequest>;
  const fields: Record<string, string[]> = {};
  if (typeof request.day !== "string" || !DAY_RE.test(request.day) || Number.isNaN(new Date(`${request.day}T00:00:00Z`).getTime())) fields.day = ["Must be YYYY-MM-DD, the member's own day"];
  const tz = request.tz ?? 0;
  if (typeof tz !== "number" || !Number.isInteger(tz) || Math.abs(tz) > 14 * 60) fields.tz = ["Must be minutes east of UTC"];
  const events = readEvents(request.events);
  if (!events) fields.events = [`At most ${EVENTS_MAX} events, each with key, title, startsAt, endsAt and others`];
  if (request.calendarUnread !== undefined && typeof request.calendarUnread !== "boolean") fields.calendarUnread = ["Must be true or false"];
  if (Object.keys(fields).length > 0 || !events) return validationError(requestId, fields);
  const day = request.day as string;
  const dayStart = new Date(new Date(`${day}T00:00:00Z`).getTime() - (tz as number) * 60_000);
  const now = new Date();

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read", "page.read"], requestId))) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    const [prefs, todos, yesterdayList, recentList, tasks] = await Promise.all([
      repo.getMemberPrefs(orgId, actor.subjectId),
      repo.listTodos(orgId, actor.subjectId, day, dayStart),
      repo.listMeetings(orgId, { limit: 20, cursor: null, from: new Date(dayStart.getTime() - DAY_MS), to: dayStart }),
      repo.listMeetings(orgId, { limit: 100, cursor: null, from: new Date(dayStart.getTime() - LOOKBACK_MS), to: dayStart }),
      // KE-6: a member with a Tasks database has their action items there. Without an answer the day is told without them.
      myTasks(bindings.pages, ctx.orgPublicId, actor, requestId),
    ]);
    if (!prefs.ok || !todos.ok || !yesterdayList.ok || !recentList.ok) return unavailable(requestId);

    let reads = 0;
    // Yesterday's meetings, the ones with notes read for their summary.
    const yesterday: DayMeeting[] = [];
    // The member's own meetings: "your day", not the workspace's.
    const mine = (m: Meeting) => m.createdBy === actor.subjectId;
    // KT-2: and only those whose page they can still open.
    const readable = await filterReadable(
      bindings.pages, ctx.orgPublicId, yesterdayList.value.items.filter((m) => m.state === "ready" && mine(m)), pagePublicId, actor, requestId,
    );
    if (!readable) return unavailable(requestId);
    for (const meeting of readable.slice(0, 5)) {
      const hasNotes = meeting.notesAt !== null;
      let summary: string | null = null;
      if (hasNotes && reads < PAGE_READS_MAX - 1) {
        reads += 1;
        summary = (await notesOf(ctx, bindings.pages, meeting))?.summary ?? null;
      }
      yesterday.push({ meetingId: meetingPublicId(meeting.id), pageId: pagePublicId(meeting.pageId), title: meeting.title, summary, hasNotes });
    }

    // The next meeting with others in it, and what it decided last time.
    const upcoming = events
      .filter((e) => e.others > 0 && new Date(e.endsAt).getTime() > now.getTime())
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    let next: DayNext | null = null;
    if (upcoming[0]) {
      const event = upcoming[0];
      // The latest earlier meeting with the same title whose notes the member can read.
      const previous = recentList.value.items.filter((m) => m.notesAt !== null && sameTitle(m.title, event.title));
      let lastTime: DayNext["lastTime"] = null;
      for (const meeting of previous) {
        if (reads >= PAGE_READS_MAX) break;
        reads += 1;
        const notes = await notesOf(ctx, bindings.pages, meeting);
        if (notes) {
          lastTime = { pageId: pagePublicId(meeting.pageId), title: meeting.title, decisions: notes.decisions };
          break;
        }
      }
      next = { key: event.key, title: event.title, startsAt: event.startsAt, lastTime };
    }

    const plain = new Set(todos.value.map((t) => pagePublicId(t.id)));
    const inputs: DayInputs = {
      day,
      events,
      todos: todos.value
        .filter((t) => t.doneAt === null)
        .map((t) => ({
          id: t.id,
          text: t.text,
          late: t.dueDay < day,
          sourceTitle: t.sourceTitle,
          sourcePageId: t.sourcePageId ? pagePublicId(t.sourcePageId) : null,
        }))
        .concat(
          // KE-5: one copied there and not yet marked is among the to-dos still. A to-do keeps its id when it moves.
          (tasks ?? []).flatMap((t) => (t.due && t.due.start.slice(0, 10) <= day && !plain.has(t.id) ? [{ id: rowId(t.id), text: t.title || "Untitled", late: (t.due.end ?? t.due.start).slice(0, 10) < day, sourceTitle: t.title || null, sourcePageId: t.id }] : [])),
        ),
      yesterday,
      next,
      ...(tasks?.length ? { tasks: tasks.length } : {}),
      ...(request.calendarUnread ? { calendarUnread: true as const } : {}),
    };

    let sentences: string[] = [];
    let source: "llm" | "template" = "template";
    let writtenAt: string | null = null;
    if (prefs.value.dayBrief) {
      const brief = await currentBrief(ctx, repo, inputs, now, tz as number);
      if (!brief) return unavailable(requestId);
      ({ sentences, source, writtenAt } = brief);
    }
    const changes = prefs.value.dayBrief ? await repo.listDayChanges(orgId, actor.subjectId, day) : null;
    const targets = linkTargets(inputs);
    const data: DayResponse = {
      enabled: prefs.value.dayBrief,
      brief: prefs.value.dayBrief
        ? { sentences: sentences.map((s) => linkSentence(s, targets)), source, writtenAt: writtenAt ?? now.toISOString() }
        : null,
      changes: changes && changes.ok ? changes.value.map((c) => ({ text: c.text, at: c.createdAt.toISOString() })) : [],
      next,
      yesterday,
    };
    return successResponse(data, requestId);
  });
}

/** The stored brief if what it was written from has not changed; else a new one, stored with what changed. */
async function currentBrief(
  ctx: RouteContext,
  repo: MeetingsRepository,
  inputs: DayInputs,
  now: Date,
  tz: number,
): Promise<{ sentences: string[]; source: "llm" | "template"; writtenAt: string } | null> {
  const { orgId, actor } = ctx;
  const hash = await hashInputs(inputs);
  const stored = await repo.getDayBrief(orgId, actor.subjectId, inputs.day);
  if (!stored.ok) return null;
  // KW-4: with AI notes off, or not known to be on, the template writes the day
  // and what a model wrote is not shown. It stays for when they are on: what is
  // written meanwhile from the same day is not kept.
  const chosen = await repo.getWorkspacePrefs(orgId);
  const off = !chosen.ok || !chosen.value.aiNotes;
  if (stored.value && stored.value.inputsHash === hash) {
    if (off && stored.value.source === "llm") return { sentences: templateBrief(inputs, now, tz), source: "template", writtenAt: now.toISOString() };
    const sentences = readStoredSentences(stored.value.brief);
    if (sentences) return { sentences, source: stored.value.source, writtenAt: stored.value.writtenAt.toISOString() };
  }

  let sentences = templateBrief(inputs, now, tz);
  let source: "llm" | "template" = "template";
  // At most MODEL_WRITES_PER_DAY model briefs a member a day; after that the
  // template writes it, so a member (or a script) changing the events in a
  // loop cannot run the model without end.
  const written = await repo.countDayBriefWrites(orgId, actor.subjectId, inputs.day);
  const model = !off && written.ok && written.value < MODEL_WRITES_PER_DAY ? resolveNotesModel(ctx.env) : null;
  if (model) {
    try {
      const output = await model.write({ system: briefSystemPrompt(), template: "", user: briefUserMessage(inputs, now, tz) });
      const read = readModelBrief(output.markdown);
      if (read) {
        sentences = read;
        source = "llm";
      }
      await repo.recordUsage(orgId, {
        id: crypto.randomUUID(),
        resourceId: `day:${inputs.day}`,
        metric: MEETING_LLM_TOKENS_METRIC,
        quantity: output.inputTokens + output.outputTokens,
        // One record per model call: a day can return to inputs it had before.
        idempotencyKey: `${MEETING_LLM_TOKENS_METRIC}:day:${actor.subjectId}:${inputs.day}:${crypto.randomUUID()}`,
        metadata: { kind: "day_brief", day: inputs.day, model: output.model, inputTokens: output.inputTokens, outputTokens: output.outputTokens },
        at: now,
      });
    } catch {
      // The template stands in: a brief is never missing because the model failed.
    }
  }
  let before: DayInputs | null = null;
  try {
    before = stored.value ? (JSON.parse(stored.value.inputs) as DayInputs) : null;
  } catch {
    before = null;
  }
  const changes = describeChanges(before, inputs, tz);
  const saved = await repo.putDayBrief(
    orgId as Uuid,
    actor.subjectId,
    { day: inputs.day, inputsHash: hash, inputs: JSON.stringify(inputs), brief: JSON.stringify({ sentences }), source },
    changes,
    now,
  );
  if (!saved.ok) return null;
  return { sentences, source, writtenAt: now.toISOString() };
}
