-- 300_meetings_prefs
-- A member's meeting settings, and their choices for single calendar events
-- (keeper-meetings KG-25).
-- Bounded context: meetings
--
-- kg_member_prefs holds one row per member and workspace: whether to record
-- meetings automatically (never, or every event two or more people accepted),
-- the template Enhance uses when a meeting names none, and whether Home
-- writes the member's day (KG-28). A member with no row has the defaults.
-- kg_event_prefs holds what the member chose for one calendar event: record
-- it or not (NULL follows the rule) and its template. Recording still needs
-- the meeting's page open; nothing here records on its own.
--
-- Conventions kept from the baseline: ISO-8601 TEXT timestamps, public
-- subject ids (usr_...) for members, every statement re-runnable, no
-- triggers, no cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kg_member_prefs (
  org_id              TEXT NOT NULL,
  user_id             TEXT NOT NULL,
  auto_record         TEXT NOT NULL DEFAULT 'off',
  default_template_id TEXT,
  day_brief           INTEGER NOT NULL DEFAULT 1,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (org_id, user_id)
);

-- table kg_member_prefs: Every query must scope by org_id and the member's own user_id.
-- column kg_member_prefs.auto_record: off, or accepted (every calendar event at least one other person accepted).
-- column kg_member_prefs.default_template_id: builtin:<slug> or tpl_<32hex>; NULL means General.
-- column kg_member_prefs.day_brief: 1 when Home writes the member's day (KG-28), 0 when they turned it off.

CREATE TABLE IF NOT EXISTS kg_event_prefs (
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  event_key   TEXT NOT NULL,
  auto_record INTEGER,
  template_id TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (org_id, user_id, event_key)
);

-- table kg_event_prefs: Every query must scope by org_id and the member's own user_id.
-- column kg_event_prefs.event_key: provider:eventId of the calendar event, as kg_meetings.calendar_event_key.
-- column kg_event_prefs.auto_record: 1 record this event, 0 do not, NULL follow kg_member_prefs.auto_record.
-- column kg_event_prefs.template_id: The template for this event's meeting, or NULL for the member's default.
