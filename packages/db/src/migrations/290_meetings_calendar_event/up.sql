-- 290_meetings_calendar_event
-- The calendar event a meeting was made from (keeper-meetings KG7, KG-15).
-- Bounded context: meetings
--
-- kg_meetings.calendar_event (230) holds the event as JSON: the provider,
-- the event id, the title and the attendees. This adds the key the app looks
-- the meeting up by, so Take notes on the same event opens the same page.
-- The key is provider:eventId. meetings-worker keeps one live meeting per
-- member and event by looking before it inserts. The index is not unique so
-- that a meeting whose page is in the trash does not block a new one.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130, 190, 240 and 270.

ALTER TABLE kg_meetings ADD COLUMN calendar_event_key TEXT;

-- column kg_meetings.calendar_event_key: provider:eventId of the calendar event the meeting was made from, NULL for other meetings.

CREATE INDEX IF NOT EXISTS kg_meetings_calendar_event_idx
  ON kg_meetings (org_id, created_by, calendar_event_key)
  WHERE calendar_event_key IS NOT NULL;
