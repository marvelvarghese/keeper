// POST /databases/{id}/aggregate (keeper-databases-plus design §2): a
// database's rows grouped by one property and aggregated, in one SQL
// statement over the typed copies (the query's filter, the query's indexes),
// for agents (KA-4), charts and column footers (KA-6).
//
//   { viewId? | filter?, groupByPropertyId?, dateUnit?, aggregate: { fn, propertyId? }, limitGroups? }
//   → { groups: [{ key, label, value, count }], total, rowCount, truncated }

import {
  AGGREGATE_FUNCTIONS,
  DATABASE_ERROR_CODES,
  type AggregateFunction,
  type AggregateGroup,
  type AggregateResponse,
  type PropertyType,
} from "@saas/contracts/databases";
import { createDatabasesRepository, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { compileQuery, InvalidFilter } from "../databases/query.js";
import { clearStale } from "../databases/compute.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parseViewPublicId, propertyPublicId } from "../ids.js";
import { queryPropertiesOf } from "../databases/query-properties.js";
import { requireDatabaseAccess } from "./databases.js";
import { otherDatabase, readableRows, relationOf } from "./relations.js";
import type { SqlExecutor } from "@saas/db/d1";
import type { PagesRepository } from "@saas/db/pages";
import type { PageRouteEnv } from "../authz.js";
import { readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";

const GROUPS_MAX = 50;
/** Groups read for a relation, so the readable ones still fill the answer after the hidden ones are merged. */
const RELATION_GROUPS_READ = 500;
const DATE_FORMAT = { day: "%Y-%m-%d", week: "%Y-W%W", month: "%Y-%m", year: "%Y" } as const;
const NUMERIC: ReadonlySet<PropertyType> = new Set(["number", "date", "checkbox"]);
const MULTI: ReadonlySet<PropertyType> = new Set(["multi_select", "person", "files"]);

type Unit = keyof typeof DATE_FORMAT;

/** The stored type a property groups by: a computed one as its result. */
function groupType(p: DbProperty): PropertyType {
  if (p.type !== "rollup" && p.type !== "formula") return p.type;
  const r = p.config.resultType;
  return r === "number" ? "number" : r === "boolean" ? "checkbox" : r === "date" ? "date" : r === "list" ? "multi_select" : "text";
}

interface GroupSql {
  /** Joins after the row scope. */
  join: string;
  /** The key expression. */
  key: string;
}

export async function handleAggregateDatabase(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const agg = body.aggregate as { fn?: unknown; propertyId?: unknown } | undefined;
  const fn = agg?.fn as AggregateFunction;
  const fields: Record<string, string[]> = {};
  if (!agg || !AGGREGATE_FUNCTIONS.includes(fn)) fields.aggregate = [`fn must be one of ${AGGREGATE_FUNCTIONS.join(", ")}`];
  const rawLimit = body.limitGroups === undefined ? GROUPS_MAX : body.limitGroups;
  const limit = typeof rawLimit === "number" && Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= GROUPS_MAX ? rawLimit : 0;
  if (limit === 0) fields.limitGroups = [`Must be 1 to ${GROUPS_MAX}`];
  const unit = (body.dateUnit ?? "month") as Unit;
  if (typeof unit !== "string" || !Object.hasOwn(DATE_FORMAT, unit)) fields.dateUnit = ["Must be day, week, month or year"];
  if (Object.keys(fields).length > 0) return validationError(ctx.requestId, fields);

  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor, bindings, repo }) => {
    const dbs = createDatabasesRepository(executor);
    const properties = await dbs.listProperties(ctx.orgId, databaseId);
    if (!properties.ok) return unavailable(ctx.requestId);
    let filter: unknown = body.filter;
    if (body.viewId !== undefined) {
      const viewId = typeof body.viewId === "string" ? parseViewPublicId(body.viewId) : null;
      const views = await dbs.listViews(ctx.orgId, databaseId);
      if (!views.ok) return unavailable(ctx.requestId);
      const view = views.value.find((v) => v.id === viewId);
      if (!view) return validationError(ctx.requestId, { viewId: ["Must be a view of this database"] });
      filter = view.config.filter;
    }
    try {
      await clearStale(executor, ctx.orgId, databaseId);
    } catch {
      // The stored values stand.
    }

    // The value: a number property (or a computed one with a number result) for sum and the like.
    const byPublic = new Map(properties.value.map((p) => [propertyPublicId(p.id), p]));
    let valueProp: DbProperty | null = null;
    if (fn !== "count") {
      valueProp = typeof agg!.propertyId === "string" ? (byPublic.get(agg!.propertyId) ?? null) : null;
      if (!valueProp || !NUMERIC.has(groupType(valueProp)) || (valueProp.type === "formula" && valueProp.config.volatile)) {
        return validationError(ctx.requestId, { aggregate: [`${fn} needs a number, date or checkbox property`] });
      }
    }

    let compiled;
    try {
      compiled = compileQuery(filter, undefined, queryPropertiesOf(properties.value), 2);
    } catch (err) {
      if (err instanceof InvalidFilter) return errorResponse(DATABASE_ERROR_CODES.INVALID_FILTER, err.message, 422, ctx.requestId, { path: err.path });
      throw err;
    }
    const base: unknown[] = [ctx.orgId, databaseId, ...compiled.params];
    const params: unknown[] = [...base];
    const bind = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };

    // The group.
    const field = body.groupByPropertyId ?? null;
    let group: GroupSql | null = null;
    let groupProp: DbProperty | null = null;
    if (field !== null) {
      if (typeof field !== "string") return validationError(ctx.requestId, { groupByPropertyId: ["Must be a property id"] });
      const dateBucket = (col: string) => `strftime('${DATE_FORMAT[unit]}', ${col})`;
      if (field === "title") group = { join: "", key: "r.title" };
      else if (field === "created_by") group = { join: "", key: "r.created_by" };
      else if (field === "created_time") group = { join: "", key: dateBucket("r.created_at") };
      else if (field === "last_edited_time") group = { join: "", key: dateBucket("r.updated_at") };
      else {
        groupProp = byPublic.get(field) ?? null;
        if (!groupProp) return validationError(ctx.requestId, { groupByPropertyId: ["Must be a property of this database"] });
        if (groupProp.type === "formula" && groupProp.config.volatile) {
          return validationError(ctx.requestId, { groupByPropertyId: ["A formula that uses now() is shown, not grouped by"] });
        }
        const t = groupType(groupProp);
        const rel = relationOf(groupProp);
        if (rel) {
          const own = rel.side === "forward" ? "row_id" : "target_row_id";
          const other = rel.side === "forward" ? "target_row_id" : "row_id";
          group = {
            join: ` LEFT JOIN kp_row_relations gl ON gl.org_id = r.org_id AND gl.property_id = ${bind(rel.relation.forwardId)} AND gl.${own} = r.id`,
            key: `gl.${other}`,
          };
        } else {
          const gv = ` LEFT JOIN kp_row_values g ON g.page_id = r.id AND g.property_id = ${bind(groupProp.id)}`;
          if (MULTI.has(t)) {
            group = { join: `${gv} LEFT JOIN json_each(CASE WHEN json_valid(g.value) AND json_type(g.value) = 'array' THEN g.value ELSE '[]' END) gj`, key: "gj.value" };
          } else if (t === "select" || t === "status") group = { join: gv, key: "json_extract(g.value, '$')" };
          else if (t === "checkbox") group = { join: gv, key: "CASE WHEN g.sort_num = 1 THEN 'true' ELSE 'false' END" };
          else if (t === "date") group = { join: gv, key: `strftime('${DATE_FORMAT[unit]}', g.sort_num / 1000, 'unixepoch')` };
          else if (t === "number") group = { join: gv, key: "g.sort_num" };
          // The exact text, not its sort copy (which ignores case and is cut short).
          else group = { join: gv, key: "json_extract(g.value, '$')" };
        }
      }
    }

    const sqlFn = { count: "COUNT", sum: "SUM", average: "AVG", min: "MIN", max: "MAX" }[fn];
    const valueExpr = fn === "count" ? "COUNT(DISTINCT r.id)" : `${sqlFn}(av.sort_num)`;
    const valueJoin = (b: (v: unknown) => string) => (valueProp ? ` LEFT JOIN kp_row_values av ON av.page_id = r.id AND av.property_id = ${b(valueProp.id)}` : "");
    const from = (joins: string) => `FROM kp_pages r INDEXED BY kp_pages_database_rows_idx${joins}
       WHERE r.org_id = $1 AND r.database_id = $2 AND r.kind = 'row' AND r.trashed_at IS NULL${compiled.where}`;

    let rows: Array<Record<string, unknown>> = [];
    let totals: Record<string, unknown> | undefined;
    try {
      if (group) {
        const joins = `${valueJoin(bind)}${group.join}`;
        // A relation reads more groups: those the caller cannot read are merged after.
        const limitAt = bind(relationOf(groupProp ?? ({} as DbProperty)) ? RELATION_GROUPS_READ : limit + 1);
        rows = (
          await executor.execute<Record<string, unknown>>(
            `SELECT ${group.key} AS k, ${valueExpr} AS v, COUNT(DISTINCT r.id) AS n ${from(joins)}
             GROUP BY k ORDER BY n DESC, k LIMIT ${limitAt}`,
            params,
          )
        ).rows;
      }
      const totalParams = [...base];
      const totalJoin = valueJoin((v) => {
        totalParams.push(v);
        return `$${totalParams.length}`;
      });
      totals = (await executor.execute<Record<string, unknown>>(`SELECT ${valueExpr} AS v, COUNT(DISTINCT r.id) AS n ${from(totalJoin)}`, totalParams)).rows[0];
    } catch {
      return unavailable(ctx.requestId);
    }

    const isRelation = groupProp !== null && relationOf(groupProp) !== null;
    const labels = await labelsFor(ctx, bindings, repo, executor, groupProp, isRelation ? rows.map((r) => r.k) : rows.slice(0, limit).map((r) => r.k));
    // A related row the caller cannot read is never named: its rows are one "Without access" group, counted once.
    const hiddenIds = isRelation ? rows.map((r) => (r.k == null ? null : String(r.k))).filter((k): k is string => k !== null && !labels.has(k)) : [];
    const visible = rows.filter((r) => !(r.k != null && hiddenIds.includes(String(r.k))));
    const groups: AggregateGroup[] = visible.slice(0, limit).map((r) => {
      const raw = r.k == null ? null : String(r.k);
      const key = raw === null ? null : isRelation ? pagePublicId(raw) : raw;
      return { key, label: raw === null ? "" : (labels.get(raw) ?? raw), value: num(r.v), count: Number(r.n ?? 0) };
    });
    if (hiddenIds.length > 0 && groupProp) {
      const rel = relationOf(groupProp)!;
      const own = rel.side === "forward" ? "row_id" : "target_row_id";
      const other = rel.side === "forward" ? "target_row_id" : "row_id";
      const hp = [...base];
      const hb = (v: unknown) => {
        hp.push(v);
        return `$${hp.length}`;
      };
      const join = valueJoin(hb);
      const exists = ` AND EXISTS (SELECT 1 FROM kp_row_relations gl WHERE gl.org_id = r.org_id AND gl.property_id = ${hb(rel.relation.forwardId)}
        AND gl.${own} = r.id AND gl.${other} IN (SELECT value FROM json_each(${hb(JSON.stringify(hiddenIds))})))`;
      try {
        const h = (await executor.execute<Record<string, unknown>>(`SELECT ${valueExpr} AS v, COUNT(DISTINCT r.id) AS n ${from(join)}${exists}`, hp)).rows[0];
        const merged: AggregateGroup = { key: null, label: "Without access", value: num(h?.v), count: Number(h?.n ?? 0) };
        const at = groups.findIndex((g) => g.count < merged.count);
        groups.splice(at < 0 ? groups.length : at, 0, merged);
      } catch {
        return unavailable(ctx.requestId);
      }
    }
    const truncated = visible.length > limit || (isRelation && rows.length >= RELATION_GROUPS_READ);
    const out: AggregateResponse = { groups, total: num(totals?.v), rowCount: Number(totals?.n ?? 0), truncated };
    return successResponse(out, ctx.requestId);
  });
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Readable labels: option names, related rows' titles. */
async function labelsFor(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  executor: SqlExecutor,
  p: DbProperty | null,
  keys: unknown[],
): Promise<Map<string, string>> {
  const orgId = ctx.orgId;
  const out = new Map<string, string>();
  if (!p) return out;
  for (const o of p.config.options ?? []) out.set(o.id, o.name);
  if (p.type === "checkbox") {
    out.set("true", "Checked");
    out.set("false", "Unchecked");
  }
  if (relationOf(p)) {
    const ids = keys.filter((k) => k != null).map(String);
    if (ids.length > 0) {
      const rows = await executor.execute<Record<string, unknown>>(
        `SELECT id, title FROM kp_pages WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))`,
        [orgId, JSON.stringify(ids)],
      );
      const rel = relationOf(p)!;
      const readable = await readableRows(ctx, bindings, repo, otherDatabase(rel), ids);
      for (const r of rows.rows) if (readable.has(String(r.id))) out.set(String(r.id), String(r.title ?? ""));
    }
  }
  return out;
}

