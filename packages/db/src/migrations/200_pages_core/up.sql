-- 200_pages_core
-- Pages persistence foundation: pages, their Yjs documents, the block
-- projection, versions, favorites and recents
-- Bounded context: pages
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- pg_<32hex> and ver_<32hex>), ISO-8601 TEXT timestamps, every statement
-- re-runnable, no triggers, no cross-context foreign keys.

-- One row per page. A database and a database row are pages too (kind).
CREATE TABLE IF NOT EXISTS kp_pages (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  parent_id    TEXT,
  kind         TEXT NOT NULL DEFAULT 'page' CHECK (kind IN ('page', 'database', 'row')),
  database_id  TEXT,
  title        TEXT NOT NULL DEFAULT '',
  icon         TEXT,
  cover        TEXT,
  position     TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  updated_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  trashed_at   TEXT,
  trashed_root TEXT
);

-- table kp_pages: Every query must scope by org_id.
-- column kp_pages.org_id: Owning organization, an opaque reference with no cross-context FK.
-- column kp_pages.parent_id: The enclosing page, NULL for a top-level page.
-- column kp_pages.position: Fractional index among siblings, compared as plain byte-ordered text.
-- column kp_pages.created_by: Public subject id of the actor (usr_... or a service principal), not a UUID.
-- column kp_pages.trashed_root: The page whose trashing took this one with it, so a restore brings back exactly that subtree.

-- Children of a page (or the top level) in sidebar order
CREATE INDEX IF NOT EXISTS kp_pages_org_parent_position_idx
  ON kp_pages (org_id, parent_id, position);

-- No two siblings share a position, trashed ones included. Two writers that
-- computed the same slot collide here and the loser picks again. A second
-- index because NULL parents are distinct to a plain unique index, and the
-- COALESCE that closes that gap is not what the tree queries filter on.
CREATE UNIQUE INDEX IF NOT EXISTS kp_pages_org_parent_position_uidx
  ON kp_pages (org_id, COALESCE(parent_id, ''), position);

-- The trash, newest first, and the live-page filter
CREATE INDEX IF NOT EXISTS kp_pages_org_trashed_idx
  ON kp_pages (org_id, trashed_at);

-- Everything one trashing took, for restore
CREATE INDEX IF NOT EXISTS kp_pages_trashed_root_idx
  ON kp_pages (trashed_root);

-- The source of truth for the content of a page: the Yjs document as one base64
-- state update (the SQL executor cannot bind a BLOB).
CREATE TABLE IF NOT EXISTS kp_page_docs (
  page_id    TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  state_b64  TEXT NOT NULL,
  seq        INTEGER NOT NULL CHECK (seq >= 1),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- column kp_page_docs.seq: Bumps by one on every merge. NOT NULL is load-bearing: a merge that lost a race writes NULL here on purpose, which aborts its whole batch.

-- A projection of kp_page_docs, replaced inside the same batch as the document.
CREATE TABLE IF NOT EXISTS kp_blocks (
  page_id   TEXT NOT NULL,
  id        TEXT NOT NULL,
  org_id    TEXT NOT NULL,
  parent_id TEXT,
  position  INTEGER NOT NULL,
  depth     INTEGER NOT NULL DEFAULT 0,
  type      TEXT NOT NULL,
  props     TEXT NOT NULL DEFAULT '{}',
  text      TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (page_id, id)
);

-- column kp_blocks.id: The block id inside the document.
-- column kp_blocks.position: Document order across the whole page, depth-first, from 0.
-- column kp_blocks.props: JSON text.
-- column kp_blocks.text: Plain text of the inline content of the block itself.

CREATE INDEX IF NOT EXISTS kp_blocks_page_position_idx
  ON kp_blocks (page_id, position);

-- A restorable snapshot of a document.
CREATE TABLE IF NOT EXISTS kp_page_versions (
  id         TEXT PRIMARY KEY,
  page_id    TEXT NOT NULL,
  org_id     TEXT NOT NULL,
  actor      TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  reason     TEXT NOT NULL CHECK (reason IN ('autosave', 'agent', 'restore', 'manual')),
  state_b64  TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Newest version of a page first: the ten-minute autosave rule, the history
-- list, and the retention delete that keeps the newest rows of a page
CREATE INDEX IF NOT EXISTS kp_page_versions_page_created_idx
  ON kp_page_versions (page_id, created_at DESC, id DESC);

-- Per-member favorites, ordered by a fractional index.
CREATE TABLE IF NOT EXISTS kp_favorites (
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  page_id    TEXT NOT NULL,
  position   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, page_id)
);

-- The favorites of a member in order, and no two of them in one slot
CREATE UNIQUE INDEX IF NOT EXISTS kp_favorites_org_user_position_uidx
  ON kp_favorites (org_id, user_id, position);

CREATE INDEX IF NOT EXISTS kp_favorites_page_idx
  ON kp_favorites (page_id);

-- Per-member recently visited pages.
CREATE TABLE IF NOT EXISTS kp_recents (
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  page_id    TEXT NOT NULL,
  visited_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, page_id)
);

CREATE INDEX IF NOT EXISTS kp_recents_org_user_visited_idx
  ON kp_recents (org_id, user_id, visited_at DESC);

CREATE INDEX IF NOT EXISTS kp_recents_page_idx
  ON kp_recents (page_id);
