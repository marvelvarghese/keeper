// The chat's routes (keeper-chat KH-1; the list is in @saas/contracts/chat). A
// conversation is one member's: someone else's, an agent's or an API key's
// request for it answers 404, the same as one that does not exist. The answer
// itself is run by the conversation's Durable Object (src/chat/conversation.ts).

import { aboutMe } from "../pages-client.js";
import {
  CHAT_DEPTHS,
  CHAT_ERROR_CODES,
  CHAT_LIVE_PROTOCOL,
  CHAT_TEXT_MAX_LENGTH,
  CHAT_TITLE_MAX_LENGTH,
  parseChatScope,
  type ChatDepth,
  type ChatPart,
  type ChatProposalOutcome,
  type ChatProposalPart,
  type ChatProposalResponse,
  type ChatResponse,
  type ChatScope,
  type GetChatResponse,
  type ListChatsResponse,
  type PublicChat,
  type PublicChatMessage,
  type SendChatMessageResponse,
  type StopChatResponse,
} from "@saas/contracts/chat";
import { createSqlExecutor } from "@saas/db/d1";
import { asUuid, type Uuid } from "@saas/db/ids";
import { createChatRepository, createMeetingSearch, createMeetingsRepository, type ChatRepository, type Conversation, type ConversationMessage, type ConversationOwner } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings, type MeetingRouteEnv } from "../authz.js";
import { CONVERSATION_HOST, HISTORY_MESSAGES, historyMessages, type StartRun } from "../chat/conversation.js";
import { resolveChatModel } from "../chat/model.js";
import { applyProposal, undoProposal } from "../chat/proposals.js";
import { parseScript } from "../chat/script.js";
import { errorResponse, methodNotAllowed, notFound, successResponse, validationError } from "../http.js";
import { readablePageIds } from "../pages-client.js";
import { chatMessagePublicId, chatPublicId, meetingPublicId, parsePagePublicId, parseChatMessagePublicId, parseChatPublicId } from "../ids.js";
import { encodeTimeCursor, parseListParams } from "../pagination.js";
import { mayReadTranscript, turnedOff } from "../workspace-choices.js";
import { readJsonObject, unavailable, type RouteContext } from "./meetings.js";

const BODY_MAX_BYTES = 64 * 1024;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Messages a conversation opens with: the latest. */
const MESSAGES_SHOWN = 200;

function toPublicChat(chat: Conversation): PublicChat {
  return {
    id: chatPublicId(chat.id),
    title: chat.title,
    scope: chat.scope as ChatScope,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
  };
}

function toPublicMessage(message: ConversationMessage): PublicChatMessage {
  return {
    id: chatMessagePublicId(message.id),
    seq: message.seq,
    role: message.role,
    parts: message.parts as ChatPart[],
    status: message.status as PublicChatMessage["status"],
    error: message.error as PublicChatMessage["error"],
    tokens: message.tokens,
    createdAt: message.createdAt.toISOString(),
  };
}

interface ChatContext extends RouteContext {
  bindings: MeetingRouteEnv;
  owner: ConversationOwner;
  chats: ChatRepository;
}

/** `…/chats` and everything under it. */
export async function routeChats(ctx: RouteContext, segments: string[]): Promise<Response> {
  const { request, requestId, actor } = ctx;
  const [id, action] = segments;
  const methods: Record<string, (chat: ChatContext, id: Uuid) => Promise<Response>> | null =
    id === undefined
      ? { GET: listChats, POST: createChat }
      : segments.length === 1
        ? { GET: getChat, PATCH: updateChat, DELETE: deleteChat }
        : segments.length === 6 && action === "messages" && segments[3] === "proposals" && (segments[5] === "apply" || segments[5] === "undo")
          ? { POST: (chat, chatId) => decide(chat, chatId, segments[2]!, segments[4]!, segments[5] as "apply" | "undo") }
        : segments.length > 2
          ? null
          : action === "messages"
            ? { POST: sendMessage }
            : action === "stop"
              ? { POST: stopChat }
              : action === "live"
                ? { GET: openLive }
                : null;
  if (!methods) return notFound(requestId, new URL(request.url).pathname);
  const handler = Object.hasOwn(methods, request.method) ? methods[request.method] : undefined;
  if (!handler) return methodNotAllowed(requestId);
  // A person's own: an agent is stopped by the router, a key here.
  if (actor.subjectType !== "user") return notFoundResponse(requestId);
  const chatId = id === undefined ? null : parseChatPublicId(id);
  if (id !== undefined && !chatId) return notFoundResponse(requestId);

  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, ctx.orgId, ["page.read", "meeting.read"], requestId))) return notFoundResponse(requestId);
  const executor = createSqlExecutor(bindings.db);
  try {
    const chat: ChatContext = { ...ctx, bindings, owner: { orgId: ctx.orgId, userId: actor.subjectId }, chats: createChatRepository(executor) };
    return await handler(chat, chatId as Uuid);
  } catch {
    return unavailable(requestId);
  } finally {
    await executor.dispose();
  }
}

