// keeper-automation KU-4 (design §4.2): which automations a change to a row
// sets off, decided in the request that makes the change. The runs are
// statements for that change's own batch, so both land or neither does, and
// an automation's conditions are part of its statement: SQLite checks them
// against the values the batch has just written.

import type { AutomationTrigger } from "@saas/contracts/automations";
import type { PropertyValue } from "@saas/contracts/databases";
import type { SqlExecutor, SqlStatement } from "@saas/db/d1";
import { createAutomationsRepository, QUEUE_RUN_FIXED, queueRunStatement, type DbProperty, type TriggerSnapshot } from "@saas/db/databases";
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
}

const SNAPSHOT_TEXT_MAX = 500;

function short(v: PropertyValue): PropertyValue {
  return typeof v === "string" && v.length > SNAPSHOT_TEXT_MAX ? `${v.slice(0, SNAPSHOT_TEXT_MAX - 1)}…` : v;
}

/** Whether a change ends at `to`. A list holds what `to` lists, and did not before. */
export function becomes(from: PropertyValue, now: PropertyValue, to: PropertyValue): boolean {
  if (to === null) return now === null || (Array.isArray(now) && now.length === 0);
  if (to === false) return now !== true;
  if (Array.isArray(to)) {
    const holds = (v: PropertyValue) => Array.isArray(v) && to.every((x) => v.includes(x));
    return holds(now) && !holds(from);
  }
  if (typeof to === "object") return typeof now === "object" && now !== null && !Array.isArray(now) && now.start === to.start;
  return now === to;
}

export function sets(trigger: AutomationTrigger, event: RowEvent): boolean {
  if (trigger.type === "row.created") return event.created;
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
  const automations = (await createAutomationsRepository(executor).listEnabled(ctx.orgId, event.databaseId)).filter((a) => a.triggers.some((t) => sets(t, event)));
  if (automations.length === 0) return [];
  const snapshot: TriggerSnapshot = {
    actor: event.actor ?? effectiveActorId(ctx.actor),
    changes: event.changes.map((c) => ({ propertyId: propertyPublicId(c.property.id), from: short(c.from), to: short(c.to) })),
  };
  const queryProperties = queryPropertiesOf(properties);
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
    out.push(
      queueRunStatement(
        { id: `arn_${crypto.randomUUID().replace(/-/g, "")}`, orgId: ctx.orgId, databaseId: event.databaseId, rowId: event.rowId, automationId: a.id, snapshot, at },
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
