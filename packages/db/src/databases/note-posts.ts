// keeper-followup KX-6: kx_note_rules and kx_note_posts, migration 840.
// meetings-worker queues a post in the batch that finishes the notes;
// pages-worker's workspace scheduler makes it.

import type { NotePostStatus } from "@saas/contracts/note-posts";
import type { SqlExecutor, SqlStatement } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface NoteScope {
  scope: "teamspace" | "series";
  /** The teamspace's UUID, or `provider:seriesId`. */
  scopeId: string;
  /** Whose series; empty for a teamspace. */
  owner: string;
}

export interface NoteRule extends NoteScope {
  id: string;
  orgId: string;
  destinationId: string;
  author: string;
  /** A hash of the channel's encrypted URL as it was when it was chosen. */
  channelSeen: string;
  /** How open the teamspace was then; null for a series. */
  accessSeen: string | null;
}

export interface NotePost {
  id: string;
  orgId: string;
  ruleId: string;
  destinationId: string;
  meetingId: string;
  pageId: string;
  status: NotePostStatus;
  attempts: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** Minutes until a post that failed is tried again; after the last it has failed. */
export const NOTE_POST_RETRY_MINUTES = [1, 5, 30] as const;
/** A post still under way after this long was cut off. */
const STUCK_MS = 10 * 60_000;
export const STUCK_ERROR = "Keeper was interrupted while posting it. It may have arrived";

export interface NotePostsRepository {
  rule(orgId: string, scope: NoteScope): Promise<NoteRule | null>;
  ruleById(orgId: string, id: string): Promise<NoteRule | null>;
  putRule(rule: NoteRule, at: string): Promise<void>;
  /** With it goes whatever it had queued. */
  deleteRule(orgId: string, id: string, at: string): Promise<void>;
  log(orgId: string, ruleId: string, limit: number): Promise<NotePost[]>;
  due(orgId: string, now: string, limit: number): Promise<string[]>;
  nextDue(orgId: string): Promise<string | null>;
  /** One caller gets it. */
  claim(orgId: string, id: string, now: string): Promise<NotePost | null>;
  finish(orgId: string, id: string, status: "sent" | "failed" | "skipped", error: string | null, at: string): Promise<void>;
  requeue(orgId: string, id: string, error: string, next: string): Promise<void>;
  /** Back in the queue as it was: that was no attempt. */
  pause(orgId: string, id: string, next: string): Promise<void>;
  /** Those cut off are failed, not made again: they may have arrived. */
  failStuck(orgId: string, now: Date): Promise<void>;
  /** open, closed or private; null when there is no such teamspace. */
  teamspaceAccess(orgId: string, id: string): Promise<string | null>;
  /** Whether the workspace lets AI write notes (KW-4). */
  notesAllowed(orgId: string): Promise<boolean>;
}

const toRule = (r: Row): NoteRule => ({
  id: String(r.id),
  orgId: String(r.org_id),
  scope: r.scope === "series" ? "series" : "teamspace",
  scopeId: String(r.scope_id),
  owner: String(r.owner),
  destinationId: String(r.destination_id),
  author: String(r.author),
  channelSeen: String(r.channel_seen),
  accessSeen: r.access_seen == null ? null : String(r.access_seen),
});

const toPost = (r: Row): NotePost => ({
  id: String(r.id),
  orgId: String(r.org_id),
  ruleId: String(r.rule_id),
  destinationId: String(r.destination_id),
  meetingId: String(r.meeting_id),
  pageId: String(r.page_id),
  status: String(r.status) as NotePostStatus,
  attempts: Number(r.attempts),
  error: r.error == null ? null : String(r.error),
  createdAt: String(r.created_at),
  finishedAt: r.finished_at == null ? null : String(r.finished_at),
});

/**
 * Queues a meeting's posts, for the batch that finishes run `$3` of its notes,
 * while it still runs. One for each channel a rule of its teamspace, or of its
 * maker's series, names; none for a channel this meeting was posted to. A
 * meeting that had notes before the channel was chosen is an old one, and is
 * not posted when they are written again. A series posts only the pages its
 * member made: a meeting can be recorded on someone else's.
 * Where both name one channel the post is the teamspace's.
 */
export function queueNotePosts(orgId: string, meetingId: string, runId: string, at: string): SqlStatement {
  return {
    text: `INSERT INTO kx_note_posts (id, org_id, rule_id, destination_id, meeting_id, page_id, status, next_attempt_at, created_at)
           SELECT 'npo_' || lower(hex(randomblob(16))), m.org_id, r.id, r.destination_id, m.id, m.page_id, 'queued', $4, $4
             FROM kg_meetings m
             JOIN kp_pages p ON p.org_id = m.org_id AND p.id = m.page_id
             JOIN kx_note_rules r ON r.org_id = m.org_id AND (
               (r.scope = 'teamspace' AND r.scope_id = p.teamspace_id)
               OR (r.scope = 'series' AND r.owner = m.created_by AND p.created_by = m.created_by AND r.scope_id = json_extract(m.calendar_event, '$.provider') || ':' || json_extract(m.calendar_event, '$.seriesId')))
            WHERE m.org_id = $1 AND m.id = $2
              AND EXISTS (SELECT 1 FROM kg_enhance_runs e WHERE e.org_id = $1 AND e.id = $3 AND e.meeting_id = $2 AND e.state = 'running')
              AND NOT EXISTS (SELECT 1 FROM kg_enhance_runs e WHERE e.org_id = $1 AND e.meeting_id = $2 AND e.state = 'succeeded' AND e.updated_at < r.chosen_at)
            ORDER BY r.scope DESC
           ON CONFLICT (meeting_id, destination_id) DO NOTHING
           RETURNING id`,
    params: [orgId, meetingId, runId, at],
  };
}

/** Workspaces with a post due before then: its wake was lost. */
export async function workspacesWithOverduePosts(executor: SqlExecutor, before: string, limit: number): Promise<string[]> {
  const { rows } = await executor.execute<Row>(`SELECT DISTINCT org_id FROM kx_note_posts WHERE (status = 'queued' AND next_attempt_at < $1) OR (status = 'running' AND started_at < $1) LIMIT $2`, [before, limit]);
  return rows.map((r) => String(r.org_id));
}

export function createNotePostsRepository(executor: SqlExecutor): NotePostsRepository {
  const one = async (text: string, params: unknown[]): Promise<Row | undefined> => (await executor.execute<Row>(text, params)).rows[0];
  return {
    async rule(orgId, { scope, scopeId, owner }) {
      const row = await one(`SELECT * FROM kx_note_rules WHERE org_id = $1 AND scope = $2 AND scope_id = $3 AND owner = $4`, [orgId, scope, scopeId, owner]);
      return row ? toRule(row) : null;
    },
    async ruleById(orgId, id) {
      const row = await one(`SELECT * FROM kx_note_rules WHERE org_id = $1 AND id = $2`, [orgId, id]);
      return row ? toRule(row) : null;
    },
    async putRule(r, at) {
      await executor.execute(
        `INSERT INTO kx_note_rules (id, org_id, scope, scope_id, owner, destination_id, author, channel_seen, access_seen, chosen_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
         ON CONFLICT (org_id, scope, scope_id, owner) DO UPDATE SET chosen_at = CASE WHEN destination_id = excluded.destination_id THEN chosen_at ELSE excluded.chosen_at END,
           destination_id = excluded.destination_id, author = excluded.author, channel_seen = excluded.channel_seen, access_seen = excluded.access_seen, updated_at = excluded.updated_at`,
        [r.id, r.orgId, r.scope, r.scopeId, r.owner, r.destinationId, r.author, r.channelSeen, r.accessSeen, at],
      );
    },
    async deleteRule(orgId, id, at) {
      await executor.execute(`DELETE FROM kx_note_rules WHERE org_id = $1 AND id = $2`, [orgId, id]);
      await executor.execute(`UPDATE kx_note_posts SET status = 'skipped', error = 'Posting was turned off', finished_at = $3 WHERE org_id = $1 AND rule_id = $2 AND status = 'queued'`, [orgId, id, at]);
    },
    async log(orgId, ruleId, limit) {
      return (await executor.execute<Row>(`SELECT * FROM kx_note_posts WHERE org_id = $1 AND rule_id = $2 ORDER BY created_at DESC, id DESC LIMIT $3`, [orgId, ruleId, limit])).rows.map(toPost);
    },
    async due(orgId, now, limit) {
      return (await executor.execute<Row>(`SELECT id FROM kx_note_posts WHERE org_id = $1 AND status = 'queued' AND next_attempt_at <= $2 ORDER BY next_attempt_at, id LIMIT $3`, [orgId, now, limit])).rows.map((r) => String(r.id));
    },
    async nextDue(orgId) {
      const row = await one(
        `SELECT MIN(at) AS at FROM (
           SELECT MIN(next_attempt_at) AS at FROM kx_note_posts WHERE org_id = $1 AND status = 'queued'
           UNION ALL
           SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MIN(started_at), '+${STUCK_MS / 1000} seconds') FROM kx_note_posts WHERE org_id = $1 AND status = 'running')`,
        [orgId],
      );
      return row?.at == null ? null : String(row.at);
    },
    async claim(orgId, id, now) {
      const row = await one(`UPDATE kx_note_posts SET status = 'running', attempts = attempts + 1, started_at = $3 WHERE org_id = $1 AND id = $2 AND status = 'queued' RETURNING *`, [orgId, id, now]);
      return row ? toPost(row) : null;
    },
    async finish(orgId, id, status, error, at) {
      await executor.execute(`UPDATE kx_note_posts SET status = $3, error = $4, finished_at = $5 WHERE org_id = $1 AND id = $2 AND status = 'running'`, [orgId, id, status, error, at]);
    },
    async requeue(orgId, id, error, next) {
      await executor.execute(`UPDATE kx_note_posts SET status = 'queued', error = $3, next_attempt_at = $4 WHERE org_id = $1 AND id = $2 AND status = 'running'`, [orgId, id, error, next]);
    },
    async pause(orgId, id, next) {
      await executor.execute(`UPDATE kx_note_posts SET status = 'queued', attempts = attempts - 1, next_attempt_at = $3 WHERE org_id = $1 AND id = $2 AND status = 'running'`, [orgId, id, next]);
    },
    async failStuck(orgId, now) {
      await executor.execute(`UPDATE kx_note_posts SET status = 'failed', error = $3, finished_at = $4 WHERE org_id = $1 AND status = 'running' AND started_at <= $2`, [orgId, new Date(now.getTime() - STUCK_MS).toISOString(), STUCK_ERROR, now.toISOString()]);
    },
    async teamspaceAccess(orgId, id) {
      const row = await one(`SELECT access FROM kp_teamspaces WHERE org_id = $1 AND project_id = $2`, [orgId, id]);
      return row ? String(row.access) : null;
    },
    async notesAllowed(orgId) {
      return (await one(`SELECT 1 AS off FROM kg_workspace_prefs WHERE org_id = $1 AND ai_notes = 0`, [orgId])) === undefined;
    },
  };
}
