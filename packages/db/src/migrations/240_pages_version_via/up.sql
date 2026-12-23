-- 240_pages_version_via
-- Which internal worker a page write came through (keeper-meetings, KG-4).
-- Bounded context: pages
--
-- Enhance writes into a meeting page as the member, through meetings-worker.
-- The version it makes keeps the member as its actor and names
-- meetings-worker here, so the page history can show Enhance and the member
-- can restore the version before it. NULL for every other write.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 190.

ALTER TABLE kp_page_versions ADD COLUMN via TEXT;

-- column kp_page_versions.via: The internal caller a write came through, such as meetings-worker for Enhance. NULL for writes made directly by a person or an agent connection.
