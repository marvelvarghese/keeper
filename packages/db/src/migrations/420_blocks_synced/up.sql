-- keeper-blocks KB-4: synced blocks (design 2.4). A synced block is one
-- document shown on several pages. Its document is a kp_page_docs row keyed
-- by the synced id, its projection kp_blocks rows under the same key, and
-- its versions kp_page_versions rows under it (none of those tables has a
-- foreign key to kp_pages). kp_synced_refs lists the pages that show it,
-- rebuilt from the documents of those pages on merge. Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kp_synced_blocks (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  origin_page_id TEXT NOT NULL,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  orphaned_at    TEXT
);

-- column kp_synced_blocks.orphaned_at: when its last page reference went, and a synced block orphaned for 30 days is purged with its document.

CREATE INDEX IF NOT EXISTS kp_synced_blocks_orphaned_idx
  ON kp_synced_blocks (orphaned_at);

CREATE TABLE IF NOT EXISTS kp_synced_refs (
  synced_id TEXT NOT NULL,
  page_id   TEXT NOT NULL,
  block_id  TEXT NOT NULL,
  org_id    TEXT NOT NULL,
  PRIMARY KEY (synced_id, page_id, block_id)
);

CREATE INDEX IF NOT EXISTS kp_synced_refs_page_idx
  ON kp_synced_refs (org_id, page_id);
