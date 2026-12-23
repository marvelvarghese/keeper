import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MeetingsResult } from "./types.js";

// Which meetings a workspace lets its people record (keeper-consent KW-3).
// meetings-worker decides what a rule means and who may change it.

export type RuleAction = "warn" | "confirm" | "block";

export type RuleCondition =
  /** Someone invited who is not of this workspace. */
  | { kind: "outside" }
  | { kind: "domain"; domains: string[] }
  | { kind: "title"; words: string[] }
  | { kind: "no_event" };

export interface RecordingRule {
  id: Uuid;
  orgId: Uuid;
  action: RuleAction;
  when: RuleCondition;
  message: string | null;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecordingRulesRepository {
  /** In the order they were made. */
  listRules(orgId: Uuid): Promise<MeetingsResult<RecordingRule[]>>;
  /** Null when the workspace has `max` already. `record` (the audit entry) lands with it, or neither does. */
  createRule(
    input: { id: Uuid; orgId: Uuid; action: RuleAction; when: RuleCondition; message: string | null; actor: string; at: Date; max: number },
    record: readonly SqlStatement[],
  ): Promise<MeetingsResult<RecordingRule | null>>;
  /** Null when there is no such rule. */
  updateRule(
    orgId: Uuid,
    id: Uuid,
    to: Pick<RecordingRule, "action" | "when" | "message">,
    actor: string,
    at: Date,
    record: readonly SqlStatement[],
  ): Promise<MeetingsResult<RecordingRule | null>>;
  deleteRule(orgId: Uuid, id: Uuid, record: readonly SqlStatement[]): Promise<MeetingsResult<boolean>>;
  /** The rules confirmed for a meeting, and when. */
  listConfirmations(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Map<string, Date>>>;
  /** Only the rule as it was read: nothing when it has changed since `version`. */
  confirmRule(orgId: Uuid, meetingId: Uuid, ruleId: Uuid, version: Date, actor: string, at: Date): Promise<MeetingsResult<void>>;
  /**
   * Whether any of these addresses (lower case) is neither a member's of the
   * workspace (the one they sign in with, or of the calendar they connected)
   * nor on a domain it has verified.
   */
  hasOutsider(orgId: Uuid, emails: readonly string[]): Promise<MeetingsResult<boolean>>;
}

type Row = Record<string, unknown>;

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

function mapRule(row: Row): RecordingRule {
  return {
    id: String(row.id) as Uuid,
    orgId: String(row.org_id) as Uuid,
    action: String(row.action) as RuleAction,
    when: JSON.parse(String(row.conditions)) as RuleCondition,
    message: row.message === null || row.message === undefined ? null : String(row.message),
    updatedBy: String(row.updated_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

export function createRecordingRulesRepository(executor: SqlExecutor): RecordingRulesRepository {
  return {
    async listRules(orgId) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT * FROM kw_rules WHERE org_id = $1 ORDER BY position, created_at, id`, [orgId]);
        return { ok: true, value: rows.map(mapRule) };
      } catch {
        return internal("Failed to read the recording rules");
      }
    },

    async createRule(input, record) {
      const at = input.at.toISOString();
      try {
        // Counted first: with the last place taken by someone else meanwhile,
        // a rule over the limit is made, which harms nothing.
        const { rows } = await executor.execute<{ n: number }>(`SELECT COUNT(*) AS n FROM kw_rules WHERE org_id = $1`, [input.orgId]);
        if (Number(rows[0]?.n ?? 0) >= input.max) return { ok: true, value: null };
        const [made] = await executeBatch(executor, [
          {
            text: `INSERT INTO kw_rules (id, org_id, action, conditions, message, position, updated_by, created_at, updated_at)
                   SELECT $1, $2, $3, $4, $5, COALESCE((SELECT MAX(position) FROM kw_rules WHERE org_id = $2), 0) + 1, $6, $7, $7
                   RETURNING *`,
            params: [input.id, input.orgId, input.action, JSON.stringify(input.when), input.message, input.actor, at],
          },
          ...record,
        ]);
        const row = made?.rows[0] as Row | undefined;
        return row ? { ok: true, value: mapRule(row) } : internal("Failed to add the recording rule");
      } catch {
        return internal("Failed to add the recording rule");
      }
    },

    async updateRule(orgId, id, to, actor, at, record) {
      try {
        const [changed] = await executeBatch(executor, [
          {
            text: `UPDATE kw_rules SET action = $3, conditions = $4, message = $5, updated_by = $6, updated_at = $7
                   WHERE org_id = $1 AND id = $2 RETURNING *`,
            params: [orgId, id, to.action, JSON.stringify(to.when), to.message, actor, at.toISOString()],
          },
          ...record,
        ]);
        const row = changed?.rows[0] as Row | undefined;
        return { ok: true, value: row ? mapRule(row) : null };
      } catch {
        return internal("Failed to change the recording rule");
      }
    },

    async deleteRule(orgId, id, record) {
      try {
        // The entry first: it is written only while the rule is there.
        const results = await executeBatch(executor, [
          ...record,
          { text: `DELETE FROM kw_rules WHERE org_id = $1 AND id = $2 RETURNING id`, params: [orgId, id] },
          { text: `DELETE FROM kw_rule_confirmations WHERE org_id = $1 AND rule_id = $2`, params: [orgId, id] },
        ]);
        return { ok: true, value: (results[record.length]?.rowCount ?? 0) > 0 };
      } catch {
        return internal("Failed to delete the recording rule");
      }
    },

    async listConfirmations(orgId, meetingId) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT rule_id, confirmed_at FROM kw_rule_confirmations WHERE org_id = $1 AND meeting_id = $2`, [orgId, meetingId]);
        return { ok: true, value: new Map(rows.map((row) => [String(row.rule_id), new Date(String(row.confirmed_at))])) };
      } catch {
        return internal("Failed to read what was confirmed");
      }
    },

    async confirmRule(orgId, meetingId, ruleId, version, actor, at) {
      try {
        await executor.execute(
          `INSERT INTO kw_rule_confirmations (meeting_id, rule_id, org_id, confirmed_by, confirmed_at)
           SELECT $2, $3, $1, $4, $5
           WHERE EXISTS (SELECT 1 FROM kw_rules WHERE org_id = $1 AND id = $3 AND updated_at = $6)
           ON CONFLICT (meeting_id, rule_id) DO UPDATE SET confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at`,
          [orgId, meetingId, ruleId, actor, at.toISOString(), version.toISOString()],
        );
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to note the confirmation");
      }
    },

    async hasOutsider(orgId, emails) {
      if (emails.length === 0) return { ok: true, value: false };
      try {
        // Members, domains and calendars are identity's, membership's and
        // integrations', in the same database; read here, never written.
        const { rows } = await executor.execute(
          `SELECT 1 AS hit FROM json_each($2) a
           WHERE NOT EXISTS (
               SELECT 1 FROM identity_users u
               JOIN membership_organization_members m ON m.subject_id = 'usr_' || replace(u.id, '-', '')
               WHERE u.email_lower = a.value AND m.org_id = $1 AND m.status = 'active')
             AND NOT EXISTS (
               SELECT 1 FROM integrations_calendar_accounts c
               JOIN membership_organization_members m ON m.org_id = c.org_id AND m.subject_id = c.subject_id AND m.status = 'active'
               WHERE c.org_id = $1 AND c.status = 'active' AND lower(c.account_email) = a.value)
             AND NOT EXISTS (
               SELECT 1 FROM identity_org_domains d
               WHERE d.org_id = $1 AND d.verified_at IS NOT NULL AND substr(a.value, instr(a.value, '@') + 1) = d.domain)
           LIMIT 1`,
          [orgId, JSON.stringify(emails)],
        );
        return { ok: true, value: rows.length > 0 };
      } catch {
        return internal("Failed to check who is invited");
      }
    },
  };
}
