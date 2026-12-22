-- 330_pages_comments
-- Comments on a page's blocks, in threads (keeper-collab KC-6, design §5).
-- Bounded context: pages
--
-- A thread is its first comment and the replies that name it in thread_id;
-- the first comment's own thread_id is its id. A thread sits on one block of
-- the page's document and stays when the block is deleted (block_id is kept,
-- the app lists it as "On a deleted block"). Resolving a thread sets
-- resolved_at and resolved_by on its first comment only. A deleted comment
-- keeps its row with deleted_at set and its body emptied, so a thread's shape
-- survives and the app shows "Comment deleted".
--
-- Conventions kept from the baseline: ISO-8601 TEXT timestamps, public
-- subject ids (usr_... or agc_...) for authors, raw UUIDs for org and page,
-- every statement re-runnable, no triggers, no cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kp_comments (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  block_id    TEXT NOT NULL,
  thread_id   TEXT NOT NULL,
  author      TEXT NOT NULL,
  author_type TEXT NOT NULL,
  body        TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  edited_at   TEXT,
  deleted_at  TEXT,
  created_at  TEXT NOT NULL
);

-- table kp_comments: Every query must scope by org_id and page_id.
-- column kp_comments.thread_id: The thread's first comment; equal to id for that comment.
-- column kp_comments.body: At most 4000 characters; mentions as @[usr_...] or @[pg_...]. Empty once deleted.
-- column kp_comments.author_type: user or agent.

-- A page's threads in order, and a thread's comments in order.
CREATE INDEX IF NOT EXISTS kp_comments_page_thread_idx
  ON kp_comments (org_id, page_id, thread_id, created_at);
