-- 730_pages_row_shares
-- Which rows were shared with a teamspace, and which were merged into another
-- (keeper-knowledge KE-7, design 6).
-- Bounded context: pages
--
-- A shared person is a copy: the private row stays where it is, and only this
-- table knows the two belong together. It is read for the private row alone,
-- so nobody in the teamspace learns that a private row exists.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kp_row_shares (
  org_id         TEXT NOT NULL,
  row_id         TEXT NOT NULL,
  teamspace_id   TEXT NOT NULL,
  shared_row_id  TEXT NOT NULL,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  from_row       TEXT,
  PRIMARY KEY (row_id, teamspace_id)
);

-- table kp_row_shares: The teamspace row a private row was copied to. Every query must scope by org_id. Never told to a reader of the shared row.
-- column kp_row_shares.created_by: The public id of the person who shared it.
-- column kp_row_shares.from_row: The merged row it came from: restoring that row takes it back.

CREATE INDEX IF NOT EXISTS kp_row_shares_shared_idx
  ON kp_row_shares (shared_row_id);

CREATE TABLE IF NOT EXISTS kp_row_merges (
  org_id     TEXT NOT NULL,
  from_row   TEXT NOT NULL,
  into_row   TEXT NOT NULL,
  merged_at  TEXT NOT NULL,
  PRIMARY KEY (from_row)
);

-- table kp_row_merges: A row that became part of another of the same database, while it is in the trash or gone. Restoring it deletes this. A row merged twice over is followed from one to the next.
-- column kp_row_merges.merged_at: When the merge under way began, or empty when none is.

CREATE INDEX IF NOT EXISTS kp_row_merges_into_idx
  ON kp_row_merges (into_row);

CREATE TABLE IF NOT EXISTS kp_row_aliases (
  org_id    TEXT NOT NULL,
  key_id    TEXT NOT NULL,
  row_id    TEXT NOT NULL,
  from_row  TEXT NOT NULL,
  PRIMARY KEY (key_id)
);

-- table kp_row_aliases: Another address or domain of a row that was merged, so the next meeting with it finds the row.
-- column kp_row_aliases.key_id: The id a meeting would give a row for that address: a hash, from which it cannot be read.
-- column kp_row_aliases.from_row: The row whose merge gave it: restoring that row takes it back.

CREATE INDEX IF NOT EXISTS kp_row_aliases_row_idx
  ON kp_row_aliases (row_id);
