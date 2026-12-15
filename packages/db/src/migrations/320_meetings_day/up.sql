-- 320_meetings_day
-- A member's day on Home (keeper-meetings KG-28).
-- Bounded context: meetings
--
-- kg_day_briefs keeps the brief Keeper last wrote for a member's day, with a
-- hash of what it was written from: today's events, the member's open to-dos,
-- yesterday's meetings and the next meeting. The brief is written again only
-- when that hash changes, so it is current as soon as something changes and
-- costs nothing when nothing did. kg_day_changes records each change the
-- member can read ("Done: Reply to Sam", "Customer interview moved to 16:00").
--
-- Conventions kept from the baseline: ISO-8601 TEXT timestamps, public
-- subject ids (usr_...) for members, every statement re-runnable, no
-- triggers, no cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kg_day_briefs (
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  day         TEXT NOT NULL,
  inputs_hash TEXT NOT NULL,
  inputs      TEXT NOT NULL,
  brief       TEXT NOT NULL,
  source      TEXT NOT NULL,
  written_at  TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id, day)
);

-- table kg_day_briefs: Every query must scope by org_id and the member's own user_id.
-- column kg_day_briefs.day: The member's own calendar day, YYYY-MM-DD.
-- column kg_day_briefs.inputs: The JSON the brief was written from, to tell what changed next time.
-- column kg_day_briefs.brief: The brief as JSON sentences with links to pages and meetings.
-- column kg_day_briefs.source: llm (written by the model) or template (written without one).

CREATE TABLE IF NOT EXISTS kg_day_changes (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  day        TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- table kg_day_changes: Every query must scope by org_id and the member's own user_id.

-- A member's changes of one day, newest first
CREATE INDEX IF NOT EXISTS kg_day_changes_member_day_idx
  ON kg_day_changes (org_id, user_id, day, created_at);
