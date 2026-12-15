import type { CreateTodoRequest, ListTodosResponse, PublicTodo, TodoResponse, UpdateTodoRequest } from "@saas/contracts/meetings";
import type { Todo } from "@saas/db/meetings";
import { asUuid, type Uuid } from "@saas/db/ids";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { meetingPublicId, pagePublicId, todoPublicId } from "../ids.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

// KG-27: a member's own to-dos. Each member reads and writes only theirs;
// an agent connection gets 404 (the router checks).

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TEXT_MAX = 500;
const BODY_MAX_BYTES = 4096;

export function toPublicTodo(todo: Todo): PublicTodo {
  return {
    id: todoPublicId(todo.id),
    text: todo.text,
    origin: todo.origin,
    source:
      todo.meetingId && todo.sourcePageId
        ? {
            meetingId: meetingPublicId(todo.meetingId),
            pageId: pagePublicId(todo.sourcePageId),
            title: todo.sourceTitle ?? "",
            ms: todo.sourceMs,
          }
        : null,
    dueDay: todo.dueDay,
    doneAt: todo.doneAt ? todo.doneAt.toISOString() : null,
    createdAt: todo.createdAt.toISOString(),
  };
}

function isDay(value: unknown): value is string {
  return typeof value === "string" && DAY_RE.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
}

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > 0 && text.length <= TEXT_MAX ? text : null;
}

export async function handleListTodos(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const url = new URL(ctx.request.url);
  const day = url.searchParams.get("day");
  if (!isDay(day)) return validationError(requestId, { day: ["Must be YYYY-MM-DD, the member's own day"] });
  // The member's day starts at their local midnight: the offset (minutes east
  // of UTC) says when, so "done today" means today where they are.
  const tz = Number(url.searchParams.get("tz") ?? "0");
  if (!Number.isInteger(tz) || Math.abs(tz) > 14 * 60) return validationError(requestId, { tz: ["Must be minutes east of UTC"] });
  const since = new Date(new Date(`${day}T00:00:00Z`).getTime() - tz * 60_000);
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const listed = await repo.listTodos(orgId, actor.subjectId, day, since);
    if (!listed.ok) return unavailable(requestId);
    const data: ListTodosResponse = { todos: listed.value.map(toPublicTodo) };
    return successResponse(data, requestId);
  });
}

export async function handleCreateTodo(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const request = body as Partial<CreateTodoRequest>;
  const text = readText(request.text);
  const fields: Record<string, string[]> = {};
  if (!text) fields.text = [`Must be 1 to ${TEXT_MAX} characters`];
  if (!isDay(request.dueDay)) fields.dueDay = ["Must be YYYY-MM-DD"];
  if (Object.keys(fields).length > 0 || !text) return validationError(requestId, fields);
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const added = await repo.addTodos(
      orgId,
      actor.subjectId,
      [{ id: asUuid(crypto.randomUUID()), text, dueDay: request.dueDay as string, origin: "member" }],
      new Date(),
    );
    if (!added.ok || !added.value[0]) return unavailable(requestId);
    const data: TodoResponse = { todo: toPublicTodo(added.value[0]) };
    return successResponse(data, requestId, 201);
  });
}

export async function handleUpdateTodo(ctx: RouteContext, id: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const request = body as Partial<UpdateTodoRequest>;
  const fields: Record<string, string[]> = {};
  const text = request.text === undefined ? undefined : readText(request.text);
  if (text === null) fields.text = [`Must be 1 to ${TEXT_MAX} characters`];
  if (request.dueDay !== undefined && !isDay(request.dueDay)) fields.dueDay = ["Must be YYYY-MM-DD"];
  if (request.done !== undefined && typeof request.done !== "boolean") fields.done = ["Must be true or false"];
  if (text === undefined && request.dueDay === undefined && request.done === undefined) fields.body = ["Change text, dueDay or done"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const saved = await repo.updateTodo(
      orgId,
      actor.subjectId,
      id,
      {
        ...(text ? { text } : {}),
        ...(request.dueDay !== undefined ? { dueDay: request.dueDay } : {}),
        ...(request.done !== undefined ? { done: request.done } : {}),
      },
      new Date(),
    );
    if (!saved.ok) return saved.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    const data: TodoResponse = { todo: toPublicTodo(saved.value) };
    return successResponse(data, requestId);
  });
}

export async function handleDeleteTodo(ctx: RouteContext, id: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const deleted = await repo.deleteTodo(orgId, actor.subjectId, id);
    if (!deleted.ok) return unavailable(requestId);
    if (!deleted.value) return notFoundResponse(requestId);
    return successResponse({ deleted: true }, requestId);
  });
}

export function todoConflict(requestId: string): Response {
  return errorResponse("conflict", "You already have that to-do from this meeting", 409, requestId);
}
