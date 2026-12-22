-- keeper-release KR-4: import jobs (design section 3). A job is one uploaded
-- zip, stored in R2 under zip_key and read by range, turned into pages by the
-- ImportJob Durable Object a small step at a time. Its items are the
-- entries of the zip as planned, so a step that crashed or a deploy mid-way resumes from
-- them. Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kp_import_jobs (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  created_by     TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('markdown', 'notion')),
  file_name      TEXT NOT NULL,
  zip_key        TEXT NOT NULL,
  zip_size       INTEGER NOT NULL,
  parent_id      TEXT,
  root_page_id   TEXT,
  state          TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'canceled')),
  phase          TEXT NOT NULL DEFAULT 'plan',
  total          INTEGER NOT NULL DEFAULT 0,
  done           INTEGER NOT NULL DEFAULT 0,
  inflated_bytes INTEGER NOT NULL DEFAULT 0,
  error_count    INTEGER NOT NULL DEFAULT 0,
  errors         TEXT NOT NULL DEFAULT '[]',
  failures       INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  finished_at    TEXT
);

-- column kp_import_jobs.phase: plan, create, images, fill, finish - the step the job is in while running.
-- column kp_import_jobs.failures: steps in a row that threw, and the job fails at five.

CREATE INDEX IF NOT EXISTS kp_import_jobs_org_idx
  ON kp_import_jobs (org_id, created_at);

CREATE TABLE IF NOT EXISTS kp_import_items (
  job_id       TEXT NOT NULL,
  path         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('page', 'folder', 'database', 'row', 'image', 'file', 'skip')),
  parent_path  TEXT,
  depth        INTEGER NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  zip_offset   INTEGER,
  csize        INTEGER,
  usize        INTEGER,
  method       INTEGER,
  crc          INTEGER,
  flags        INTEGER,
  archive      TEXT,
  data         TEXT,
  page_id      TEXT,
  file_id      TEXT,
  state        TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'created', 'filled', 'failed')),
  PRIMARY KEY (job_id, path)
);

-- column kp_import_items.parent_path: the item whose page this one goes under, or null for the root page of the import.
-- column kp_import_items.archive: the R2 key of the zip the entry is in, or null for the uploaded zip itself (a nested part zip is extracted to its own key).
-- column kp_import_items.data: what a planned entry carries beyond its bytes, as JSON (the cells of a database row, the columns of a database).
-- column kp_import_items.zip_offset: the local header offset of the entry in the zip, or null for a folder with no file.

CREATE INDEX IF NOT EXISTS kp_import_items_step_idx
  ON kp_import_items (job_id, state, kind, depth, path);
