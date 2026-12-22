-- 450_pages_forms
-- Public links to database forms (keeper-databases-plus KA-7, design 1.4).
-- Bounded context: pages
--
-- A form is a view of a database (risk KA-H), so its questions live in the
-- config of a kp_db_views row of type form. A view has no public address:
-- the slug that opens a form without a session lives here. day and day_count
-- hold the submissions of one UTC day, which the daily cap reads, updated in
-- the submission batch.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kp_form_links (
  slug        TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  view_id     TEXT NOT NULL,
  database_id TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  revoked_at  TEXT,
  day         TEXT NOT NULL DEFAULT '',
  day_count   INTEGER NOT NULL DEFAULT 0
);

-- table kp_form_links: One public link per form view, while it works. Every query must scope by org_id or look up by slug.
-- column kp_form_links.slug: 24 random url-safe characters, the public address.
-- column kp_form_links.day: The UTC date day_count counts submissions for.

CREATE INDEX IF NOT EXISTS kp_form_links_view_idx
  ON kp_form_links (view_id);
