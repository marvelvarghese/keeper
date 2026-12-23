// KG-17: finding the meetings a question may be about. What comes back are
// candidates, by id and title only: whether the member may open each one is
// pages-worker's to decide, before any of its text is read or used.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { TRANSCRIPT_PRIVATE } from "./transcripts.js";
import type { MeetingsResult } from "./types.js";

type Row = Record<string, unknown>;

export interface MeetingCandidate {
  meetingId: Uuid;
  pageId: Uuid;
  title: string;
  /** When it happened: when recording started, else when it was made. */
  at: Date;
  createdBy: string;
  recordedBy: string | null;
  /** KW-4: its transcript is for those two alone. */
  transcriptPrivate: boolean;
  /** KH-6: it is being recorded, so what was said is still coming in. */
  recording: boolean;
}

/** Characters of a transcript the index keeps: D1's row limit is 2 MB. */
const INDEX_MAX_CHARS = 450_000;

const CANDIDATE = `m.id AS meeting_id, m.page_id, p.title, COALESCE(m.started_at, m.created_at) AS at, m.created_by, m.recorded_by, m.state = 'recording' AS recording, ${TRANSCRIPT_PRIVATE} AS transcript_private`;
const DAY = `substr(COALESCE(m.started_at, m.created_at), 1, 10)`;
/** The meeting's day within the two days bound at `$n` and the next, null for no bound. */
const inDays = (n: number): string => `($${n} IS NULL OR ${DAY} >= $${n}) AND ($${n + 1} IS NULL OR ${DAY} <= $${n + 1})`;
/** A live page of the organization: a meeting in the trash is never a candidate. */
const LIVE_PAGE = `JOIN kp_pages p ON p.id = m.page_id AND p.org_id = $1 AND p.trashed_at IS NULL`;

function mapCandidate(row: Row): MeetingCandidate {
  return {
    meetingId: String(row.meeting_id) as Uuid,
    pageId: String(row.page_id) as Uuid,
    title: String(row.title ?? ""),
    at: new Date(String(row.at)),
    createdBy: String(row.created_by),
    recordedBy: row.recorded_by ? String(row.recorded_by) : null,
    recording: Number(row.recording) === 1,
    transcriptPrivate: Number(row.transcript_private) === 1,
  };
}

/** The org token in the FTS tables: "o" and the UUID's 32 hex digits. */
export function searchOrgToken(orgId: string): string {
  return `o${orgId.replace(/-/g, "").toLowerCase()}`;
}

/**
 * An FTS5 expression matching any of `terms` in `columns`, fenced to the
 * organization. Each term is a quoted prefix phrase, so nothing in it is read
 * as FTS syntax. Null when there is no term.
 */
