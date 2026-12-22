// keeper-automation KU-6: kp_slack_destinations, migration 530. The URL goes
// in and out of here encrypted; pages-worker holds the key.

import type { SlackDisabledReason } from "@saas/contracts/slack";
import type { SqlExecutor } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface SlackDestination {
  id: string;
  orgId: string;
  name: string;
  urlEnc: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  disabledAt: string | null;
  disabledReason: SlackDisabledReason | null;
  /** Unix milliseconds: nothing goes before this. */
  nextSendMs: number;
}

export interface SlackRepository {
  list(orgId: string): Promise<SlackDestination[]>;
  get(orgId: string, id: string): Promise<SlackDestination | null>;
  /** False when the workspace has `max` already. */
  create(d: Pick<SlackDestination, "id" | "orgId" | "name" | "urlEnc" | "createdBy" | "createdAt">, max: number): Promise<boolean>;
  /** A new URL turns it on again, and has waits of its own. */
  update(orgId: string, id: string, change: { name?: string; urlEnc?: string }): Promise<boolean>;
  delete(orgId: string, id: string): Promise<boolean>;
  /**
   * Books the next second for a message and answers how long to wait for it,
   * in milliseconds; null when that is over `maxWait`, and nothing is booked.
   */
  book(orgId: string, id: string, now: number, maxWait: number): Promise<number | null>;
  /** Nothing goes to this URL before `until` (Unix milliseconds): Slack asked to wait. */
  holdUntil(orgId: string, id: string, urlEnc: string, until: number): Promise<void>;
  /** A message arrived: with the URL it was sent to, it is on. */
  used(orgId: string, id: string, urlEnc: string, at: string): Promise<void>;
  /** Turns it off, if it still has the URL Slack refused; false when it was off or has another. */
  disable(orgId: string, id: string, urlEnc: string, reason: SlackDisabledReason, at: string): Promise<boolean>;
}

/** Slack takes a message a second for one webhook. */
export const SLACK_PACE_MS = 1000;

const toDestination = (r: Row): SlackDestination => ({
  id: String(r.id),
  orgId: String(r.org_id),
  name: String(r.name),
  urlEnc: String(r.url_enc),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
  lastUsedAt: r.last_used_at === null ? null : String(r.last_used_at),
  disabledAt: r.disabled_at === null ? null : String(r.disabled_at),
  disabledReason: (r.disabled_reason ?? null) as SlackDisabledReason | null,
  nextSendMs: Number(r.next_send_ms),
});

export function createSlackRepository(executor: SqlExecutor): SlackRepository {
  const one = async (text: string, params: unknown[]): Promise<Row | undefined> => (await executor.execute<Row>(text, params)).rows[0];
  return {
    async list(orgId) {
      return (await executor.execute<Row>(`SELECT * FROM kp_slack_destinations WHERE org_id = $1 ORDER BY created_at, id`, [orgId])).rows.map(toDestination);
    },
    async get(orgId, id) {
      const row = await one(`SELECT * FROM kp_slack_destinations WHERE org_id = $1 AND id = $2`, [orgId, id]);
      return row ? toDestination(row) : null;
    },
    async create(d, max) {
      const row = await one(
        `INSERT INTO kp_slack_destinations (id, org_id, name, url_enc, created_by, created_at)
         SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT COUNT(*) FROM kp_slack_destinations WHERE org_id = $2) < $7 RETURNING id`,
        [d.id, d.orgId, d.name, d.urlEnc, d.createdBy, d.createdAt, max],
      );
      return row !== undefined;
    },
    async update(orgId, id, change) {
      const row = await one(
        `UPDATE kp_slack_destinations SET name = COALESCE($3, name), url_enc = COALESCE($4, url_enc),
                disabled_at = CASE WHEN $4 IS NULL THEN disabled_at END, disabled_reason = CASE WHEN $4 IS NULL THEN disabled_reason END,
                next_send_ms = CASE WHEN $4 IS NULL THEN next_send_ms ELSE 0 END
          WHERE org_id = $1 AND id = $2 RETURNING id`,
        [orgId, id, change.name ?? null, change.urlEnc ?? null],
      );
      return row !== undefined;
    },
    async delete(orgId, id) {
      return (await one(`DELETE FROM kp_slack_destinations WHERE org_id = $1 AND id = $2 RETURNING id`, [orgId, id])) !== undefined;
    },
    async book(orgId, id, now, maxWait) {
      const row = await one(
        `UPDATE kp_slack_destinations SET next_send_ms = MAX(next_send_ms, $3) + ${SLACK_PACE_MS}
          WHERE org_id = $1 AND id = $2 AND next_send_ms <= $3 + $4 RETURNING next_send_ms`,
        [orgId, id, now, maxWait],
      );
      return row ? Number(row.next_send_ms) - SLACK_PACE_MS - now : null;
    },
    async holdUntil(orgId, id, urlEnc, until) {
      await executor.execute(`UPDATE kp_slack_destinations SET next_send_ms = MAX(next_send_ms, $4) WHERE org_id = $1 AND id = $2 AND url_enc = $3`, [orgId, id, urlEnc, until]);
    },
    async used(orgId, id, urlEnc, at) {
      await executor.execute(
        `UPDATE kp_slack_destinations SET last_used_at = $4, disabled_at = NULL, disabled_reason = NULL WHERE org_id = $1 AND id = $2 AND url_enc = $3`,
        [orgId, id, urlEnc, at],
      );
    },
    async disable(orgId, id, urlEnc, reason, at) {
      const row = await one(
        `UPDATE kp_slack_destinations SET disabled_at = $5, disabled_reason = $4 WHERE org_id = $1 AND id = $2 AND url_enc = $3 AND disabled_at IS NULL RETURNING id`,
        [orgId, id, urlEnc, reason, at],
      );
      return row !== undefined;
    },
  };
}
