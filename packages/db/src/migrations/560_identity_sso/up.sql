-- keeper-teams KT-6 (design §5): the email domains a workspace has shown it
-- owns, and the identity provider its people sign in through.

CREATE TABLE IF NOT EXISTS identity_org_domains (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  domain         TEXT NOT NULL,
  token          TEXT NOT NULL,
  verified_at    TEXT,
  auto_join      INTEGER NOT NULL DEFAULT 0,
  auto_join_role TEXT NOT NULL DEFAULT 'viewer',
  require_sso    INTEGER NOT NULL DEFAULT 0,
  check_at       TEXT,
  missing_since  TEXT,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CONSTRAINT identity_org_domains_lower_check CHECK (domain = lower(domain)),
  CONSTRAINT identity_org_domains_role_check CHECK (auto_join_role IN ('viewer', 'builder')),
  CONSTRAINT identity_org_domains_flags_check CHECK (auto_join IN (0, 1) AND require_sso IN (0, 1)),
  CONSTRAINT identity_org_domains_proven_check CHECK (verified_at IS NOT NULL OR (auto_join = 0 AND require_sso = 0))
);
-- column identity_org_domains.token: the TXT value that proves the domain; it is public once published, not a secret.
-- column identity_org_domains.check_at: when a verified domain's record is next looked up; domains change hands.
-- column identity_org_domains.missing_since: since when the record has not been there; after a few days the domain is no longer verified.

CREATE UNIQUE INDEX IF NOT EXISTS identity_org_domains_org_domain_idx
  ON identity_org_domains (org_id, domain);
-- Two workspaces may both ask for a domain; only one can have it.
CREATE UNIQUE INDEX IF NOT EXISTS identity_org_domains_verified_idx
  ON identity_org_domains (domain) WHERE verified_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS identity_sso_connections (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL,
  protocol          TEXT NOT NULL,
  name              TEXT NOT NULL,
  issuer            TEXT,
  client_id         TEXT,
  client_secret_enc TEXT,
  accept_unverified_email INTEGER NOT NULL DEFAULT 0,
  idp_entity_id     TEXT,
  idp_sso_url       TEXT,
  idp_certificates  TEXT,
  default_role      TEXT NOT NULL DEFAULT 'viewer',
  status            TEXT NOT NULL DEFAULT 'draft',
  last_sign_in_at   TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CONSTRAINT identity_sso_connections_protocol_check CHECK (protocol IN ('oidc', 'saml')),
  CONSTRAINT identity_sso_connections_role_check CHECK (default_role IN ('viewer', 'builder')),
  CONSTRAINT identity_sso_connections_status_check CHECK (status IN ('draft', 'active', 'disabled'))
);
-- column identity_sso_connections.client_secret_enc: an AES-256-GCM envelope under SSO_ENCRYPTION_KEY; no route returns it.

-- column identity_sso_connections.accept_unverified_email: an owner's word that people cannot choose their own address at this OpenID provider, which does not say whether it checked it.
-- column identity_sso_connections.last_sign_in_at: null until somebody has got in through it; a domain can require SSO only after that.

-- One way in at a time: which connection an email goes to is never a guess.
CREATE UNIQUE INDEX IF NOT EXISTS identity_sso_connections_active_idx
  ON identity_sso_connections (org_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS identity_sso_connections_org_idx
  ON identity_sso_connections (org_id, created_at);

-- What may be used once: a sign-in we started, and a SAML assertion we took.
CREATE TABLE IF NOT EXISTS identity_sso_once (
  key           TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  value         TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS identity_sso_once_expires_idx
  ON identity_sso_once (expires_at);
