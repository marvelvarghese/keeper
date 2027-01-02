// keeper-knowledge KE-5 (design §4): the to-do list, as tasks. meetings-worker
// keeps the to-do routes and asks here for what is in databases.
//
//   list    the member's tasks: due by a day and done on it, or every open one
//   add     a row of their own Tasks
//   change  a task's name, day or status, in whichever database it is
//   remove  to the trash
//   move    rows for what is still on the plain list, counted once they are there
//
// To-dos are private. Nothing goes into a Tasks database that others can open
// unless the member agreed to it, and none is made for them: with nowhere to
// put it, the answer says so and the plain list keeps it.

import type { DateValue, PropertyValue, PublicProperty } from "@saas/contracts/databases";
import type { TaskTodo, TodoToMove, TodosRequest, TodosResponse } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { createDatabasesRepository, createKnowledgeRepository, fills, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { PagesRepository } from "@saas/db/pages";
import { filterReadable } from "../access.js";
import type { PageRouteEnv } from "../authz.js";
import { recomputeAfter } from "../databases/compute.js";
import { seedDoc } from "../doc/merge.js";
import { handleCreateRow, handleUpdateValues } from "../handlers/databases.js";
import { COLUMN_OF, COMPLETE_FROM, FIRST_OF_TYPE, MINE_SQL, parseJson } from "../handlers/my-tasks.js";
import { handleDeletePage, handleUpdatePage } from "../handlers/pages.js";
import type { RouteContext } from "../handlers/shared.js";
import { pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { workspaceSlugAs } from "../inbox-email.js";
import { keyAfter } from "../positions.js";
import { FillLater, inProcess } from "./fill.js";
import { isShared, readKnowledge, type RoleNow } from "./roles.js";
import { momentOf, TASK_KIND, taskWords } from "./tasks.js";

/** To-dos listed at once, as before. */
const LIST_MAX = 200;
/** Copied in one request. */
export const MOVE_MAX = 25;

interface At {
  ctx: RouteContext;
  bindings: PageRouteEnv;
  repo: PagesRepository;
  executor: SqlExecutor;
}

export async function todos(at: At, request: TodosRequest): Promise<TodosResponse> {
  switch (request.do) {
    case "list": {
      const [found, on] = await Promise.all([readTasks(at, request), isOn(at)]);
      return { todos: found, on };
    }
    case "add": {
      const id = await addTask(at, request.text, request.dueDay);
      return { todo: id ? await readTask(at, id, new Set([id])) : null };
    }
    case "change":
      return changeTask(at, request);
    case "remove":
      return { removed: (await readTask(at, request.id)) !== null && (await handleDeletePage(inProcess(at.ctx, "DELETE", undefined), request.id as Uuid)).ok };
    case "move":
      return { there: await moveTodos(at, request.todos) };
  }
}

// ── Reading ──────────────────────────────────────────────────

const COLUMNS = `
SELECT r.id, r.title, r.created_at, r.updated_at, r.database_id, d.title AS database_title,
       dv.value AS due_value, sv.sort_num AS status_num, cv.sort_num AS checked,
       EXISTS (SELECT 1 FROM kp_role_databases t WHERE t.org_id = $1 AND t.owner = $2 AND t.role = 'tasks' AND t.page_id = r.database_id) AS own,
       l.page_id AS source_id, s.title AS source_title,
       CASE WHEN l.page_id IS NOT NULL THEN (SELECT json_extract(u.value, '$') FROM kp_row_values u JOIN kp_db_properties up ON up.id = u.property_id AND up.type = 'url' WHERE u.page_id = r.id ORDER BY up.position LIMIT 1) END AS url
FROM ${MINE_SQL} mine
CROSS JOIN kp_pages r ON r.id = mine.page_id AND r.org_id = $1 AND r.kind = 'row' AND r.trashed_at IS NULL
JOIN kp_pages d ON d.id = r.database_id AND d.org_id = $1 AND d.trashed_at IS NULL
LEFT JOIN kp_db_properties sp ON sp.id = ${COLUMN_OF("status", "status")}
LEFT JOIN kp_row_values sv ON sv.page_id = r.id AND sv.property_id = sp.id
LEFT JOIN kp_db_properties cp ON sp.id IS NULL AND cp.id = ${FIRST_OF_TYPE("checkbox")}
LEFT JOIN kp_row_values cv ON cv.page_id = r.id AND cv.property_id = cp.id
LEFT JOIN kp_db_properties dp ON dp.id = ${COLUMN_OF("due", "date")}
LEFT JOIN kp_row_values dv ON dv.page_id = r.id AND dv.property_id = dp.id
LEFT JOIN kp_row_page_links l ON l.rowid = (SELECT x.rowid FROM kp_row_page_links x WHERE x.org_id = $1 AND x.row_id = r.id AND x.kind = '${TASK_KIND}' AND x.removed_at IS NULL LIMIT 1)
LEFT JOIN kp_pages s ON s.org_id = $1 AND s.id = l.page_id AND s.trashed_at IS NULL`;

const DONE = `(sv.sort_num >= $3 OR cv.sort_num = 1)`;
const OPEN = `((sv.sort_num IS NULL OR sv.sort_num < $3) AND (cv.sort_num IS NULL OR cv.sort_num <> 1))`;

/** Open ones due by the day, or all of them; and those the member finished on it. */
const LIST_SQL = `${COLUMNS}
WHERE (${OPEN} AND ($4 = 1 OR substr(COALESCE(json_extract(dv.value, '$.end'), json_extract(dv.value, '$.start')), 1, 10) <= $5))
   OR (${DONE} AND r.updated_at >= $6 AND r.updated_by = $2)
ORDER BY dv.sort_num IS NULL, dv.sort_num ASC, r.created_at ASC, r.id ASC
LIMIT ${LIST_MAX}`;
/** KE-9: those that came from these pages, done or not. */
const FROM_SQL = `${COLUMNS}
WHERE l.page_id IN (SELECT value FROM json_each($4)) AND $3 = $3
ORDER BY r.created_at ASC, r.id ASC
LIMIT ${LIST_MAX}`;
const ONE_SQL = `${COLUMNS}
WHERE r.id = $4 AND $3 = $3`;

/** `known`: what of these the member may open, when that was asked a moment ago. */
async function present({ ctx, bindings }: At, rows: ReadonlyArray<Record<string, unknown>>, known?: ReadonlySet<string>): Promise<TaskTodo[]> {
  const sources = rows.flatMap((r) => (r.source_title == null ? [] : [String(r.source_id)]));
  // Only rows the member may open, and the names of only those meetings.
  const open = known ?? new Set(await filterReadable(bindings, ctx.actor, ctx.orgId, [...new Set([...rows.map((r) => String(r.id)), ...sources])], (id) => id, ctx.requestId));
  return rows.flatMap((r) => {
    if (!open.has(String(r.id))) return [];
    // A stretch of days is due on its last.
    const date = parseJson<{ start?: string; end?: string | null }>(r.due_value);
    const due = date?.end ?? date?.start ?? null;
    const done = (r.status_num != null && Number(r.status_num) >= COMPLETE_FROM) || Number(r.checked ?? 0) === 1;
    const moment = /#t=(\d+):([0-5]\d)$/.exec(String(r.url ?? ""));
    return [
      {
        id: String(r.id),
        text: String(r.title ?? ""),
        dueDay: due ? due.slice(0, 10) : null,
        doneAt: done ? new Date(String(r.updated_at)).toISOString() : null,
        createdAt: new Date(String(r.created_at)).toISOString(),
        databaseId: pagePublicId(String(r.database_id)),
        databaseTitle: String(r.database_title ?? ""),
        own: Number(r.own) === 1,
        source:
          // Closed to them since, it is still where it came from, without its name.
          r.source_title != null
            ? { pageId: pagePublicId(String(r.source_id)), title: open.has(String(r.source_id)) ? String(r.source_title) : "", ms: moment ? (Number(moment[1]) * 60 + Number(moment[2])) * 1000 : null }
            : null,
      },
    ];
  });
}

async function readTasks(at: At, { day, doneSince, all }: Extract<TodosRequest, { do: "list" }>): Promise<TaskTodo[]> {
  const { rows } = await at.executor.execute<Record<string, unknown>>(LIST_SQL, [at.ctx.orgId, at.ctx.actor.subjectId, COMPLETE_FROM, all ? 1 : 0, day, doneSince]);
  return present(at, rows);
}

/** KE-9: the member's tasks that came from these pages. */
export async function tasksFrom(at: At, pageIds: readonly string[]): Promise<Array<{ pageId: string; text: string; done: boolean }>> {
  if (pageIds.length === 0) return [];
  const { rows } = await at.executor.execute<Record<string, unknown>>(FROM_SQL, [at.ctx.orgId, at.ctx.actor.subjectId, COMPLETE_FROM, JSON.stringify(pageIds)]);
  return (await present(at, rows)).flatMap((t) => (t.source ? [{ pageId: t.source.pageId, text: t.text, done: t.doneAt !== null }] : []));
}

/** One of the member's tasks, or null when it is not one of theirs. */
async function readTask(at: At, id: string, known?: ReadonlySet<string>): Promise<TaskTodo | null> {
  const { rows } = await at.executor.execute<Record<string, unknown>>(ONE_SQL, [at.ctx.orgId, at.ctx.actor.subjectId, COMPLETE_FROM, id]);
  return (await present(at, rows, known))[0] ?? null;
}

/** Whether the member has a Tasks database that is on: worth asking whether it can be used. */
async function isOn({ ctx, executor }: At): Promise<boolean> {
  const { rows } = await executor.execute(
    `SELECT 1 AS hit FROM kp_role_databases t JOIN kp_pages d ON d.org_id = t.org_id AND d.id = t.page_id AND d.trashed_at IS NULL WHERE t.org_id = $1 AND t.owner = $2 AND t.role = 'tasks' AND t.state = 'on'`,
    [ctx.orgId, ctx.actor.subjectId],
  );
  return rows.length > 0;
}

// ── Where they go ────────────────────────────────────────────

interface Place {
  now: RoleNow;
  open: string;
  done: string;
}

const optionOf = (property: DbProperty | undefined, group: string) => property?.config.options?.find((o) => (o.group ?? "To-do") === group)?.id ?? null;

/**
 * The member's own Tasks, when it can hold a to-do: it is on, theirs to edit,
 * not open to others without their word, and has a day and a status to keep.
 */
async function placeOf({ ctx, bindings, executor }: At): Promise<Place | null> {
  const now = (await readKnowledge(executor, bindings, ctx.actor, ctx.orgId, ctx.requestId)).roles.tasks;
  if (!now?.live || !now.row.on) return null;
  const status = now.columns.get("status");
  const [open, done] = [optionOf(status, "To-do"), optionOf(status, "Complete")];
  if (status?.type !== "status" || !open || !done || !now.columns.has("due")) return null;
  if (!now.row.sharedOk && (await isShared(executor, ctx.orgId, now.row.pageId, ctx.actor.subjectId))) return null;
  return { now, open, done };
}

/** Checked in the write itself: shared a moment ago, it gets nothing. */
const guard = ({ ctx }: At, { now }: Place) => (now.row.sharedOk ? [] : [fills.onlyTheirsStatement(ctx.orgId, now.row.pageId, ctx.actor.subjectId)]);

function valuesOf(at: At, { now, open, done }: Place, todo: { dueDay: string; done: boolean; from: string | null }): Map<DbProperty, PropertyValue> {
  const out = new Map<DbProperty, PropertyValue>();
  const set = (key: string, value: PropertyValue) => {
    const property = now.columns.get(key);
    if (property && value !== null) out.set(property, value);
  };
  set("status", todo.done ? done : open);
  set("due", { start: todo.dueDay });
  set("assignee", [at.ctx.actor.subjectId]);
  set("from", todo.from);
  return out;
}

async function addTask(at: At, text: string, dueDay: string): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const place = await placeOf(at);
    if (!place) return null;
    const values = Object.fromEntries([...valuesOf(at, place, { dueDay, done: false, from: null })].map(([p, v]) => [propertyPublicId(p.id), v]));
    const made = await handleCreateRow(inProcess(at.ctx, "POST", { title: text, values }, guard(at, place)), place.now.row.pageId as Uuid);
    if (made.ok) return parsePagePublicId(((await made.json()) as { data: { page: { id: string } } }).data.page.id)!;
    // Another row took its place in the order, or it was shared this moment: then there is no place the next time.
    if (made.status !== 409) break;
  }
  throw new FillLater();
}

