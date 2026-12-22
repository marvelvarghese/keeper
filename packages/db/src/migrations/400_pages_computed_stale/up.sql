-- 400_pages_computed_stale
-- The rows of a database whose computed values wait to be recomputed
-- (keeper-databases-plus KA-3, design 1.6).
-- Bounded context: pages
--
-- Every query of a database first recomputes up to 500 of its stale rows.
-- A partial index holds only those, so finding them costs nothing when there
-- are none. Additive and re-runnable.

CREATE INDEX IF NOT EXISTS kp_row_values_stale_idx
  ON kp_row_values (database_id, page_id) WHERE stale = 1;
