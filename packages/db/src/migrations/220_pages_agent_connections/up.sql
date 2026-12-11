-- Agent connections owned by pages-worker (KM-1).
-- Each row is one agent grant: read or write, optionally confined to one page tree.
-- Bearer tokens store only SHA-256 of the secret; OAuth connections leave token_hash null.

CREATE TABLE IF NOT EXISTS kp_agent_connections (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  name            TEXT NOT NULL,
  access          TEXT NOT NULL CHECK (access IN ('read', 'write')),
  root_page_id    TEXT,
  via             TEXT NOT NULL CHECK (via IN ('token', 'oauth')),
  token_hash      TEXT,
  token_prefix    TEXT,
  oauth_client_id TEXT,
  last_used_at    TEXT,
  revoked_at      TEXT,
  revoked_by      TEXT,
  created_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_kp_agent_connections_token_hash
  ON kp_agent_connections (token_hash)
  WHERE token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_kp_agent_connections_org_user
  ON kp_agent_connections (org_id, user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_kp_agent_connections_org_created
  ON kp_agent_connections (org_id, created_at DESC, id DESC);
