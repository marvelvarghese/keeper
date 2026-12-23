import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import { isUniqueViolation } from "../d1/errors.js";
import type { Uuid } from "../ids/index.js";
import type {
  AudioChunk,
  PendingAudioChunk,
  PutAudioChunkInput,
  PutAudioChunkOutcome,
  StoreChunkTranscriptInput,
  TranscriptPage,
  TranscriptPageParams,
  TranscriptSegmentRow,
  CreateMeetingInput,
  ListMeetingsParams,
  Meeting,
  MeetingsPage,
  MeetingsRepository,
  MeetingsResult,
  MeetingTimeCursor,
} from "./types.js";

type Row = Record<string, unknown>;

// A meeting is read with its page: the title lives on the page, and a meeting
// whose page was purged is not a meeting any more. The page is another
// context's table in the same database; it is read here, never written.
const MEETING_SELECT = `SELECT m.*, p.title AS page_title, p.trashed_at AS page_trashed_at
  FROM kg_meetings m
  JOIN kp_pages p ON p.org_id = m.org_id AND p.id = m.page_id`;

function date(value: unknown): Date | null {
  return value ? new Date(String(value)) : null;
}

function text(value: unknown): string | null {
  return value != null ? String(value) : null;
}

function mapMeeting(row: Row): Meeting {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    pageId: String(row.page_id),
    title: String(row.page_title ?? ""),
    pageTrashedAt: date(row.page_trashed_at),
    state: String(row.state),
    templateId: text(row.template_id),
    startedAt: date(row.started_at),
    endedAt: date(row.ended_at),
    language: text(row.language),
    createdBy: String(row.created_by),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapChunk(row: Row): AudioChunk {
  return {
    meetingId: String(row.meeting_id),
    orgId: String(row.org_id),
    seq: Number(row.seq),
    r2Key: String(row.r2_key),
    bytes: Number(row.bytes),
    durationMs: Number(row.duration_ms),
    receivedAt: new Date(String(row.received_at)),
    deletedAt: date(row.deleted_at),
  };
}

function mapSegment(row: Row): TranscriptSegmentRow {
  return {
    seq: Number(row.seq),
    startMs: Number(row.start_ms),
    endMs: Number(row.end_ms),
    speaker: text(row.speaker),
    text: String(row.text ?? ""),
    source: String(row.source),
  };
}

// A chunk still holding audio: the guard every transcript write rides on, so
// a chunk transcribed twice (an upload's background pass racing Stop, or the
// sweeper) writes its segments and its usage once.
const CHUNK_PENDING = `EXISTS (
  SELECT 1 FROM kg_audio_chunks
  WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
)`;

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createMeetingsRepository(executor: SqlExecutor): MeetingsRepository {
  async function getOne(where: string, params: unknown[], what: string): Promise<MeetingsResult<Meeting>> {
    try {
      const result = await executor.execute<Row>(`${MEETING_SELECT} WHERE ${where}`, params);
      if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
      return { ok: true, value: mapMeeting(result.rows[0]!) };
    } catch {
      return internal(`Failed to read meeting by ${what}`);
    }
  }

  async function getChunk(orgId: Uuid, meetingId: Uuid, seq: number): Promise<MeetingsResult<AudioChunk | null>> {
    try {
      const result = await executor.execute<Row>(
        `SELECT * FROM kg_audio_chunks WHERE org_id = $1 AND meeting_id = $2 AND seq = $3`,
        [orgId, meetingId, seq],
      );
      return { ok: true, value: result.rows[0] ? mapChunk(result.rows[0]) : null };
    } catch {
      return internal("Failed to read audio chunk");
    }
  }

  return {
    async createMeeting(input: CreateMeetingInput): Promise<MeetingsResult<Meeting>> {
      try {
        // The page check rides in the insert: a page trashed or purged, or one
        // of another organization, gets no meeting row.
        const inserted = await executor.execute<Row>(
          `INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, created_at, updated_at)
           SELECT $1, $2, $3, 'idle', $4, $5, $5
           WHERE EXISTS (
             SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $3 AND trashed_at IS NULL
           )
           RETURNING id`,
          [input.id, input.orgId, input.pageId, input.actor, input.createdAt.toISOString()],
        );
        if (inserted.rowCount === 0) return { ok: false, error: { kind: "conflict", entity: "page" } };
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, error: { kind: "conflict", entity: "meeting" } };
        return internal("Failed to create meeting");
      }
      return getOne("m.org_id = $1 AND m.id = $2", [input.orgId, input.id], "id");
    },

    async getMeetingById(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<Meeting>> {
      return getOne("m.org_id = $1 AND m.id = $2", [orgId, meetingId], "id");
    },

    async getMeetingByPageId(orgId: Uuid, pageId: Uuid): Promise<MeetingsResult<Meeting>> {
      return getOne("m.org_id = $1 AND m.page_id = $2", [orgId, pageId], "page");
    },

    async listMeetings(orgId: Uuid, params: ListMeetingsParams): Promise<MeetingsResult<MeetingsPage>> {
      try {
        const values: unknown[] = [orgId, params.limit + 1];
        let extra = "";
        if (params.cursor) {
          extra = ` AND (m.created_at, m.id) < ($3, $4)`;
          values.push(params.cursor.at, params.cursor.id);
        }
        const result = await executor.execute<Row>(
          `${MEETING_SELECT}
           WHERE m.org_id = $1 AND p.trashed_at IS NULL${extra}
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $2`,
          values,
        );
        const items = result.rows.map(mapMeeting);
        let nextCursor: MeetingTimeCursor | null = null;
        if (items.length > params.limit) {
          items.pop();
          const last = items[items.length - 1]!;
          nextCursor = { at: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items, nextCursor } };
      } catch {
        return internal("Failed to list meetings");
      }
    },

    // ── Audio (KG-3) ──

    getAudioChunk: getChunk,

    async putAudioChunk(input: PutAudioChunkInput): Promise<MeetingsResult<PutAudioChunkOutcome>> {
      const at = input.receivedAt.toISOString();
      let written = false;
      try {
        // Atomic: the chunk (only while the meeting takes audio, and never
        // over a chunk already transcribed), then idle → recording.
        const [chunkResult] = await executeBatch(executor, [
          {
            text: `INSERT INTO kg_audio_chunks (meeting_id, seq, org_id, r2_key, bytes, duration_ms, received_at)
                   SELECT $1, $2, $3, $4, $5, $6, $7
                   WHERE EXISTS (
                     SELECT 1 FROM kg_meetings
                     WHERE org_id = $3 AND id = $1 AND state IN ('idle', 'recording')
                   )
                   ON CONFLICT (meeting_id, seq) DO UPDATE SET
                     r2_key = excluded.r2_key,
                     bytes = excluded.bytes,
                     duration_ms = excluded.duration_ms,
                     received_at = excluded.received_at
                   WHERE kg_audio_chunks.deleted_at IS NULL AND kg_audio_chunks.org_id = excluded.org_id
                   RETURNING seq`,
            params: [input.meetingId, input.seq, input.orgId, input.r2Key, input.bytes, input.durationMs, at],
          },
          {
            text: `UPDATE kg_meetings
                   SET state = 'recording', started_at = COALESCE(started_at, $3), updated_at = $3
                   WHERE org_id = $1 AND id = $2 AND state = 'idle'`,
            params: [input.orgId, input.meetingId, at],
          },
        ]);
        written = (chunkResult?.rowCount ?? 0) > 0;
      } catch {
        return internal("Failed to store audio chunk");
      }

      const meeting = await getOne("m.org_id = $1 AND m.id = $2", [input.orgId, input.meetingId], "id");
      if (!meeting.ok) return meeting.error.kind === "not_found" ? { ok: true, value: { kind: "not_found" } } : meeting;
      const chunk = await getChunk(input.orgId, input.meetingId, input.seq);
      if (!chunk.ok) return chunk;
      if (written && chunk.value) return { ok: true, value: { kind: "stored", chunk: chunk.value, meeting: meeting.value } };
      if (chunk.value?.deletedAt) {
        return { ok: true, value: { kind: "transcribed", chunk: chunk.value, meeting: meeting.value } };
      }
      return { ok: true, value: { kind: "closed", meeting: meeting.value } };
    },

    async listPendingChunks(orgId, meetingId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kg_audio_chunks
           WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL
           ORDER BY seq`,
          [orgId, meetingId],
        );
        return { ok: true, value: result.rows.map(mapChunk) };
      } catch {
        return internal("Failed to list pending chunks");
      }
    },

    async chunkOffset(orgId, meetingId, seq) {
      try {
        const result = await executor.execute<Row>(
          `SELECT COALESCE(SUM(duration_ms), 0) AS offset_ms, COUNT(*) AS before
           FROM kg_audio_chunks
           WHERE org_id = $1 AND meeting_id = $2 AND seq < $3`,
          [orgId, meetingId, seq],
        );
        const row = result.rows[0] ?? {};
        return { ok: true, value: { offsetMs: Number(row.offset_ms ?? 0), before: Number(row.before ?? 0) } };
      } catch {
        return internal("Failed to read chunk offset");
      }
    },

    async storeChunkTranscript(input: StoreChunkTranscriptInput): Promise<MeetingsResult<boolean>> {
      const at = input.deletedAt.toISOString();
      const key = [input.orgId, input.meetingId, input.chunkSeq] as const;
      const statements: SqlStatement[] = input.segments.map((segment) => ({
        text: `INSERT INTO kg_transcript_segments
                 (meeting_id, seq, org_id, start_ms, end_ms, speaker, text, source, created_at)
               SELECT $2, $4, $1, $5, $6, $7, $8, $9, $10
               WHERE ${CHUNK_PENDING}
               ON CONFLICT (meeting_id, seq) DO NOTHING`,
        params: [
          ...key,
          segment.seq,
          segment.startMs,
          segment.endMs,
          segment.speaker,
          segment.text,
          segment.source,
          at,
        ],
      }));
      if (input.usage) {
        // metering-worker's table, written the way the baseline writes audit
        // events from every worker: in the same database, in the same batch,
        // idempotent on (org_id, idempotency_key).
        statements.push({
          text: `INSERT INTO metering_usage_records
                   (id, org_id, project_id, environment_id, resource_id, metric, quantity, idempotency_key, recorded_at, metadata, created_at)
                 SELECT $4, $1, NULL, NULL, $5, $6, $7, $8, $9, $10, $9
                 WHERE ${CHUNK_PENDING}
                 ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
          params: [
            ...key,
            input.usage.id,
            input.usage.resourceId,
            input.usage.metric,
            input.usage.quantity,
            input.usage.idempotencyKey,
            at,
            JSON.stringify(input.usage.metadata),
          ],
        });
      }
      statements.push({
        text: `UPDATE kg_audio_chunks SET deleted_at = $4
               WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
               RETURNING seq`,
        params: [...key, at],
      });
      try {
        const results = await executeBatch(executor, statements);
        return { ok: true, value: (results[results.length - 1]?.rowCount ?? 0) > 0 };
      } catch {
        return internal("Failed to store transcript");
      }
    },

    async markChunkDeleted(orgId, meetingId, seq, at) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_audio_chunks SET deleted_at = $4
           WHERE org_id = $1 AND meeting_id = $2 AND seq = $3 AND deleted_at IS NULL
           RETURNING seq`,
          [orgId, meetingId, seq, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to mark chunk deleted");
      }
    },

    async stopMeeting(orgId, meetingId, at) {
      let stopped = false;
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings
           SET state = 'transcribing', ended_at = $3, updated_at = $3
           WHERE org_id = $1 AND id = $2 AND state IN ('idle', 'recording')
           RETURNING id`,
          [orgId, meetingId, at.toISOString()],
        );
        stopped = result.rowCount > 0;
      } catch {
        return internal("Failed to stop meeting");
      }
      const meeting = await getOne("m.org_id = $1 AND m.id = $2", [orgId, meetingId], "id");
      if (!meeting.ok) return meeting;
      return { ok: true, value: { kind: stopped ? "stopped" : "closed", meeting: meeting.value } };
    },

    async finishIfTranscribed(orgId, meetingId, at) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET state = 'ready', updated_at = $3
           WHERE org_id = $1 AND id = $2 AND state = 'transcribing'
             AND NOT EXISTS (
               SELECT 1 FROM kg_audio_chunks
               WHERE org_id = $1 AND meeting_id = $2 AND deleted_at IS NULL
             )
           RETURNING id`,
          [orgId, meetingId, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to finish meeting");
      }
    },

    async listTranscript(orgId: Uuid, meetingId: Uuid, params: TranscriptPageParams): Promise<MeetingsResult<TranscriptPage>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT seq, start_ms, end_ms, speaker, text, source FROM kg_transcript_segments
           WHERE org_id = $1 AND meeting_id = $2 AND seq > $3
           ORDER BY seq
           LIMIT $4`,
          [orgId, meetingId, params.afterSeq ?? -1, params.limit + 1],
        );
        const items = result.rows.map(mapSegment);
        let nextAfterSeq: number | null = null;
        if (items.length > params.limit) {
          items.pop();
          nextAfterSeq = items[items.length - 1]!.seq;
        }
        return { ok: true, value: { items, nextAfterSeq } };
      } catch {
        return internal("Failed to list transcript");
      }
    },

    // ── The sweeper ──

    async listStalePendingChunks(receivedBefore, limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT c.*, m.state AS meeting_state, m.language AS meeting_language
           FROM kg_audio_chunks c
           JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
           WHERE c.deleted_at IS NULL AND c.received_at < $1
             AND m.state IN ('recording', 'transcribing')
           ORDER BY m.created_at, c.meeting_id, c.seq
           LIMIT $2`,
          [receivedBefore.toISOString(), limit],
        );
        const chunks: PendingAudioChunk[] = result.rows.map((row) => ({
          ...mapChunk(row),
          meetingState: String(row.meeting_state),
          meetingLanguage: text(row.meeting_language),
        }));
        return { ok: true, value: chunks };
      } catch {
        return internal("Failed to list stale chunks");
      }
    },

    async finishTranscribedMeetings(at, limit) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET state = 'ready', updated_at = $1
           WHERE id IN (
             SELECT m.id FROM kg_meetings m
             WHERE m.state = 'transcribing'
               AND NOT EXISTS (
                 SELECT 1 FROM kg_audio_chunks c
                 WHERE c.org_id = m.org_id AND c.meeting_id = m.id AND c.deleted_at IS NULL
               )
             LIMIT $2
           ) AND state = 'transcribing'
           RETURNING id`,
          [at.toISOString(), limit],
        );
        return { ok: true, value: result.rowCount };
      } catch {
        return internal("Failed to finish meetings");
      }
    },

    async failStuckMeetings(endedBefore, at, limit) {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kg_meetings SET state = 'failed', updated_at = $2
           WHERE id IN (
             SELECT id FROM kg_meetings
             WHERE state = 'transcribing' AND ended_at < $1
             LIMIT $3
           ) AND state = 'transcribing'
           RETURNING id`,
          [endedBefore.toISOString(), at.toISOString(), limit],
        );
        return { ok: true, value: result.rowCount };
      } catch {
        return internal("Failed to fail stuck meetings");
      }
    },

    async listPendingChunksOfFailedMeetings(limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT c.* FROM kg_audio_chunks c
           JOIN kg_meetings m ON m.org_id = c.org_id AND m.id = c.meeting_id
           WHERE c.deleted_at IS NULL AND m.state = 'failed'
           LIMIT $1`,
          [limit],
        );
        return { ok: true, value: result.rows.map(mapChunk) };
      } catch {
        return internal("Failed to list chunks of failed meetings");
      }
    },
  };
}
