-- keeper-release KR-14: how long a sign-in code is, and which client network
-- asked for it. The length lets codes of six and eight digits be told apart;
-- codes sent before this have six. The network (an IPv4 address or an IPv6
-- /64) is there to limit how many codes one may ask for, and is cleared daily
-- once it is a day old (identity-worker/src/sign-in-history.ts).

ALTER TABLE identity_login_challenges ADD COLUMN code_length INTEGER NOT NULL DEFAULT 6;

ALTER TABLE identity_login_challenges ADD COLUMN client_network TEXT;

CREATE INDEX IF NOT EXISTS login_challenges_network_created_idx
  ON identity_login_challenges (client_network, created_at, consumed_at)
  WHERE client_network IS NOT NULL;