// ── Changing ─────────────────────────────────────────────────

const dayAfter = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The same date, due on another day: its time stays, and it is as long as it was. */
export function onDay(was: DateValue | null, day: string): DateValue {
  if (!was) return { start: day };
  const at = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
  const moved = (at(day) - at(was.end ?? was.start)) / 86_400_000;
  const shift = (d: string) => dayAfter(d.slice(0, 10), moved) + d.slice(10);
  return { ...was, start: shift(was.start), ...(was.end ? { end: shift(was.end) } : {}) };
}

async function changeTask(at: At, { id, text, dueDay, done }: { id: string; text?: string; dueDay?: string; done?: boolean }): Promise<TodosResponse> {
  const { ctx, executor } = at;
  const databases = createDatabasesRepository(executor);
  const [task, stored, roles] = await Promise.all([readTask(at, id), databases.readValues(ctx.orgId, [id]), createKnowledgeRepository(executor).list(ctx.orgId, ctx.actor.subjectId)]);
  if (!task) return { todo: null };
  const properties = await databases.listProperties(ctx.orgId, parsePagePublicId(task.databaseId)!);
  if (!properties.ok || !stored.ok) throw new FillLater();
  // The same columns the list reads: in their own Tasks those Keeper writes, elsewhere the first of their kind.
  const mapped = task.own ? roles.find((r) => r.role === "tasks")?.columns : undefined;
  const column = (type: PublicProperty["type"], key?: "due" | "status") =>
    properties.value.find((p) => p.type === type && key !== undefined && p.id === mapped?.[key]) ?? properties.value.find((p) => p.type === type);
  const values: Record<string, PropertyValue> = {};
  if (dueDay !== undefined && dueDay !== task.dueDay) {
    const date = column("date", "due");
    if (date) values[propertyPublicId(date.id)] = onDay((stored.value.get(id)?.get(date.id) as DateValue | undefined) ?? null, dueDay);
  }
  if (done !== undefined && done !== (task.doneAt !== null)) {
    const status = column("status", "status");
    const checkbox = status ? undefined : column("checkbox");
    const option = optionOf(status, done ? "Complete" : "To-do");
    if (status && option) values[propertyPublicId(status.id)] = option;
    else if (checkbox) values[propertyPublicId(checkbox.id)] = done;
    else return { todo: task, noStatus: true };
  }
  const all: Response[] = [];
  if (Object.keys(values).length > 0) all.push(await handleUpdateValues(inProcess(ctx, "PATCH", values), id as Uuid));
  if (text !== undefined && text !== task.text) all.push(await handleUpdatePage(inProcess(ctx, "PATCH", { title: text }), id as Uuid));
  if (all.some((r) => r.status >= 500)) throw new FillLater();
  // Theirs to see and not to change.
  if (all.some((r) => !r.ok)) return { todo: null };
  // What they could open a moment ago, its meeting only if it was named then.
  const source = task.source?.title ? parsePagePublicId(task.source.pageId) : null;
  return { todo: await readTask(at, id, new Set([id, ...(source ? [source] : [])])) };
}

