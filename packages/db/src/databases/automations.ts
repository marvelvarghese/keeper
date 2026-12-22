// keeper-automation KU-4: kp_automations and kp_automation_runs, migration
// 500. Every query is scoped by organization. pages-worker decides what
// matches (automations/match.ts) and runs it (automations/run.ts).

import type { AutomationAction, AutomationDisabledReason, AutomationRunStatus, AutomationTrigger } from "@saas/contracts/automations";
import type { PropertyFilterGroup } from "@saas/contracts/databases";
import type { SqlExecutor, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface Automation {
  id: string;
  orgId: string;
  databaseId: string;
  name: string;
  enabled: boolean;
  disabledReason: AutomationDisabledReason | null;
  enabledAt: string;
  triggers: AutomationTrigger[];
  conditions: PropertyFilterGroup | null;
  actions: AutomationAction[];
  author: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastRunStatus: AutomationRunStatus | null;
}

export interface TriggerSnapshot {
  /** Who made the change: `usr_`, `agc_`, `sp_` or a form's `view_` id. */
  actor: string;
  /** What changed: public property ids, with old and new values. Empty for a new row. */
  changes: Array<{ propertyId: string; from: unknown; to: unknown }>;
}

export interface AutomationRun {
  id: string;
  orgId: string;
  automationId: string;
  rowId: string;
  status: AutomationRunStatus;
  attempts: number;
  doneActions: number;
  nextAttemptAt: string;
  snapshot: TriggerSnapshot;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** A failed run is tried again after these many minutes; then it stays failed. */
export const RUN_RETRY_MINUTES = [1, 5, 30] as const;
/** This many failures in a row turn an automation off. */
export const FAILURES_TO_DISABLE = 20;
/** A run still `running` after this long lost its worker: it goes back in the queue. */
export const RUN_STALE_MS = 15 * 60_000;
export const RUN_KEPT_DAYS = 30;

function parse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapAutomation(r: Row): Automation {
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    databaseId: String(r.database_id),
    name: String(r.name),
    enabled: Number(r.enabled) === 1,
    disabledReason: r.disabled_reason == null ? null : (String(r.disabled_reason) as AutomationDisabledReason),
    enabledAt: String(r.enabled_at),
    triggers: parse<AutomationTrigger[]>(r.triggers, []),
    conditions: parse<PropertyFilterGroup | null>(r.conditions, null),
    actions: parse<AutomationAction[]>(r.actions, []),
    author: String(r.author),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    lastRunAt: r.last_run_at == null ? null : String(r.last_run_at),
    lastRunStatus: r.last_run_status == null ? null : (String(r.last_run_status) as AutomationRunStatus),
  };
}

function mapRun(r: Row): AutomationRun {
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    automationId: String(r.automation_id),
    rowId: String(r.row_id),
    status: String(r.status) as AutomationRunStatus,
    attempts: Number(r.attempts),
    doneActions: Number(r.done_actions),
    nextAttemptAt: String(r.next_attempt_at),
    snapshot: parse<TriggerSnapshot>(r.trigger_snapshot, { actor: "", changes: [] }),
    error: r.error == null ? null : String(r.error),
    createdAt: String(r.created_at),
    finishedAt: r.finished_at == null ? null : String(r.finished_at),
  };
}

const SELECT = `SELECT a.*, (SELECT r.status FROM kp_automation_runs r WHERE r.automation_id = a.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_run_status
  FROM kp_automations a`;

export interface AutomationChange {
  name?: string;
  enabled?: boolean;
  triggers?: AutomationTrigger[];
  conditions?: PropertyFilterGroup | null;
  actions?: AutomationAction[];
  /** Set whenever what it does changes, or it is turned on. */
  author?: string;
}

/** Every method throws when the database does. */
export interface AutomationsRepository {
  list(orgId: string, databaseId: string): Promise<Automation[]>;
  /** Those that are on, for the matcher: one indexed read, no run log. */
  listEnabled(orgId: string, databaseId: string): Promise<Automation[]>;
  get(orgId: string, id: string): Promise<Automation | null>;
  /** False when the database already holds the most it may, or has the most turned on. */
  create(a: Omit<Automation, "updatedAt" | "lastRunAt" | "lastRunStatus" | "disabledReason" | "enabledAt">, limits: { total: number; enabled: number }): Promise<boolean>;
  /** False when turning it on would pass `maxEnabled`, or it is gone. */
  update(orgId: string, id: string, change: AutomationChange, at: string, maxEnabled: number): Promise<boolean>;
  delete(orgId: string, id: string): Promise<boolean>;
  /** Turns it off for `reason`; false when it was off already. Its waiting runs are skipped. */
  disable(orgId: string, id: string, reason: AutomationDisabledReason, at: string): Promise<boolean>;

