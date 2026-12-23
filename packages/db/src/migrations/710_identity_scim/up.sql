-- keeper-teams KT-7 (design §6): the tokens an identity provider provisions a
-- workspace with, and the people it provisioned.

CREATE TABLE IF NOT EXISTS identity_scim_tokens (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  token_hash   TEXT NOT NULL,
  label        TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
-- column identity_scim_tokens.token_hash: SHA-256 of the token, which is shown once and not kept.
CREATE UNIQUE INDEX IF NOT EXISTS identity_scim_tokens_hash_idx
  ON identity_scim_tokens (token_hash);
CREATE INDEX IF NOT EXISTS identity_scim_tokens_org_idx
  ON identity_scim_tokens (org_id, created_at);

-- Whether one of them is active is not kept here: it is whether they are a
-- member of the workspace, which an admin can change in Keeper too.
CREATE TABLE IF NOT EXISTS identity_scim_users (
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES identity_users(id),
  external_id TEXT,
  off_since   TEXT,
  signed_out_since TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
-- column identity_scim_users.off_since: updated_at of their row in membership_organization_members when the provider's last deactivation was finished. That row changes when they are let in or taken out again, so a value that is not the row's is of an earlier time.
-- column identity_scim_users.signed_out_since: the same, for when their sessions were ended. Apart from off_since because a workspace that no longer has their email's domain does not end them.
CREATE UNIQUE INDEX IF NOT EXISTS identity_scim_users_external_idx
  ON identity_scim_users (org_id, external_id) WHERE external_id IS NOT NULL;
