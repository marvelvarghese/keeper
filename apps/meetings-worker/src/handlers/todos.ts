import type { CreateTodoRequest, ListTodosResponse, PublicTodo, TodoResponse, UpdateTodoRequest } from "@saas/contracts/meetings";
import type { TaskTodo, TodosRequest } from "@saas/contracts/knowledge";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingsRepository, type Todo } from "@saas/db/meetings";
import { asUuid, type Uuid } from "@saas/db/ids";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { meetingPublicId, pagePublicId, todoPublicId } from "../ids.js";
import { taskTodos } from "../pages-client.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

// KG-27: a member's own to-dos. Each member reads and writes only theirs;
// an agent connection gets 404 (the router checks).
//
// KE-5: a member with a Tasks database has them there, as rows. What is still
// on the plain list (kg_todos) is copied after the list was asked for, without
// holding it up, and marked once pages-worker has counted it in the database.
// The list is the two together, so a copy that stopped half way hides nothing;
// a row has its to-do's own id, so nothing shows twice either. Until it is
// marked the plain list has the say: what changes there meanwhile is copied
// again, and what is deleted there is taken out again. Whether there is a database to
// use is pages-worker's to say; without one everything stays on the plain list.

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

/** A task, as a to-do. Its id is the row's, so a to-do keeps its id when it moves. */
export function taskAsTodo(task: TaskTodo): PublicTodo {
  return {
    id: todoPublicId(task.id),
    text: task.text,
    origin: task.source ? "enhance" : "member",
    source: task.source ? { meetingId: null, ...task.source } : null,
    dueDay: task.dueDay,
    doneAt: task.doneAt,
    createdAt: task.createdAt,
    task: { pageId: pagePublicId(task.id), databaseId: task.databaseId, databaseTitle: task.databaseTitle, own: task.own },
  };
}

function log(level: "info" | "warn", msg: string, fields: Record<string, unknown>): void {
  // eslint-disable-next-line no-console -- structured operational line; counts only, never what is on a list
  console[level](JSON.stringify({ level, msg, ...fields }));
}

/** Copied in one request to pages-worker, and requests after one look at the list. The rest is copied after the next. */
const MOVE_AT_ONCE = 25;
const MOVE_ROUNDS = 4;
/** One whose copying began longer ago was stopped: longer than what runs after an answer may take. */
const MOVE_STOPPED_MS = 60_000;
/** Longer than a look at the list takes. */
const JUST_MOVED_MS = 10_000;

/** Copies what is on the plain list to the member's Tasks, and marks what was counted there. Never throws. */
async function moveTodos(ctx: RouteContext, db: D1Database, pages: Fetcher): Promise<void> {
  const repo = createMeetingsRepository(createSqlExecutor(db));
  const { orgId, actor, requestId, orgPublicId } = ctx;
  for (let round = 0; round < MOVE_ROUNDS; round += 1) {
    const now = new Date();
    const claimed = await repo.claimTodosToMove(orgId, actor.subjectId, MOVE_AT_ONCE, now, new Date(now.getTime() - MOVE_STOPPED_MS));
    if (!claimed.ok || claimed.value.length === 0) return;
    const batch = claimed.value;
    const answer = await taskTodos(pages, orgPublicId, actor, requestId, {
      do: "move",
      todos: batch.map((t) => ({ id: t.id, text: t.text, dueDay: t.dueDay, doneAt: t.doneAt?.toISOString() ?? null, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(), sourcePageId: t.sourcePageId, sourceMs: t.sourceMs })),
    });
    const there = new Set((answer.ok && answer.value.there) || []);
    // Without an answer all of them can be tried again at once. One that was answered and is not there waits its turn behind the others.
    const answered = answer.ok && Boolean(answer.value.there);
    const finished = await repo.finishTodosMove(orgId, actor.subjectId, batch, there, answered, new Date());
    // Deleted on the plain list while it was being copied.
    for (const id of finished.ok ? finished.value.deleted : []) if (there.has(id) || !answered) await taskTodos(pages, orgPublicId, actor, requestId, { do: "remove", id });
    const moved = finished.ok ? finished.value.moved : 0;
    log(moved === batch.length ? "info" : "warn", "meetings.todos.moved", { asked: batch.length, there: there.size, moved });
    if (!finished.ok || !answered) return;
  }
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
  const all = url.searchParams.get("all") === "1";
  return withRepository(bindings.db, requestId, async (repo) => {
    const readTasks = () => taskTodos(bindings.pages, ctx.orgPublicId, actor, requestId, { do: "list", day, doneSince: since.toISOString(), all });
    // Read while it is asked whether they may: without a yes nothing of it is used.
    const [allowed, listed, state, first] = await Promise.all([
      isAllowed(bindings, actor, orgId, ["meeting.read"], requestId),
      repo.listTodos(orgId, actor.subjectId, day, since),
      repo.todosMoveState(orgId, actor.subjectId, new Date(Date.now() - JUST_MOVED_MS)),
      readTasks(),
    ]);
    if (!allowed) return notFoundResponse(requestId);
    // One that moved between the two reads is in neither: the tasks are read again, after it.
    const tasks = state.ok && state.value.justMoved ? await readTasks() : first;
    if (tasks.ok && tasks.value.on && state.ok && state.value.unmoved) ctx.waitUntil?.(moveTodos(ctx, bindings.db, bindings.pages));
    // A list without some of what is on it would look whole.
    if (!listed.ok || !tasks.ok) return unavailable(requestId);
    const plain = new Set(listed.value.map((t) => t.id));
    const data: ListTodosResponse = { todos: [...listed.value.map(toPublicTodo), ...(tasks.value.todos ?? []).filter((t) => !plain.has(t.id)).map(taskAsTodo)] };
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
    const asked: TodosRequest = { do: "add", text, dueDay: request.dueDay as string };
    const task = await taskTodos(bindings.pages, ctx.orgPublicId, actor, requestId, asked);
    // Not known whether it was added: adding it to the plain list as well could make two.
    if (!task.ok) return unavailable(requestId);
    if (task.value.todo) return successResponse({ todo: taskAsTodo(task.value.todo) } satisfies TodoResponse, requestId, 201);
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
    if (!saved.ok && saved.error.kind === "not_found") {
      const { done, dueDay } = request;
      const task = await taskTodos(bindings.pages, ctx.orgPublicId, actor, requestId, { do: "change", id, ...(text ? { text } : {}), ...(dueDay !== undefined ? { dueDay } : {}), ...(done !== undefined ? { done } : {}) });
      if (!task.ok) return unavailable(requestId);
      if (!task.value.todo) return notFoundResponse(requestId);
      if (task.value.noStatus) return errorResponse("conflict", "Its database has no status or checkbox to tick", 409, requestId);
      return successResponse({ todo: taskAsTodo(task.value.todo) } satisfies TodoResponse, requestId);
    }
    if (!saved.ok) return unavailable(requestId);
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
    // Its task, or the copy that a move which stopped has left.
    const task = await taskTodos(bindings.pages, ctx.orgPublicId, actor, requestId, { do: "remove", id });
    if (!task.ok) return unavailable(requestId);
    if (!deleted.value && !task.value.removed) return notFoundResponse(requestId);
    return successResponse({ deleted: true }, requestId);
  });
}

export function todoConflict(requestId: string): Response {
  return errorResponse("conflict", "You already have that to-do from this meeting", 409, requestId);
}
