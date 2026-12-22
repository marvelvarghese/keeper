-- keeper-automation KU-4: database automations (design §4). A change to a row
-- queues its runs in the same batch, and the WorkspaceScheduler Durable
-- Object of pages-worker runs them, as the automation's author.
-- No CHECK on any type or status column: D1 cannot alter one.

CREATE TABLE IF NOT EXISTS kp_automations (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  database_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  disabled_reason TEXT,
  enabled_at      TEXT NOT NULL,
  triggers        TEXT NOT NULL,
  conditions      TEXT,
  actions         TEXT NOT NULL,
  author          TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  last_run_at     TEXT
);

-- column kp_automations.id: aut_ and 32 hex.
-- column kp_automations.database_id: the raw UUID of the database page it watches.
-- column kp_automations.triggers: JSON list, any of which sets it off.
-- column kp_automations.conditions: JSON filter in the shape of a view filter, on the row after the change.
-- column kp_automations.actions: JSON list, run in order.
-- column kp_automations.author: the subject whose current access it runs with. Whoever last changed what it does or turned it on.
-- column kp_automations.enabled_at: failures before this do not count towards turning it off.

CREATE INDEX IF NOT EXISTS kp_automations_database_idx
  ON kp_automations (org_id, database_id, enabled);

CREATE TABLE IF NOT EXISTS kp_automation_runs (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL,
  automation_id    TEXT NOT NULL,
  row_id           TEXT NOT NULL,
  status           TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  done_actions     INTEGER NOT NULL DEFAULT 0,
  done_rows        TEXT,
  next_attempt_at  TEXT NOT NULL,
  started_at       TEXT,
  trigger_snapshot TEXT NOT NULL,
  error            TEXT,
  created_at       TEXT NOT NULL,
  finished_at      TEXT
);

-- column kp_automation_runs.id: arn_ and 32 hex.
-- column kp_automation_runs.status: queued, running, succeeded, failed or skipped.
-- column kp_automation_runs.done_actions: how many actions finished, so a retry starts at the one that failed. -1 while it runs once its automation has other actions.
-- column kp_automation_runs.done_rows: JSON list of the rows the action under way has set, when it sets several.
-- column kp_automation_runs.trigger_snapshot: JSON of who changed what, with old and new values.

CREATE INDEX IF NOT EXISTS kp_automation_runs_due_idx
  ON kp_automation_runs (org_id, status, next_attempt_at);

CREATE INDEX IF NOT EXISTS kp_automation_runs_age_idx
  ON kp_automation_runs (org_id, created_at);

CREATE INDEX IF NOT EXISTS kp_automation_runs_log_idx
  ON kp_automation_runs (automation_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS kp_automation_runs_row_idx
  ON kp_automation_runs (row_id);

-- The words of an automation's notification: an inbox item had only a block or a comment to quote.
ALTER TABLE kp_inbox_items ADD COLUMN message TEXT;
