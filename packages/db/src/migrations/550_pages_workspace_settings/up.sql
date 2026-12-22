-- 550_pages_workspace_settings
-- What a workspace lets its people do with pages (keeper-teams KT-5, design 4).
-- Bounded context: pages
--
-- One row per workspace, written the first time an owner or admin changes a
-- setting. No row means the defaults: everything allowed, and any member may
-- make a teamspace. The routes that enforce a setting read it in the same
-- request; a read that fails refuses the act.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kp_workspace_settings (
  org_id              TEXT PRIMARY KEY,
  guests_allowed      INTEGER NOT NULL DEFAULT 1 CHECK (guests_allowed IN (0, 1)),
  publish_allowed     INTEGER NOT NULL DEFAULT 1 CHECK (publish_allowed IN (0, 1)),
  export_allowed      INTEGER NOT NULL DEFAULT 1 CHECK (export_allowed IN (0, 1)),
  teamspace_creation  TEXT NOT NULL DEFAULT 'members' CHECK (teamspace_creation IN ('members', 'admins')),
  updated_by          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

-- table kp_workspace_settings: One row per workspace whose security settings were changed; no row means the defaults.
-- column kp_workspace_settings.publish_allowed: 0 refuses new public links to pages and forms; links made before keep working until they are removed.

-- "Unpublish all" and the count beside it read a workspace's links.
CREATE INDEX IF NOT EXISTS kp_public_links_org_idx
  ON kp_public_links (org_id);
CREATE INDEX IF NOT EXISTS kp_form_links_org_idx
  ON kp_form_links (org_id);
