// Prompts members save for the chat (keeper-chat KH-5).
//
//   GET    …/chat-prompts        the built-in ones, the member's own, the workspace's
//   POST   …/chat-prompts        { name, text, scope?, shared? }
//   PATCH  …/chat-prompts/{id}   { name?, text?, scope? }
//   DELETE …/chat-prompts/{id}
//
// A member's own is theirs alone: to anyone else it does not exist. One shared
// with the workspace is read by its members and written by its admins, by the
// right that manages meeting templates. To change a built-in one, or a shared
// one that is not theirs to change, a member saves a copy.

import {
  CHAT_ERROR_CODES,
  CHAT_PROMPT_NAME_MAX_LENGTH,
  CHAT_PROMPTS_MAX,
  CHAT_TEXT_MAX_LENGTH,
  type ChatPromptResponse,
  type ChatPromptScope,
  type ListChatPromptsResponse,
  type PublicChatPrompt,
} from "@saas/contracts/chat";
import { createSqlExecutor } from "@saas/db/d1";
import { asUuid } from "@saas/db/ids";
import { createChatPromptsRepository, type ChatPrompt } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { BUILTIN_PROMPTS } from "../chat/prompts.js";
import { errorResponse, methodNotAllowed, notFound, successResponse, validationError } from "../http.js";
import { chatPromptPublicId, parseChatPromptPublicId } from "../ids.js";
import { readJsonObject, unavailable, type RouteContext } from "./meetings.js";

const BODY_MAX_BYTES = 64 * 1024;

function toPublic(row: ChatPrompt): PublicChatPrompt {
  return { id: chatPromptPublicId(row.id), name: row.name, text: row.body, scope: row.scope === "page" ? "page" : "all", kind: row.userId === null ? "workspace" : "own" };
}

/** What the request says of a prompt; `whole` when it makes one. */
function readPrompt(body: Record<string, unknown>, whole: boolean): { name?: string; body?: string; scope?: ChatPromptScope } | Record<"fields", Record<string, string[]>> {
  const fields: Record<string, string[]> = {};
  const read = (key: "name" | "text", max: number, clean: (raw: string) => string): string | undefined => {
    const raw = body[key];
    if (raw === undefined && !whole) return undefined;
    const text = typeof raw === "string" ? clean(raw) : "";
    if (text.length === 0 || text.length > max) fields[key] = [`Must be 1 to ${max} characters`];
    return text;
  };
  const name = read("name", CHAT_PROMPT_NAME_MAX_LENGTH, (raw) => raw.replace(/\s+/g, " ").trim());
  const text = read("text", CHAT_TEXT_MAX_LENGTH, (raw) => raw.trim());
  const scope = body.scope;
  if (scope !== undefined && scope !== "page" && scope !== "all") fields.scope = ["Must be page or all"];
  if (Object.keys(fields).length > 0) return { fields };
  return { ...(name !== undefined ? { name } : {}), ...(text !== undefined ? { body: text } : {}), ...(scope !== undefined ? { scope: scope as ChatPromptScope } : {}) };
}

/** `…/chat-prompts` and what is under it. */
export async function routeChatPrompts(ctx: RouteContext, segments: string[]): Promise<Response> {
  const { request, requestId, orgId, actor } = ctx;
  if (segments.length > 1) return notFound(requestId, new URL(request.url).pathname);
  if (!(segments.length === 0 ? ["GET", "POST"] : ["PATCH", "DELETE"]).includes(request.method)) return methodNotAllowed(requestId);
  // The chat is for people (an agent is stopped by the router).
  if (actor.subjectType !== "user") return notFoundResponse(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["page.read", "meeting.read"], requestId))) return notFoundResponse(requestId);
  const mayShare = (): Promise<boolean> => isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId);
  const executor = createSqlExecutor(bindings.db);
  const prompts = createChatPromptsRepository(executor);
  try {
    if (request.method === "GET") {
      const [listed, canShare] = await Promise.all([prompts.list(orgId, actor.subjectId), mayShare()]);
      if (!listed.ok) return unavailable(requestId);
      const data: ListChatPromptsResponse = { prompts: [...BUILTIN_PROMPTS.map((p) => ({ ...p, kind: "builtin" as const })), ...listed.value.map(toPublic)], canShare };
      return successResponse(data, requestId);
    }

    if (request.method === "POST") {
      const body = await readJsonObject(request, requestId, BODY_MAX_BYTES);
      if (body instanceof Response) return body;
      const read = readPrompt(body, true);
      const shared = body.shared ?? false;
      if ("fields" in read || typeof shared !== "boolean") return validationError(requestId, "fields" in read ? read.fields : { shared: ["Must be true or false"] });
      if (shared && !(await mayShare())) return errorResponse("forbidden", "Only an admin shares a prompt with the workspace", 403, requestId);
      const made = await prompts.create(
        { orgId, userId: shared ? null : actor.subjectId },
        { id: asUuid(crypto.randomUUID()), name: read.name!, body: read.body!, scope: read.scope ?? "all", by: actor.subjectId, max: CHAT_PROMPTS_MAX },
        new Date(),
      );
      if (!made.ok) return unavailable(requestId);
      if (!made.value) return errorResponse(CHAT_ERROR_CODES.PROMPT_LIMIT_REACHED, `At most ${CHAT_PROMPTS_MAX} prompts can be saved; delete one first`, 422, requestId, { max: CHAT_PROMPTS_MAX });
      return successResponse({ prompt: toPublic(made.value) } satisfies ChatPromptResponse, requestId, 201);
    }

    const id = parseChatPromptPublicId(segments[0]!);
    if (!id) return notFoundResponse(requestId);
    const found = await prompts.get(orgId, actor.subjectId, id);
    if (!found.ok) return found.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    const owner = { orgId, userId: found.value.userId };
    if (owner.userId === null && !(await mayShare())) return errorResponse("forbidden", "Only an admin changes the workspace's prompts", 403, requestId);
    if (request.method === "DELETE") {
      const removed = await prompts.remove(owner, id);
      if (!removed.ok) return unavailable(requestId);
      return removed.value ? successResponse({ deleted: true }, requestId) : notFoundResponse(requestId);
    }
    const body = await readJsonObject(request, requestId, BODY_MAX_BYTES);
    if (body instanceof Response) return body;
    const read = readPrompt(body, false);
    if ("fields" in read) return validationError(requestId, read.fields);
    const changed = await prompts.update(owner, id, read, new Date());
    if (!changed.ok) return changed.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    return successResponse({ prompt: toPublic(changed.value) } satisfies ChatPromptResponse, requestId);
  } finally {
    await executor.dispose();
  }
}
