import type { SpokenName } from "@saas/contracts/meetings-names";
import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MeetingsResult } from "./types.js";

// Names from the meeting app (keeper-transcripts KV-9), held from a chunk's
// upload until the transcript is finished.

/** Chunks whose names are held: sixteen hours of the apps' recording. */
const MAX_CHUNKS = 2_000;
/** Lines of a call that are given names. */
const MAX_LINES = 5_000;

export interface SpokenNamesRepository {
  putSpokenNames(orgId: Uuid, meetingId: Uuid, chunkSeq: number, spoken: readonly SpokenName[], at: Date): Promise<MeetingsResult<void>>;
  /**
   * Take the meeting's names, by chunk, with the lines of the call that may
   * get one; they are forgotten as they are read, so names that cannot be
   * used hold up nothing, not even once more. Null when there are none, or
   * when a member has named Them.
   */
  takeSpokenNames(
    orgId: Uuid,
    meetingId: Uuid,
  ): Promise<MeetingsResult<{ chunks: Array<{ seq: number; durationMs: number; spoken: SpokenName[] }>; lines: Array<{ seq: number; startMs: number; endMs: number; live: boolean }>; keys: string[] } | null>>;
  /**
   * Give the call's lines to the people named. Only while the meeting is
   * being transcribed, and unless a member has named Them.
   */
  nameLines(orgId: Uuid, meetingId: Uuid, speakers: ReadonlyArray<{ key: string; name: string; seqs: readonly number[] }>, at: Date): Promise<MeetingsResult<void>>;
  /** All organizations: meetings transcribed to the end, about to be ready, that have names to use. */
  listMeetingsToName(limit: number): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid }>>>;
  /** All organizations: names whose meeting is finished or gone, or that came before `before`. */
  dropSpokenNames(before: Date): Promise<MeetingsResult<number>>;
}

type Row = Record<string, unknown>;

export function createSpokenNamesRepository(executor: SqlExecutor): SpokenNamesRepository {
  async function run<T>(what: string, work: () => Promise<T>): Promise<MeetingsResult<T>> {
    try {
      return { ok: true, value: await work() };
    } catch {
      return { ok: false, error: { kind: "internal", message: `Failed to ${what}` } };
    }
  }
  const rows = async (sql: string, params: unknown[]) => (await executor.execute<Row>(sql, params)).rows;

  return {
    putSpokenNames: (orgId, meetingId, chunkSeq, spoken, at) =>
      run("keep names", async () => {
        await executor.execute(
          `INSERT INTO kg_spoken_names (meeting_id, chunk_seq, org_id, spoken, received_at)
           SELECT $2, $3, $1, $4, $5 WHERE EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $1 AND id = $2 AND state IN ('idle', 'recording')) AND $3 < ${MAX_CHUNKS}
           ON CONFLICT (meeting_id, chunk_seq) DO UPDATE SET spoken = excluded.spoken, received_at = excluded.received_at
           WHERE kg_spoken_names.org_id = excluded.org_id`,
          [orgId, meetingId, chunkSeq, JSON.stringify(spoken), at.toISOString()],
        );
      }),

    takeSpokenNames: (orgId, meetingId) =>
      run("take names", async () => {
        const held = await rows(`DELETE FROM kg_spoken_names WHERE org_id = $1 AND meeting_id = $2 RETURNING chunk_seq, spoken`, [orgId, meetingId]);
        if (held.length === 0) return null;
        const spoken = new Map(held.map((row) => [Number(row.chunk_seq), JSON.parse(String(row.spoken)) as SpokenName[]]));
        const [chunks, lines, keys] = await Promise.all([
          rows(`SELECT seq, duration_ms FROM kg_audio_chunks WHERE org_id = $1 AND meeting_id = $2 ORDER BY seq`, [orgId, meetingId]),
          rows(
            `SELECT seq, start_ms, end_ms, source FROM kg_transcript_segments
             WHERE org_id = $1 AND meeting_id = $2 AND speaker = 'them' AND text <> '' ORDER BY start_ms, seq LIMIT $3`,
            [orgId, meetingId, MAX_LINES],
          ),
          rows(`SELECT key, source FROM kg_meeting_speakers WHERE org_id = $1 AND meeting_id = $2`, [orgId, meetingId]),
        ]);
        if (keys.some((row) => row.key === "them" && row.source === "member")) return null;
        return {
          chunks: chunks.map((row) => ({ seq: Number(row.seq), durationMs: Number(row.duration_ms), spoken: spoken.get(Number(row.seq)) ?? [] })),
          lines: lines.map((row) => ({ seq: Number(row.seq), startMs: Number(row.start_ms), endMs: Number(row.end_ms), live: row.source === "live" })),
          keys: keys.map((row) => String(row.key)),
        };
      }),

    nameLines: (orgId, meetingId, speakers, at) =>
      run("name lines", async () => {
        const open = `EXISTS (SELECT 1 FROM kg_meetings WHERE org_id = $1 AND id = $2 AND state = 'transcribing')
          AND NOT EXISTS (SELECT 1 FROM kg_meeting_speakers WHERE org_id = $1 AND meeting_id = $2 AND key = 'them' AND source = 'member')`;
        if (speakers.length === 0) return;
        await executeBatch(executor, speakers.flatMap(({ key, name, seqs }) => [
            {
              text: `INSERT INTO kg_meeting_speakers (meeting_id, key, org_id, name, source, updated_at)
                     SELECT $2, $3, $1, $4, 'app', $5 WHERE ${open} ON CONFLICT (meeting_id, key) DO NOTHING`,
              params: [orgId, meetingId, key, name, at.toISOString()],
            },
            {
              text: `UPDATE kg_transcript_segments SET speaker = $3
                     WHERE org_id = $1 AND meeting_id = $2 AND speaker = 'them' AND seq IN (SELECT value FROM json_each($4)) AND ${open}`,
              params: [orgId, meetingId, key, JSON.stringify(seqs)],
            },
          ]));
      }),

    listMeetingsToName: (limit) =>
      run("list meetings to name", async () =>
        (
          await rows(
            `SELECT m.id, m.org_id FROM (SELECT DISTINCT org_id, meeting_id FROM kg_spoken_names) n
             CROSS JOIN kg_meetings m ON m.org_id = n.org_id AND m.id = n.meeting_id
             WHERE m.state = 'transcribing'
               AND NOT EXISTS (SELECT 1 FROM kg_audio_chunks c WHERE c.org_id = m.org_id AND c.meeting_id = m.id AND c.deleted_at IS NULL)
             LIMIT $1`,
            [limit],
          )
        ).map((row) => ({ orgId: String(row.org_id) as Uuid, meetingId: String(row.id) as Uuid })),
      ),

    dropSpokenNames: (before) =>
      run("drop names", async () => {
        const result = await executor.execute<Row>(
          `DELETE FROM kg_spoken_names
           WHERE received_at < $1 OR NOT EXISTS (
             SELECT 1 FROM kg_meetings m WHERE m.org_id = kg_spoken_names.org_id AND m.id = kg_spoken_names.meeting_id AND m.state IN ('idle', 'recording', 'transcribing')
           ) RETURNING chunk_seq`,
          [before.toISOString()],
        );
        return result.rowCount;
      }),
  };
}