// ── Moving ───────────────────────────────────────────────────

/** The ids that have a row in this database, in the trash or not, and when a live one was last changed. */
async function rowsThere(executor: SqlExecutor, orgId: string, databaseId: string, ids: readonly string[]): Promise<Map<string, { changedAt: number | null }>> {
  const { rows } = await executor.execute<Record<string, unknown>>(
    `SELECT p.id, p.trashed_at, p.updated_at FROM json_each($3) j JOIN kp_pages p ON p.org_id = $1 AND p.id = j.value AND p.database_id = $2`,
    [orgId, databaseId, JSON.stringify(ids)],
  );
  return new Map(rows.map((r) => [String(r.id), { changedAt: r.trashed_at == null ? Date.parse(String(r.updated_at)) : null }]));
}

/**
 * A row for each of these, with the to-do's own id, its day, whether it is
 * done, when, and the meeting it came from. Quietly: they are not new, so no
 * automation runs and nobody is told. What a meeting made a task of already, in
 * the same words and as done as it is, is that task; anything less gets a row of
 * its own, as one too many can be seen and one too few cannot. The answer is
 * counted from the database afterwards.
 */
async function moveTodos(at: At, wanted: readonly TodoToMove[]): Promise<string[] | null> {
  const { ctx, repo, executor } = at;
  const { orgId, actor } = ctx;
  const place = await placeOf(at);
  if (!place) return null;
  const databaseId = place.now.row.pageId as Uuid;
  const databases = createDatabasesRepository(executor);
  const before = await rowsThere(executor, orgId, databaseId, wanted.map((t) => t.id));
  const same = new Set<string>();
  const taken = new Set<string>();
  let slug: string | null | undefined;
  let last: string | null | undefined;
  for (const todo of wanted) {
    if (before.has(todo.id)) {
      // Copied by a try that stopped. What was changed last holds: the to-do, or since then the row.
      const { changedAt } = before.get(todo.id)!;
      if (changedAt !== null && Date.parse(todo.updatedAt) > changedAt) await changeTask(at, { id: todo.id, text: todo.text, dueDay: todo.dueDay, done: todo.doneAt !== null });
      continue;
    }
    if (todo.sourcePageId) {
      const known = await fills.rowsOf(executor, orgId, databaseId, todo.sourcePageId, TASK_KIND);
      const alike = known.find((r) => !r.trashed && !taken.has(r.id) && !wanted.some((t) => t.id === r.id) && taskWords(r.title) !== "" && taskWords(r.title) === taskWords(todo.text));
      const task = alike ? await readTask(at, alike.id) : null;
      if (task && (task.doneAt !== null) === (todo.doneAt !== null)) {
        // The meeting named no day: it stays on the day the to-do had.
        if (task.dueDay === null) await changeTask(at, { id: task.id, dueDay: todo.dueDay });
        taken.add(task.id);
        same.add(todo.id);
        continue;
      }
      if (slug === undefined) slug = ctx.env.APP_ORIGIN ? await workspaceSlugAs(ctx.env, orgId, actor, ctx.requestId) : null;
    }
    const from = todo.sourcePageId && slug ? `${ctx.env.APP_ORIGIN!.replace(/\/+$/, "")}/w/${encodeURIComponent(slug)}/p/${pagePublicId(todo.sourcePageId)}${momentOf(todo.sourceMs)}` : null;
    const writes = [...valuesOf(at, place, { dueDay: todo.dueDay, done: todo.doneAt !== null, from })].map(([property, value]) => ({ property, value }));
    const now = new Date();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (last === undefined) {
        const position = await repo.lastChildPosition(orgId, databaseId);
        if (!position.ok) throw new FillLater();
        last = position.value;
      }
      const position = keyAfter(last);
      const created = await repo.createPage({
        id: todo.id as Uuid,
        orgId,
        parentId: databaseId,
        databaseId,
        kind: "row",
        title: todo.text,
        icon: null,
        position,
        actor: actor.subjectId,
        createdAt: new Date(todo.createdAt),
        with: [
          ...guard(at, place),
          ...databases.valueStatements(orgId, databaseId, todo.id, writes),
          fills.fillStatement(orgId, todo.id, fills.ROW_MADE, "", now),
          ...(todo.sourcePageId ? [fills.linkRowStatement(orgId, todo.id, todo.sourcePageId, TASK_KIND, "todo", todo.createdAt)] : []),
        ],
      });
      if (created.ok) {
        last = position;
        await seedDoc(executor, { orgId, pageId: todo.id as Uuid, actor: { subjectId: actor.subjectId, subjectType: actor.subjectType } }, { repo }).catch(() => null);
        // Last changed when it was finished, or made: not now, when it was moved. At once, so that no change of the member's is dated back.
        await executor.execute(`UPDATE kp_pages SET updated_at = $3 WHERE org_id = $1 AND id = $2`, [orgId, todo.id, todo.doneAt ?? todo.createdAt]);
        break;
      }
      if (created.error.kind !== "conflict") throw new FillLater();
      // Another took the place in the order; or the row is there, which the count will say.
      last = undefined;
      if (created.error.entity !== "position") break;
    }
  }
  const after = await rowsThere(executor, orgId, databaseId, wanted.map((t) => t.id));
  // Also those of a try that stopped before this.
  const live = [...after].filter(([, row]) => row.changedAt !== null).map(([id]) => id);
  if (live.length > 0) await recomputeAfter(executor, orgId, [{ databaseId, rowIds: live }]);
  return wanted.map((t) => t.id).filter((id) => after.has(id) || same.has(id));
}
