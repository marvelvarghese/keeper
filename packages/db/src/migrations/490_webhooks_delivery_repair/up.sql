-- keeper-automation KU-3 review: three repairs to webhook delivery.
--
-- 1. An event is delivered from when its subscription and its endpoint were
--    turned on, not from the start of the workspace. active_from says when
--    that was. For those already there it is now.
-- 2. The unique index on (subscription, event, attempt number) refused every
--    replay of a delivery that had worked. idempotency_key says what the index
--    meant to: one dispatch per endpoint and event, and any number of replays.
-- 3. No delivery outcome was ever written, so every row reads pending. Their
--    outcome is not known, and they must not be sent again.

ALTER TABLE webhooks_webhook_endpoints ADD COLUMN active_from TEXT;
ALTER TABLE webhooks_webhook_subscriptions ADD COLUMN active_from TEXT;

UPDATE webhooks_webhook_endpoints SET active_from = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE active_from IS NULL;
UPDATE webhooks_webhook_subscriptions SET active_from = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE active_from IS NULL;

UPDATE webhooks_webhook_delivery_attempts
   SET status = 'failed', failure_reason = 'outcome_unknown', completed_at = created_at
 WHERE status = 'pending';

DROP INDEX IF EXISTS uq_webhook_delivery_sub_event_attempt;
DROP INDEX IF EXISTS idx_webhook_deliveries_idempotency;

CREATE UNIQUE INDEX IF NOT EXISTS uq_webhook_delivery_idempotency
  ON webhooks_webhook_delivery_attempts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_unfinished
  ON webhooks_webhook_delivery_attempts (status, created_at)
  WHERE status = 'pending';