function failure(ctx: ChatContext, error: { kind: string }): Response {
  if (error.kind === "not_found") return notFoundResponse(ctx.requestId);
  if (error.kind === "conflict") return errorResponse(CHAT_ERROR_CODES.CHAT_BUSY, "The last question is still being answered", 409, ctx.requestId);
  return unavailable(ctx.requestId);
}

function conversation(ctx: ChatContext, id: Uuid): DurableObjectStub | null {
  const objects = ctx.env.CONVERSATION;
  return objects ? objects.get(objects.idFromName(id)) : null;
}

async function readChange(ctx: ChatContext): Promise<{ title?: string; scope?: ChatScope } | Response> {
  const body = await readJsonObject(ctx.request, ctx.requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const fields: Record<string, string[]> = {};
  const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : undefined;
  if (body.title !== undefined && (title === undefined || title.length > CHAT_TITLE_MAX_LENGTH)) {
    fields.title = [`Must be at most ${CHAT_TITLE_MAX_LENGTH} characters`];
  }
  const scope = body.scope === undefined ? undefined : parseChatScope(body.scope);
  if (scope === null) fields.scope = ["Must be everything, a page or a teamspace"];
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);
  return { ...(title !== undefined ? { title } : {}), ...(scope ? { scope } : {}) };
}

async function listChats(ctx: ChatContext): Promise<Response> {
  const params = parseListParams(new URL(ctx.request.url));
  if (!params.ok) return validationError(ctx.requestId, { [params.field]: [params.reason] });
  const listed = await ctx.chats.list(ctx.owner, params.value.limit, params.value.cursor);
  if (!listed.ok) return failure(ctx, listed.error);
  const { items, more } = listed.value;
  const last = items[items.length - 1];
  const data: ListChatsResponse = {
    chats: items.map(toPublicChat),
    nextCursor: more && last ? encodeTimeCursor(last.updatedAt.toISOString(), last.id) : null,
  };
  return successResponse(data, ctx.requestId);
}

async function createChat(ctx: ChatContext): Promise<Response> {
  const change = await readChange(ctx);
  if (change instanceof Response) return change;
  const created = await ctx.chats.create(
    ctx.owner,
    { id: asUuid(crypto.randomUUID()), title: change.title ?? "", scope: change.scope ?? { kind: "all" } },
    new Date(),
  );
  if (!created.ok) return failure(ctx, created.error);
  const data: ChatResponse = { chat: toPublicChat(created.value) };
  return successResponse(data, ctx.requestId, 201);
}

async function getChat(ctx: ChatContext, id: Uuid): Promise<Response> {
  const found = await ctx.chats.get(ctx.owner, id);
  if (!found.ok) return failure(ctx, found.error);
  const messages = await ctx.chats.messages(ctx.owner, id, MESSAGES_SHOWN);
  if (!messages.ok) return failure(ctx, messages.error);
  const data: GetChatResponse = { chat: toPublicChat(found.value), messages: messages.value.map(toPublicMessage) };
  return successResponse(data, ctx.requestId);
}

async function updateChat(ctx: ChatContext, id: Uuid): Promise<Response> {
  const change = await readChange(ctx);
  if (change instanceof Response) return change;
  const updated = await ctx.chats.update(ctx.owner, id, change);
  if (!updated.ok) return failure(ctx, updated.error);
  const data: ChatResponse = { chat: toPublicChat(updated.value) };
  return successResponse(data, ctx.requestId);
}

async function deleteChat(ctx: ChatContext, id: Uuid): Promise<Response> {
  const removed = await ctx.chats.remove(ctx.owner, id);
  if (!removed.ok) return failure(ctx, removed.error);
  if (!removed.value) return notFoundResponse(ctx.requestId);
  // Its answer, if one was running, has nowhere to go: best effort, since a run
  // whose rows are gone ends by itself.
  await conversation(ctx, id)?.fetch(`${CONVERSATION_HOST}/forget`, { method: "POST" }).catch(() => undefined);
  return successResponse({ deleted: true }, ctx.requestId);
}

