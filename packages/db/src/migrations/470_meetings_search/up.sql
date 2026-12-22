-- 470_meetings_search
-- keeper-meetings KG-17: full-text search over transcripts, for questions
-- across meetings (design §12). One FTS row per finished meeting, keyed by
-- kg_search_docs.rid, as kp_search_docs keys the pages'. meetings-worker's
-- sweeper fills it, brings it up to date and takes out meetings whose page is
-- in the trash or gone; meetings that exist already are indexed by its next
-- runs. Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kg_search_docs (
  rid        INTEGER PRIMARY KEY,
  meeting_id TEXT NOT NULL UNIQUE,
  org_id     TEXT NOT NULL,
  indexed_at TEXT NOT NULL
);

-- table kg_search_docs: Every query must scope by org_id. A hit is a candidate only: its page's access is decided by pages-worker before any text is used.
-- column kg_search_docs.rid: The meeting's rowid in kg_search_fts.
-- column kg_search_docs.indexed_at: The meeting's updated_at when its transcript was indexed; a different one means index it again.

CREATE VIRTUAL TABLE IF NOT EXISTS kg_search_fts USING fts5(org, body, tokenize = 'unicode61 remove_diacritics 2');

-- kg_search_fts.org: "o" and the organization UUID's 32 hex digits, one token, so a match is always scoped by it.
