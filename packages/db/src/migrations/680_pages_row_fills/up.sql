-- 680_pages_row_fills
-- What Keeper wrote into the rows of a member, and which pages a row is linked to
-- (keeper-knowledge KE-2, design 2 and 3).
-- Bounded context: pages
--
-- A value is Keeper's to change only while it is still what Keeper wrote, so
-- what was written is remembered as a hash, never as the value. A cell that
-- was filled once and is empty now was cleared by a person and stays empty.
--
-- Additive. The runner runs each migration once, and the column is new.

CREATE TABLE IF NOT EXISTS kp_row_fills (
  org_id       TEXT NOT NULL,
  row_id       TEXT NOT NULL,
  property_id  TEXT NOT NULL,
  value_hash   TEXT NOT NULL,
  filled_at    TEXT NOT NULL,
  PRIMARY KEY (row_id, property_id)
);

-- table kp_row_fills: Which cells Keeper filled, and a hash of what it wrote.
-- column kp_row_fills.property_id: A property UUID, title for the name of the row, or row for the row itself. The last one outlives a purge, so a row removed for good is not made again.

CREATE TABLE IF NOT EXISTS kp_row_page_links (
  org_id      TEXT NOT NULL,
  row_id      TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  source      TEXT NOT NULL,
  at          TEXT NOT NULL,
  removed_at  TEXT,
  PRIMARY KEY (row_id, page_id, kind)
);

-- table kp_row_page_links: The pages a person or company is linked to. Every read checks the page for its reader.
-- column kp_row_page_links.kind: meeting or mention. No CHECK, more may come.
-- column kp_row_page_links.at: When the meeting was, which is what the list is ordered by.
-- column kp_row_page_links.removed_at: Set when a person removed the link, and kept so it is not put back.

CREATE INDEX IF NOT EXISTS kp_row_page_links_page_idx
  ON kp_row_page_links (page_id);

ALTER TABLE kp_role_databases ADD COLUMN shared_ok INTEGER NOT NULL DEFAULT 0;

-- column kp_role_databases.shared_ok: 1 when the owner agreed to filling this database although others can open it.
