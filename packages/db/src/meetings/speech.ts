import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { MeetingsResult } from "./types.js";

// How a meeting is transcribed (keeper-transcripts KV-3): its language, and
// the names and terms to spell as given.

/** `kg_vocabulary.user_id` of the workspace's own terms. */
const WORKSPACE = "";

/** Rows per INSERT: D1 binds at most 100 parameters a statement. */
const ROWS_PER_INSERT = 20;

export interface SpeechSettings {
  /** The meeting's language, else that of the member who recorded it; null detects it. */
  language: string | null;
  /** That member's terms, then the workspace's; none twice. */
  keyterms: string[];
  /** KW-5: card, bank and ID numbers do not get into its transcript. */
  hideNumbers: boolean;
}

export interface Vocabulary {
  own: string[];
  workspace: string[];
}

export interface SpeechRepository {
  /** Null when there is no such meeting. */
  getSpeechSettings(orgId: Uuid, meetingId: Uuid): Promise<MeetingsResult<SpeechSettings | null>>;
  /** KW-5: whether the workspace, or any of these members, has numbers hidden. */
  hidesNumbers(orgId: Uuid, members: ReadonlyArray<string | null>): Promise<MeetingsResult<boolean>>;
  getVocabulary(orgId: Uuid, userId: string): Promise<MeetingsResult<Vocabulary>>;
  /** Replace a member's terms, or the workspace's (`userId` null), in one batch. */
  putVocabulary(orgId: Uuid, userId: string | null, terms: readonly string[], at: Date): Promise<MeetingsResult<void>>;
  /** `null` clears it: the recorder's default, else detection. False when there is no such meeting. */
  setMeetingLanguage(orgId: Uuid, meetingId: Uuid, language: string | null, at: Date): Promise<MeetingsResult<boolean>>;
  /** The first to record a meeting; a later one changes nothing. */
  noteRecorder(orgId: Uuid, meetingId: Uuid, userId: string): Promise<MeetingsResult<void>>;
}

function internal(message: string): MeetingsResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createSpeechRepository(executor: SqlExecutor): SpeechRepository {
  async function terms(orgId: Uuid, userId: string): Promise<Vocabulary> {
    const result = await executor.execute<{ user_id: string; term: string }>(
      `SELECT user_id, term FROM kg_vocabulary WHERE org_id = $1 AND user_id IN ($2, $3) ORDER BY position`,
      [orgId, userId, WORKSPACE],
    );
    const of = (owner: string) => result.rows.filter((row) => row.user_id === owner).map((row) => String(row.term));
    return { own: of(userId), workspace: of(WORKSPACE) };
  }

  async function hides(orgId: Uuid, members: ReadonlyArray<string | null>): Promise<boolean> {
    const result = await executor.execute(
      `SELECT 1 AS hit WHERE EXISTS (SELECT 1 FROM kg_workspace_prefs WHERE org_id = $1 AND hide_numbers = 1)
          OR EXISTS (SELECT 1 FROM kg_member_prefs WHERE org_id = $1 AND hide_numbers = 1 AND user_id IN (SELECT value FROM json_each($2)))`,
      [orgId, JSON.stringify(members)],
    );
    return result.rows.length > 0;
  }

  return {
    async getSpeechSettings(orgId, meetingId) {
      try {
        const result = await executor.execute<{ who: string; made_by: string; language: string | null }>(
          `SELECT COALESCE(m.recorded_by, m.created_by) AS who, m.created_by AS made_by, COALESCE(m.language, p.language) AS language
           FROM kg_meetings m
           LEFT JOIN kg_member_prefs p ON p.org_id = m.org_id AND p.user_id = COALESCE(m.recorded_by, m.created_by)
           WHERE m.org_id = $1 AND m.id = $2`,
          [orgId, meetingId],
        );
        const row = result.rows[0];
        if (!row) return { ok: true, value: null };
        const [{ own, workspace }, hideNumbers] = await Promise.all([terms(orgId, row.who), hides(orgId, [row.who, row.made_by])]);
        const seen = new Set<string>();
        const keyterms = [...own, ...workspace].filter((term) => {
          const key = term.toLowerCase();
          return seen.has(key) ? false : seen.add(key);
        });
        return { ok: true, value: { language: row.language ?? null, keyterms, hideNumbers } };
      } catch {
        return internal("Failed to read speech settings");
      }
    },

    async hidesNumbers(orgId, members) {
      try {
        return { ok: true, value: await hides(orgId, members) };
      } catch {
        return internal("Failed to read whether numbers are hidden");
      }
    },

    async getVocabulary(orgId, userId) {
      try {
        return { ok: true, value: await terms(orgId, userId) };
      } catch {
        return internal("Failed to read vocabulary");
      }
    },

    async putVocabulary(orgId, userId, list, at) {
      const owner = userId ?? WORKSPACE;
      const statements: SqlStatement[] = [
        { text: `DELETE FROM kg_vocabulary WHERE org_id = $1 AND user_id = $2`, params: [orgId, owner] },
      ];
      for (let from = 0; from < list.length; from += ROWS_PER_INSERT) {
        const params: unknown[] = [orgId, owner, at.toISOString()];
        const rows = list.slice(from, from + ROWS_PER_INSERT).map((term, i) => {
          params.push(from + i, term);
          return `($1, $2, $${params.length - 1}, $${params.length}, $3)`;
        });
        statements.push({
          text: `INSERT INTO kg_vocabulary (org_id, user_id, position, term, updated_at) VALUES ${rows.join(", ")}`,
          params,
        });
      }
      try {
        await executeBatch(executor, statements);
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to save vocabulary");
      }
    },

    async setMeetingLanguage(orgId, meetingId, language, at) {
      try {
        const result = await executor.execute(
          `UPDATE kg_meetings SET language = $3, updated_at = $4 WHERE org_id = $1 AND id = $2 RETURNING id`,
          [orgId, meetingId, language, at.toISOString()],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to set the meeting's language");
      }
    },

    async noteRecorder(orgId, meetingId, userId) {
      try {
        await executor.execute(
          `UPDATE kg_meetings SET recorded_by = $3 WHERE org_id = $1 AND id = $2 AND recorded_by IS NULL`,
          [orgId, meetingId, userId],
        );
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to note who recorded");
      }
    },
  };
}
