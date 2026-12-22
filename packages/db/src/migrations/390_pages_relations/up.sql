-- 390_pages_relations
-- Relations between database rows, and what computed properties read
-- (keeper-databases-plus KA-2, design 1.2 and 1.3).
-- Bounded context: pages
--
-- The links of a relation property are rows of kp_row_relations, owned by the
-- property on the source database. A two-way relation has a second property
-- on the target database that reads the same rows from the other end, so
-- nothing is kept in step. Each side also has a kp_row_values row whose
-- sort_num is the number of links of the row, so is empty and a sort by count
-- stay indexed.
--
-- kp_formula_deps records which properties a rollup or formula reads (KA-3).
-- The three kp_row_values columns hold what the recompute writes (KA-3).
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety for the
-- three columns comes from the runner ledger, as in 130, 190, 240 and 270.
-- The tables and indexes are IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS kp_row_relations (
  org_id        TEXT NOT NULL,
  property_id   TEXT NOT NULL,
  row_id        TEXT NOT NULL,
  target_row_id TEXT NOT NULL,
  position      TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (property_id, row_id, target_row_id)
);

-- table kp_row_relations: One link from a row to a row of the target database, owned by the forward relation property. Every query must scope by org_id.
-- column kp_row_relations.position: Fractional index, the order the links show in the cell of the source row.

-- The reverse side, and the rollup fan-out: the rows that link to a row.
CREATE INDEX IF NOT EXISTS kp_row_relations_target_idx
  ON kp_row_relations (org_id, target_row_id, property_id);

-- The links a row owns, for a purge that walks rows rather than properties.
CREATE INDEX IF NOT EXISTS kp_row_relations_row_idx
  ON kp_row_relations (org_id, row_id);

CREATE TABLE IF NOT EXISTS kp_formula_deps (
  org_id       TEXT NOT NULL,
  property_id  TEXT NOT NULL,
  depends_on   TEXT NOT NULL,
  via_relation TEXT,
  PRIMARY KEY (property_id, depends_on)
);

-- table kp_formula_deps: Which property a rollup or formula reads, and the relation crossed (null for the same row).

CREATE INDEX IF NOT EXISTS kp_formula_deps_depends_idx
  ON kp_formula_deps (org_id, depends_on);

ALTER TABLE kp_row_values ADD COLUMN computed INTEGER NOT NULL DEFAULT 0;

-- column kp_row_values.computed: 1 for a rollup or formula value, written only by the recompute.

ALTER TABLE kp_row_values ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;

-- column kp_row_values.stale: 1 when a fan-out stopped at its cap, and the next query of the database recomputes it.

ALTER TABLE kp_row_values ADD COLUMN error TEXT;

-- column kp_row_values.error: Null, or why the value of a formula is empty (a formula error code).
