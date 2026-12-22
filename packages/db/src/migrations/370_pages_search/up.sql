-- keeper-sharing KS-1: full-text search over every page, and the links
-- between pages (design §1, §1.1). One FTS row per page, keyed by
-- kp_search_docs.rid; saveDoc, a rename and a purge keep both in step in
-- their own batches. Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kp_search_docs (
  rid       INTEGER PRIMARY KEY,
  page_id   TEXT NOT NULL UNIQUE,
  org_id    TEXT NOT NULL,
  links_seq INTEGER NOT NULL DEFAULT 0
);

-- column kp_search_docs.rid: The page's rowid in kp_search_fts.
-- column kp_search_docs.links_seq: The document seq its search row and links were built from; 0 until a merge or GET doc rebuilds them.

CREATE VIRTUAL TABLE IF NOT EXISTS kp_search_fts USING fts5(org, title, body, tokenize = 'unicode61 remove_diacritics 2');

-- kp_search_fts.org: "o" and the organization UUID's 32 hex digits, one token, so a match is always scoped by it.

CREATE TABLE IF NOT EXISTS kp_links (
  org_id         TEXT NOT NULL,
  source_page_id TEXT NOT NULL,
  block_id       TEXT NOT NULL,
  target_page_id TEXT NOT NULL,
  PRIMARY KEY (source_page_id, block_id, target_page_id)
);

CREATE INDEX IF NOT EXISTS kp_links_target_idx
  ON kp_links (target_page_id);

-- The backfill: a search row for every page, with its title and the text of
-- its blocks. Links are in inline content, not in kp_blocks.text: a page
-- gets them on its next merge, or when GET doc finds links_seq behind.

INSERT OR IGNORE INTO kp_search_docs (page_id, org_id, links_seq)
SELECT id, org_id, 0 FROM kp_pages;

INSERT INTO kp_search_fts (rowid, org, title, body)
SELECT d.rid,
       'o' || replace(d.org_id, '-', ''),
       p.title,
       COALESCE((SELECT group_concat(t, char(10)) FROM (SELECT b.text AS t FROM kp_blocks b WHERE b.page_id = d.page_id AND b.text <> '' ORDER BY b.position)), '')
FROM kp_search_docs d
JOIN kp_pages p ON p.id = d.page_id
WHERE NOT EXISTS (SELECT 1 FROM kp_search_fts f WHERE f.rowid = d.rid);