function matchAny(orgId: string, columns: string, terms: readonly string[]): string | null {
  const phrases = terms.map((t) => t.replace(/["\u0000-\u001f]/g, " ").trim()).filter((t) => /[\p{L}\p{N}]/u.test(t)).map((t) => `"${t}"*`);
  if (phrases.length === 0) return null;
  return `org:${searchOrgToken(orgId)} AND {${columns}}: (${phrases.join(" OR ")})`;
}

/** A line of a transcript a search found. */
export interface MatchingLine {
  startMs: number;
  speaker: string | null;
  text: string;
}

/** Days (UTC, YYYY-MM-DD) a meeting happened in, both included. */
export interface MeetingDays {
  from?: string | undefined;
  to?: string | undefined;
}

export interface MeetingSearch {
  /** KH-2: the meeting and its page, live, by id. Null when there is none. */
  byId(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<MeetingCandidate | null>>;
  /** KH-6: the meeting on this page, while it is being recorded; else null. */
  recordingOnPage(orgId: Uuid, pageId: Uuid): Promise<MeetingsResult<MeetingCandidate | null>>;
  /** Those of the meetings that are there and on a live page. */
  byIds(orgId: Uuid, meetingIds: readonly string[]): Promise<MeetingsResult<MeetingCandidate[]>>;
  /** KH-2: of these pages, the ones in the teamspace. */
  inTeamspace(orgId: Uuid, pageIds: readonly string[], teamspaceId: Uuid): Promise<MeetingsResult<Set<string>>>;
  /** KH-2: whether the page is in the trash. Ask only about one the member may open. */
  isTrashed(orgId: Uuid, pageId: Uuid): Promise<MeetingsResult<boolean>>;
  /** KH-2: the meeting's first lines with one of the terms. Its page must be open to the member: ask first. */
  matchingLines(orgId: Uuid, meetingId: Uuid, terms: readonly string[], limit: number): Promise<MeetingsResult<MatchingLine[]>>;
  /** Meetings whose transcript holds any of the terms, best first. */
  /**
   * With `reader`, only transcripts they may read (KW-4) count towards `limit`,
   * and where transcripts are kept to their recorders the latest come first:
   * the usual order weighs words by every transcript there is.
   */
  byTranscript(orgId: Uuid, terms: readonly string[], limit: number, days?: MeetingDays, reader?: string): Promise<MeetingsResult<MeetingCandidate[]>>;
  /** Meetings whose page (its title and its notes, enhanced ones included) holds any of the terms, best first. */
  byPage(orgId: Uuid, terms: readonly string[], limit: number, days?: MeetingDays): Promise<MeetingsResult<MeetingCandidate[]>>;
  /** The workspace's latest meetings. */
  latest(orgId: Uuid, limit: number, days?: MeetingDays): Promise<MeetingsResult<MeetingCandidate[]>>;
  /**
   * All organizations: take out of the index the meetings whose page is in the
   * trash or gone, and index finished ones that are not, or no longer, up to
   * date: those unchanged since `before`, so a live transcript has stopped
   * arriving. One that fails is left out until it changes, and named.
   */
  indexPending(limit: number, before: Date): Promise<MeetingsResult<{ indexed: number; failed: string[] }>>;
}

export function createMeetingSearch(executor: SqlExecutor): MeetingSearch {
  async function candidates(sql: string, values: unknown[]): Promise<MeetingsResult<MeetingCandidate[]>> {
    try {
      return { ok: true, value: (await executor.execute<Row>(sql, values)).rows.map(mapCandidate) };
    } catch {
      return { ok: false, error: { kind: "internal", message: "Failed to search meetings" } };
    }
  }

  return {
    async byTranscript(orgId, terms, limit, days, reader) {
      const match = matchAny(orgId, "body", terms);
      if (!match) return { ok: true, value: [] };
      return candidates(
        `SELECT ${CANDIDATE}
           FROM kg_search_fts f
           JOIN kg_search_docs d ON d.rid = f.rowid AND d.org_id = $1
           JOIN kg_meetings m ON m.id = d.meeting_id AND m.org_id = $1
           ${LIVE_PAGE}
          WHERE kg_search_fts MATCH $2 AND ${inDays(4)}
            AND ($6 IS NULL OR NOT ${TRANSCRIPT_PRIVATE} OR m.created_by = $6 OR m.recorded_by = $6)
          ORDER BY CASE WHEN $6 IS NOT NULL AND ${TRANSCRIPT_PRIVATE} THEN 0 ELSE bm25(kg_search_fts, 0.0, 1.0) END, at DESC, m.id
          LIMIT $3`,
        [orgId, match, limit, days?.from ?? null, days?.to ?? null, reader ?? null],
      );
    },

    async byPage(orgId, terms, limit, days) {
      const match = matchAny(orgId, "title body", terms);
      if (!match) return { ok: true, value: [] };
      return candidates(
        `SELECT ${CANDIDATE}
           FROM kp_search_fts f
           JOIN kp_search_docs d ON d.rid = f.rowid AND d.org_id = $1
           JOIN kg_meetings m ON m.page_id = d.page_id AND m.org_id = $1
           ${LIVE_PAGE}
          WHERE kp_search_fts MATCH $2 AND ${inDays(4)}
          ORDER BY bm25(kp_search_fts, 0.0, 5.0, 1.0), m.id
          LIMIT $3`,
        [orgId, match, limit, days?.from ?? null, days?.to ?? null],
      );
    },

    async byId(orgId, meetingId) {
      const found = await candidates(`SELECT ${CANDIDATE} FROM kg_meetings m ${LIVE_PAGE} WHERE m.org_id = $1 AND m.id = $2`, [orgId, meetingId]);
      return found.ok ? { ok: true, value: found.value[0] ?? null } : found;
    },

    async recordingOnPage(orgId, pageId) {
      const found = await candidates(`SELECT ${CANDIDATE} FROM kg_meetings m ${LIVE_PAGE} WHERE m.org_id = $1 AND m.page_id = $2 AND m.state = 'recording'`, [orgId, pageId]);
      return found.ok ? { ok: true, value: found.value[0] ?? null } : found;
    },

    async byIds(orgId, meetingIds) {
      if (meetingIds.length === 0) return { ok: true, value: [] };
      return candidates(`SELECT ${CANDIDATE} FROM kg_meetings m ${LIVE_PAGE} WHERE m.org_id = $1 AND m.id IN (SELECT value FROM json_each($2))`, [orgId, JSON.stringify(meetingIds)]);
    },

    async inTeamspace(orgId, pageIds, teamspaceId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT id FROM kp_pages WHERE org_id = $1 AND teamspace_id = $2 AND id IN (SELECT value FROM json_each($3))`,
          [orgId, teamspaceId, JSON.stringify(pageIds)],
        );
        return { ok: true, value: new Set(result.rows.map((row) => String(row.id))) };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to read pages" } };
      }
    },

    async isTrashed(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(`SELECT 1 AS hit FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NOT NULL`, [orgId, pageId]);
        return { ok: true, value: result.rows.length > 0 };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to read the page" } };
      }
    },

    async matchingLines(orgId, meetingId, terms, limit) {
      if (terms.length === 0) return { ok: true, value: [] };
      try {
        const result = await executor.execute<Row>(
          `SELECT start_ms, speaker, text FROM kg_transcript_segments
            WHERE org_id = $1 AND meeting_id = $2 AND text <> ''
              AND EXISTS (SELECT 1 FROM json_each($3) t WHERE instr(lower(kg_transcript_segments.text), t.value) > 0)
            ORDER BY seq LIMIT $4`,
          [orgId, meetingId, JSON.stringify(terms.map((t) => t.toLowerCase())), limit],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({ startMs: Number(row.start_ms), speaker: row.speaker === null ? null : String(row.speaker), text: String(row.text) })),
        };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to read the transcript" } };
      }
    },

    async latest(orgId, limit, days) {
      return candidates(
        `SELECT ${CANDIDATE} FROM kg_meetings m ${LIVE_PAGE}
          WHERE m.org_id = $1 AND ${inDays(3)} ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
        [orgId, limit, days?.from ?? null, days?.to ?? null],
      );
    },

    async indexPending(limit, before) {
      try {
        const gone = `SELECT d.rid FROM kg_search_docs d
                       WHERE NOT EXISTS (SELECT 1 FROM kg_meetings m JOIN kp_pages p ON p.id = m.page_id AND p.org_id = m.org_id
                                          WHERE m.id = d.meeting_id AND p.trashed_at IS NULL)`;
        await executeBatch(executor, [
          { text: `DELETE FROM kg_search_fts WHERE rowid IN (${gone})` },
          { text: `DELETE FROM kg_search_docs WHERE rid IN (${gone})` },
        ]);
        const pending = await executor.execute<Row>(
          `SELECT m.id FROM kg_meetings m
             LEFT JOIN kg_search_docs d ON d.meeting_id = m.id
            WHERE m.state IN ('ready', 'failed') AND m.transcript_deleted_at IS NULL AND (d.rid IS NULL OR d.indexed_at <> m.updated_at) AND m.updated_at <= $2
              AND EXISTS (SELECT 1 FROM kp_pages p WHERE p.id = m.page_id AND p.org_id = m.org_id AND p.trashed_at IS NULL)
            ORDER BY m.updated_at DESC LIMIT $1`,
          [limit, before.toISOString()],
        );
        const failed: string[] = [];
        for (const row of pending.rows) {
          const id = String(row.id);
          const seen = {
            text: `INSERT INTO kg_search_docs (meeting_id, org_id, indexed_at)
                   SELECT id, org_id, updated_at FROM kg_meetings WHERE id = $1
                   ON CONFLICT (meeting_id) DO UPDATE SET indexed_at = excluded.indexed_at`,
            params: [id],
          };
          const clear = { text: `DELETE FROM kg_search_fts WHERE rowid = (SELECT rid FROM kg_search_docs WHERE meeting_id = $1)`, params: [id] };
          try {
            // One batch, so the row and the text it stands for change together.
            // The text is cut before it is joined: D1 makes no string over 2 MB.
            await executeBatch(executor, [
              seen,
              clear,
              {
                text: `INSERT INTO kg_search_fts (rowid, org, body)
                       SELECT d.rid, 'o' || replace(d.org_id, '-', ''),
                              COALESCE((SELECT group_concat(t.text, ' ') FROM (
                                SELECT s.text, SUM(length(s.text) + 1) OVER (ORDER BY s.seq) AS upto
                                  FROM kg_transcript_segments s WHERE s.meeting_id = $1) t
                                WHERE t.upto <= ${INDEX_MAX_CHARS}), '')
                         FROM kg_search_docs d WHERE d.meeting_id = $1`,
                params: [id],
              },
            ]);
          } catch {
            failed.push(id);
            // Marked as seen, or it would take a place in every run. When this
            // fails too the database is at fault, and the next run tries again.
            await executeBatch(executor, [seen, clear]).catch(() => undefined);
          }
        }
        return { ok: true, value: { indexed: pending.rows.length - failed.length, failed } };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to index transcripts" } };
      }
    },
  };
}
