-- 740_meetings_briefs
-- The points written for a member before a meeting (keeper-knowledge KE-6, design 5).
-- Bounded context: meetings
--
-- One row for a member and a calendar event. Written once, and again when the
-- invite changes. Who is coming, the last meeting and the open tasks are not
-- kept: they are read each time.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kg_meeting_briefs (
  org_id       TEXT NOT NULL,
  member       TEXT NOT NULL,
  event_key    TEXT NOT NULL,
  invite_hash  TEXT NOT NULL,
  points       TEXT,
  starts_at    TEXT NOT NULL,
  claimed_at   TEXT NOT NULL,
  writes       INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, member, event_key)
);

-- table kg_meeting_briefs: Every query must scope by org_id and member, except the sweeper that deletes old ones.
-- column kg_meeting_briefs.points: JSON list of { text, pageId }; NULL while they are being written, or when that failed.
-- column kg_meeting_briefs.writes: how often the model was asked for this event.

CREATE INDEX IF NOT EXISTS kg_meeting_briefs_starts_idx
  ON kg_meeting_briefs (starts_at);
