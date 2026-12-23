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
}

/** Characters of a transcript the index keeps: D1's row limit is 2 MB. */
const INDEX_MAX_CHARS = 450_000;

const CANDIDATE = `m.id AS meeting_id, m.page_id, p.title, COALESCE(m.started_at, m.created_at) AS at, m.created_by, m.recorded_by, ${TRANSCRIPT_PRIVATE} AS transcript_private`;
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

export interface MeetingSearch {
  /** Meetings whose transcript holds any of the terms, best first. */
  byTranscript(orgId: Uuid, terms: readonly string[], limit: number): Promise<MeetingsResult<MeetingCandidate[]>>;
  /** Meetings whose page (its title and its notes, enhanced ones included) holds any of the terms, best first. */
  byPage(orgId: Uuid, terms: readonly string[], limit: number): Promise<MeetingsResult<MeetingCandidate[]>>;
  /** The workspace's latest meetings. */
  latest(orgId: Uuid, limit: number): Promise<MeetingsResult<MeetingCandidate[]>>;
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
    async byTranscript(orgId, terms, limit) {
      const match = matchAny(orgId, "body", terms);
      if (!match) return { ok: true, value: [] };
      return candidates(
        `SELECT ${CANDIDATE}
           FROM kg_search_fts f
           JOIN kg_search_docs d ON d.rid = f.rowid AND d.org_id = $1
           JOIN kg_meetings m ON m.id = d.meeting_id AND m.org_id = $1
           ${LIVE_PAGE}
          WHERE kg_search_fts MATCH $2
          ORDER BY bm25(kg_search_fts, 0.0, 1.0), m.id
          LIMIT $3`,
        [orgId, match, limit],
      );
    },

    async byPage(orgId, terms, limit) {
      const match = matchAny(orgId, "title body", terms);
      if (!match) return { ok: true, value: [] };
      return candidates(
        `SELECT ${CANDIDATE}
           FROM kp_search_fts f
           JOIN kp_search_docs d ON d.rid = f.rowid AND d.org_id = $1
           JOIN kg_meetings m ON m.page_id = d.page_id AND m.org_id = $1
           ${LIVE_PAGE}
          WHERE kp_search_fts MATCH $2
          ORDER BY bm25(kp_search_fts, 0.0, 5.0, 1.0), m.id
          LIMIT $3`,
        [orgId, match, limit],
      );
    },

    async latest(orgId, limit) {
      return candidates(
        `SELECT ${CANDIDATE} FROM kg_meetings m ${LIVE_PAGE}
          WHERE m.org_id = $1 ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
        [orgId, limit],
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
