-- 210_pages_files
-- Uploaded files owned by pages-worker
-- Bounded context: pages
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- file_<32hex>), ISO-8601 TEXT timestamps, every statement re-runnable,
-- no triggers, no cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kp_files (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  page_id    TEXT NOT NULL,
  r2_key     TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL CHECK (size >= 0),
  kind       TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'file')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS kp_files_org_page_idx
  ON kp_files (org_id, page_id);

CREATE INDEX IF NOT EXISTS kp_files_org_created_idx
  ON kp_files (org_id, created_at DESC, id DESC);
