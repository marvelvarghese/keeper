-- 830_meetings_series
-- Where a member files a recurring meeting (keeper-followup KX-5, design 5).
-- Bounded context: meetings
--
-- One row for a member and a series of their calendar: the page, or the top of
-- the teamspace, its next meetings go under, and the template their notes
-- follow. Theirs alone, as their event settings are (kg_event_prefs).
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kg_series (
  org_id          TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  series_key      TEXT NOT NULL,
  parent_page_id  TEXT,
  teamspace_id    TEXT,
  template_id     TEXT,
  others_told     INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id, series_key)
);

-- table kg_series: Every query must scope by org_id and the member's own user_id.
-- column kg_series.series_key: provider and the calendar's id for the whole series, as kg_meetings.calendar_event has it in seriesId.
-- column kg_series.parent_page_id: the raw UUID of the page meetings go under. NULL when they go to the top of teamspace_id.
-- column kg_series.others_told: 1 when the member chose the place having been told that other people can read there. Until then a place someone else can read now takes no more meetings.
