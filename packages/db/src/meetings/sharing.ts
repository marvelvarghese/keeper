// keeper-followup KX-4 (design §4): a meeting's notes shared with the people
// who were there. The page is shared through pages-worker's ordinary route,
// person by person; this keeps whether guests read the transcript, and says
// once how many people it went to.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { settingOn } from "../pages/workspace-settings.js";
import { meetingEventStatement, type MeetingEventBy } from "./events.js";
import type { MeetingsResult } from "./types.js";

export interface ShareMeetingInput {
  orgId: Uuid;
  meetingId: Uuid;
  /** As grants store them: `usr_…` or `email:…`. */
  principals: readonly string[];
  /** Absent leaves it. */
  transcriptForGuests?: boolean;
  /** The audit entry of a change of it, to land with it. */
  record?: readonly SqlStatement[];
  at: Date;
  by: MeetingEventBy;
}

export interface MeetingSharingRepository {
  /** False when guests are turned off in the workspace and the transcript was to be opened to them: nothing is written. */
  shareMeeting(input: ShareMeetingInput): Promise<MeetingsResult<boolean>>;
}

export function createMeetingSharingRepository(executor: SqlExecutor): MeetingSharingRepository {
  return {
    async shareMeeting({ orgId, meetingId, principals, transcriptForGuests, record = [], at, by }) {
      const statements: SqlStatement[] = [];
      if (transcriptForGuests !== undefined) {
        // The setting is asked in the write (KT-5), so it holds when it changes at the same moment.
        statements.push({
          text: `UPDATE kg_meetings SET transcript_for_guests = $3 WHERE org_id = $1 AND id = $2 AND ($3 = 0 OR ${settingOn("guests_allowed", "$1")}) RETURNING id`,
          params: [orgId, meetingId, transcriptForGuests ? 1 : 0],
        });
      }
      if (principals.length > 0) {
        // Those of them the page was given to since the last time, whoever says so.
        const given = `(SELECT COUNT(*) FROM kp_page_grants g WHERE g.org_id = m.org_id AND g.page_id = m.page_id AND g.created_at > COALESCE(m.shared_at, '') AND g.principal IN (SELECT value FROM json_each($8)))`;
        statements.push(
          meetingEventStatement({ type: "meeting.shared", by, where: `m.org_id = $6 AND m.id = $7 AND ${given} > 0`, params: [orgId, meetingId, JSON.stringify(principals)], data: { count: given } }),
          { text: `UPDATE kg_meetings SET shared_at = $3 WHERE org_id = $1 AND id = $2`, params: [orgId, meetingId, at.toISOString()] },
        );
      }
      if (statements.length === 0) return { ok: true, value: true };
      try {
        const results = await executeBatch(executor, [...statements, ...record]);
        return { ok: true, value: transcriptForGuests === undefined || (results[0]?.rowCount ?? 0) > 0 };
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to share the meeting" } };
      }
    },
  };
}
