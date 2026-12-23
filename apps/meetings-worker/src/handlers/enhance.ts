// Enhance (KG-4, design §5).
//
//   POST …/meetings/{id}/enhance        write Enhanced notes into the meeting's page
//   GET  …/meetings/{id}/enhance-runs   the meeting's recent runs
//
// Enhance reads the page's content and the transcript, asks the notes model
// for notes in a fixed outline, converts its Markdown with the shared
// converter behind the same guard as MCP writes, and writes the blocks —
// under a heading "Enhanced notes", after the member's notes — through
// pages-worker as the member, attributed to meetings-worker. The member's
// notes are never rewritten: pages-worker's append only inserts (and, on a
// re-run, removes the blocks the last run wrote, found by their ids).
//
// A meeting the actor may not see answers 404 `not_found`, after the policy
// check and the page check, like every meetings route.

import { attendeeNames, storedCalendarEvent } from "../calendar-event.js";
import {
  DEFAULT_MEETING_TEMPLATE_ID,
  ENHANCE_RUNS_LIST_LIMIT,
  ENHANCED_NOTES_HEADING,
  MEETING_ERROR_CODES,
  MEETING_LLM_TOKENS_METRIC,
  TRANSCRIPT_MAX_LIMIT,
  hasTimes,
  type EnhanceMeetingResponse,
  type ListEnhanceRunsResponse,
} from "@saas/contracts/meetings";
import type { PageBlockInput } from "@saas/contracts/pages";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import type { Uuid } from "@saas/db/ids";
import { speakerLabel } from "@saas/contracts/meetings-activity";
import { createSqlExecutor } from "@saas/db/d1";
import { createSpeechRepository, type EnhanceRun, type Meeting, type MeetingsRepository } from "@saas/db/meetings";
import { eventBy, isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { assertSafeBlockTree, MCP_MAX_BLOCKS, parseSafeMarkdown, renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { enhanceRunPublicId, meetingPublicId, pagePublicId } from "../ids.js";
import { NotesModelError, resolveNotesModel, type NotesModel } from "../llm/model.js";
import { numberImages, readImages } from "../enhance/images.js";
import { greyBlocks, linkTimestamps } from "../enhance/provenance.js";
import { fillBefore } from "../fill-people.js";
import { meetingDay, tasksIn } from "./action-items.js";
import { actionItems, itemsFor, memberFirstNames } from "../enhance/todos.js";
import { buildEnhancePrompt, type TranscriptLine } from "../llm/prompt.js";
import { aboutMe, appendPageBlocks, getPageContent, fillTasks, wakeNotePosts } from "../pages-client.js";
import { toPublicEnhanceRun, toPublicMeeting } from "../present.js";
import { accessibleMeeting } from "./audio.js";
import { mayReadTranscript, turnedOff } from "../workspace-choices.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";
import { preferredTemplate } from "./prefs.js";
import { readTemplateId, resolveTemplate, unknownTemplate } from "./templates.js";

/** A run `running` for longer than this is taken as abandoned (its worker died). */
export const ENHANCE_STALE_MS = 10 * 60_000;

/** The most transcript segments one run reads (about 15 hours of speech). */
export const ENHANCE_MAX_SEGMENTS = 20_000;

/** The body is `{ confirm?: boolean, templateId?: string }`. */
const ENHANCE_BODY_MAX_BYTES = 1024;

/** Enhance runs on a finished meeting, or on one never recorded (notes only). */
const ENHANCEABLE: ReadonlySet<string> = new Set(["ready", "idle"]);

function log(level: "info" | "warn", msg: string, fields: Record<string, unknown>): void {
  // eslint-disable-next-line no-console -- structured operational line; ids and codes only, never notes or transcript
  console[level](JSON.stringify({ level, msg, ...fields }));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The hash a run records for a block it wrote: the block as pages-worker reads it back. */
export function hashBlock(block: MarkdownBlock): Promise<string> {
  return sha256Hex(JSON.stringify(block));
}

/** The heading Enhance writes above its notes. */
function headingBlock(): PageBlockInput {
  return {
    type: "heading",
    props: { level: 1 },
    content: [{ type: "text", text: ENHANCED_NOTES_HEADING, styles: {} }],
  } as PageBlockInput;
}

interface PriorSection {
  run: EnhanceRun;
  /** The prior run's blocks still on the page. */
  present: number;
  /** Some of its blocks are not as it wrote them: changed, or some (not all) removed. */
  edited: boolean;
}

/** Compare the last run's blocks with the page as it is now. */
async function inspectPrior(run: EnhanceRun, blocks: readonly MarkdownBlock[]): Promise<PriorSection> {
  const byId = new Map<string, MarkdownBlock>();
  for (const block of blocks) if (typeof block.id === "string") byId.set(block.id, block);
  let present = 0;
  let changed = false;
  for (let i = 0; i < run.blockIds.length; i++) {
    const block = byId.get(run.blockIds[i]!);
    if (!block) continue;
    present += 1;
    const recorded = run.blockHashes[i];
    if (recorded === undefined || (await hashBlock(block)) !== recorded) changed = true;
  }
  const partlyRemoved = present > 0 && present < run.blockIds.length;
  return { run, present, edited: changed || partlyRemoved };
}

export async function readTranscript(repo: MeetingsRepository, orgId: Uuid, meetingId: Uuid): Promise<TranscriptLine[] | null> {
  const lines: TranscriptLine[] = [];
  // KV-4: the speakers by name, where they have one.
  const names = await repo.listSpeakerNames(orgId, meetingId);
  if (!names.ok) return null;
  // KV-7: a text without times has none to show or to link to.
  let timed = false;
  let afterSeq: number | null = null;
  for (;;) {
    const page = await repo.listTranscript(orgId, meetingId, { limit: TRANSCRIPT_MAX_LIMIT, afterSeq });
    if (!page.ok) return null;
    timed ||= hasTimes(page.value.items);
    for (const row of page.value.items) {
      lines.push({ startMs: row.startMs, speaker: row.speaker === null ? null : speakerLabel(row.speaker, names.value), text: row.text });
    }
    if (page.value.nextAfterSeq === null || lines.length >= ENHANCE_MAX_SEGMENTS) break;
    afterSeq = page.value.nextAfterSeq;
  }
  return lines.slice(0, ENHANCE_MAX_SEGMENTS).map((line) => (timed ? line : { ...line, startMs: null }));
}

function meetingDate(meeting: Meeting): string {
  return (meeting.startedAt ?? meeting.createdAt).toISOString().slice(0, 10);
}

/** The model's Markdown as blocks, within the guard's limits less one for the heading. */
function notesBlocks(markdown: string): MarkdownBlock[] | null {
  try {
    const blocks = parseSafeMarkdown(markdown);
    assertSafeBlockTree(blocks, MCP_MAX_BLOCKS - 1);
    return blocks;
  } catch {
    return null;
  }
}

// ── POST /meetings/{id}/enhance ──────────────────────────────

export async function handleEnhanceMeeting(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request, requestId, ENHANCE_BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  if (body.confirm !== undefined && typeof body.confirm !== "boolean") {
    return validationError(requestId, { confirm: ["Must be a boolean"] });
  }
  const confirm = body.confirm === true;
  // KG-8: the template to follow; it becomes the meeting's default.
  let requestedTemplate: string | null = null;
  if (body.templateId !== undefined) {
    const read = readTemplateId(body.templateId);
    if (typeof read !== "string") return validationError(requestId, { templateId: [read.error] });
    requestedTemplate = read;
  }

  // KG-27: the member's day (theirs, YYYY-MM-DD) and the names they go by, so
  // the action items naming them become their to-dos for that day.
  const todoDay = typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : new Date().toISOString().slice(0, 10);
  const names =
    Array.isArray(body.names) && body.names.length <= 5
      ? body.names.filter((n): n is string => typeof n === "string" && n.length > 0 && n.length <= 80)
      : [];

  return enhanceMeeting(ctx, meetingId, { confirm, requestedTemplate, todoDay, names });
}

export interface EnhanceOptions {
  /** Replace the last run's notes even if they were edited. */
  confirm: boolean;
  requestedTemplate: string | null;
  /** KG-27: the member's own day, and the names they go by. */
  todoDay: string;
  names: readonly string[];
  /** KV-5: the run nobody clicked for: only the meeting's first, under this id. */
  automatic?: { runId: Uuid };
}

/**
 * One Enhance, as the actor: everything after the request is read. KV-5 runs
 * it without one (../auto-notes.ts), with the same checks on the same actor.
 */
export async function enhanceMeeting(ctx: RouteContext, meetingId: Uuid, options: EnhanceOptions): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const { confirm, requestedTemplate, todoDay, names } = options;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.enhance"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    // KW-4.
    const chosen = await repo.getWorkspacePrefs(orgId);
    if (!chosen.ok) return unavailable(requestId);
    if (!chosen.value.aiNotes) return turnedOff(requestId, "aiNotes");
    if (!mayReadTranscript(meeting, actor.subjectId)) return turnedOff(requestId, "transcriptSharing");
    if (!ENHANCEABLE.has(meeting.state)) {
      return errorResponse("conflict", "The meeting is not ready to enhance", 409, requestId, { state: meeting.state });
    }

    // The template: the one asked for, else the meeting's, else the member's
    // choice for its calendar event or their default (KG-25), else General.
    // One that is unknown here — another workspace's, deleted, made up — is a
    // 422, whether it was asked for or remembered on the meeting; a preference
    // naming a deleted template is passed over.
    const templateId =
      requestedTemplate ??
      meeting.templateId ??
      (await preferredTemplate(bindings.db, repo, orgId, meeting, actor.subjectId)) ??
      DEFAULT_MEETING_TEMPLATE_ID;
    const template = await resolveTemplate(repo, orgId, templateId);
    if (template === "unavailable") return unavailable(requestId);
    if (template === "unknown") return unknownTemplate(requestId, templateId);

    const model = resolveNotesModel(ctx.env);
    if (!model) {
      return errorResponse(
        MEETING_ERROR_CODES.LLM_NOT_CONFIGURED,
        "Enhance is not set up in this environment: the LLM key MEETINGS_LLM_API_KEY is not set",
        503,
        requestId,
      );
    }

    const pageId = pagePublicId(meeting.pageId);
    const content = await getPageContent(bindings.pages, ctx.orgPublicId, pageId, actor, requestId);
    if (!content.ok) return content.status === 404 ? notFoundResponse(requestId) : unavailable(requestId);

    const latest = await repo.getLatestSucceededEnhanceRun(orgId, meetingId);
    if (!latest.ok) return unavailable(requestId);
    const prior = latest.value ? await inspectPrior(latest.value, content.value.blocks) : null;
    // KV-4: the notes made from a transcript that is gone are all that is left
    // of it. Without them on the page, Enhance works from the member's notes.
    if (meeting.transcriptDeletedAt && prior && prior.present > 0) {
      return errorResponse(
        MEETING_ERROR_CODES.TRANSCRIPT_DELETED,
        "The transcript was deleted, so its Enhanced notes are kept as they are; delete them from the page to enhance your own notes",
        409,
        requestId,
      );
    }
    if (prior?.edited && !confirm) {
      return errorResponse(
        MEETING_ERROR_CODES.ENHANCED_NOTES_EDITED,
        "The Enhanced notes were edited since Enhance wrote them; send confirm: true to replace them",
        409,
        requestId,
        { runId: enhanceRunPublicId(prior.run.id) },
      );
    }

    // The member's notes: the page without the last run's section.
    const priorIds = new Set(prior?.run.blockIds ?? []);
    const memberBlocks = content.value.blocks.filter((block) => !(typeof block.id === "string" && priorIds.has(block.id)));
    // KV-5: the images among them, each named in the notes where it stands.
    const pictured = numberImages(memberBlocks);
    const notesMarkdown = renderSafeMarkdown(pictured.blocks, { includeBlockIds: false }).trim();

    const transcript = await readTranscript(repo, orgId, meetingId);
    if (!transcript) return unavailable(requestId);
    // KV-3: a help, not a need: without it the notes are written all the same.
    const speech = await createSpeechRepository(createSqlExecutor(bindings.db)).getSpeechSettings(orgId, meetingId);
    const about = await aboutMe(bindings.pages, ctx.orgPublicId, actor, requestId);
    const spoken = transcript.some((line) => line.text.trim().length > 0);
    if (!spoken && notesMarkdown.length === 0) {
      return errorResponse(
        MEETING_ERROR_CODES.NOTHING_TO_ENHANCE,
        "The meeting has no transcript and the page has no notes",
        422,
        requestId,
      );
    }

    // The template asked for is remembered on the meeting, so the next run
    // (and the meeting screen's picker) starts from it.
    let current = meeting;
    if (requestedTemplate !== null && requestedTemplate !== meeting.templateId) {
      const remembered = await repo.setMeetingTemplate(orgId, meetingId, requestedTemplate, new Date());
      if (!remembered.ok) return unavailable(requestId);
      current = remembered.value;
    }

    const now = new Date();
    const started = await repo.startEnhanceRun({
      id: options.automatic?.runId ?? (crypto.randomUUID() as Uuid),
      ...(options.automatic ? { firstOnly: true } : {}),
      orgId,
      meetingId,
      templateId: template.id,
      model: model.model,
      // KG-9: a run an agent starts is the agent's, as its page write is.
      actor: actor.agent?.connectionId ?? actor.subjectId,
      now,
      staleBefore: new Date(now.getTime() - ENHANCE_STALE_MS),
    });
    if (!started.ok) return unavailable(requestId);
    if (started.value.kind === "in_progress") {
      return errorResponse(MEETING_ERROR_CODES.ENHANCE_IN_PROGRESS, "Enhance is already running for this meeting", 409, requestId);
    }
    const run = started.value.run;
    const runId = run.id as Uuid;

    // Read once the run is ours, so a refused second run fetches nothing.
    const images = await readImages(bindings.pages, ctx.orgPublicId, pictured.images, actor, requestId);
    const outcome = await writeNotes(ctx, {
      repo,
      pages: bindings.pages,
      model,
      meeting,
      runId,
      pageId,
      lastLineMs: transcript.reduce<number | null>((last, line) => (line.startMs === null ? last : Math.max(last ?? 0, line.startMs)), null),
      todoDay,
      firstNames: memberFirstNames(names, actor.email),
      prompt: buildEnhancePrompt(
        {
          title: meeting.title,
          date: meetingDate(meeting),
          attendees: attendeeNames(storedCalendarEvent(meeting.calendarEvent)),
          notesMarkdown,
          transcript,
          spellings: speech.ok ? (speech.value?.keyterms ?? []) : [],
          about,
        },
        template,
        images,
      ),
      replaceBlockIds: prior && prior.present > 0 ? prior.run.blockIds : undefined,
    });

    const after = await repo.getEnhanceRun(orgId, runId);
    if (!after.ok) return unavailable(requestId);
    if (outcome !== "succeeded") {
      log("warn", "meetings.enhance.failed", {
        meetingId: meetingPublicId(meetingId),
        runId: enhanceRunPublicId(runId),
        error: after.value.error,
      });
      return errorResponse(MEETING_ERROR_CODES.ENHANCE_FAILED, "Enhance could not write the notes", 502, requestId, {
        run: toPublicEnhanceRun(after.value),
      });
    }
    const data: EnhanceMeetingResponse = { run: toPublicEnhanceRun(after.value), meeting: toPublicMeeting(current, ctx.actor.subjectId) };
    return successResponse(data, requestId);
  });
}

