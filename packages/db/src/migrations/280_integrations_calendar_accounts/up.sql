-- 280_integrations_calendar_accounts
-- The read-only calendar connection of a member (keeper-meetings KG7, KG-15).
-- Bounded context: integrations
--
-- One row per member, workspace and provider. The connect flow writes a
-- pending row with the hash of a single-use state nonce and the app origin
-- that started it. The provider sends the browser back to that origin, and
-- the signed-in member who started the flow completes it there: only then is
-- the state consumed, the refresh token stored encrypted (AES-256-GCM, the
-- same envelope as the installation-token cache) and the row made active.
-- Disconnecting deletes the row. Keeper only reads the calendar.

CREATE TABLE IF NOT EXISTS integrations_calendar_accounts (
  id                        TEXT PRIMARY KEY,
  org_id                    TEXT NOT NULL,
  subject_id                TEXT NOT NULL,
  provider                  TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending',
  account_email             TEXT,
  refresh_token_ciphertext  TEXT,
  access_token_ciphertext   TEXT,
  access_expires_at         TEXT,
  state_nonce_hash          TEXT,
  state_expires_at          TEXT,
  return_origin             TEXT,
  connected_at              TEXT,
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table integrations_calendar_accounts: Every query must scope by org_id and subject_id. A member reads only their own calendar.
-- column integrations_calendar_accounts.subject_id: Public subject id of the member (usr_...), not a UUID.
-- column integrations_calendar_accounts.provider: google or microsoft.
-- column integrations_calendar_accounts.status: pending while the OAuth flow runs, active once a refresh token is stored.
-- column integrations_calendar_accounts.refresh_token_ciphertext: JSON envelope of the encrypted refresh token, never plaintext.
-- column integrations_calendar_accounts.access_token_ciphertext: JSON envelope of the encrypted short-lived access token, a cache.
-- column integrations_calendar_accounts.state_nonce_hash: SHA-256 hex of the connect flow nonce, cleared when the member completes the flow.
-- column integrations_calendar_accounts.return_origin: The app origin that started the connect flow, one of the configured app origins.

-- One connection per member, workspace and provider
CREATE UNIQUE INDEX IF NOT EXISTS integrations_calendar_accounts_member_uidx
  ON integrations_calendar_accounts (org_id, subject_id, provider);

-- The callback finds the pending row by its single-use state
CREATE UNIQUE INDEX IF NOT EXISTS integrations_calendar_accounts_state_uidx
  ON integrations_calendar_accounts (state_nonce_hash)
  WHERE state_nonce_hash IS NOT NULL;
