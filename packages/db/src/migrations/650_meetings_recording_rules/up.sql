-- 650_meetings_recording_rules
-- Which meetings a workspace lets its people record (keeper-consent KW-3,
-- design section 3).
-- Bounded context: meetings
--
-- No row means no rule: every meeting may be recorded, as before.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kw_rules (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  action     TEXT NOT NULL,
  conditions TEXT NOT NULL,
  message    TEXT,
  position   INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- table kw_rules: Every query must scope by org_id. The strictest rule that matches a meeting applies.
-- column kw_rules.action: warn, confirm or block. No CHECK, so a later one needs no rebuild.
-- column kw_rules.conditions: JSON, one condition: its kind (outside, domain, title or no_event) with its domains or words.
-- column kw_rules.message: What the member reads, in the admin's words. NULL uses the app's.

CREATE INDEX IF NOT EXISTS kw_rules_org_idx
  ON kw_rules (org_id, position);

CREATE TABLE IF NOT EXISTS kw_rule_confirmations (
  meeting_id   TEXT NOT NULL,
  rule_id      TEXT NOT NULL,
  org_id       TEXT NOT NULL,
  confirmed_by TEXT NOT NULL,
  confirmed_at TEXT NOT NULL,
  PRIMARY KEY (meeting_id, rule_id)
);

-- table kw_rule_confirmations: Who confirmed what a rule asks before a meeting was recorded. One made before the rule last changed does not count.
