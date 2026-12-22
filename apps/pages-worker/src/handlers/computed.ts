// Rollup and formula properties (keeper-databases-plus KA-3, design §1.1,
// §1.5–1.6, §2):
//
//   POST /databases/{id}/properties  { name, type: "rollup",  config: { relationPropertyId, targetPropertyId, fn } }
//   POST /databases/{id}/properties  { name, type: "formula", config: { source } }     422 formula_invalid with details.at
//   POST /formulas/check             { databaseId, source } → { resultType, volatile, dependsOn, error }
//
// Saving one writes its kp_formula_deps rows, refuses a dependency cycle
// (422 naming it), and marks every row of the database stale so the next
// queries compute it.

import {
  DATABASE_ERROR_CODES,
  ROLLUP_FUNCTIONS,
  type CheckFormulaResponse,
  type PropertyConfig,
  type PropertyType,
  type RollupFunction,
} from "@saas/contracts/databases";
import type { SqlExecutor, SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { PagesRepository } from "@saas/db/pages";
import { compile, lex, T } from "@saas/formula";
import { atLeast, resolveAccess } from "../access.js";
import { isPageAllowedForAgent } from "../agent-scope.js";
import type { PageRouteEnv } from "../authz.js";
import { formulaTypeOf, rollupResultType, schemaOf, titleKey } from "../databases/compute.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parsePagePublicId, parsePropertyPublicId, propertyPublicId } from "../ids.js";
import { otherDatabase, relationOf } from "./relations.js";
import { requireDatabaseAccess } from "./databases.js";
import { readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";

export interface Dep {
  dependsOn: string;
  via: string | null;
}

export interface Prepared {
  config: PropertyConfig;
  deps: Dep[];
}

/** A dependency id as the config shows it: `prop_…`, or `title`. */
function publicDep(id: string): string {
  return id.startsWith("title:") ? "title" : propertyPublicId(id);
}

/** Checks a formula against the database's properties. */
export function prepareFormula(databaseId: string, raw: unknown, all: readonly DbProperty[], selfId: string | null, requestId: string): Prepared | Response {
  const c = (raw ?? {}) as Record<string, unknown>;
  if (typeof c.source !== "string") return validationError(requestId, { config: ["source must be the formula's text"] });
  const compiled = compile(c.source, schemaOf(databaseId, all, selfId ?? undefined));
  if (!compiled.ok) {
    return errorResponse(DATABASE_ERROR_CODES.FORMULA_INVALID, compiled.error.message, 422, requestId, { at: compiled.error.at, reason: compiled.error.code });
  }
  const { resultType, volatile, dependsOn } = compiled.value;
  return {
    config: { source: c.source, resultType, volatile, dependsOn: dependsOn.map(publicDep) },
    deps: dependsOn.map((d) => ({ dependsOn: d, via: null })),
  };
}

/** Checks a rollup: a relation of this database, a property of the related one the caller can read, a function that applies. */
export async function prepareRollup(
  ctx: RouteContext,
  bindings: PageRouteEnv,
  repo: PagesRepository,
  all: readonly DbProperty[],
  loadProperties: (databaseId: string) => Promise<DbProperty[] | null>,
  raw: unknown,
): Promise<Prepared | Response> {
  const c = (raw ?? {}) as Record<string, unknown>;
  const relId = typeof c.relationPropertyId === "string" ? parsePropertyPublicId(c.relationPropertyId) : null;
  const rel = all.find((p) => p.id === relId && p.type === "relation");
  const r = rel ? relationOf(rel) : null;
  if (!rel || !r) return validationError(ctx.requestId, { config: ["relationPropertyId must be a relation of this database"] });
  const fn = c.fn as RollupFunction;
  if (!ROLLUP_FUNCTIONS.includes(fn)) return validationError(ctx.requestId, { config: [`fn must be one of ${ROLLUP_FUNCTIONS.join(", ")}`] });

  const otherDb = otherDatabase(r) as Uuid;
  const level = (await resolveAccess(bindings, ctx.actor, ctx.orgId, [otherDb], ctx.requestId)).get(otherDb) ?? "none";
  if (!atLeast(level, "view") || !(await isPageAllowedForAgent(repo, ctx.orgId, ctx.actor, otherDb))) {
    return validationError(ctx.requestId, { config: ["The related database must be one you can read"] });
  }
  const targetProps = await loadProperties(otherDb);
  if (!targetProps) return unavailable(ctx.requestId);
  let targetType = T.text;
  let target: string;
  if (c.targetPropertyId === "title") {
    target = titleKey(otherDb);
  } else {
    const tid = typeof c.targetPropertyId === "string" ? parsePropertyPublicId(c.targetPropertyId) : null;
    const tp = targetProps.find((p) => p.id === tid);
    if (!tp) return validationError(ctx.requestId, { config: ["targetPropertyId must be a property of the related database, or title"] });
    if (tp.type === "formula" && tp.config.volatile) return validationError(ctx.requestId, { config: ["A rollup cannot read a formula that uses now() or today()"] });
    targetType = formulaTypeOf(tp);
    target = tp.id;
  }
  const resultType = rollupResultType(fn, targetType);
  if (!resultType) return validationError(ctx.requestId, { config: [`${fn} does not apply to that property`] });
  return {
    config: {
      relationPropertyId: propertyPublicId(rel.id),
      targetPropertyId: c.targetPropertyId === "title" ? "title" : propertyPublicId(target),
      fn,
      resultType,
    },
    deps: [
      { dependsOn: rel.id, via: null },
      { dependsOn: target, via: rel.id },
    ],
  };
}

/** The statements that make a property's kp_formula_deps rows these. */
export function depsStatements(orgId: string, propertyId: string, deps: readonly Dep[]): SqlStatement[] {
  const out: SqlStatement[] = [{ text: `DELETE FROM kp_formula_deps WHERE org_id = $1 AND property_id = $2`, params: [orgId, propertyId] }];
  if (deps.length > 0) {
    out.push({
      text: `INSERT OR IGNORE INTO kp_formula_deps (org_id, property_id, depends_on, via_relation)
             SELECT $1, $2, json_extract(j.value, '$.d'), json_extract(j.value, '$.v') FROM json_each($3) j`,
      params: [orgId, propertyId, JSON.stringify(deps.map((d) => ({ d: d.dependsOn, v: d.via })))],
    });
  }
  return out;
}

/**
 * The cycle a property would close by reading `deps`, as property names in
 * order, or null. Follows kp_formula_deps across databases.
 */
export async function findCycle(executor: SqlExecutor, orgId: string, propertyId: string, name: string, deps: readonly Dep[]): Promise<string[] | null> {
  const parent = new Map<string, string>();
  let frontier = [...new Set(deps.map((d) => d.dependsOn))];
  for (const f of frontier) parent.set(f, propertyId);
  let found = frontier.includes(propertyId);
  let round = 0;
  for (; round < 256 && !found && frontier.length > 0 && parent.size < 20_000; round++) {
    const rows = await executor.execute<Record<string, unknown>>(
      `SELECT property_id, depends_on FROM kp_formula_deps WHERE org_id = $1 AND property_id IN (SELECT value FROM json_each($2))`,
      [orgId, JSON.stringify(frontier)],
    );
    const next: string[] = [];
    for (const r of rows.rows) {
      const from = String(r.property_id);
      const to = String(r.depends_on);
      if (to === propertyId) {
        parent.set(to + "#end", from);
        found = true;
        break;
      }
      if (!parent.has(to)) {
        parent.set(to, from);
        next.push(to);
      }
    }
    frontier = next;
  }
  // KA-3 review: a chain too long to follow to its end is refused, not assumed clear.
  if (!found && frontier.length > 0) return [name, "…a chain too long to check…", name];
  if (!found) return null;
  // Walk back from the end to the property itself.
  const path: string[] = [];
  let at = parent.get(propertyId + "#end") ?? propertyId;
  for (let i = 0; i < 64 && at !== propertyId; i++) {
    path.unshift(at);
    at = parent.get(at) ?? propertyId;
  }
  const names = await executor.execute<Record<string, unknown>>(
    `SELECT id, name FROM kp_db_properties WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))`,
    [orgId, JSON.stringify(path)],
  );
  const byId = new Map(names.rows.map((r) => [String(r.id), String(r.name)]));
  return [name, ...path.map((id) => byId.get(id) ?? id), name];
}

export function cycleResponse(requestId: string, cycle: string[]): Response {
  return validationError(requestId, { config: [`This would depend on itself: ${cycle.map((n) => n.slice(0, 60)).join(" → ")}`] });
}

/** Rewrites prop("Old") to prop("New") in a formula's source, by its tokens. */
export function renameInSource(source: string, oldName: string, newName: string): string {
  const toks = lex(source);
  let out = "";
  let last = 0;
  toks.forEach((t, i) => {
    const a = toks[i - 2];
    const b = toks[i - 1];
    if (t.kind === "string" && t.value === oldName && a?.text === "prop" && b?.text === "(") {
      out += source.slice(last, t.start) + JSON.stringify(newName);
      last = t.end;
    }
  });
  return out + source.slice(last);
}

export const DERIVED_TYPES: ReadonlySet<PropertyType> = new Set(["rollup", "formula"]);

/** `POST /formulas/check` — what a formula would give on this database, without saving it. */
export async function handleCheckFormula(ctx: RouteContext): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  const databaseId = typeof body.databaseId === "string" ? parsePagePublicId(body.databaseId) : null;
  if (!databaseId) return validationError(ctx.requestId, { databaseId: ["Must be a database id"] });
  if (typeof body.source !== "string") return validationError(ctx.requestId, { source: ["Must be the formula's text"] });
  const source = body.source;
  return requireDatabaseAccess(ctx, databaseId, "read", async ({ executor }) => {
    const props = await createDatabasesRepository(executor).listProperties(ctx.orgId, databaseId);
    if (!props.ok) return unavailable(ctx.requestId);
    const c = compile(source, schemaOf(databaseId, props.value));
    const out: CheckFormulaResponse = c.ok
      ? { resultType: c.value.resultType, volatile: c.value.volatile, dependsOn: c.value.dependsOn.map(publicDep), error: null }
      : { resultType: null, volatile: false, dependsOn: [], error: c.error };
    return successResponse(out, ctx.requestId);
  });
}
