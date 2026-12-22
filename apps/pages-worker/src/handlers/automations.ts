// keeper-automation KU-4: a database's automations (design §4.4).
//
//   GET    /databases/{id}/automations                       edit
//   POST   /databases/{id}/automations                       edit
//   PATCH  /databases/{id}/automations/{automation}          edit
//   DELETE /databases/{id}/automations/{automation}          edit
//   GET    /databases/{id}/automations/{automation}/runs     edit
//   POST   /databases/{id}/automations/{automation}/runs/{run}/retry   edit
//
// An automation runs with its author's access, and its author is whoever last
// said what it does: anyone else's change to its triggers, conditions or
// actions, or turning it on, makes it run as them. So nobody can point
// another person's access at something they cannot reach themselves.

import {
  AUTOMATION_LIMITS,
  TRIGGER_ACTOR_TOKEN,
  parseAutomation,
  type AutomationAction,
  type AutomationInput,
  type AutomationTrigger,
  type PublicAutomation,
  type PublicAutomationRun,
} from "@saas/contracts/automations";
import { GITHUB_STATE_PROPERTY } from "@saas/contracts/github";
import { TITLE_KEY, resolveActionValues, type ActionValue } from "@saas/contracts/actions";
import { COMPUTED_PROPERTY_TYPES, type PropertyFilterCondition, type PropertyFilterGroup } from "@saas/contracts/databases";
import type { SqlExecutor } from "@saas/db/d1";
import { checkValue, createAutomationsRepository, createDatabasesRepository, createSlackRepository, type Automation, type AutomationRun, type AutomationsRepository, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository } from "@saas/db/pages";
import { accessTo, atLeast, filterReadable, workspaceAccess } from "../access.js";
import { denied, type PageRouteEnv } from "../authz.js";
import { appendAutomationEvent } from "../automations/events.js";
import { compileQuery, InvalidFilter } from "../databases/query.js";
import { queryPropertiesOf } from "../databases/query-properties.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { parseLimit } from "../pagination.js";
import { wakeScheduler } from "../scheduler.js";
import { readValues, requireDatabaseAccess } from "./databases.js";
import { pageNotFound, readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";

const AUTOMATION_ID_RE = /^aut_[0-9a-f]{32}$/;
const RUN_ID_RE = /^arn_[0-9a-f]{32}$/;
const hex32 = () => crypto.randomUUID().replace(/-/g, "");

export function toPublicAutomation(a: Automation): PublicAutomation {
  return {
    id: a.id,
    databaseId: pagePublicId(a.databaseId),
    name: a.name,
    enabled: a.enabled,
    disabledReason: a.enabled ? null : (a.disabledReason ?? "off"),
    triggers: a.triggers,
    conditions: a.conditions,
    actions: a.actions,
    author: a.author,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    lastRunAt: a.lastRunAt,
    lastRunStatus: a.lastRunStatus,
  };
}

interface AutomationContext {
  repo: AutomationsRepository;
  executor: SqlExecutor;
  bindings: PageRouteEnv;
}

/** Edit on the database, held by a member or a key of the workspace; an agent and a guest are refused. */
function withAutomations(ctx: RouteContext, databaseId: Uuid, run: (c: AutomationContext) => Promise<Response>): Promise<Response> {
  return requireDatabaseAccess(ctx, databaseId, "write", async ({ executor, bindings }) => {
    if (ctx.actor.agent) return denied(ctx.requestId);
    const workspace = await workspaceAccess(bindings, ctx.actor, ctx.orgId, ctx.requestId);
    if (!workspace.member) return denied(ctx.requestId);
    try {
      return await run({ repo: createAutomationsRepository(executor), executor, bindings });
    } catch {
      return unavailable(ctx.requestId);
    }
  });
}

/** The same, for one automation of the database. */
function withAutomation(ctx: RouteContext, databaseId: Uuid, id: string, run: (c: AutomationContext & { automation: Automation }) => Promise<Response>): Promise<Response> {
  return withAutomations(ctx, databaseId, async (c) => {
    const automation = AUTOMATION_ID_RE.test(id) ? await c.repo.get(ctx.orgId, id) : null;
    if (!automation || automation.databaseId !== databaseId) return pageNotFound(ctx.requestId);
    return run({ ...c, automation });
  });
}

function* conditionsIn(group: PropertyFilterGroup): Generator<PropertyFilterCondition> {
  // As compileQuery reads it: `and` before `or`, and a node with either is a group whatever else it holds.
  for (const item of group.and ?? group.or ?? []) {
    if ("and" in item || "or" in item) yield* conditionsIn(item as PropertyFilterGroup);
    else yield item as PropertyFilterCondition;
  }
}

function isComputed(p: DbProperty): boolean {
  return p.type === "formula" || p.type === "rollup" || COMPUTED_PROPERTY_TYPES.has(p.type);
}

/** Values as they would be written, tokens filled in with the caller, checked against the database they go to. */
function checkValues(ctx: RouteContext, values: Record<string, ActionValue>, properties: DbProperty[]): Response | null {
  const me = ctx.actor.subjectId;
  // Whoever it turns out to be, a person: a key saving this is not one.
  const someone = me.startsWith("usr_") ? me : `usr_${"0".repeat(32)}`;
  const swap = (v: unknown): unknown => (v === TRIGGER_ACTOR_TOKEN ? [someone] : Array.isArray(v) ? v.map((x) => (x === TRIGGER_ACTOR_TOKEN ? someone : x)) : v);
  const filled = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, swap(v)])) as Record<string, ActionValue>;
  const { [TITLE_KEY]: title, ...rest } = resolveActionValues(filled, { now: new Date(), userId: me });
  if (title !== undefined && title !== null && typeof title !== "string") return validationError(ctx.requestId, { actions: ["A row's name must be text"] });
  const read = readValues(rest, properties, ctx.requestId);
  return read instanceof Response ? read : null;
}

