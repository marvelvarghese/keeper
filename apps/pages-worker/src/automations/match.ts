// keeper-automation KU-4 (design §4.2): which automations a change to a row
// sets off, decided in the request that makes the change. The runs are
// statements for that change's own batch, so both land or neither does, and
// an automation's conditions are part of its statement: SQLite checks them
// against the values the batch has just written.

import type { AutomationTrigger } from "@saas/contracts/automations";
import type { PropertyValue } from "@saas/contracts/databases";
import { GITHUB_STATE_PROPERTY, type GithubPrState } from "@saas/contracts/github";
import type { SqlExecutor, SqlStatement } from "@saas/db/d1";
import { createAutomationsRepository, createDatabasesRepository, githubLinkHolds, QUEUE_RUN_FIXED, queueRunStatement, type DbProperty, type GithubLink, type TriggerSnapshot } from "@saas/db/databases";
import { effectiveActorId } from "../agent-scope.js";
import { compileQuery, InvalidFilter } from "../databases/query.js";
import { queryPropertiesOf } from "../databases/query-properties.js";
import type { RouteContext, RowChange } from "../handlers/shared.js";
import { propertyPublicId } from "../ids.js";
import { wakeScheduler } from "../scheduler.js";

export interface RowEvent {
  databaseId: string;
  rowId: string;
  /** The row is new: its values changed from nothing. */
  created: boolean;
  changes: readonly RowChange[];
  /** Relation properties whose links changed. */
  relinked?: readonly string[];
  /** Who did it, when that is not the caller (a public form). */
  actor?: string;
  /** KU-7: the state of its pull request, as GitHub last said and says now. */
  github?: { from: GithubPrState | null; to: GithubPrState };
}

/** Links that changed, seen from the other end: its database, its own property (null when the relation is one-way) and its rows. */
export interface LinkChange {
  databaseId: string;
  propertyId: string | null;
  rowIds: readonly string[];
}

const SNAPSHOT_TEXT_MAX = 500;

function short(v: PropertyValue): PropertyValue {
  return typeof v === "string" && v.length > SNAPSHOT_TEXT_MAX ? `${v.slice(0, SNAPSHOT_TEXT_MAX - 1)}…` : v;
}

/** Whether a value is what a trigger names: nothing, unchecked (which a box never set is too), all a list asks for, a date's start. */
function is(v: PropertyValue, to: PropertyValue): boolean {
  if (to === null) return v === null || (Array.isArray(v) && v.length === 0);
  if (to === false) return v !== true;
  if (Array.isArray(to)) return Array.isArray(v) && to.every((x) => v.includes(x));
  if (typeof to === "object") return typeof v === "object" && v !== null && !Array.isArray(v) && v.start === to.start;
  return v === to;
}

/** Whether a change ends at `to`, and did not start there. */
export function becomes(from: PropertyValue, now: PropertyValue, to: PropertyValue): boolean {
  return is(now, to) && !is(from, to);
}

export function sets(trigger: AutomationTrigger, event: RowEvent): boolean {
  if (trigger.type === "row.created") return event.created;
  if (trigger.propertyId === GITHUB_STATE_PROPERTY) {
    return event.github !== undefined && (trigger.to === undefined || becomes(event.github.from, event.github.to, trigger.to));
  }
  const change = event.changes.find((c) => propertyPublicId(c.property.id) === trigger.propertyId);
  if (change) return trigger.to === undefined || becomes(change.from, change.to, trigger.to);
  // A relation has no value to compare: any change to its links.
  return trigger.to === undefined && (event.relinked ?? []).some((id) => propertyPublicId(id) === trigger.propertyId);
}

/**
 * The statements that queue a run of each automation `event` sets off, for
 * the end of its batch. None for a write an automation makes: automations do
 * not set each other off, or themselves.
 */
export async function matchAutomations(executor: SqlExecutor, ctx: RouteContext, event: RowEvent, properties: readonly DbProperty[]): Promise<SqlStatement[]> {
  if (ctx.origin === "automation") return [];
  if (!event.created && event.changes.length === 0 && (event.relinked ?? []).length === 0) return [];
  return queueRuns(executor, ctx.orgId, event, event.actor ?? effectiveActorId(ctx.actor), [event.rowId], async () => properties);
}