  listRuns(orgId: string, automationId: string, limit: number, before?: { createdAt: string; id: string }): Promise<AutomationRun[]>;
  getRun(orgId: string, automationId: string, id: string): Promise<AutomationRun | null>;
  /** Queues a failed or skipped run again, at the action it stopped at. Null when it is neither. */
  retryRun(orgId: string, automationId: string, id: string, at: string): Promise<AutomationRun | null>;

  /** Due queued runs, oldest first: candidates for `claim`. */
  due(orgId: string, at: string, limit: number): Promise<string[]>;
  /** Marks a queued run running; null when another alarm has it. */
  claim(orgId: string, id: string, at: string): Promise<AutomationRun | null>;
  actionDone(orgId: string, id: string, done: number): Promise<void>;
  finish(orgId: string, id: string, status: "succeeded" | "failed" | "skipped", error: string | null, at: string): Promise<void>;
  requeue(orgId: string, id: string, error: string, nextAt: string): Promise<void>;
  /** The latest finished runs since it was last turned on are all failures, `n` of them. */
  failedInARow(orgId: string, automationId: string, n: number): Promise<boolean>;
  /** Puts runs whose worker died back in the queue, and drops old finished ones. */
  sweep(orgId: string, now: Date): Promise<void>;
  /** When a run is next due (or goes stale), or null. */
  nextDue(orgId: string): Promise<string | null>;
}

/**
 * The statement that queues a run, for the batch that changes the row. `where`
 * is the automation's conditions compiled over the row (`r`), so they are
 * checked against what the batch has just written; its parameters start at $8.
 */
export function queueRunStatement(
  run: { id: string; orgId: string; databaseId: string; rowId: string; automationId: string; snapshot: TriggerSnapshot; at: string },
  condition: { where: string; params: unknown[] },
): SqlStatement {
  return {
    text: `INSERT INTO kp_automation_runs (id, org_id, automation_id, row_id, status, next_attempt_at, trigger_snapshot, created_at)
           SELECT $3, $1, $4, $2, 'queued', $5, $6, $5
             FROM kp_pages r
            WHERE r.org_id = $1 AND r.id = $2 AND r.database_id = $7 AND r.trashed_at IS NULL
              AND EXISTS (SELECT 1 FROM kp_automations a WHERE a.org_id = $1 AND a.id = $4 AND a.enabled = 1)${condition.where}`,
    params: [run.orgId, run.rowId, run.id, run.automationId, run.at, JSON.stringify(run.snapshot), run.databaseId, ...condition.params],
  };
}
export const QUEUE_RUN_FIXED = 7;

/** Turns off the automations that use any of these properties (public ids), for the batch or right after it. */
export function disableUsingStatements(orgId: string, propertyPublicIds: readonly string[], at: string): SqlStatement[] {
  return propertyPublicIds.flatMap((id) => {
    const uses = `org_id = $1 AND enabled = 1 AND instr(triggers || coalesce(conditions, '') || actions, $2) > 0`;
    return [
      {
        text: `UPDATE kp_automation_runs SET status = 'skipped', error = 'The automation was turned off', finished_at = $3
               WHERE org_id = $1 AND status = 'queued' AND automation_id IN (SELECT id FROM kp_automations WHERE ${uses})`,
        params: [orgId, id, at],
      },
      { text: `UPDATE kp_automations SET enabled = 0, disabled_reason = 'property_changed', updated_at = $3 WHERE ${uses}`, params: [orgId, id, at] },
    ];
  });
}

