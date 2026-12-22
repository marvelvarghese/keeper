-- 360_pages_databases
-- Databases whose rows are pages (keeper-databases KD-1, design §1).
-- Bounded context: pages
--
-- A database is a kp_pages row of kind 'database'; its rows are kp_pages rows
-- of kind 'row' with database_id (and parent_id) the database page. Nothing
-- here alters kp_pages: the runner splits statements without a transaction, so an
-- ADD COLUMN would not re-run. Every typed copy a filter or sort needs lives
-- in kp_row_values (sort_text, sort_num), so a query is one indexed
-- statement and never filters JSON.
--
-- No CHECK constraint on any type column (keeper-databases-plus risk KA-A):
-- D1 cannot alter a CHECK, and the next epic adds property and view types.
-- pages-worker is what accepts or refuses a type.
--
-- Conventions kept from the baseline: raw UUIDs for org and page ids, ISO-8601
-- TEXT timestamps, every statement re-runnable, no triggers, no cross-context
-- foreign keys.

CREATE TABLE IF NOT EXISTS kp_databases (
  page_id    TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  inline     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- table kp_databases: One row per page of kind database. Every query must scope by org_id.

CREATE TABLE IF NOT EXISTS kp_db_properties (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  database_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL,
  config      TEXT NOT NULL DEFAULT '{}',
  position    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- column kp_db_properties.type: One of the property types pages-worker accepts (no CHECK, see above).
-- column kp_db_properties.config: JSON: options (select, multi_select, status), number and date formats.

-- A database's properties in column order.
CREATE INDEX IF NOT EXISTS kp_db_properties_database_idx
  ON kp_db_properties (database_id, position);

-- A property's name is unique in its database, whatever its case.
CREATE UNIQUE INDEX IF NOT EXISTS kp_db_properties_name_uidx
  ON kp_db_properties (database_id, lower(name));

CREATE TABLE IF NOT EXISTS kp_row_values (
  org_id      TEXT NOT NULL,
  database_id TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  property_id TEXT NOT NULL,
  value       TEXT NOT NULL,
  sort_text   TEXT COLLATE NOCASE,
  sort_num    REAL,
  PRIMARY KEY (page_id, property_id)
);

-- column kp_row_values.value: The value as the API returns it, JSON.
-- column kp_row_values.sort_text: A typed copy for text-like filters and sorts.
-- column kp_row_values.sort_num: A typed copy for numbers, dates, checkboxes and option rank.

CREATE INDEX IF NOT EXISTS kp_row_values_num_idx
  ON kp_row_values (database_id, property_id, sort_num);

CREATE INDEX IF NOT EXISTS kp_row_values_text_idx
  ON kp_row_values (database_id, property_id, sort_text);

CREATE TABLE IF NOT EXISTS kp_row_people (
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  property_id TEXT NOT NULL,
  database_id TEXT NOT NULL,
  PRIMARY KEY (page_id, property_id, user_id)
);

-- table kp_row_people: Who a person property names, for My tasks.

CREATE INDEX IF NOT EXISTS kp_row_people_user_idx
  ON kp_row_people (org_id, user_id);

CREATE TABLE IF NOT EXISTS kp_db_views (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  database_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL,
  config      TEXT NOT NULL DEFAULT '{}',
  position    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- column kp_db_views.type: table, board, list or calendar today (no CHECK, see above).
-- column kp_db_views.config: JSON: filter, sorts, visible, widths, groupBy, dateProperty.

CREATE INDEX IF NOT EXISTS kp_db_views_database_idx
  ON kp_db_views (database_id, position);

-- A database's rows in order, without the trashed.
CREATE INDEX IF NOT EXISTS kp_pages_database_rows_idx
  ON kp_pages (database_id, trashed_at, position);