async function sendMessage(ctx: ChatContext, id: Uuid): Promise<Response> {
  const { requestId } = ctx;
  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const fields: Record<string, string[]> = {};
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text.length === 0 || text.length > CHAT_TEXT_MAX_LENGTH) fields.text = [`Must be 1 to ${CHAT_TEXT_MAX_LENGTH} characters`];
  const scope = body.scope === undefined ? undefined : parseChatScope(body.scope);
  if (scope === null) fields.scope = ["Must be everything, a page or a teamspace"];
  if (body.day !== undefined && (typeof body.day !== "string" || !DAY_RE.test(body.day))) fields.day = ["Must be YYYY-MM-DD, the member's own day"];
  if (body.depth !== undefined && !(CHAT_DEPTHS as readonly unknown[]).includes(body.depth)) fields.depth = [`Must be ${CHAT_DEPTHS.join(" or ")}`];
  let script: ReturnType<typeof parseScript> = null;
  if (body.script !== undefined) {
    script = ctx.env.ENVIRONMENT === "prod" ? null : parseScript(body.script);
    if (!script) fields.script = ["Not a script this environment runs"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  const object = conversation(ctx, id);
  if (!object) return unavailable(requestId);
  const mine = await ctx.chats.get(ctx.owner, id);
  if (!mine.ok) return failure(ctx, mine.error);
  // KW-4: asked before the model is looked for, so the reason given is the workspace's own.
  const chosen = await createMeetingsRepository(createSqlExecutor(ctx.bindings.db)).getWorkspacePrefs(ctx.orgId);
  if (!chosen.ok) return unavailable(requestId);
  if (!chosen.value.aiChat) return turnedOff(requestId, "aiChat");
  if (!script && !resolveChatModel(ctx.env)) {
    return errorResponse(CHAT_ERROR_CODES.LLM_NOT_CONFIGURED, "The chat is not set up in this environment: the LLM key MEETINGS_LLM_API_KEY is not set", 503, requestId);
  }

  const now = new Date();
  const answerId = asUuid(crypto.randomUUID());
  const asked = await ctx.chats.ask(
    ctx.owner,
    id,
    {
      questionId: asUuid(crypto.randomUUID()),
      answerId,
      parts: [{ type: "text", text }],
      title: titleOf(text),
      ...(scope ? { scope } : {}),
    },
    now,
  );
  if (!asked.ok) return failure(ctx, asked.error);
  const [question, answer] = asked.value.map(toPublicMessage) as [PublicChatMessage, PublicChatMessage];

  // From here an answer is running: if its run cannot start, it has failed.
  const started = await (async (): Promise<boolean> => {
    const [history, names] = await Promise.all([ctx.chats.messages(ctx.owner, id, HISTORY_MESSAGES + 1), ctx.chats.memberNames(ctx.orgId, [ctx.owner.userId])]);
    if (!history.ok) return false;
    const over = scope ?? (mine.value.scope as ChatScope);
    const [live, about] = await Promise.all([liveMeeting(ctx, over), ctx.env.PAGES_WORKER ? aboutMe(ctx.env.PAGES_WORKER, ctx.orgPublicId, ctx.actor, requestId) : null]);
    const run: StartRun = {
      orgId: ctx.orgId,
      orgPublicId: ctx.orgPublicId,
      conversationId: id,
      actor: ctx.actor,
      requestId,
      answer,
      answerId,
      history: historyMessages(history.value),
      memberName: names.ok ? (names.value.get(ctx.owner.userId) ?? null) : null,
      day: typeof body.day === "string" ? body.day : now.toISOString().slice(0, 10),
      scope: over,
      ...(live ? { liveMeetingId: live } : {}),
      depth: chosen.value.chatDepth ?? (body.depth as ChatDepth | undefined) ?? "fast",
      question: text,
      ...(about ? { about } : {}),
      ...(script ? { script } : {}),
    };
    const response = await object.fetch(`${CONVERSATION_HOST}/start`, { method: "POST", body: JSON.stringify(run) });
    return response.ok;
  })().catch(() => false);
  if (!started) {
    await ctx.chats.finish(ctx.orgId, answerId, { parts: [], status: "failed", error: "interrupted", tokens: 0 }, new Date());
    return unavailable(requestId);
  }
  const data: SendChatMessageResponse = { question, answer };
  return successResponse(data, requestId, 202);
}

/**
 * KH-6: the meeting being recorded on the page asked about, when the member may
 * read what is said in it. It only helps the answer: not known is none.
 */
async function liveMeeting(ctx: ChatContext, scope: ChatScope): Promise<string | null> {
  const pageId = scope.kind === "page" ? parsePagePublicId(scope.pageId) : null;
  if (scope.kind !== "page" || !pageId || !ctx.env.PAGES_WORKER) return null;
  const found = await createMeetingSearch(createSqlExecutor(ctx.bindings.db)).recordingOnPage(ctx.orgId, pageId);
  if (!found.ok || !found.value || !mayReadTranscript(found.value, ctx.owner.userId)) return null;
  const open = await readablePageIds(ctx.env.PAGES_WORKER, ctx.orgPublicId, [scope.pageId], ctx.actor, ctx.requestId);
  return open?.has(scope.pageId) ? meetingPublicId(found.value.meetingId) : null;
}

function titleOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 80 ? line : `${[...line].slice(0, 79).join("").trimEnd()}…`;
}

