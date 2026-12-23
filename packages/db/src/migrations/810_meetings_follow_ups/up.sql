-- 810_meetings_follow_ups
-- Drafts of the message that follows a meeting (keeper-followup KX-2, design 2).
-- Bounded context: meetings
--
-- A draft is its member's alone, and no part of the page it was written from:
-- the page may be shared before the draft is ready to be seen. Kept 30 days.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kx_drafts (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  recipients  TEXT NOT NULL DEFAULT '[]',
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  source      TEXT NOT NULL,
  state       TEXT NOT NULL DEFAULT 'draft',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

-- table kx_drafts: Every query must scope by org_id and user_id, except the sweeper that deletes old ones.
-- column kx_drafts.user_id: the public subject id of its member, the only one who sees it.
-- column kx_drafts.page_id: the raw UUID of the page. It must still open for the member when the draft is read.
-- column kx_drafts.recipients: JSON list of addresses the member put in. Never filled in for them.
-- column kx_drafts.source: model, or plain when it was put together without one.
-- column kx_drafts.state: draft. Sending (KX-3) adds its own.

CREATE INDEX IF NOT EXISTS kx_drafts_member_page_idx
  ON kx_drafts (org_id, user_id, page_id, created_at DESC);

CREATE INDEX IF NOT EXISTS kx_drafts_expires_idx
  ON kx_drafts (expires_at);
