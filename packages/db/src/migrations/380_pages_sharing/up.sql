-- keeper-sharing KS-4: who may open a page beyond the workspace rule (design
-- §1, §2). A grant gives a member, a guest's email or the whole workspace a
-- level on a page and the pages under it; a restriction stops inheritance
-- from above; a public link publishes a page (KS-9). Every statement
-- re-runnable.

CREATE TABLE IF NOT EXISTS kp_page_grants (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  page_id    TEXT NOT NULL,
  principal  TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('view', 'comment', 'edit', 'full')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (page_id, principal)
);

-- column kp_page_grants.principal: usr_<32 hex> (a member, while a member), email:<lowercased address> (a guest), or workspace (every member, capped by their workspace level).

CREATE INDEX IF NOT EXISTS kp_page_grants_principal_idx
  ON kp_page_grants (org_id, principal);

CREATE TABLE IF NOT EXISTS kp_page_restrictions (
  page_id    TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kp_public_links (
  page_id    TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  indexable  INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- column kp_public_links.slug: 22 base62 characters from 128 random bits.
