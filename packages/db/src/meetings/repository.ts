import type { SqlExecutor } from "../d1/executor.js";
import { isUniqueViolation } from "../d1/errors.js";
import type { Uuid } from "../ids/index.js";
import type {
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
  };
}
