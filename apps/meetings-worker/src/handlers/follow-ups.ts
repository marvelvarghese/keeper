// keeper-followup KX-2 (design §2): a member's draft of the message that
// follows a meeting, from any page they can open.
//
//   GET    …/follow-ups?pageId=pg_…   their draft of that page, and who was invited
//   POST   …/follow-ups               write one, in place of the one they had
//   PATCH  …/follow-ups/{id}          their changes
//   DELETE …/follow-ups/{id}
//
// Nobody else ever sees a draft, and it is no part of the page. Whether the
// member can still open the page is asked each time: a draft holds its words.
// Recipients are suggested from the member's own calendar event, and never
// put in for them (risk KX-B). Never an agent's, nor an API key's.

import type { MarkdownBlock } from "@saas/blocks/markdown";
import {
  FOLLOW_UP_ERROR_CODES,
  FOLLOW_UP_LIMITS,
  isEmailAddress,
  type FollowUpDraft,
  type FollowUpResponse,
  type FollowUpSuggestion,
  type GetFollowUpResponse,
} from "@saas/contracts/follow-ups";
import { MEETING_LLM_TOKENS_METRIC } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createFollowUpsRepository, type FollowUpRow, type FollowUpsRepository, type MeetingsRepository } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings, type MeetingRouteEnv } from "../authz.js";
import { storedCalendarEvent } from "../calendar-event.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { followUpPrompt, plainFollowUp, readFollowUp, tidySubject, type FollowUpWords } from "../follow-up/compose.js";
import { errorResponse, methodNotAllowed, successResponse, validationError } from "../http.js";
import { followUpPublicId, pagePublicId, parseFollowUpPublicId, parsePagePublicId } from "../ids.js";
import { NotesModelError, resolveNotesModel, type NotesModel } from "../llm/model.js";
import { canReadPage, readPage } from "../pages-client.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

/** A body of the longest text, every character of it escaped. */
const BODY_MAX_BYTES = FOLLOW_UP_LIMITS.body * 6 + 32 * 1024;
const NAME_MAX = 80;
const DAY_MS = 24 * 60 * 60_000;

function toPublic(d: FollowUpRow): FollowUpDraft {
  return {
    id: followUpPublicId(d.id),
    pageId: pagePublicId(d.pageId),
    to: d.recipients,
    subject: d.subject,
    body: d.body,
    source: d.source,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    expiresAt: d.expiresAt.toISOString(),
  };
}

export async function routeFollowUps(ctx: RouteContext, segments: readonly string[]): Promise<Response> {
  const { request, requestId, actor, orgId } = ctx;
  if (segments.length > 1) return notFoundResponse(requestId);
  const methods = segments.length === 0 ? ["GET", "POST"] : ["PATCH", "DELETE"];
  if (!methods.includes(request.method)) return methodNotAllowed(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, ["page.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const drafts = createFollowUpsRepository(createSqlExecutor(bindings.db));
    if (request.method === "GET") return read(ctx, bindings, repo, drafts);
    if (request.method === "POST") return write(ctx, bindings, repo, drafts);
    const id = parseFollowUpPublicId(segments[0]!);
    if (!id) return notFoundResponse(requestId);
    return request.method === "PATCH" ? change(ctx, bindings, drafts, id) : remove(ctx, drafts, id);
  });
}

/** Who was invited, for the member whose calendar event it is: the invite is theirs alone (KG-15). */
async function suggestions(ctx: RouteContext, repo: MeetingsRepository, pageId: Uuid): Promise<FollowUpSuggestion[] | null> {
  const meeting = await repo.getMeetingByPageId(ctx.orgId, pageId);
  if (!meeting.ok) return meeting.error.kind === "not_found" ? [] : null;
  if (meeting.value.createdBy !== ctx.actor.subjectId) return [];
  const event = storedCalendarEvent(meeting.value.calendarEvent);
  const own = new Set([event?.ownAddress, ctx.actor.email].map((a) => a?.trim().toLowerCase()));
  const out = new Map<string, FollowUpSuggestion>();
  for (const { name, email } of event?.attendees ?? []) {
    const address = email?.trim().toLowerCase();
    if (!isEmailAddress(address) || own.has(address) || out.has(address)) continue;
    out.set(address, { name: name?.replace(/\s+/g, " ").trim() || null, email: address });
  }
  return [...out.values()].slice(0, FOLLOW_UP_LIMITS.recipients);
}

