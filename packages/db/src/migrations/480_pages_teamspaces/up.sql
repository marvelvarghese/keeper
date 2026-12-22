-- 480_pages_teamspaces
-- Teamspaces (keeper-teams KT-2, design 1.1): Keeper's settings for a
-- project, and the teamspace each page is in
-- Bounded context: pages

-- One row per teamspace. The project and its people live in their own
-- contexts; this row is what makes a project a teamspace with pages.
CREATE TABLE IF NOT EXISTS kp_teamspaces (
  project_id   TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  name         TEXT NOT NULL,
  icon         TEXT,
  access       TEXT NOT NULL CHECK (access IN ('open', 'closed', 'private')),
  default_role TEXT NOT NULL DEFAULT 'project_builder' CHECK (default_role IN ('project_builder', 'project_viewer')),
  position     TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  archived_at  TEXT
);

-- table kp_teamspaces: Every query must scope by org_id.
-- column kp_teamspaces.project_id: The project's UUID (prj_<32hex>), an opaque reference with no cross-context FK.
-- column kp_teamspaces.name: Kept here, not on the project, whose name every member can list: a private teamspace's name is not for everyone.
-- column kp_teamspaces.default_role: What joining an open teamspace gives.

CREATE INDEX IF NOT EXISTS kp_teamspaces_org_position_idx
  ON kp_teamspaces (org_id, position);

-- Recovery: the runner applies these statements one at a time, and SQLite has
-- no ADD COLUMN IF NOT EXISTS. If one after the next fails, run
-- `ALTER TABLE kp_pages DROP COLUMN teamspace_id` (dropping the indexes on it
-- first) and apply the migration again; until then nothing has written to it.

-- The teamspace a page is in, NULL for the workspace section. Every page
-- carries it, and it always equals its parent's.
ALTER TABLE kp_pages ADD COLUMN teamspace_id TEXT;

-- Sibling positions are unique within a section: two teamspaces may both use
-- the first slot at their top level.
CREATE UNIQUE INDEX IF NOT EXISTS kp_pages_org_space_parent_position_uidx
  ON kp_pages (org_id, COALESCE(teamspace_id, ''), COALESCE(parent_id, ''), position);

DROP INDEX IF EXISTS kp_pages_org_parent_position_uidx;

-- A teamspace's top level in order, and its pages
CREATE INDEX IF NOT EXISTS kp_pages_org_space_parent_position_idx
  ON kp_pages (org_id, teamspace_id, parent_id, position);