/** KU-7: the same for a pull request's new state, which no request brought: for the batch that stores it. */
export async function matchGithub(executor: SqlExecutor, link: GithubLink, to: GithubPrState): Promise<SqlStatement[]> {
  const event: RowEvent = { databaseId: link.databaseId, rowId: link.rowId, created: false, changes: [], github: { from: link.state, to } };
  const properties = () => propertiesOf(executor, link.orgId, link.databaseId);
  return queueRuns(executor, link.orgId, event, GITHUB_ACTOR, [link.rowId], properties, (n) => githubLinkHolds(link, n));
}

/** Who a run says made the change. */
export const GITHUB_ACTOR = "github";

async function propertiesOf(executor: SqlExecutor, orgId: string, databaseId: string): Promise<readonly DbProperty[]> {
  const properties = await createDatabasesRepository(executor).listProperties(orgId, databaseId);
  if (!properties.ok) throw new Error("the database's properties could not be read");
  return properties.value;
}

/**
 * The same for the rows at the other end of a two-way relation, whose own
 * relation property a link changes as much as this one's.
 */
export async function matchLinked(executor: SqlExecutor, ctx: RouteContext, links: readonly LinkChange[], actor?: string): Promise<SqlStatement[]> {
  if (ctx.origin === "automation") return [];
  const out: SqlStatement[] = [];
  for (const { databaseId, propertyId, rowIds } of links) {
    if (!propertyId || rowIds.length === 0) continue;
    const event: RowEvent = { databaseId, rowId: "", created: false, changes: [], relinked: [propertyId] };
    out.push(...(await queueRuns(executor, ctx.orgId, event, actor ?? effectiveActorId(ctx.actor), rowIds, () => propertiesOf(executor, ctx.orgId, databaseId))));
  }
  return out;
}

async function queueRuns(
  executor: SqlExecutor,
  orgId: string,
  event: RowEvent,
  actor: string,
  rowIds: readonly string[],
  properties: () => Promise<readonly DbProperty[]>,
  /** One more condition, its parameters starting at `$n`. */
  also?: (n: number) => { where: string; params: unknown[] },
): Promise<SqlStatement[]> {
  const automations = (await createAutomationsRepository(executor).listEnabled(orgId, event.databaseId)).filter((a) => a.triggers.some((t) => sets(t, event)));
  if (automations.length === 0) return [];
  const snapshot: TriggerSnapshot = {
    actor,
    changes: [
      ...event.changes.map((c) => ({ propertyId: propertyPublicId(c.property.id), from: short(c.from), to: short(c.to) })),
      ...(event.github ? [{ propertyId: GITHUB_STATE_PROPERTY, ...event.github }] : []),
    ],
  };
  const queryProperties = queryPropertiesOf(await properties());
  const at = new Date().toISOString();
  const out: SqlStatement[] = [];
  for (const a of automations) {
    let condition: { where: string; params: unknown[] };
    try {
      condition = compileQuery(a.conditions, undefined, queryProperties, QUEUE_RUN_FIXED);
    } catch (err) {
      // Its conditions no longer fit the database: a property is gone, and the
      // route that deleted it is turning this off. Never in the way of the edit.
      if (err instanceof InvalidFilter) continue;
      throw err;
    }
    if (also) {
      const more = also(QUEUE_RUN_FIXED + condition.params.length + 1);
      condition = { where: condition.where + more.where, params: [...condition.params, ...more.params] };
    }
    out.push(
      queueRunStatement(
        { orgId, databaseId: event.databaseId, rowIds, automationId: a.id, snapshot, at },
        condition,
      ),
    );
  }
  return out;
}

/** After the batch: the workspace's scheduler runs what was queued. */
export function runsQueued(ctx: RouteContext, statements: readonly SqlStatement[]): void {
  if (statements.length === 0) return;
  const run = wakeScheduler(ctx.env, ctx.orgId);
  if (ctx.execution) ctx.execution.waitUntil(run);
}