async function read(ctx: RouteContext, bindings: MeetingRouteEnv, repo: MeetingsRepository, drafts: FollowUpsRepository): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const pageId = parsePagePublicId(new URL(ctx.request.url).searchParams.get("pageId") ?? "");
  if (!pageId) return validationError(requestId, { pageId: ["Must be a page id"] });
  if (!(await canReadPage(bindings.pages, ctx.orgPublicId, pagePublicId(pageId), actor, requestId))) return notFoundResponse(requestId);
  const [draft, people] = await Promise.all([drafts.ofPage({ orgId, userId: actor.subjectId }, pageId, new Date()), suggestions(ctx, repo, pageId)]);
  if (!people) return unavailable(requestId);
  return successResponse({ draft: draft ? toPublic(draft) : null, suggestions: people } satisfies GetFollowUpResponse, requestId);
}

async function write(ctx: RouteContext, bindings: MeetingRouteEnv, repo: MeetingsRepository, drafts: FollowUpsRepository): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readJsonObject(ctx.request, requestId, 8 * 1024);
  if (body instanceof Response) return body;
  const fields: Record<string, string[]> = {};
  const pageId = typeof body.pageId === "string" ? parsePagePublicId(body.pageId) : null;
  if (!pageId) fields.pageId = ["Must be a page id"];
  if (body.name !== undefined && (typeof body.name !== "string" || body.name.length > NAME_MAX)) fields.name = [`Must be a string of at most ${NAME_MAX} characters`];
  if (body.plain !== undefined && typeof body.plain !== "boolean") fields.plain = ["Must be a boolean"];
  if (!pageId || Object.keys(fields).length > 0) return validationError(requestId, fields);
  const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() || null : null;

  const page = await readPage(bindings.pages, ctx.orgPublicId, pagePublicId(pageId), actor, requestId);
  if (!page.ok) return page.status === 404 ? notFoundResponse(requestId) : unavailable(requestId);
  if (page.value.trashed) return notFoundResponse(requestId);
  // KW-4: with AI notes off, or not known to be on, no model reads the page.
  const chosen = await repo.getWorkspacePrefs(orgId);
  const model = body.plain === true || !chosen.ok || !chosen.value.aiNotes ? null : resolveNotesModel(ctx.env);

  let notes: string;
  try {
    notes = renderSafeMarkdown(page.value.blocks as MarkdownBlock[], { includeBlockIds: false }).trim();
  } catch {
    notes = "";
  }
  const from = { title: page.value.title, notes, name };
  const plain = plainFollowUp(from);
  if (!plain) return errorResponse(FOLLOW_UP_ERROR_CODES.NOTHING_TO_WRITE_FROM, "The page has no notes to write from", 422, requestId);
  const words = model ? await modelWords(ctx, repo, model, from) : plain;
  if (words instanceof Response) return words;

  const now = new Date();
  // Asked for again, it keeps the people the member had put in.
  const before = await drafts.ofPage({ orgId, userId: actor.subjectId }, pageId, now);
  const draft: FollowUpRow = {
    id: crypto.randomUUID(),
    orgId,
    userId: actor.subjectId,
    pageId,
    recipients: before?.recipients ?? [],
    ...words,
    source: model ? "model" : "plain",
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(now.getTime() + FOLLOW_UP_LIMITS.days * DAY_MS),
  };
  await drafts.replace(draft);
  return successResponse({ draft: toPublic(draft) } satisfies FollowUpResponse, requestId, 201);
}