export function createAutomationsRepository(executor: SqlExecutor): AutomationsRepository {
  const one = async (sql: string, params: unknown[]) => (await executor.execute<Row>(sql, params)).rows[0];
  const skipQueued = (orgId: string, id: string, at: string, error: string, extra = ""): SqlStatement => ({
    text: `UPDATE kp_automation_runs SET status = 'skipped', error = $4, finished_at = $3 WHERE org_id = $1 AND automation_id = $2 AND status = 'queued'${extra}`,
    params: [orgId, id, at, error],
  });

  return {
    async list(orgId, databaseId) {
      const res = await executor.execute<Row>(`${SELECT} WHERE a.org_id = $1 AND a.database_id = $2 ORDER BY a.created_at, a.id`, [orgId, databaseId]);
      return res.rows.map(mapAutomation);
    },
    async listEnabled(orgId, databaseId) {
      const res = await executor.execute<Row>(`SELECT * FROM kp_automations WHERE org_id = $1 AND database_id = $2 AND enabled = 1 ORDER BY created_at, id`, [orgId, databaseId]);
      return res.rows.map(mapAutomation);
    },
    async get(orgId, id) {
      const row = await one(`${SELECT} WHERE a.org_id = $1 AND a.id = $2`, [orgId, id]);
      return row ? mapAutomation(row) : null;
    },
    async create(a, limits) {
      const res = await executor.execute<Row>(
        `INSERT INTO kp_automations (id, org_id, database_id, name, enabled, disabled_reason, enabled_at, triggers, conditions, actions, author, created_by, created_at, updated_at)
         SELECT $1, $2, $3, $4, $5, CASE WHEN $5 = 1 THEN NULL ELSE 'off' END, $6, $7, $8, $9, $10, $10, $6, $6
          WHERE (SELECT COUNT(*) FROM kp_automations WHERE org_id = $2 AND database_id = $3) < $11
            AND ($5 = 0 OR (SELECT COUNT(*) FROM kp_automations WHERE org_id = $2 AND database_id = $3 AND enabled = 1) < $12)
         RETURNING id`,
        [
          a.id,
          a.orgId,
          a.databaseId,
          a.name,
          a.enabled ? 1 : 0,
          a.createdAt,
          JSON.stringify(a.triggers),
          a.conditions ? JSON.stringify(a.conditions) : null,
          JSON.stringify(a.actions),
          a.author,
          limits.total,
          limits.enabled,
        ],
      );
      return res.rows.length > 0;
    },
    async update(orgId, id, change, at, maxEnabled) {
      const params: unknown[] = [orgId, id, at];
      const sets = ["updated_at = $3"];
      const set = (column: string, value: unknown) => {
        params.push(value);
        sets.push(`${column} = $${params.length}`);
      };
      if (change.name !== undefined) set("name", change.name);
      if (change.triggers !== undefined) set("triggers", JSON.stringify(change.triggers));
      if (change.conditions !== undefined) set("conditions", change.conditions ? JSON.stringify(change.conditions) : null);
      if (change.actions !== undefined) set("actions", JSON.stringify(change.actions));
      if (change.author !== undefined) set("author", change.author);
      let guard = "";
      if (change.enabled === true) {
        sets.push("enabled_at = CASE WHEN enabled = 1 THEN enabled_at ELSE $3 END", "enabled = 1", "disabled_reason = NULL");
        params.push(maxEnabled);
        guard = ` AND (enabled = 1 OR (SELECT COUNT(*) FROM kp_automations o WHERE o.org_id = $1 AND o.database_id = kp_automations.database_id AND o.enabled = 1) < $${params.length})`;
      } else if (change.enabled === false) {
        sets.push("disabled_reason = CASE WHEN enabled = 1 THEN 'off' ELSE disabled_reason END", "enabled = 0");
      }
      const statements: SqlStatement[] = [{ text: `UPDATE kp_automations SET ${sets.join(", ")} WHERE org_id = $1 AND id = $2${guard} RETURNING id`, params }];
      if (change.enabled === false) statements.push(skipQueued(orgId, id, at, "The automation was turned off"));
      if (change.actions !== undefined) {
        // `done_actions` counts into the old list: a half-done run stops, and a retry starts over.
        statements.push(skipQueued(orgId, id, at, "The automation was changed", " AND done_actions > 0"));
        statements.push({ text: `UPDATE kp_automation_runs SET done_actions = 0 WHERE org_id = $1 AND automation_id = $2 AND status IN ('failed', 'skipped')`, params: [orgId, id] });
      }
      return (await executeBatch(executor, statements))[0]!.rows.length > 0;
    },
    async delete(orgId, id) {
      const res = await executeBatch(executor, [
        { text: `DELETE FROM kp_automations WHERE org_id = $1 AND id = $2 RETURNING id`, params: [orgId, id] },
        { text: `DELETE FROM kp_automation_runs WHERE org_id = $1 AND automation_id = $2`, params: [orgId, id] },
      ]);
      return res[0]!.rows.length > 0;
    },
    async disable(orgId, id, reason, at) {
      const res = await executeBatch(executor, [
        {
          text: `UPDATE kp_automations SET enabled = 0, disabled_reason = $3, updated_at = $4 WHERE org_id = $1 AND id = $2 AND enabled = 1 RETURNING id`,
          params: [orgId, id, reason, at],
        },
        skipQueued(orgId, id, at, "The automation was turned off"),
      ]);
      return res[0]!.rows.length > 0;
    },

    async listRuns(orgId, automationId, limit, before) {
      const params: unknown[] = [orgId, automationId, limit];
      if (before) params.push(before.createdAt, before.id);
      const res = await executor.execute<Row>(
        `SELECT * FROM kp_automation_runs WHERE org_id = $1 AND automation_id = $2 ${before ? "AND (created_at < $4 OR (created_at = $4 AND id < $5))" : ""}
         ORDER BY created_at DESC, id DESC LIMIT $3`,
        params,
      );
      return res.rows.map(mapRun);
    },
    async getRun(orgId, automationId, id) {
      const row = await one(`SELECT * FROM kp_automation_runs WHERE org_id = $1 AND automation_id = $2 AND id = $3`, [orgId, automationId, id]);
      return row ? mapRun(row) : null;
    },
    async retryRun(orgId, automationId, id, at) {
      const row = await one(
        `UPDATE kp_automation_runs SET status = 'queued', attempts = 0, next_attempt_at = $4, error = NULL, finished_at = NULL
          WHERE org_id = $1 AND automation_id = $2 AND id = $3 AND status IN ('failed', 'skipped') RETURNING *`,
        [orgId, automationId, id, at],
      );
      return row ? mapRun(row) : null;
    },

    async due(orgId, at, limit) {
      const res = await executor.execute<Row>(
        `SELECT id FROM kp_automation_runs WHERE org_id = $1 AND status = 'queued' AND next_attempt_at <= $2 ORDER BY next_attempt_at, created_at, id LIMIT $3`,
        [orgId, at, limit],
      );
      return res.rows.map((r) => String(r.id));
    },
    async claim(orgId, id, at) {
      const row = await one(
        `UPDATE kp_automation_runs SET status = 'running', attempts = attempts + 1, started_at = $3 WHERE org_id = $1 AND id = $2 AND status = 'queued' RETURNING *`,
        [orgId, id, at],
      );
      return row ? mapRun(row) : null;
    },
    async actionDone(orgId, id, done) {
      await executor.execute(`UPDATE kp_automation_runs SET done_actions = $3 WHERE org_id = $1 AND id = $2`, [orgId, id, done]);
    },
    async finish(orgId, id, status, error, at) {
      await executeBatch(executor, [
        {
          text: `UPDATE kp_automation_runs SET status = $3, error = $4, finished_at = $5 WHERE org_id = $1 AND id = $2`,
          params: [orgId, id, status, error, at],
        },
        { text: `UPDATE kp_automations SET last_run_at = $3 WHERE org_id = $1 AND id = (SELECT automation_id FROM kp_automation_runs WHERE id = $2)`, params: [orgId, id, at] },
      ]);
    },
    async requeue(orgId, id, error, nextAt) {
      await executor.execute(`UPDATE kp_automation_runs SET status = 'queued', error = $3, next_attempt_at = $4 WHERE org_id = $1 AND id = $2`, [orgId, id, error, nextAt]);
    },
    async failedInARow(orgId, automationId, n) {
      const res = await executor.execute<Row>(
        `SELECT r.status FROM kp_automation_runs r JOIN kp_automations a ON a.id = r.automation_id
          WHERE r.org_id = $1 AND r.automation_id = $2 AND r.status IN ('succeeded', 'failed') AND r.finished_at >= a.enabled_at
          ORDER BY r.finished_at DESC, r.id DESC LIMIT $3`,
        [orgId, automationId, n],
      );
      return res.rows.length === n && res.rows.every((r) => r.status === "failed");
    },
    async sweep(orgId, now) {
      const stale = new Date(now.getTime() - RUN_STALE_MS).toISOString();
      const old = new Date(now.getTime() - RUN_KEPT_DAYS * 86_400_000).toISOString();
      const last = RUN_RETRY_MINUTES.length + 1;
      await executeBatch(executor, [
        {
          text: `UPDATE kp_automation_runs SET status = CASE WHEN attempts >= $4 THEN 'failed' ELSE 'queued' END, error = 'It stopped before it finished',
                        finished_at = CASE WHEN attempts >= $4 THEN $3 ELSE NULL END, next_attempt_at = $3
                  WHERE org_id = $1 AND status = 'running' AND started_at < $2`,
          params: [orgId, stale, now.toISOString(), last],
        },
        { text: `DELETE FROM kp_automation_runs WHERE org_id = $1 AND status IN ('succeeded', 'failed', 'skipped') AND created_at < $2`, params: [orgId, old] },
      ]);
    },
    async nextDue(orgId) {
      const row = await one(
        `SELECT (SELECT MIN(next_attempt_at) FROM kp_automation_runs WHERE org_id = $1 AND status = 'queued') AS queued,
                (SELECT MIN(started_at) FROM kp_automation_runs WHERE org_id = $1 AND status = 'running') AS running`,
        [orgId],
      );
      const times: number[] = [];
      if (row?.queued != null) times.push(Date.parse(String(row.queued)));
      if (row?.running != null) times.push(Date.parse(String(row.running)) + RUN_STALE_MS + 1000);
      return times.length > 0 ? new Date(Math.min(...times)).toISOString() : null;
    },
  };
}
