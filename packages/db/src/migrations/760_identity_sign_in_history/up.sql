-- 760_identity_sign_in_history
-- Finds the oldest sign-in records, which a daily run deletes after 12 months
-- (keeper-release KR-11, design 12). The indexes these tables have start with
-- the person or the event type, so without these a run would read every row.
-- Bounded context: identity
--
-- Additive and idempotent.

CREATE INDEX IF NOT EXISTS security_events_occurred_idx
  ON identity_security_events (occurred_at);

CREATE INDEX IF NOT EXISTS sessions_created_idx
  ON identity_sessions (created_at);

CREATE INDEX IF NOT EXISTS login_challenges_created_idx
  ON identity_login_challenges (created_at);
