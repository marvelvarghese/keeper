-- keeper-followup KX-6: a meeting's notes posted to a Slack channel when they
-- are ready (design §6), for a teamspace or for a member's own recurring
-- meeting. The channels are kp_slack_destinations (530).
-- No CHECK on any scope or status column: D1 cannot alter one.

CREATE TABLE IF NOT EXISTS kx_note_rules (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  scope          TEXT NOT NULL,
  scope_id       TEXT NOT NULL,
  owner          TEXT NOT NULL DEFAULT '',
  destination_id TEXT NOT NULL,
  author         TEXT NOT NULL,
  channel_seen   TEXT NOT NULL,
  access_seen    TEXT,
  chosen_at      TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- column kx_note_rules.id: nrl_ and 32 hex.
-- column kx_note_rules.scope: teamspace or series.
-- column kx_note_rules.scope_id: the teamspace's raw UUID, or the series as kg_series.series_key has it.
-- column kx_note_rules.owner: whose series it is, a public subject id. Empty for a teamspace.
-- column kx_note_rules.author: who last chose the channel. A post is made with their access as it is then.
-- column kx_note_rules.channel_seen: a hash of the channel's encrypted URL when it was chosen. With another URL it may be another channel, and nothing is posted until it is chosen again.
-- column kx_note_rules.access_seen: how open the teamspace was then: open, closed or private. Once it is less open, the same. NULL for a series.
-- column kx_note_rules.chosen_at: when it was first set to this channel. Choosing the same one again leaves it. A meeting that had notes before then is not posted when they are written again.

CREATE UNIQUE INDEX IF NOT EXISTS kx_note_rules_scope_uidx
  ON kx_note_rules (org_id, scope, scope_id, owner);

CREATE TABLE IF NOT EXISTS kx_note_posts (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  rule_id         TEXT NOT NULL,
  destination_id  TEXT NOT NULL,
  meeting_id      TEXT NOT NULL,
  page_id         TEXT NOT NULL,
  status          TEXT NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  started_at      TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL,
  finished_at     TEXT
);

-- column kx_note_posts.id: npo_ and 32 hex.
-- column kx_note_posts.status: queued, running, sent, failed or skipped.

-- Once for a meeting and a channel, however often its notes are written and whatever rules name it.
CREATE UNIQUE INDEX IF NOT EXISTS kx_note_posts_once_uidx
  ON kx_note_posts (meeting_id, destination_id);

CREATE INDEX IF NOT EXISTS kx_note_posts_due_idx
  ON kx_note_posts (org_id, status, next_attempt_at);

CREATE INDEX IF NOT EXISTS kx_note_posts_log_idx
  ON kx_note_posts (rule_id, created_at DESC);
