// KD-11: GET /v1/organizations/{org}/my-tasks — the caller's open tasks for
// Home: rows that name them in a person property, from every database, not
// in a Complete status (when the database has a status property) and not
// checked (when it has a checkbox and no status), ordered by the database's
// first date property, at most 50. One statement over kp_row_people
// (org_id, user_id).
//
// Who may read: a member of the workspace, as for its pages (page.read); the
// rows are the workspace's. keeper-sharing narrows pages to their effective
// access, and this list with them. An agent has no tasks of its own.

import {
  OPTION_COLORS,
  STATUS_GROUPS,
  type DateValue,
  type MyTask,
  type MyTasksResponse,
  type PropertyConfig,
} from "@saas/contracts/databases";
import { isAllowed, requireBindings } from "../authz.js";
import { filterReadable } from "../access.js";
import { errorResponse, successResponse } from "../http.js";
import { pagePublicId, parseOrgPublicId } from "../ids.js";
import { unavailable, withDatabase, type RouteContext } from "./shared.js";

export const MY_TASKS_MAX = 50;

/** Status option ranks are group × 1000 + the option's place: Complete starts here. */
export const COMPLETE_FROM = STATUS_GROUPS.indexOf("Complete") * 1000;

export const FIRST_OF_TYPE = (type: string) =>
  `(SELECT p.id FROM kp_db_properties p WHERE p.database_id = r.database_id AND p.org_id = $1 AND p.type = '${type}' ORDER BY p.position LIMIT 1)`;

/** In the member's own Tasks, the column Keeper writes; elsewhere the first of its type (KE-5). $2 the member. */
export const COLUMN_OF = (key: "status" | "due", type: string) =>
  `COALESCE((SELECT p.id FROM kp_role_databases t JOIN kp_db_properties p ON p.id = json_extract(t.columns, '$.${key}') AND p.org_id = $1 AND p.database_id = t.page_id AND p.type = '${type}'
              WHERE t.org_id = $1 AND t.owner = $2 AND t.role = 'tasks' AND t.page_id = r.database_id), ${FIRST_OF_TYPE(type)})`;

/**
 * The rows that are the member's: those that name them, and in their own Tasks
 * those that name nobody (KE-5). $1 the workspace, $2 the member. Joined with
 * CROSS JOIN, which SQLite keeps in the order written: it would otherwise start
 * from every page of the workspace.
 */
export const MINE_SQL = `(
  SELECT page_id FROM kp_row_people WHERE org_id = $1 AND user_id = $2
  UNION
  SELECT o.id AS page_id FROM kp_role_databases t JOIN kp_pages o ON o.org_id = $1 AND o.database_id = t.page_id AND o.parent_id = t.page_id AND o.kind = 'row' AND o.trashed_at IS NULL
   WHERE t.org_id = $1 AND t.owner = $2 AND t.role = 'tasks' AND NOT EXISTS (SELECT 1 FROM kp_row_people n WHERE n.page_id = o.id)
)`;

export const MY_TASKS_SQL = `
SELECT r.id, r.title, r.icon, r.database_id, d.title AS database_title,
       dv.value AS due_value, sv.value AS status_value, sp.config AS status_config
FROM ${MINE_SQL} mine
CROSS JOIN kp_pages r ON r.id = mine.page_id AND r.org_id = $1 AND r.kind = 'row' AND r.trashed_at IS NULL
JOIN kp_pages d ON d.id = r.database_id AND d.org_id = $1 AND d.trashed_at IS NULL
LEFT JOIN kp_db_properties sp ON sp.id = ${COLUMN_OF("status", "status")}
LEFT JOIN kp_row_values sv ON sv.page_id = r.id AND sv.property_id = sp.id
LEFT JOIN kp_db_properties cp ON sp.id IS NULL AND cp.id = ${FIRST_OF_TYPE("checkbox")}
LEFT JOIN kp_row_values cv ON cv.page_id = r.id AND cv.property_id = cp.id
LEFT JOIN kp_db_properties dp ON dp.id = ${COLUMN_OF("due", "date")}
LEFT JOIN kp_row_values dv ON dv.page_id = r.id AND dv.property_id = dp.id
WHERE (sv.sort_num IS NULL OR sv.sort_num < $3)
  AND (cv.sort_num IS NULL OR cv.sort_num <> 1)
ORDER BY dv.sort_num IS NULL, dv.sort_num ASC, r.updated_at DESC, r.id ASC
LIMIT $4`;

export function parseJson<T>(text: unknown): T | null {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function toTask(row: Record<string, unknown>): MyTask {
  const due = parseJson<DateValue>(row.due_value);
  const optionId = parseJson<string>(row.status_value);
  const config = parseJson<PropertyConfig>(row.status_config);
  const option = optionId ? config?.options?.find((o) => o.id === optionId) : undefined;
  return {
    id: pagePublicId(String(row.id)),
    title: String(row.title ?? ""),
    icon: typeof row.icon === "string" ? row.icon : null,
    databaseId: pagePublicId(String(row.database_id)),
    databaseTitle: String(row.database_title ?? ""),
    due: due && typeof due.start === "string" ? due : null,
    status: option
      ? {
          name: option.name,
          color: OPTION_COLORS.includes(option.color) ? option.color : "default",
          group: option.group ?? "To-do",
        }
      : null,
  };
}

export async function handleMyTasks(ctx: Omit<RouteContext, "orgId">, orgPublic: string): Promise<Response> {
  const { request, requestId, actor } = ctx;
  const orgId = parseOrgPublicId(orgPublic);
  if (!orgId || actor.agent || actor.subjectType !== "user") return errorResponse("not_found", "Not found", 404, requestId);
  if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return errorResponse("not_found", "Not found", 404, requestId);

  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    try {
      const result = await executor.execute<Record<string, unknown>>(MY_TASKS_SQL, [orgId, actor.subjectId, COMPLETE_FROM, MY_TASKS_MAX]);
      // KS-4: only rows the caller may open (a database restricted since).
      const rows = await filterReadable(bindings, actor, orgId, result.rows, (r) => String(r.id), requestId);
      const body: MyTasksResponse = { tasks: rows.map(toTask) };
      return successResponse(body, requestId);
    } catch {
      return unavailable(requestId);
    }
  });
}
