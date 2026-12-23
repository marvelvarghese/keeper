-- 820_meetings_guest_transcripts
-- Notes shared with the people who were there (keeper-followup KX-4, design 4).
-- Bounded context: meetings
--
-- Until now nobody without a role in the workspace could open a transcript.
-- With transcript_for_guests, someone the page itself is shared with can read
-- this one. Off for every meeting there is, and for each new one.
--
-- Recovery: SQLite has no ADD COLUMN IF NOT EXISTS. If the second statement
-- fails, run `ALTER TABLE kg_meetings DROP COLUMN transcript_for_guests` and
-- apply the migration again.

ALTER TABLE kg_meetings ADD COLUMN transcript_for_guests INTEGER NOT NULL DEFAULT 0;

ALTER TABLE kg_meetings ADD COLUMN shared_at TEXT;

-- column kg_meetings.transcript_for_guests: 1 when guests of the page may read the transcript. A workspace that keeps transcripts to who recorded (kg_workspace_prefs) comes first.
-- column kg_meetings.shared_at: when it was last shared with attendees, so that meeting.shared counts each person once.
