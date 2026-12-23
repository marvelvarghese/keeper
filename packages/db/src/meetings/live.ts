// The live transcript's rows (KG-6). The `MeetingSession` Durable Object in
// meetings-worker writes its final segments to `kg_transcript_segments` with
// `source = 'live'`; the batch path reads their time ranges to decide which
// chunks the live session already covered (design §3: the batch path fills
// only the gaps).
//
// A live segment with empty text is a coverage marker: the session heard that
// stretch of audio and nothing was said. It is never listed in the transcript
// (`listTranscript` leaves out empty text), but it counts as covered, so a
// silent stretch is not transcribed a second time from its chunk.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { PARTICIPANT_STOPPED } from "./participant-links.js";
import type { MeetingsResult } from "./types.js";

/** A final live segment, offsets on the meeting's audio clock. */
export interface LiveSegmentRow {
  seq: number;
  startMs: number;
  endMs: number;
  speaker: string | null;
  /** Empty: a coverage marker for a stretch with no speech. */
  text: string;
}

/** A time range on the meeting's audio clock. */
export interface LiveRange {
  startMs: number;
  endMs: number;
}

export interface LiveTranscriptRepository {
  /**
   * `idle` → `recording`, setting `started_at` if unset, as the first chunk
   * upload does. True when it moved; a meeting already recording is left.
   */
  startRecording(orgId: Uuid, meetingId: Uuid, at: Date): Promise<MeetingsResult<boolean>>;
  /**
   * Insert live segments (one D1 batch), only for a meeting of the
   * organization; a seq already taken is left as it is. Returns how many
   * were written. None once someone in the meeting has stopped it (KW-2).
   */
  storeLiveSegments(orgId: Uuid, meetingId: Uuid, rows: LiveSegmentRow[], at: Date): Promise<MeetingsResult<number>>;
  /** KW-5: the text of a segment, once what followed told whether it held a number. False when it is no longer there. */
  rewriteLiveSegment(orgId: Uuid, meetingId: Uuid, seq: number, text: string): Promise<MeetingsResult<boolean>>;
  /** Whether the meeting has any live segment (markers included). */
  hasLiveSegments(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<boolean>>;
  /** The live segments (markers included) that overlap `[fromMs, toMs)`, by start. */
  listLiveRanges(orgId: Uuid, meetingId: Uuid, fromMs: number, toMs: number): Promise<MeetingsResult<LiveRange[]>>;
}

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createLiveTranscriptRepository(executor: SqlExecutor): LiveTranscriptRepository {
  return {
    async startRecording(orgId, meetingId, at) {
      try {
        const result = await executor.execute(
          `UPDATE kg_meetings
           SET state = 'recording', started_at = COALESCE(started_at, $3), updated_at = $3
           WHERE org_id = $1 AND id = $2 AND state = 'idle'
           RETURNING id`,
          [orgId, meetingId, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to start recording");
      }
    },

    async storeLiveSegments(orgId, meetingId, rows, at) {
      if (rows.length === 0) return { ok: true, value: 0 };
      const statements = rows.map((row) => ({
        text: `INSERT INTO kg_transcript_segments
                 (meeting_id, seq, org_id, start_ms, end_ms, speaker, text, source, created_at)
               SELECT $2, $3, $1, $4, $5, $6, $7, 'live', $8
               WHERE EXISTS (SELECT 1 FROM kg_meetings m WHERE m.org_id = $1 AND m.id = $2 AND m.transcript_deleted_at IS NULL
                               AND m.state IN ('idle', 'recording', 'transcribing') AND NOT ${PARTICIPANT_STOPPED})
               ON CONFLICT (meeting_id, seq) DO NOTHING
               RETURNING seq`,
        params: [orgId, meetingId, row.seq, row.startMs, row.endMs, row.speaker, row.text, at.toISOString()],
      }));
      try {
        const results = await executeBatch(executor, statements);
        return { ok: true, value: results.reduce((sum, result) => sum + (result?.rowCount ?? 0), 0) };
      } catch {
        return internal("Failed to store live segments");
      }
    },

    async rewriteLiveSegment(orgId, meetingId, seq, text) {
      try {
        const result = await executor.execute(
          `UPDATE kg_transcript_segments SET text = $4 WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND source = 'live' RETURNING seq`,
          [orgId, meetingId, seq, text],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to rewrite a live segment");
      }
    },

    async hasLiveSegments(orgId, meetingId) {
      try {
        const result = await executor.execute(
          `SELECT 1 AS hit FROM kg_transcript_segments
           WHERE org_id = $1 AND meeting_id = $2 AND source = 'live'
           LIMIT 1`,
          [orgId, meetingId],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to read live segments");
      }
    },

    async listLiveRanges(orgId, meetingId, fromMs, toMs) {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT start_ms, end_ms FROM kg_transcript_segments
           WHERE org_id = $1 AND meeting_id = $2 AND source = 'live'
             AND end_ms > $3 AND start_ms < $4
           ORDER BY start_ms`,
          [orgId, meetingId, fromMs, toMs],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({ startMs: Number(row.start_ms), endMs: Number(row.end_ms) })),
        };
      } catch {
        return internal("Failed to list live ranges");
      }
    },
  };
}
