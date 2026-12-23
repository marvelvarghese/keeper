// keeper-followup KX-5 (design §5): where a member files a recurring meeting
// (kg_series, migration 830). Whether they may still put a page there is
// pages-worker's answer, asked each time.

import type { SqlExecutor } from "../d1/executor.js";

type Row = Record<string, unknown>;

export interface SeriesKey {
  orgId: string;
  /** The member's public id. */
  userId: string;
  /** `provider:seriesId`. */
  key: string;
}

/** A page, or the top of a teamspace; both null is the top of the workspace. */
export interface PagePlace {
  parentPageId: string | null;
  teamspaceId: string | null;
}

export interface MeetingSeries extends PagePlace {
  templateId: string | null;
}

export interface MeetingSeriesRepository {
  get(series: SeriesKey): Promise<MeetingSeries | null>;
  /** `templateId` null keeps the one it has. */
  put(series: SeriesKey, place: PagePlace, templateId: string | null, now: Date): Promise<void>;
  /** The template of a series that is remembered; nothing for one that is not. */
  setTemplate(series: SeriesKey, templateId: string | null, now: Date): Promise<void>;
  delete(series: SeriesKey): Promise<void>;
  /** Where a page is now; null when it is gone or in the trash. */
  placeOf(orgId: string, pageId: string): Promise<PagePlace | null>;
  /** A page's title. Only for who was found to be able to open it. */
  titleOf(orgId: string, pageId: string): Promise<string | null>;
}

const id = (value: unknown) => (value == null ? null : String(value));
const OWN = `org_id = $1 AND user_id = $2 AND series_key = $3`;

export function createMeetingSeriesRepository(executor: SqlExecutor): MeetingSeriesRepository {
  const own = (s: SeriesKey) => [s.orgId, s.userId, s.key];
  return {
    async get(series) {
      const { rows } = await executor.execute<Row>(`SELECT parent_page_id, teamspace_id, template_id FROM kg_series WHERE ${OWN}`, own(series));
      const r = rows[0];
      return r ? { parentPageId: id(r.parent_page_id), teamspaceId: id(r.teamspace_id), templateId: id(r.template_id) } : null;
    },
    async put(series, place, templateId, now) {
      await executor.execute(
        `INSERT INTO kg_series (org_id, user_id, series_key, parent_page_id, teamspace_id, template_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
         ON CONFLICT (org_id, user_id, series_key) DO UPDATE SET parent_page_id = excluded.parent_page_id, teamspace_id = excluded.teamspace_id,
           template_id = COALESCE(excluded.template_id, kg_series.template_id), updated_at = excluded.updated_at`,
        [...own(series), place.parentPageId, place.parentPageId ? null : place.teamspaceId, templateId, now.toISOString()],
      );
    },
    async setTemplate(series, templateId, now) {
      await executor.execute(`UPDATE kg_series SET template_id = $4, updated_at = $5 WHERE ${OWN}`, [...own(series), templateId, now.toISOString()]);
    },
    async delete(series) {
      await executor.execute(`DELETE FROM kg_series WHERE ${OWN}`, own(series));
    },
    async placeOf(orgId, pageId) {
      const { rows } = await executor.execute<Row>(`SELECT parent_id, teamspace_id FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NULL`, [orgId, pageId]);
      return rows[0] ? { parentPageId: id(rows[0].parent_id), teamspaceId: id(rows[0].teamspace_id) } : null;
    },
    async titleOf(orgId, pageId) {
      const { rows } = await executor.execute<Row>(`SELECT title FROM kp_pages WHERE org_id = $1 AND id = $2`, [orgId, pageId]);
      return rows[0] ? String(rows[0].title ?? "") : null;
    },
  };
}
