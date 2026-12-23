// keeper-followup KX-2 (design §2): a member's draft of the message that
// follows a meeting, from any page they can open.
//
//   GET    …/follow-ups?pageId=pg_…   their draft of that page, and who was invited
//   POST   …/follow-ups               write one, in place of the one they had
//   PATCH  …/follow-ups/{id}          their changes
//   DELETE …/follow-ups/{id}
//   POST   …/follow-ups/{id}/send     KX-3: from their own Gmail or Outlook, as they see it now
//   POST   …/follow-ups/{id}/settle   whether one whose fate is not known was sent
//
// Nobody else ever sees a draft, and it is no part of the page. Whether the
// member can still open the page is asked each time: a draft holds its words.
// Recipients are suggested from the member's own calendar event, and never
// put in for them (risk KX-B). Never an agent's, nor an API key's.
//
// Sending (design §3): nothing but the member's own press on Send calls it, with
// the version and the address they had before them. It moves the draft out of
// `draft` before the provider is asked, so a second press finds nothing to send.
// Without a clear answer it is `unknown`, and stays so until the member says.

import type { MarkdownBlock } from "@saas/blocks/markdown";
import {
  FOLLOW_UP_ERROR_CODES,
  FOLLOW_UP_LIMITS,
  isEmailAddress,
  type FollowUpDraft,
  type FollowUpResponse,
  type FollowUpSuggestion,
  type GetFollowUpResponse,
  type SendFollowUpResponse,
  type SentFollowUp,
} from "@saas/contracts/follow-ups";
import { isMailProvider, isPlainAddress, type MailNotSentReason, type MailProviderId } from "@saas/contracts/mail";
import { MEETING_LLM_TOKENS_METRIC } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createFollowUpsRepository, type FollowUpRow, type FollowUpsRepository, type MeetingsRepository } from "@saas/db/meetings";
import { AGENT_CONNECTION_HEADER } from "../agent.js";
import { isAllowed, notFoundResponse, requireBindings, type MeetingRouteEnv } from "../authz.js";
import { storedCalendarEvent } from "../calendar-event.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { followUpPrompt, plainFollowUp, readFollowUp, tidySubject, type FollowUpWords } from "../follow-up/compose.js";
import { errorResponse, methodNotAllowed, successResponse, validationError } from "../http.js";
import { followUpPublicId, pagePublicId, parseFollowUpPublicId, parsePagePublicId } from "../ids.js";
import { sendMail } from "../mail-client.js";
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
    // One that was sent is never shown as a draft.
    state: d.state === "sent" ? "unknown" : d.state,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    expiresAt: d.expiresAt.toISOString(),
  };
}

const toSent = (d: FollowUpRow): SentFollowUp => ({ id: followUpPublicId(d.id), to: d.recipients, subject: d.subject, from: d.sentFrom ?? "", provider: d.sentVia ?? "google", sentAt: (d.sentAt ?? d.updatedAt).toISOString() });

