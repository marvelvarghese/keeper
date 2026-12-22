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
  /** How many characters the transcript has, and where its last line ends. */
  measureTranscript(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<{ chars: number; endMs: number }>>;
  /** Count a pass before it begins; false when `limit` have begun, or the meeting is not ready. */
  beginFinalPass(orgId: Uuid, meetingId: Uuid, limit: number): Promise<MeetingsResult<boolean>>;
  /** Give the meeting's kept audio up; it is then listed by `listAudioToDelete`. */
  endFinalPass(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<void>>;
  /**
   * All organizations: give up audio whose recording ended before
   * `endedBefore`, or was never stopped and got nothing since, or whose
   * meeting failed or is gone, its page too.
   */
  expireFinalPasses(endedBefore: Date): Promise<MeetingsResult<number>>;
  /**
   * Audio given up and not yet deleted: a meeting's, or anyone's. What is not
   * transcribed yet is left to the transcriber, but for a recording nobody
   * stopped, received before `untranscribedBefore`.
   */
  listAudioToDelete(limit: number, untranscribedBefore: Date, only?: { orgId: Uuid; meetingId: Uuid }): Promise<MeetingsResult<Array<{ orgId: Uuid; meetingId: Uuid; seq: number; r2Key: string }>>>;
  /** The object is gone. */
  audioDeleted(orgId: Uuid, meetingId: Uuid, seqs: readonly number[], at: Date): Promise<MeetingsResult<void>>;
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

    measureTranscript: (orgId, meetingId) =>
      run("measure a transcript", async () => {
        const result = await executor.execute<Row>(
          `SELECT COALESCE(SUM(length(text)), 0) AS chars, COALESCE(MAX(CASE WHEN text <> '' THEN end_ms END), 0) AS end_ms
           FROM kg_transcript_segments WHERE org_id = $1 AND meeting_id = $2`,
          [orgId, meetingId],
        );
        return { chars: Number(result.rows[0]?.chars ?? 0), endMs: Number(result.rows[0]?.end_ms ?? 0) };
      }),

    beginFinalPass: (orgId, meetingId, limit) =>
      run("begin a final pass", async () => {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET final_pass_tries = final_pass_tries + 1
           WHERE org_id = $1 AND id = $2 AND state = 'ready' AND final_pass_tries < $3 RETURNING id`,
          [orgId, meetingId, limit],
        );
        return result.rowCount > 0;
      }),

    endFinalPass: (orgId, meetingId) =>
      run("end a final pass", async () => {
        await executor.execute(`UPDATE kg_audio_chunks SET final_pass = 'over' WHERE org_id = $1 AND meeting_id = $2 AND final_pass = 'waiting'`, [orgId, meetingId]);
      }),

    expireFinalPasses: (endedBefore) =>
      run("expire kept audio", async () => {
        // From the recordings that wait, each looked at once.
        const result = await executor.execute<Row>(
          `UPDATE kg_audio_chunks SET final_pass = 'over'
           WHERE final_pass = 'waiting' AND meeting_id IN (
             SELECT h.meeting_id FROM (
               SELECT org_id, meeting_id, MAX(received_at) AS heard_at FROM kg_audio_chunks WHERE final_pass = 'waiting' GROUP BY org_id, meeting_id
             ) h
             LEFT JOIN kg_meetings m ON m.org_id = h.org_id AND m.id = h.meeting_id
             LEFT JOIN kp_pages p ON p.org_id = m.org_id AND p.id = m.page_id
             WHERE m.id IS NULL OR p.id IS NULL OR m.state = 'failed' OR COALESCE(m.ended_at, h.heard_at) < $1
           ) RETURNING seq`,
          [endedBefore.toISOString()],
        );
        return result.rowCount;
      }),

    listAudioToDelete: (limit, untranscribedBefore, only) =>
      run("list audio to delete", async () => {
        const result = await executor.execute<Row>(
          `SELECT c.org_id, c.meeting_id, c.seq, c.r2_key FROM kg_audio_chunks c
           LEFT JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
           WHERE c.final_pass = 'over' AND (c.deleted_at IS NOT NULL OR m.id IS NULL OR (m.ended_at IS NULL AND c.received_at < $2))
             ${only ? "AND c.org_id = $3 AND c.meeting_id = $4" : ""} LIMIT $1`,
          [limit, untranscribedBefore.toISOString(), ...(only ? [only.orgId, only.meetingId] : [])],
        );
        return result.rows.map((row) => ({ orgId: String(row.org_id) as Uuid, meetingId: String(row.meeting_id) as Uuid, seq: Number(row.seq), r2Key: String(row.r2_key) }));
      }),

    audioDeleted: (orgId, meetingId, seqs, at) =>
      run("mark audio deleted", async () => {
        await executor.execute(
          `UPDATE kg_audio_chunks SET final_pass = NULL, deleted_at = COALESCE(deleted_at, $4)
           WHERE org_id = $1 AND meeting_id = $2 AND final_pass = 'over' AND seq IN (SELECT value FROM json_each($3))`,
          [orgId, meetingId, JSON.stringify(seqs), at.toISOString()],
        );
      }),

    listFinalPassesDue: (endedBefore, limit) =>
      run("list final passes due", async () => {
        const result = await executor.execute<Row>(
          `SELECT m.id, m.org_id
           FROM (SELECT DISTINCT org_id, meeting_id FROM kg_audio_chunks WHERE final_pass = 'waiting') c
           CROSS JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
           WHERE m.state = 'ready' AND m.ended_at < $1
           ORDER BY m.ended_at LIMIT $2`,
          [endedBefore.toISOString(), limit],
        );
        return result.rows.map((row) => ({ orgId: String(row.org_id) as Uuid, meetingId: String(row.id) as Uuid }));
      }),
  };
}
