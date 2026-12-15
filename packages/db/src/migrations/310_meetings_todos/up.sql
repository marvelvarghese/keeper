-- 310_meetings_todos
-- A member's to-dos (keeper-meetings KG-27).
-- Bounded context: meetings
--
-- A to-do is a line of text for one member, due on a day (the member's own
-- calendar day, YYYY-MM-DD), open until they tick it off. Enhance adds the
-- action items that name the member (origin 'enhance', with the meeting's
-- page, title and the moment in the transcript); the member adds their own
-- (origin 'member'). One meeting gives a member a to-do of the same text once,
-- however often it is enhanced again.
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- todo_<32hex>), ISO-8601 TEXT timestamps, public subject ids (usr_...) for
-- members, every statement re-runnable, no triggers, no cross-context foreign
-- keys.

CREATE TABLE IF NOT EXISTS kg_todos (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  text            TEXT NOT NULL,
  text_key        TEXT NOT NULL,
  origin          TEXT NOT NULL DEFAULT 'member',
  meeting_id      TEXT,
  source_page_id  TEXT,
  source_title    TEXT,
  source_ms       INTEGER,
  due_day         TEXT NOT NULL,
  done_at         TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table kg_todos: Every query must scope by org_id and the member's own user_id.
-- column kg_todos.text_key: The text lowercased with its spaces collapsed, for the once-per-meeting rule.
-- column kg_todos.origin: enhance (from a meeting's action items) or member (added by hand).
-- column kg_todos.source_page_id: The meeting's page in kp_pages, an opaque reference with no cross-context FK.
-- column kg_todos.due_day: The member's calendar day it is due, YYYY-MM-DD.

-- A member's to-dos by day
CREATE INDEX IF NOT EXISTS kg_todos_member_day_idx
  ON kg_todos (org_id, user_id, due_day);

-- One to-do of a text per member and meeting
CREATE UNIQUE INDEX IF NOT EXISTS kg_todos_meeting_text_idx
  ON kg_todos (org_id, user_id, meeting_id, text_key)
  WHERE meeting_id IS NOT NULL;