async function modelWords(ctx: RouteContext, repo: MeetingsRepository, model: NotesModel, from: { title: string; notes: string; name: string | null }): Promise<FollowUpWords | Response> {
  const record = (usage: { model: string; inputTokens: number; outputTokens: number }) =>
    repo.recordUsage(ctx.orgId, {
      id: crypto.randomUUID(),
      resourceId: "follow_up",
      metric: MEETING_LLM_TOKENS_METRIC,
      quantity: usage.inputTokens + usage.outputTokens,
      idempotencyKey: `${MEETING_LLM_TOKENS_METRIC}:follow_up:${crypto.randomUUID()}`,
      // Not which page, nor a word of it: usage is read by admins.
      metadata: { kind: "follow_up", model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
      at: new Date(),
    });
  let reason = "empty_output";
  try {
    const output = await model.write(followUpPrompt(from));
    await record(output);
    const words = readFollowUp(output.markdown, from.title);
    if (words) return words;
  } catch (err) {
    const failure = err instanceof NotesModelError ? err : null;
    if (failure?.usage) await record(failure.usage);
    reason = failure?.code ?? "provider_error";
  }
  // eslint-disable-next-line no-console -- structured operational line; a code only, never a word of the page
  console.warn(JSON.stringify({ level: "warn", msg: "meetings.follow_up.failed", requestId: ctx.requestId, error: reason }));
  return errorResponse(FOLLOW_UP_ERROR_CODES.FOLLOW_UP_FAILED, "The follow-up could not be written", 502, ctx.requestId, { reason });
}

async function change(ctx: RouteContext, bindings: MeetingRouteEnv, drafts: FollowUpsRepository, id: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const fields: Record<string, string[]> = {};
  const { to, subject, body: text } = body;
  if (to !== undefined && (!Array.isArray(to) || to.length > FOLLOW_UP_LIMITS.recipients || !to.every(isEmailAddress))) {
    fields.to = [`Must be a list of at most ${FOLLOW_UP_LIMITS.recipients} email addresses`];
  }
  if (subject !== undefined && (typeof subject !== "string" || subject.length > FOLLOW_UP_LIMITS.subject)) fields.subject = [`Must be a string of at most ${FOLLOW_UP_LIMITS.subject} characters`];
  if (text !== undefined && (typeof text !== "string" || text.length > FOLLOW_UP_LIMITS.body)) fields.body = [`Must be a string of at most ${FOLLOW_UP_LIMITS.body} characters`];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const owner = { orgId, userId: actor.subjectId };
  const now = new Date();
  const found = await drafts.get(owner, id, now);
  if (!found || !(await canReadPage(bindings.pages, ctx.orgPublicId, pagePublicId(found.pageId), actor, requestId))) return notFoundResponse(requestId);
  const saved = await drafts.update(
    owner,
    id,
    {
      ...(to !== undefined ? { recipients: [...new Set(to as string[])] } : {}),
      ...(subject !== undefined ? { subject: tidySubject(subject as string) } : {}),
      // Kept as typed but for its line ends: it is the member's text now.
      ...(text !== undefined ? { body: (text as string).replace(/\r\n?/g, "\n") } : {}),
    },
    now,
  );
  return saved ? successResponse({ draft: toPublic(saved) } satisfies FollowUpResponse, requestId) : notFoundResponse(requestId);
}

/** Theirs to delete whether or not the page still opens for them. */
async function remove(ctx: RouteContext, drafts: FollowUpsRepository, id: Uuid): Promise<Response> {
  const deleted = await drafts.delete({ orgId: ctx.orgId, userId: ctx.actor.subjectId }, id);
  return deleted ? successResponse({ id: followUpPublicId(id), deleted: true }, ctx.requestId) : notFoundResponse(ctx.requestId);
}
