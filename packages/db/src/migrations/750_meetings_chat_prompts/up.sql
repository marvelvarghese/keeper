-- 750_meetings_chat_prompts
-- Prompts members save for the chat (keeper-chat KH-5).
-- Bounded context: meetings
--
-- One is a member's own, or the workspace's when user_id is NULL: that kind is
-- made by an admin and used by everyone. The built-in ones are in code
-- (meetings-worker, src/chat/prompts.ts) and have no row.
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- prm_<32hex>), ISO-8601 TEXT timestamps, public subject ids (usr_...) for
-- members, every statement re-runnable, no triggers, no cross-context foreign
-- keys.

CREATE TABLE IF NOT EXISTS kh_prompts (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  user_id    TEXT,
  name       TEXT NOT NULL,
  body       TEXT NOT NULL,
  scope      TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- table kh_prompts: Every query must scope by org_id, and by the member's own user_id or NULL.
-- column kh_prompts.user_id: Whose it is; NULL for the workspace's.
-- column kh_prompts.scope: What it asks over unless told otherwise: page (the one on screen) or all.

-- A member's prompts, and the workspace's
CREATE INDEX IF NOT EXISTS kh_prompts_owner_idx
  ON kh_prompts (org_id, user_id, created_at, id);