interface WriteNotesInput {
  repo: MeetingsRepository;
  pages: Fetcher;
  model: NotesModel;
  meeting: Meeting;
  runId: Uuid;
  pageId: string;
  prompt: ReturnType<typeof buildEnhancePrompt>;
  /** The last run's blocks, replaced in the same write when any is still on the page. */
  replaceBlockIds: string[] | undefined;
  /** KG-26: when the last transcript line starts, for checking the times the notes cite. */
  lastLineMs: number | null;
  /** KG-27: the member's day, and the first names their action items are found by. */
  todoDay: string;
  firstNames: string[];
}

/** Call the model and write the notes; the run ends `succeeded` or `failed`. */
async function writeNotes(ctx: RouteContext, input: WriteNotesInput): Promise<"succeeded" | "failed"> {
  const { repo, runId } = input;
  const { orgId, requestId, actor } = ctx;
  const fail = async (error: string, usage?: { model: string; inputTokens: number; outputTokens: number } | null) => {
    await repo.failEnhanceRun({
      orgId,
      runId,
      error,
      ...(usage ? { model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
      now: new Date(),
    });
    return "failed" as const;
  };

  let output;
  try {
    output = await input.model.write(input.prompt);
  } catch (err) {
    if (err instanceof NotesModelError) return fail(err.runError, err.usage);
    return fail("provider_error");
  }
  const usage = { model: output.model, inputTokens: output.inputTokens, outputTokens: output.outputTokens };

  const blocks = notesBlocks(linkTimestamps(output.markdown, input.lastLineMs));
  if (!blocks) return fail("output_invalid", usage);
  if (blocks.length === 0) return fail("empty_output", usage);

  const written = await appendPageBlocks(input.pages, ctx.orgPublicId, input.pageId, actor, requestId, {
    blocks: [headingBlock(), ...(greyBlocks(blocks) as PageBlockInput[])],
    ...(input.replaceBlockIds ? { replaceBlockIds: input.replaceBlockIds } : {}),
  });
  if (!written.ok) return fail("page_write_failed", usage);
  const blockIds = written.value.blockIds;

  // The blocks as pages-worker stored them, so a later run can tell whether
  // the member changed them. A failed read records no hashes: the next run
  // then asks before replacing them.
  const stored = await getPageContent(input.pages, ctx.orgPublicId, input.pageId, actor, requestId);
  const blockHashes: string[] = [];
  if (stored.ok) {
    const byId = new Map(stored.value.blocks.map((block) => [block.id, block]));
    for (const id of blockIds) {
      const block = byId.get(id);
      if (!block) break;
      blockHashes.push(await hashBlock(block));
    }
  }

  const runPublicId = enhanceRunPublicId(runId);
  const meetingId = meetingPublicId(input.meeting.id);
  const succeeded = await repo.succeedEnhanceRun({
    orgId,
    meetingId: input.meeting.id as Uuid,
    runId,
    model: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    pageVersion: written.value.versionId ?? null,
    blockIds,
    blockHashes: blockHashes.length === blockIds.length ? blockHashes : [],
    now: new Date(),
    usage: {
      id: crypto.randomUUID(),
      metric: MEETING_LLM_TOKENS_METRIC,
      quantity: usage.inputTokens + usage.outputTokens,
      idempotencyKey: `${MEETING_LLM_TOKENS_METRIC}:${runPublicId}`,
      resourceId: meetingId,
      metadata: {
        meetingId,
        runId: runPublicId,
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      },
    },
    by: eventBy(ctx),
  });
  if (!succeeded.ok || !succeeded.value.finished) return fail("provider_error", usage);
  // KX-6: a wake that is lost is made again by the sweeper.
  if (succeeded.value.posts) await wakeNotePosts(input.pages, ctx.orgPublicId, requestId);
  // KG-27: the action items naming the member become their to-dos, once per
  // meeting and text. A failure here costs the to-dos, never the notes.
  // KE-4: with a Tasks database they are its rows instead; the list is for those without.
  const me = input.meeting.recordedBy === actor.subjectId;
  const tasks = actor.agent ? [] : tasksIn(output.markdown, meetingDay(input.meeting), input.firstNames, me);
  if (tasks.some((t) => t.mine)) {
    await fillBefore(ctx.env, input.meeting, new Date());
    const filled = await fillTasks(input.pages, ctx.orgPublicId, actor, requestId, { meetingPageId: input.pageId, items: tasks, add: "mine" });
    if (filled.ok && filled.value.place) {
      log("info", "meetings.enhance.succeeded", { meetingId, runId: runPublicId, blocks: blockIds.length, tasks: tasks.filter((t) => t.mine).length });
      return "succeeded";
    }
  }
  const mine = itemsFor(actionItems(output.markdown), input.firstNames, me);
  const added = await repo.addTodos(
    orgId,
    actor.subjectId,
    mine.map((item) => ({
      id: crypto.randomUUID() as Uuid,
      text: item.task,
      dueDay: input.todoDay,
      origin: "enhance" as const,
      meetingId: input.meeting.id as Uuid,
      sourcePageId: input.meeting.pageId,
      sourceTitle: input.meeting.title,
      sourceMs: item.ms,
    })),
    new Date(),
  );
  log("info", "meetings.enhance.succeeded", {
    meetingId,
    runId: runPublicId,
    blocks: blockIds.length,
    todos: added.ok ? added.value.length : -1,
  });
  return "succeeded";
}

// ── GET /meetings/{id}/enhance-runs ──────────────────────────

export async function handleListEnhanceRuns(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "read");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const runs = await repo.listEnhanceRuns(orgId, meetingId, ENHANCE_RUNS_LIST_LIMIT);
    if (!runs.ok) return unavailable(requestId);
    const data: ListEnhanceRunsResponse = { runs: runs.value.map(toPublicEnhanceRun) };
    return successResponse(data, requestId);
  });
}