/** The automation against the database it watches and those it writes to, all with the caller's access. */
async function checkAgainstDatabase(ctx: RouteContext, c: AutomationContext, databaseId: Uuid, input: { triggers: AutomationTrigger[]; conditions: PropertyFilterGroup | null; actions: AutomationAction[] }): Promise<Response | null> {
  const dbs = createDatabasesRepository(c.executor);
  const listed = await dbs.listProperties(ctx.orgId, databaseId);
  if (!listed.ok) return unavailable(ctx.requestId);
  const properties = listed.value;
  const find = (id: string) => properties.find((p) => propertyPublicId(p.id) === id);

  for (const t of input.triggers) {
    if (t.type !== "property.changed") continue;
    if (t.propertyId === GITHUB_STATE_PROPERTY) {
      if (properties.some((p) => p.type === "url")) continue;
      return validationError(ctx.requestId, { triggers: ["Add a URL property for the pull request first"] });
    }
    const property = find(t.propertyId);
    if (!property || isComputed(property)) return validationError(ctx.requestId, { triggers: ["Must watch a property of this database that people fill in"] });
    if (t.to === undefined || t.to === null) continue;
    const to = property.type === "relation" ? null : checkValue(property.type, property.config, t.to);
    if (!to?.ok) return validationError(ctx.requestId, { triggers: [`${property.name} can't change to that value`] });
    // As a row would hold it (an email trimmed, say), or it would never match.
    t.to = to.value;
  }

  if (input.conditions) {
    try {
      const compiled = compileQuery(input.conditions, undefined, queryPropertiesOf(properties), 2);
      // Run once here: a condition the database refuses must not first be found out by someone's edit.
      await c.executor.execute(`SELECT 1 AS ok FROM kp_pages r WHERE r.org_id = $1 AND r.database_id = $2${compiled.where} LIMIT 1`, [ctx.orgId, databaseId, ...compiled.params]);
    } catch (err) {
      if (err instanceof InvalidFilter) return validationError(ctx.requestId, { conditions: [err.message] });
      throw err;
    }
    // Conditions are checked in the write's own batch, before formulas and rollups follow it.
    for (const cond of conditionsIn(input.conditions)) {
      const p = find(cond.property);
      if (p && (p.type === "formula" || p.type === "rollup")) return validationError(ctx.requestId, { conditions: ["Can't use a formula or a rollup"] });
    }
  }

  /** The properties of a database the caller may edit, or null: absent and not allowed look the same. */
  const editable = async (id: string): Promise<DbProperty[] | null> => {
    if (id === databaseId) return properties;
    if (!atLeast(await accessTo(c.bindings, ctx.actor, ctx.orgId, id, ctx.requestId), "edit")) return null;
    const page = await createPagesRepository(c.executor).getPage(ctx.orgId, id as Uuid);
    if (!page.ok || page.value.kind !== "database" || page.value.trashedAt) return null;
    const theirs = await dbs.listProperties(ctx.orgId, id);
    return theirs.ok ? theirs.value : null;
  };

  for (const a of input.actions) {
    if (a.type === "add_row") {
      const id = parsePagePublicId(a.databaseId);
      const theirs = id ? await editable(id) : null;
      if (!theirs) return validationError(ctx.requestId, { actions: ["Add a row: choose a database you can edit"] });
      const bad = checkValues(ctx, a.values, theirs);
      if (bad) return bad;
    } else if (a.type === "set_values") {
      let theirs: DbProperty[] | null = properties;
      if (a.through) {
        const property = find(a.through);
        const target = property?.type === "relation" ? parsePagePublicId(property.config.targetDatabaseId ?? "") : null;
        theirs = target ? await editable(target) : null;
        if (!theirs) return validationError(ctx.requestId, { actions: ["Set values: choose a relation to a database you can edit"] });
      }
      const bad = checkValues(ctx, a.values, theirs);
      if (bad) return bad;
    } else if (a.type === "notify" && a.to.personPropertyId && find(a.to.personPropertyId)?.type !== "person") {
      return validationError(ctx.requestId, { actions: ["Notify: choose a person property"] });
    } else if (a.type === "slack") {
      const channel = await createSlackRepository(c.executor).get(ctx.orgId, a.destinationId);
      if (!channel || channel.disabledAt) return validationError(ctx.requestId, { actions: ["Slack: choose a channel from Settings that is on"] });
    }
  }
  return null;
}