export async function routeFollowUps(ctx: RouteContext, segments: readonly string[]): Promise<Response> {
  const { request, requestId, actor, orgId } = ctx;
  // The router refuses an agent connection before this. It is asked again here: this sends mail in the member's name.
  if (actor.agent || request.headers.get(AGENT_CONNECTION_HEADER)) return notFoundResponse(requestId);
  const step = segments[1];
  if (segments.length > 2 || (step !== undefined && step !== "send" && step !== "settle")) return notFoundResponse(requestId);
  const methods = step ? ["POST"] : segments.length === 0 ? ["GET", "POST"] : ["PATCH", "DELETE"];
  if (!methods.includes(request.method)) return methodNotAllowed(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, ["page.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const drafts = createFollowUpsRepository(createSqlExecutor(bindings.db));
    if (request.method === "GET") return read(ctx, bindings, repo, drafts);
    if (request.method === "POST" && !step) return write(ctx, bindings, repo, drafts);
    const id = parseFollowUpPublicId(segments[0]!);
    if (!id) return notFoundResponse(requestId);
    if (step) return step === "send" ? send(ctx, bindings, drafts, id) : settle(ctx, bindings, drafts, id);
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
  const owner = { orgId, userId: actor.subjectId };
  const now = new Date();
  const [draft, people, sent] = await Promise.all([drafts.ofPage(owner, pageId, now), suggestions(ctx, repo, pageId), drafts.sentFrom(owner, pageId, now)]);
  if (!people) return unavailable(requestId);
  return successResponse({ draft: draft ? toPublic(draft) : null, suggestions: people, sent: sent.map(toSent) } satisfies GetFollowUpResponse, requestId);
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
  // One being sent, or that may have been, is not written over: before a model is asked for it.
  const unsettled = await drafts.ofPage({ orgId, userId: actor.subjectId }, pageId, new Date());
  if (unsettled && unsettled.state !== "draft") return notAsShown(ctx, unsettled.state);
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
    state: "draft",
    sendingAt: null,
    sentAt: null,
    sentVia: null,
    sentFrom: null,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(now.getTime() + FOLLOW_UP_LIMITS.days * DAY_MS),
  };
  if (!(await drafts.replace(draft))) return notAsShown(ctx, before?.state ?? "sending");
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
  if (saved) return successResponse({ draft: toPublic(saved) } satisfies FollowUpResponse, requestId);
  const is = await drafts.get(owner, id, now);
  return is ? notAsShown(ctx, is.state) : notFoundResponse(requestId);
}

/** It is not the draft the member had before them: changed since, being sent, or gone out. */
const notAsShown = (ctx: RouteContext, state: string) =>
  errorResponse(FOLLOW_UP_ERROR_CODES.FOLLOW_UP_NOT_AS_SHOWN, state === "draft" ? "The follow-up was changed since. Read it again" : "The follow-up is being sent, or was sent", 409, ctx.requestId, { state });

async function send(ctx: RouteContext, bindings: MeetingRouteEnv, drafts: FollowUpsRepository, id: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const body = await readJsonObject(ctx.request, requestId, 4 * 1024);
  if (body instanceof Response) return body;
  const { provider, from, updatedAt } = body;
  const seen = typeof updatedAt === "string" ? new Date(updatedAt) : null;
  const fields: Record<string, string[]> = {};
  if (!isMailProvider(provider)) fields.provider = ["Must be google or microsoft"];
  if (!isEmailAddress(from)) fields.from = ["Must be the address it is sent from"];
  if (!seen || Number.isNaN(seen.getTime())) fields.updatedAt = ["Must be the draft's updatedAt"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const owner = { orgId, userId: actor.subjectId };
  const found = await drafts.get(owner, id, new Date());
  if (!found || !(await canReadPage(bindings.pages, ctx.orgPublicId, pagePublicId(found.pageId), actor, requestId))) return notFoundResponse(requestId);
  if (found.state !== "draft" || found.updatedAt.getTime() !== seen!.getTime()) return notAsShown(ctx, found.state);
  if (found.recipients.length === 0) return validationError(requestId, { to: ["Put in who to send it to"] });
  if (!found.recipients.every(isPlainAddress)) return validationError(requestId, { to: ["An address with other than plain letters can't be sent to from here"] });
  if (!found.body.trim()) return validationError(requestId, { body: ["Is empty"] });

  if (!ctx.env.INTEGRATIONS_WORKER) return notSent(ctx, "not_connected");

  const began = await drafts.beginSend(owner, id, found.updatedAt, { via: provider as MailProviderId, from: from as string }, new Date());
  if (!began) return notAsShown(ctx, (await drafts.get(owner, id, new Date()))?.state ?? "sending");
  const result = await sendMail(ctx.env.INTEGRATIONS_WORKER, actor, requestId, {
    orgId: ctx.orgPublicId,
    provider: provider as MailProviderId,
    from: from as string,
    to: began.recipients,
    subject: began.subject,
    body: began.body,
  });
  // Without this word it is `sending` until that is too long, and `unknown` then.
  const state = result.outcome === "not_sent" ? "draft" : result.outcome;
  const ended = await drafts.endSend(owner, id, began.sendingAt!, state, new Date()).catch(() => null);
  if (result.outcome === "not_sent") return notSent(ctx, result.reason);
  const after = ended ?? { ...began, state, sentAt: new Date() };
  return successResponse((state === "sent" ? { sent: toSent(after), draft: null } : { sent: null, draft: toPublic(after) }) satisfies SendFollowUpResponse, requestId);
}

const notSent = (ctx: RouteContext, reason: MailNotSentReason) => errorResponse(FOLLOW_UP_ERROR_CODES.FOLLOW_UP_NOT_SENT, "The follow-up was not sent", 409, ctx.requestId, { reason });

/** The member looked in their Sent. */
async function settle(ctx: RouteContext, bindings: MeetingRouteEnv, drafts: FollowUpsRepository, id: Uuid): Promise<Response> {
  const body = await readJsonObject(ctx.request, ctx.requestId, 1024);
  if (body instanceof Response) return body;
  if (typeof body.sent !== "boolean") return validationError(ctx.requestId, { sent: ["Must be a boolean"] });
  const owner = { orgId: ctx.orgId, userId: ctx.actor.subjectId };
  const now = new Date();
  const found = await drafts.get(owner, id, now);
  if (!found || !(await canReadPage(bindings.pages, ctx.orgPublicId, pagePublicId(found.pageId), ctx.actor, ctx.requestId))) return notFoundResponse(ctx.requestId);
  const settled = await drafts.settle(owner, id, body.sent, now);
  if (!settled) {
    const is = await drafts.get(owner, id, now);
    return is ? notAsShown(ctx, is.state) : notFoundResponse(ctx.requestId);
  }
  return successResponse((body.sent ? { sent: toSent(settled), draft: null } : { sent: null, draft: toPublic(settled) }) satisfies SendFollowUpResponse, ctx.requestId);
}

/** Theirs to delete whether or not the page still opens for them. */
async function remove(ctx: RouteContext, drafts: FollowUpsRepository, id: Uuid): Promise<Response> {
  const deleted = await drafts.delete({ orgId: ctx.orgId, userId: ctx.actor.subjectId }, id);
  return deleted ? successResponse({ id: followUpPublicId(id), deleted: true }, ctx.requestId) : notFoundResponse(ctx.requestId);
}