const DECIDE_ATTEMPTS = 3;

/**
 * KH-4: the member applies what an answer proposed, or undoes it. What to write
 * is read from the answer as it was kept, never from the request.
 */
async function decide(ctx: ChatContext, id: Uuid, messagePublic: string, proposalId: string, what: "apply" | "undo"): Promise<Response> {
  const { env, requestId, owner, chats } = ctx;
  const messageId = parseChatMessagePublicId(messagePublic);
  const pages = env.PAGES_WORKER;
  if (!messageId) return notFoundResponse(requestId);
  if (!pages) return unavailable(requestId);
  const answer = (outcome: ChatProposalOutcome, message: ConversationMessage) => successResponse({ outcome, message: toPublicMessage(message) } satisfies ChatProposalResponse, requestId);
  const find = (message: ConversationMessage) => (message.parts as ChatPart[]).find((part): part is ChatProposalPart => part.type === "proposal" && part.id === proposalId);

  const read = await chats.message(owner, id, messageId);
  if (!read.ok) return failure(ctx, read.error);
  const part = find(read.value);
  // An answer being written has none kept yet.
  if (!part) return notFoundResponse(requestId);
  if (part.state === (what === "apply" ? "applied" : "undone")) return answer("done", read.value);
  if (part.state !== (what === "apply" ? "open" : "applied")) return answer("gone", read.value);

  const run = what === "apply" ? applyProposal : undoProposal;
  const result = await run(
    {
      pages,
      orgPublicId: ctx.orgPublicId,
      actor: ctx.actor,
      requestId,
      names: async (ids) => {
        const names = await chats.memberNames(ctx.orgId, ids);
        return names.ok ? names.value : null;
      },
    },
    part,
  );
  if (!result) return unavailable(requestId);
  // Another proposal of this answer, or this one in another tab, may be decided at the same time.
  let message = read.value;
  for (let attempt = 0; attempt < DECIDE_ATTEMPTS; attempt += 1) {
    const now = find(message);
    if (!now) return notFoundResponse(requestId);
    const over = now.state !== part.state;
    // Decided meanwhile. Only the one that wrote knows how to undo it.
    if (over && !(now.state === result.part.state && result.part.undo && !now.undo)) return answer(now.state === result.part.state ? "done" : result.outcome, message);
    const parts = (message.parts as ChatPart[]).map((p) => (p === now ? result.part : p));
    if (JSON.stringify(parts) === JSON.stringify(message.parts)) return answer(result.outcome, message);
    const saved = await chats.swapParts(owner, message, message.parts, parts);
    if (saved.ok && saved.value) return answer(result.outcome, { ...message, parts });
    const again = await chats.message(owner, id, messageId);
    if (!again.ok) return failure(ctx, again.error);
    message = again.value;
  }
  return unavailable(requestId);
}

async function stopChat(ctx: ChatContext, id: Uuid): Promise<Response> {
  const mine = await ctx.chats.get(ctx.owner, id);
  if (!mine.ok) return failure(ctx, mine.error);
  const response = await conversation(ctx, id)?.fetch(`${CONVERSATION_HOST}/stop`, { method: "POST" });
  if (!response?.ok) return unavailable(ctx.requestId);
  let data = (await response.json()) as StopChatResponse;
  if (!data.stopped) {
    // An answer with no run behind it would hold the conversation until the sweeper's turn.
    const ended = await ctx.chats.stopRunning(ctx.owner, id);
    if (!ended.ok) return failure(ctx, ended.error);
    data = { stopped: ended.value };
  }
  return successResponse(data, ctx.requestId);
}

async function openLive(ctx: ChatContext, id: Uuid): Promise<Response> {
  const { request, requestId } = ctx;
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse("upgrade_required", "This route takes a WebSocket upgrade", 426, requestId);
  }
  const mine = await ctx.chats.get(ctx.owner, id);
  if (!mine.ok) return failure(ctx, mine.error);
  const object = conversation(ctx, id);
  if (!object) return unavailable(requestId);
  const headers = new Headers({ upgrade: "websocket" });
  const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  if (offered.includes(CHAT_LIVE_PROTOCOL)) headers.set("sec-websocket-protocol", CHAT_LIVE_PROTOCOL);
  return object.fetch(new Request(`${CONVERSATION_HOST}/live`, { method: "GET", headers }));
}
