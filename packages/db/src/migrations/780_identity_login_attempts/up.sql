-- keeper-release KR-13: how many wrong codes were tried on a sign-in code.
-- A code stops working after a few, and an address's codes pause after more
-- (identity/repository.ts). Codes sent before this start at none.

ALTER TABLE identity_login_challenges ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS login_challenges_user_created_idx
  ON identity_login_challenges (user_id, created_at, failed_attempts);
