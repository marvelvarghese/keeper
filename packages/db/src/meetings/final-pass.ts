import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { jsonParts } from "./transcripts.js";
import type { ChunkUsage, FinalPass, MeetingsResult, TranscriptSegmentRow } from "./types.js";

// The final pass over a recording of one source (keeper-transcripts KV-8):
// its audio is kept (`final_pass = 'waiting'`) until one request over the
// whole of it has told the speakers apart, then given up (`over`) and
// deleted. Only once the object is gone is the mark taken away, so audio that
// could not be deleted is tried again.

export interface FinalPassAudio {
  seq: number;
  r2Key: string;
  bytes: number;
  durationMs: number;
  finalPass: FinalPass | null;
}

export interface FinalPassRepository {
  /** Every chunk of the meeting by seq, those without kept audio too: the pass needs them all. */
  listFinalPassAudio(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<FinalPassAudio[]>>;
  /**
   * The pass's segments in place of the transcript, in one batch, and its
   * audio given up. Only while the meeting is ready, its transcript is kept
   * and the pass waits; false otherwise, and nothing changes. Names stay.
   */
  replaceTranscript(input: {
    orgId: Uuid;
    meetingId: Uuid;
    segments: readonly TranscriptSegmentRow[];
    usage: ChunkUsage;
    at: Date;
  }): Promise<MeetingsResult<boolean>>;
  /** How many characters the transcript has. */
  transcriptLength(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<number>>;
  /** Give the meeting's kept audio up; it is then listed by `listAudioToDelete`. */
  endFinalPass(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<void>>;
  /**
   * All organizations: give up audio whose recording ended before
   * `endedBefore`, or was never stopped and got nothing since, or whose
   * meeting failed or is gone.
   */
  expireFinalPasses(endedBefore: Date): Promise<MeetingsResult<number>>;
  /** Transcribed audio given up and not yet deleted: a meeting's, or anyone's. */
  listAudioToDelete(limit: number, only?: { orgId: Uuid; meetingId: Uuid }): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid; seq: number; r2Key: string }>>>;
  /** The object is gone. */
  audioDeleted(orgId: Uuid, meetingId: Uuid, seqs: readonly number[]): Promise<MeetingsResult<void>>;
  /** All organizations: ready meetings that ended before `endedBefore` and whose pass still waits. */
  listFinalPassesDue(endedBefore: Date, limit: number): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid }>>>;
}

type Row = Record<string, unknown>;

const WAITS = `EXISTS (SELECT 1 FROM kg_audio_chunks c JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
  WHERE c.org_id = $1 AND c.meeting_id = $2 AND c.final_pass = 'waiting' AND m.state = 'ready' AND m.transcript_deleted_at IS NULL)`;

export function createFinalPassRepository(executor: SqlExecutor): FinalPassRepository {
  async function run<T>(what: string, work: () => Promise<T>): Promise<MeetingsResult<T>> {
    try {
      return { ok: true, value: await work() };
    } catch {
      return { ok: false, error: { kind: "internal", message: `Failed to ${what}` } };
    }
  }

  return {
    listFinalPassAudio: (orgId, meetingId) =>
      run("list a recording's audio", async () => {
        const result = await executor.execute<Row>(
          `SELECT seq, r2_key, bytes, duration_ms, final_pass FROM kg_audio_chunks WHERE org_id = $1 AND meeting_id = $2 ORDER BY seq`,
          [orgId, meetingId],
        );
        return result.rows.map((row) => ({
          seq: Number(row.seq),
          r2Key: String(row.r2_key),
          bytes: Number(row.bytes),
          durationMs: Number(row.duration_ms),
          finalPass: (row.final_pass as FinalPass | null) ?? null,
        }));
      }),

    replaceTranscript: ({ orgId, meetingId, segments, usage, at }) =>
      run("replace a transcript", async () => {
        const key = [orgId, meetingId];
        const now = at.toISOString();
        const results = await executeBatch(executor, [
          { text: `DELETE FROM kg_transcript_segments WHERE org_id = $1 AND meeting_id = $2 AND ${WAITS}`, params: key },
          ...jsonParts(segments.map((s) => [s.seq, s.startMs, s.endMs, s.speaker, s.text, s.source])).map((rows) => ({
            text: `INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text, source, created_at)
                   SELECT $2, value ->> 0, $1, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, $3
                   FROM json_each($4) WHERE ${WAITS}`,
            params: [...key, now, rows],
          })),
          {
            text: `INSERT INTO metering_usage_records
                     (id, org_id, project_id, environment_id, resource_id, metric, quantity, idempotency_key, recorded_at, metadata, created_at)
                   SELECT $3, $1, NULL, NULL, $4, $5, $6, $7, $8, $9, $8 WHERE ${WAITS}
                   ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
            params: [...key, usage.id, usage.resourceId, usage.metric, usage.quantity, usage.idempotencyKey, now, JSON.stringify(usage.metadata)],
          },
          // Changed, so it is indexed again.
          { text: `UPDATE kg_meetings SET updated_at = $3 WHERE org_id = $1 AND id = $2 AND ${WAITS} RETURNING id`, params: [...key, now] },
          { text: `UPDATE kg_audio_chunks SET final_pass = 'over' WHERE org_id = $1 AND meeting_id = $2 AND final_pass = 'waiting' AND ${WAITS}`, params: key },
        ]);
        return (results[results.length - 2]?.rowCount ?? 0) > 0;
      }),

    transcriptLength: (orgId, meetingId) =>
      run("measure a transcript", async () => {
        const result = await executor.execute<Row>(
          `SELECT COALESCE(SUM(length(text)), 0) AS n FROM kg_transcript_segments WHERE org_id = $1 AND meeting_id = $2`,
          [orgId, meetingId],
        );
        return Number(result.rows[0]?.n ?? 0);
      }),

    endFinalPass: (orgId, meetingId) =>
      run("end a final pass", async () => {
        await executor.execute(`UPDATE kg_audio_chunks SET final_pass = 'over' WHERE org_id = $1 AND meeting_id = $2 AND final_pass = 'waiting'`, [orgId, meetingId]);
      }),

    expireFinalPasses: (endedBefore) =>
      run("expire kept audio", async () => {
        const result = await executor.execute<Row>(
          `UPDATE kg_audio_chunks SET final_pass = 'over'
           WHERE final_pass = 'waiting' AND NOT EXISTS (
             SELECT 1 FROM kg_meetings m
             WHERE m.org_id = kg_audio_chunks.org_id AND m.id = kg_audio_chunks.meeting_id AND m.state <> 'failed'
               AND COALESCE(m.ended_at, (SELECT MAX(l.received_at) FROM kg_audio_chunks l WHERE l.meeting_id = m.id AND l.org_id = m.org_id)) >= $1
           ) RETURNING seq`,
          [endedBefore.toISOString()],
        );
        return result.rowCount;
      }),

    listAudioToDelete: (limit, only) =>
      run("list audio to delete", async () => {
        // Audio not transcribed yet is still the transcriber's.
        const result = await executor.execute<Row>(
          `SELECT org_id, meeting_id, seq, r2_key FROM kg_audio_chunks
           WHERE final_pass = 'over' AND deleted_at IS NOT NULL${only ? " AND org_id = $2 AND meeting_id = $3" : ""} LIMIT $1`,
          [limit, ...(only ? [only.orgId, only.meetingId] : [])],
        );
        return result.rows.map((row) => ({ orgId: String(row.org_id) as Uuid, meetingId: String(row.meeting_id) as Uuid, seq: Number(row.seq), r2Key: String(row.r2_key) }));
      }),

    audioDeleted: (orgId, meetingId, seqs) =>
      run("mark audio deleted", async () => {
        await executor.execute(
          `UPDATE kg_audio_chunks SET final_pass = NULL
           WHERE org_id = $1 AND meeting_id = $2 AND final_pass = 'over' AND seq IN (SELECT value FROM json_each($3))`,
          [orgId, meetingId, JSON.stringify(seqs)],
        );
      }),

    listFinalPassesDue: (endedBefore, limit) =>
      run("list final passes due", async () => {
        const result = await executor.execute<Row>(
          `SELECT m.id, m.org_id FROM kg_meetings m
           WHERE m.state = 'ready' AND m.ended_at < $1
             AND m.id IN (SELECT c.meeting_id FROM kg_audio_chunks c WHERE c.org_id = m.org_id AND c.final_pass = 'waiting')
           ORDER BY m.ended_at LIMIT $2`,
          [endedBefore.toISOString(), limit],
        );
        return result.rows.map((row) => ({ orgId: String(row.org_id) as Uuid, meetingId: String(row.id) as Uuid }));
      }),
  };
}