const by = (ctx: RouteContext) => ({ actorType: ctx.actor.subjectType, actorId: ctx.actor.subjectId, requestId: ctx.requestId });

function tooMany(ctx: RouteContext): Response {
  return errorResponse("conflict", `A database has at most ${AUTOMATION_LIMITS.perDatabase} automations, ${AUTOMATION_LIMITS.enabledPerDatabase} of them on`, 409, ctx.requestId);
}

export function handleListAutomations(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  return withAutomations(ctx, databaseId, async ({ repo }) => successResponse({ automations: (await repo.list(ctx.orgId, databaseId)).map(toPublicAutomation) }, ctx.requestId));
}

export async function handleCreateAutomation(ctx: RouteContext, databaseId: Uuid): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  return withAutomations(ctx, databaseId, async (c) => {
    const parsed = parseAutomation(body, false);
    if (!parsed.ok) return validationError(ctx.requestId, { [parsed.field]: [parsed.error] });
    const input = parsed.value as AutomationInput;
    const bad = await checkAgainstDatabase(ctx, c, databaseId, { triggers: input.triggers, conditions: input.conditions ?? null, actions: input.actions });
    if (bad) return bad;
    const id = `aut_${hex32()}`;
    const made = await c.repo.create(
      {
        id,
        orgId: ctx.orgId,
        databaseId,
        name: input.name,
        enabled: input.enabled ?? true,
        triggers: input.triggers,
        conditions: input.conditions ?? null,
        actions: input.actions,
        author: ctx.actor.subjectId,
        createdAt: new Date().toISOString(),
      },
      { total: AUTOMATION_LIMITS.perDatabase, enabled: AUTOMATION_LIMITS.enabledPerDatabase },
    );
    if (!made) return tooMany(ctx);
    const automation = await c.repo.get(ctx.orgId, id);
    if (!automation) return unavailable(ctx.requestId);
    await appendAutomationEvent(c.executor, "automation.created", automation, by(ctx), `Added the automation ${automation.name}`);
    return successResponse({ automation: toPublicAutomation(automation) }, ctx.requestId, 201);
  });
}

export async function handleUpdateAutomation(ctx: RouteContext, databaseId: Uuid, id: string): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  return withAutomation(ctx, databaseId, id, async (c) => {
    const { automation } = c;
    const parsed = parseAutomation(body, true);
    if (!parsed.ok) return validationError(ctx.requestId, { [parsed.field]: [parsed.error] });
    const change = parsed.value;
    if (Object.keys(change).length === 0) return validationError(ctx.requestId, { body: ["Send something to change"] });
    const redefines = change.triggers !== undefined || change.conditions !== undefined || change.actions !== undefined;
    const turnsOn = change.enabled === true && !automation.enabled;
    if (redefines || turnsOn) {
      // All of it is checked, not only what was sent: it all runs as the caller from now on.
      const bad = await checkAgainstDatabase(ctx, c, databaseId, {
        triggers: change.triggers ?? automation.triggers,
        conditions: change.conditions === undefined ? automation.conditions : change.conditions,
        actions: change.actions ?? automation.actions,
      });
      if (bad) return bad;
      // The size is the whole's too, not each field's as it is sent.
      const whole = parseAutomation({ name: automation.name, triggers: automation.triggers, conditions: automation.conditions, actions: automation.actions, ...change }, false);
      if (!whole.ok) return validationError(ctx.requestId, { [whole.field]: [whole.error] });
    }
    const done = await c.repo.update(
      ctx.orgId,
      id,
      { ...change, ...(redefines || turnsOn ? { author: ctx.actor.subjectId } : {}) },
      new Date().toISOString(),
      AUTOMATION_LIMITS.enabledPerDatabase,
    );
    const after = await c.repo.get(ctx.orgId, id);
    if (!after) return pageNotFound(ctx.requestId);
    if (!done) return tooMany(ctx);
    await appendAutomationEvent(c.executor, "automation.updated", after, by(ctx), `Changed the automation ${after.name}`, { enabled: after.enabled });
    return successResponse({ automation: toPublicAutomation(after) }, ctx.requestId);
  });
}

