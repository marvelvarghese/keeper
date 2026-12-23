-- keeper-automation KU-8: a session a signed-in person made for an app of
-- theirs, the web clipper first (design §6). The label is what Connected apps
-- shows. A session without one is a sign-in, as every session until now.

ALTER TABLE identity_sessions ADD COLUMN label TEXT;

CREATE INDEX IF NOT EXISTS sessions_delegated_idx
  ON identity_sessions (user_id) WHERE label IS NOT NULL;
