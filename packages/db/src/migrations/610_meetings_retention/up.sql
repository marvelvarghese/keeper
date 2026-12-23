-- 610_meetings_retention
-- How long a workspace keeps its transcripts (keeper-transcripts KV-6).
-- Bounded context: meetings
--
-- One row per workspace that has chosen. A member's own choice is
-- kg_member_prefs.transcript_days (590), for the meetings they record, and
-- the shorter of the two applies. With neither, transcripts are kept.
-- Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kg_workspace_prefs (
  org_id          TEXT PRIMARY KEY,
  transcript_days INTEGER,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table kg_workspace_prefs: Every query must scope by org_id.
-- column kg_workspace_prefs.transcript_days: Days after a recording ends at which its transcript is deleted. NULL means never.