export function handleDeleteAutomation(ctx: RouteContext, databaseId: Uuid, id: string): Promise<Response> {
  return withAutomation(ctx, databaseId, id, async ({ repo, executor, automation }) => {
    if (!(await repo.delete(ctx.orgId, id))) return pageNotFound(ctx.requestId);
    await appendAutomationEvent(executor, "automation.deleted", automation, by(ctx), `Deleted the automation ${automation.name}`);
    return successResponse({ id, deleted: true }, ctx.requestId);
  });
}

/** Runs as the caller may see them: a row they cannot open has no id or title. */
async function present(ctx: RouteContext, c: AutomationContext, runs: AutomationRun[]): Promise<PublicAutomationRun[]> {
  const rowIds = [...new Set(runs.map((r) => r.rowId))];
  const readable = new Set(await filterReadable(c.bindings, ctx.actor, ctx.orgId, rowIds, (id) => id, ctx.requestId));
  const titles = await c.executor.execute<{ id: string; title: string }>(
    `SELECT id, title FROM kp_pages WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))`,
    [ctx.orgId, JSON.stringify([...readable])],
  );
  const title = new Map(titles.rows.map((r) => [String(r.id), String(r.title)]));
  return runs.map((r) => ({
    id: r.id,
    status: r.status,
    row: title.has(r.rowId) ? { id: pagePublicId(r.rowId), title: title.get(r.rowId)! } : null,
    attempts: r.attempts,
    nextAttemptAt: r.status === "queued" ? r.nextAttemptAt : null,
    error: r.error,
    createdAt: r.createdAt,
    finishedAt: r.finishedAt,
  }));
}

export function handleListAutomationRuns(ctx: RouteContext, databaseId: Uuid, id: string): Promise<Response> {
  return withAutomation(ctx, databaseId, id, async (c) => {
    const url = new URL(ctx.request.url);
    const limit = parseLimit(url, 25);
    if (!limit.ok) return validationError(ctx.requestId, { [limit.field]: [limit.reason] });
    // The cursor is the last run of the page before.
    const cursor = url.searchParams.get("cursor");
    const before = cursor === null ? undefined : RUN_ID_RE.test(cursor) ? await c.repo.getRun(ctx.orgId, id, cursor) : null;
    if (before === null) return validationError(ctx.requestId, { cursor: ["Invalid cursor"] });
    const runs = await c.repo.listRuns(ctx.orgId, id, limit.value + 1, before);
    const page = runs.slice(0, limit.value);
    return successResponse({ runs: await present(ctx, c, page), nextCursor: runs.length > limit.value ? page[page.length - 1]!.id : null }, ctx.requestId);
  });
}

export function handleRetryAutomationRun(ctx: RouteContext, databaseId: Uuid, id: string, runId: string): Promise<Response> {
  return withAutomation(ctx, databaseId, id, async (c) => {
    if (!RUN_ID_RE.test(runId)) return pageNotFound(ctx.requestId);
    const run = await c.repo.getRun(ctx.orgId, id, runId);
    if (!run) return pageNotFound(ctx.requestId);
    if (!c.automation.enabled) return errorResponse("conflict", "Turn the automation on first", 409, ctx.requestId);
    const queued = await c.repo.retryRun(ctx.orgId, id, runId, new Date().toISOString());
    if (!queued) return errorResponse("conflict", "Only a failed or skipped run can be tried again", 409, ctx.requestId);
    const wake = wakeScheduler(ctx.env, ctx.orgId);
    if (ctx.execution) ctx.execution.waitUntil(wake);
    else await wake;
    return successResponse({ run: (await present(ctx, c, [queued]))[0]! }, ctx.requestId, 202);
  });
}
