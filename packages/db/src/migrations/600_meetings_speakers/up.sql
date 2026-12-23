-- 600_meetings_speakers
-- Names for the speakers of a transcript, and when a transcript was deleted
-- (keeper-transcripts KV-4, design section 4).
-- Bounded context: meetings
--
-- kg_transcript_segments.speaker holds a key (me, them, s1), and one row here
-- names it for the whole meeting. A deleted transcript leaves its meeting,
-- its page and the notes, and the time it went.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 240.

CREATE TABLE IF NOT EXISTS kg_meeting_speakers (
  meeting_id TEXT NOT NULL,
  key        TEXT NOT NULL,
  org_id     TEXT NOT NULL,
  name       TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'member',
  row_id     TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (meeting_id, key)
);

-- table kg_meeting_speakers: Every query must scope by org_id. Access to a meeting is access to its page.
-- column kg_meeting_speakers.key: What kg_transcript_segments.speaker holds.
-- column kg_meeting_speakers.name: Given by a member, the meeting app or the calendar. Never by recognising a voice.
-- column kg_meeting_speakers.source: member, app or calendar. A name a member gave is never replaced by another source.
-- column kg_meeting_speakers.row_id: The person this is in a database, for keeper-knowledge. NULL until then.

ALTER TABLE kg_meetings ADD COLUMN transcript_deleted_at TEXT;

-- column kg_meetings.transcript_deleted_at: When the transcript was deleted, by a member or by retention. NULL while it is kept.
