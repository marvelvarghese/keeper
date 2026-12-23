import type { SqlExecutor } from "../d1/executor.js";
import { selectWhereIn } from "../d1/in-list.js";
import type { Uuid } from "../ids/index.js";
import { PARTICIPANT_STOPPED } from "./participant-links.js";
import { TRANSCRIPT_PRIVATE } from "./transcripts.js";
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

/** One whose file is still to go. */
export interface GoneSnapshot {
  id: string;
  orgId: Uuid;
  fileId: string;
}

export interface SnapshotsRepository {
  /**
   * Add one, while the meeting can be recorded, its workspace keeps pictures
   * and it has fewer than `max`. When it may not be, its file is marked to go,
   * and the answer is false.
   */
  add(snapshot: Snapshot, max: number): Promise<MeetingsResult<boolean>>;
  /** In the order they were shown. */
  list(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Snapshot[]>>;
  /** How many the meeting has. */
  count(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<number>>;
  /** Take one away. False when there is none. */
  remove(orgId: Uuid, meetingId: Uuid, id: Uuid, at: Date): Promise<MeetingsResult<boolean>>;
  /** Those whose files are still to go: one meeting's, or anyone's. */
  listGone(limit: number, of?: { orgId: Uuid; meetingId: Uuid }): Promise<MeetingsResult<GoneSnapshot[]>>;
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
  const rows = await selectWhereIn<{ file_id: string }>(
    executor,
    [...fileIds],
    (list) => `SELECT s.file_id FROM kg_snapshots s JOIN kg_meetings m ON m.org_id = s.org_id AND m.id = s.meeting_id
      WHERE s.org_id = $1 AND ${TRANSCRIPT_PRIVATE} AND m.created_by <> $2 AND COALESCE(m.recorded_by, '') <> $2
        AND NOT EXISTS (SELECT 1 FROM kp_blocks b WHERE b.page_id = m.page_id AND instr(b.props, 'file_' || replace(s.file_id, '-', '')) > 0)
        AND s.file_id IN (${list})`,
    [orgId, subjectId],
  );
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
    async add(s, max) {
      try {
        const result = await executor.execute<{ deleted_at: string | null }>(
          `INSERT INTO kg_snapshots (id, org_id, meeting_id, file_id, at_ms, hash, width, height, created_by, created_at, deleted_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN
             EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = $2 AND m.id = $3 AND m.state IN ('idle', 'recording') AND NOT ${PARTICIPANT_STOPPED})
             AND NOT EXISTS (SELECT 1 FROM kg_workspace_prefs w WHERE w.org_id = $2 AND w.snapshots = 0)
             AND (SELECT COUNT(*) FROM kg_snapshots WHERE org_id = $2 AND meeting_id = $3 AND deleted_at IS NULL) < $11
           THEN NULL ELSE $10 END
           RETURNING deleted_at`,
          [s.id, s.orgId, s.meetingId, s.fileId, s.atMs, s.hash, s.width, s.height, s.actor, s.createdAt.toISOString(), max],
        );
        return { ok: true, value: result.rows[0]?.deleted_at === null };
      } catch {
        return internal("Failed to keep a snapshot");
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

    async listGone(limit, of) {
      try {
        const result = await executor.execute<{ id: string; org_id: string; file_id: string }>(
          `SELECT id, org_id, file_id FROM kg_snapshots WHERE deleted_at IS NOT NULL${of ? " AND org_id = $2 AND meeting_id = $3" : ""} ORDER BY deleted_at LIMIT $1`,
          of ? [limit, of.orgId, of.meetingId] : [limit],
        );
        return { ok: true, value: result.rows.map((row) => ({ id: row.id, orgId: row.org_id as Uuid, fileId: row.file_id })) };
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
