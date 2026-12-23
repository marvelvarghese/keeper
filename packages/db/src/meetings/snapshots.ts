import type { SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { PARTICIPANT_STOPPED } from "./participant-links.js";
import { TRANSCRIPT_DAYS, TRANSCRIPT_PRIVATE } from "./transcripts.js";
import type { MeetingsResult } from "./types.js";

// Pictures of what a shared tab or window showed (keeper-capture KY-1). Each
// is a file of the meeting's page; a row says of which moment.

export interface Snapshot {
  id: string;
  orgId: string;
  meetingId: string;
  fileId: string;
  atMs: number;
  hash: string;
  width: number;
  height: number;
  /** Public subject id of whoever recorded. */
  actor: string;
  createdAt: Date;
}

/** With where its bytes are, for a model to look at (KY-2). */
export interface SnapshotPicture extends Snapshot {
  r2Key: string;
  size: number;
}

/** One whose file is still to go. */
export interface GoneSnapshot {
  id: string;
  orgId: Uuid;
  meetingId: string;
  fileId: string;
  /** Who recorded it. */
  actor: string;
}

export interface SnapshotsRepository {
  /** Before its file is made: a row that goes at `until`, file and all, unless it is kept. */
  expect(snapshot: Snapshot, until: Date): Promise<MeetingsResult<void>>;
  /**
   * Its file is there: keep it, while the meeting can be recorded, its
   * workspace keeps pictures and it has fewer than `max`. False when it may not
   * be, or took too long: its file is to go.
   */
  keep(snapshot: Snapshot, max: number, at: Date): Promise<MeetingsResult<boolean>>;
  /** One that is not to be kept goes from now on. */
  drop(id: string, at: Date): Promise<MeetingsResult<void>>;
  /** In the order they were shown. */
  list(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Snapshot[]>>;
  /** The same, those whose file is there, with where it is. */
  pictures(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<SnapshotPicture[]>>;
  /** The ids of those the meeting's page shows (KY-2). */
  shown(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Set<string>>>;
  /** How many the meeting has. */
  count(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<number>>;
  /** Take one away. False when there is none. */
  remove(orgId: Uuid, meetingId: Uuid, id: Uuid, at: Date): Promise<MeetingsResult<boolean>>;
  /** Take all of a meeting's away. */
  removeAll(orgId: Uuid, meetingId: Uuid, at: Date): Promise<MeetingsResult<void>>;
  /**
   * All organizations: meetings never finished, so that no transcript of theirs
   * expires, whose last picture is older than transcripts are kept (KV-6).
   */
  listExpired(at: Date, limit: number): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid }>>>;
  /** Those whose files are to go by now: one meeting's, or anyone's. */
  listGone(at: Date, limit: number, of?: { orgId: Uuid; meetingId: Uuid }): Promise<MeetingsResult<GoneSnapshot[]>>;
  /** Their files are gone: forget them. */
  forget(ids: readonly string[]): Promise<MeetingsResult<void>>;
}

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

/**
 * Which of these files are pictures the member may not open though they can
 * open the page: the workspace keeps what was recorded to who made or recorded
 * the meeting (KW-4), and the picture is not in the page's notes.
 */
export async function withheldSnapshotFiles(executor: SqlExecutor, orgId: string, fileIds: readonly string[], subjectId: string): Promise<Set<string>> {
  if (fileIds.length === 0) return new Set();
  // The ids as one JSON parameter: an export has up to 2,000, and D1 binds 100.
  const { rows } = await executor.execute<{ file_id: string }>(
    `SELECT s.file_id FROM kg_snapshots s JOIN kg_meetings m ON m.org_id = s.org_id AND m.id = s.meeting_id
      WHERE s.org_id = $1 AND s.file_id IN (SELECT value FROM json_each($3))
        AND ${TRANSCRIPT_PRIVATE} AND $2 NOT IN (m.created_by, COALESCE(m.recorded_by, ''))
        AND NOT EXISTS (SELECT 1 FROM kp_blocks b WHERE b.page_id = m.page_id AND instr(b.props, 'file_' || replace(s.file_id, '-', '')) > 0)`,
    [orgId, subjectId, JSON.stringify(fileIds)],
  );
  return new Set(rows.map((row) => row.file_id));
}

/** KY-2: which of these files are slides of a recording, of any meeting. */
export async function snapshotFiles(executor: SqlExecutor, orgId: string, fileIds: readonly string[]): Promise<Set<string>> {
  if (fileIds.length === 0) return new Set();
  const { rows } = await executor.execute<{ file_id: string }>("SELECT file_id FROM kg_snapshots WHERE org_id = $1 AND file_id IN (SELECT value FROM json_each($2))", [orgId, JSON.stringify(fileIds)]);
  return new Set(rows.map((row) => row.file_id));
}

function map(row: Record<string, unknown>): Snapshot {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    meetingId: String(row.meeting_id),
    fileId: String(row.file_id),
    atMs: Number(row.at_ms),
    hash: String(row.hash),
    width: Number(row.width),
    height: Number(row.height),
    actor: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
  };
}

export function createSnapshotsRepository(executor: SqlExecutor): SnapshotsRepository {
  return {
    async expect(s, until) {
      try {
        await executor.execute(
          `INSERT INTO kg_snapshots (id, org_id, meeting_id, file_id, at_ms, hash, width, height, created_by, created_at, deleted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [s.id, s.orgId, s.meetingId, s.fileId, s.atMs, s.hash, s.width, s.height, s.actor, s.createdAt.toISOString(), until.toISOString()],
        );
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to expect a snapshot");
      }
    },

    async keep(s, max, at) {
      try {
        const result = await executor.execute(
          `UPDATE kg_snapshots SET deleted_at = NULL
           WHERE id = $1 AND deleted_at > $5
             AND EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = $2 AND m.id = $3 AND m.state IN ('idle', 'recording') AND NOT ${PARTICIPANT_STOPPED})
             AND NOT EXISTS (SELECT 1 FROM kg_workspace_prefs w WHERE w.org_id = $2 AND w.snapshots = 0)
             AND (SELECT COUNT(*) FROM kg_snapshots WHERE org_id = $2 AND meeting_id = $3 AND deleted_at IS NULL) < $4
           RETURNING id`,
          [s.id, s.orgId, s.meetingId, max, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to keep a snapshot");
      }
    },

    async drop(id, at) {
      try {
        await executor.execute(`UPDATE kg_snapshots SET deleted_at = $2 WHERE id = $1 AND deleted_at > $2`, [id, at.toISOString()]);
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to drop a snapshot");
      }
    },

    async list(orgId, meetingId) {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM kg_snapshots WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL ORDER BY at_ms, created_at, id`,
          [orgId, meetingId],
        );
        return { ok: true, value: result.rows.map(map) };
      } catch {
        return internal("Failed to list snapshots");
      }
    },

    async pictures(orgId, meetingId) {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT s.*, f.r2_key, f.size FROM kg_snapshots s JOIN kp_files f ON f.id = s.file_id AND f.org_id = s.org_id AND f.deleted_at IS NULL
           WHERE s.org_id = $1 AND s.meeting_id = $2 AND s.deleted_at IS NULL ORDER BY s.at_ms, s.created_at, s.id`,
          [orgId, meetingId],
        );
        return { ok: true, value: result.rows.map((row) => ({ ...map(row), r2Key: String(row.r2_key), size: Number(row.size) })) };
      } catch {
        return internal("Failed to list snapshots");
      }
    },

    async shown(orgId, meetingId) {
      try {
        const result = await executor.execute<{ id: string }>(
          `SELECT DISTINCT s.id FROM kg_meetings m
           JOIN kp_blocks b ON b.page_id = m.page_id AND b.type = 'image'
           JOIN kg_snapshots s ON s.org_id = m.org_id AND s.meeting_id = m.id AND s.deleted_at IS NULL
             AND instr(b.props, 'file_' || replace(s.file_id, '-', '')) > 0
           WHERE m.org_id = $1 AND m.id = $2`,
          [orgId, meetingId],
        );
        return { ok: true, value: new Set(result.rows.map((row) => row.id)) };
      } catch {
        return internal("Failed to find snapshots on the page");
      }
    },

    async count(orgId, meetingId) {
      try {
        const result = await executor.execute<{ n: number }>(`SELECT COUNT(*) AS n FROM kg_snapshots WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL`, [orgId, meetingId]);
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return internal("Failed to count snapshots");
      }
    },

    async remove(orgId, meetingId, id, at) {
      try {
        const result = await executor.execute(
          `UPDATE kg_snapshots SET deleted_at = $4 WHERE org_id = $1 AND meeting_id = $2 AND id = $3 AND deleted_at IS NULL RETURNING id`,
          [orgId, meetingId, id, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to delete a snapshot");
      }
    },

    async removeAll(orgId, meetingId, at) {
      try {
        await executor.execute(`UPDATE kg_snapshots SET deleted_at = $3 WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL`, [orgId, meetingId, at.toISOString()]);
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to delete a meeting's snapshots");
      }
    },

    async listExpired(at, limit) {
      try {
        const result = await executor.execute<{ id: string; org_id: string }>(
          `SELECT m.id, m.org_id FROM kg_meetings m
           WHERE m.ended_at IS NULL AND m.state IN ('idle', 'recording') AND ${TRANSCRIPT_DAYS} IS NOT NULL
             AND julianday((SELECT MAX(s.created_at) FROM kg_snapshots s WHERE s.org_id = m.org_id AND s.meeting_id = m.id AND s.deleted_at IS NULL)) + ${TRANSCRIPT_DAYS} <= julianday($1)
           LIMIT $2`,
          [at.toISOString(), limit],
        );
        return { ok: true, value: result.rows.map((row) => ({ orgId: row.org_id as Uuid, meetingId: row.id as Uuid })) };
      } catch {
        return internal("Failed to list expired snapshots");
      }
    },

    async listGone(at, limit, of) {
      try {
        const result = await executor.execute<{ id: string; org_id: string; meeting_id: string; file_id: string; created_by: string }>(
          `SELECT id, org_id, meeting_id, file_id, created_by FROM kg_snapshots WHERE deleted_at IS NOT NULL AND deleted_at <= $1${of ? " AND org_id = $3 AND meeting_id = $4" : ""} ORDER BY deleted_at LIMIT $2`,
          of ? [at.toISOString(), limit, of.orgId, of.meetingId] : [at.toISOString(), limit],
        );
        return { ok: true, value: result.rows.map((row) => ({ id: row.id, orgId: row.org_id as Uuid, meetingId: row.meeting_id, fileId: row.file_id, actor: row.created_by })) };
      } catch {
        return internal("Failed to list deleted snapshots");
      }
    },

    async forget(ids) {
      try {
        // One JSON parameter: D1 binds at most 100.
        await executor.execute(`DELETE FROM kg_snapshots WHERE deleted_at IS NOT NULL AND id IN (SELECT value FROM json_each($1))`, [JSON.stringify(ids)]);
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to forget snapshots");
      }
    },
  };
}
