-- keeper-automation KU-6: Slack channels an automation can post to (design
-- §5.1), each by the incoming-webhook URL Slack gave for it.
-- No CHECK on the reason column: D1 cannot alter one.

CREATE TABLE IF NOT EXISTS kp_slack_destinations (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  name            TEXT NOT NULL,
  url_enc         TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  last_used_at    TEXT,
  disabled_at     TEXT,
  disabled_reason TEXT,
  next_send_ms    INTEGER NOT NULL DEFAULT 0
);

-- column kp_slack_destinations.id: slk_ and 32 hex.
-- column kp_slack_destinations.name: what the person who added it calls it, such as #ops.
-- column kp_slack_destinations.url_enc: the URL, AES-256-GCM with KEEPER_SECRET_KEY, bound to this workspace and row. No route returns it.
-- column kp_slack_destinations.disabled_reason: webhook_removed or channel_archived, when Slack said so.
-- column kp_slack_destinations.next_send_ms: when the next message may go, in Unix milliseconds. Slack takes one a second.

CREATE INDEX IF NOT EXISTS kp_slack_destinations_org_idx
  ON kp_slack_destinations (org_id, created_at);
