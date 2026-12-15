-- 270_pages_schema_version
-- The editor schema version that last wrote a page document (keeper-blocks, KB-1).
-- Bounded context: pages
--
-- Every page document records the highest BLOCKS_SCHEMA_VERSION of
-- packages/blocks that ever wrote to it. A document save from an app whose
-- version is lower is refused with 409 schema_too_new, so an app that does
-- not know a newer block type cannot delete it. Existing documents were all
-- written by version 1.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130, 190 and 240.

ALTER TABLE kp_page_docs ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1;

-- column kp_page_docs.schema_version: The highest editor schema version (BLOCKS_SCHEMA_VERSION) that wrote this document. Only ever rises. A save from an older app is refused.
