-- 880_meetings_todos_moved
-- A member's to-dos become rows of their Tasks database (keeper-knowledge KE-5,
-- design section 4).
-- Bounded context: meetings
--
-- Each is copied once, as a row with the to-do's own id, and marked here when
-- the copy has been counted. One that is not marked is still on the plain list.
-- Nothing is deleted: the table goes in a later migration of its own.
--
-- Additive.

ALTER TABLE kg_todos ADD COLUMN moved_at TEXT;

-- column kg_todos.moved_at: When it was seen in the member's Tasks database, where it lives since. Null while it is on the plain list.

CREATE INDEX IF NOT EXISTS kg_todos_unmoved_idx
  ON kg_todos (org_id, user_id, created_at)
  WHERE moved_at IS NULL;
