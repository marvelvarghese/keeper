-- A member's own mail, to send with (keeper-followup KX-3, design 3).
-- Bounded context: integrations
--
-- The columns and the flow of integrations_calendar_accounts (280), for another
-- consent: these tokens can send and cannot read, and the calendar's cannot
-- send. Disconnecting deletes the row.

CREATE TABLE IF NOT EXISTS integrations_mail_accounts (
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

-- table integrations_mail_accounts: Every query must scope by org_id and subject_id. A member sends only from their own.
-- column integrations_mail_accounts.subject_id: Public subject id of the member (usr_...), not a UUID.
-- column integrations_mail_accounts.account_email: The address a message is sent from, as the provider named it.
-- column integrations_mail_accounts.refresh_token_ciphertext: JSON envelope of the encrypted refresh token, never plaintext.

CREATE UNIQUE INDEX IF NOT EXISTS integrations_mail_accounts_member_uidx
  ON integrations_mail_accounts (org_id, subject_id, provider);

CREATE UNIQUE INDEX IF NOT EXISTS integrations_mail_accounts_state_uidx
  ON integrations_mail_accounts (state_nonce_hash)
  WHERE state_nonce_hash IS NOT NULL;
