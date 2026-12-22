-- 350_pages_inbox
-- Keeper's own inbox (keeper-collab KC-9, design §7).
-- Bounded context: pages
--
-- One row per thing a member should see: a mention of them in a page
-- (`mention`), a mention of them in a comment (`comment`), or a reply in a
-- thread they wrote in (`reply`). Never for the actor, never for someone who
-- cannot read the page when it is written (pages-worker checks both). A page
-- mention makes at most one item per person, block and day.
--
-- Conventions kept from the baseline: raw UUIDs for org, page and comment,
-- public ids (usr_..., agc_...) for people and agents, ISO-8601 TEXT
-- timestamps, every statement re-runnable, no triggers, no cross-context
-- foreign keys.

CREATE TABLE IF NOT EXISTS kp_inbox_items (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  block_id    TEXT NOT NULL,
  comment_id  TEXT,
  actor       TEXT NOT NULL,
  actor_type  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  read_at     TEXT,
  archived_at TEXT
);

-- table kp_inbox_items: Every query must scope by org_id and the reader's own user_id.
-- column kp_inbox_items.kind: mention, comment or reply.
-- column kp_inbox_items.user_id: The recipient, usr_...

-- A member's inbox, newest first, by tab.
CREATE INDEX IF NOT EXISTS kp_inbox_items_user_idx
  ON kp_inbox_items (org_id, user_id, archived_at, created_at DESC, id DESC);

-- The once-per-block-per-day check for page mentions.
CREATE INDEX IF NOT EXISTS kp_inbox_items_block_idx
  ON kp_inbox_items (page_id, block_id, user_id, kind, created_at);
