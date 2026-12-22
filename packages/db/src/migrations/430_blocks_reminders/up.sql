-- keeper-blocks KB-7: reminders on date mentions (design 2.7). Derived from
-- page documents: each merge upserts the reminders its actor set and cancels
-- the page reminders that are no longer in the document, in the merge batch.
-- The WorkspaceScheduler Durable Object of pages-worker sends the due ones.
-- Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kp_reminders (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  block_id    TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  due_at      TEXT NOT NULL,
  status      TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  sent_at     TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- column kp_reminders.id: rem_ and 32 hex, made by the app when the reminder is set.
-- column kp_reminders.status: scheduled, sent, cancelled or failed (five sends failed).
-- column kp_reminders.user_id: usr_ id of the person reminded, who set it.

CREATE INDEX IF NOT EXISTS kp_reminders_due_idx
  ON kp_reminders (org_id, status, due_at);

CREATE INDEX IF NOT EXISTS kp_reminders_page_idx
  ON kp_reminders (org_id, page_id, status);

CREATE INDEX IF NOT EXISTS kp_reminders_user_idx
  ON kp_reminders (org_id, user_id, status, due_at);
