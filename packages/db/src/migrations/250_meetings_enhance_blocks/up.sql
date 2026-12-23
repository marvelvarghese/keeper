-- 250_meetings_enhance_blocks
-- The blocks an Enhance run wrote (keeper-meetings, KG-4).
-- Bounded context: meetings
--
-- Running Enhance again replaces the blocks the last successful run wrote,
-- found by their ids. Each id is stored with a hash of the block as it was
-- written, so a block the member edited since is noticed and not replaced
-- without asking.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 190.

ALTER TABLE kg_enhance_runs ADD COLUMN block_ids TEXT;
ALTER TABLE kg_enhance_runs ADD COLUMN block_hashes TEXT;

-- column kg_enhance_runs.block_ids: JSON array of the top-level block ids the run wrote into the page, in order. NULL until the run succeeds.
-- column kg_enhance_runs.block_hashes: JSON array, parallel to block_ids, of the SHA-256 of each block as pages-worker stored it. NULL until the run succeeds.

-- The running run of a meeting, for the one-at-a-time guard
CREATE INDEX IF NOT EXISTS kg_enhance_runs_meeting_state_idx
  ON kg_enhance_runs (meeting_id, state);
