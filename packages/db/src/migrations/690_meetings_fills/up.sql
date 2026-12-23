-- 690_meetings_fills
-- Which meetings have been asked to fill the people and companies of their member
-- (keeper-knowledge KE-2, design 2).
-- Bounded context: meetings
--
-- A row is written the first time the sweeper asks for a meeting whose
-- recording has ended. A meeting from before the member made the databases
-- is off until they agree to use past meetings.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kg_meeting_fills (
  meeting_id  TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  state       TEXT NOT NULL,
  past        INTEGER NOT NULL DEFAULT 0,
  tries       INTEGER NOT NULL DEFAULT 0,
  next_at     TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- table kg_meeting_fills: Every query must scope by org_id, except the sweeper that reads what is due.
-- column kg_meeting_fills.state: waiting, done, off (the member had no database for it) or failed (given up).
-- column kg_meeting_fills.past: 1 when the member agreed to use a meeting from before.

CREATE INDEX IF NOT EXISTS kg_meeting_fills_due_idx
  ON kg_meeting_fills (state, next_at);

-- The meetings of one member, for the count of past ones.
CREATE INDEX IF NOT EXISTS kg_meetings_creator_ended_idx
  ON kg_meetings (org_id, created_by, ended_at);

-- What the sweeper asks every two minutes: which recordings ended lately.
CREATE INDEX IF NOT EXISTS kg_meetings_ended_idx
  ON kg_meetings (ended_at);
