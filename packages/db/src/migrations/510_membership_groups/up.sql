-- keeper-teams KT-4 (design §2): workspace groups, who is in them, and the
-- role a group has in a teamspace. A group's role is not a row of
-- membership_role_assignments: that table's CHECK on subject_type allows only
-- a user or a service principal, and D1 cannot change a CHECK.

CREATE TABLE IF NOT EXISTS membership_groups (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  name        TEXT NOT NULL,
  name_key    TEXT NOT NULL,
  description TEXT,
  scim_id     TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);
-- column membership_groups.id: grp_<32 hex>, the id a page grant names.
-- column membership_groups.name_key: the name lower-cased in every script (groupNameKey), which is what is unique; SQLite's NOCASE folds only ASCII.
-- column membership_groups.scim_id: the identity provider's id when SCIM manages the group (KT-7); null otherwise.

CREATE UNIQUE INDEX IF NOT EXISTS membership_groups_org_name_idx
  ON membership_groups (org_id, name_key) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS membership_groups_org_scim_idx
  ON membership_groups (org_id, scim_id) WHERE deleted_at IS NULL AND scim_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS membership_group_members (
  group_id TEXT NOT NULL REFERENCES membership_groups(id),
  org_id   TEXT NOT NULL,
  user_id  TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (group_id, user_id),
  CONSTRAINT membership_group_members_user_check CHECK (substr(user_id, 1, 4) = 'usr_')
);
CREATE INDEX IF NOT EXISTS membership_group_members_user_idx
  ON membership_group_members (org_id, user_id);

CREATE TABLE IF NOT EXISTS membership_group_project_roles (
  group_id   TEXT NOT NULL REFERENCES membership_groups(id),
  org_id     TEXT NOT NULL,
  project_id TEXT NOT NULL,
  role       TEXT NOT NULL,
  added_by   TEXT NOT NULL,
  added_at   TEXT NOT NULL,
  PRIMARY KEY (group_id, project_id),
  CONSTRAINT membership_group_project_roles_role_check CHECK (role IN ('project_admin', 'project_builder', 'project_viewer'))
);
CREATE INDEX IF NOT EXISTS membership_group_project_roles_project_idx
  ON membership_group_project_roles (org_id, project_id);
