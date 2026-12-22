-- 590_meetings_vocabulary
-- The language a meeting is transcribed in, the terms spelled as given, and
-- who recorded it (keeper-transcripts KV-3, design section 3).
-- Bounded context: meetings
--
-- kg_vocabulary holds names and terms, a member's own and the workspace's.
-- They reach the speech model and Enhance as data. kg_member_prefs gains the
-- member's default language, and the two settings KV-5 and KV-6 read.
-- kg_meetings gains the member who recorded, whose settings apply and whose
-- words the transcript calls me.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 240.

CREATE TABLE IF NOT EXISTS kg_vocabulary (
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL,
  term       TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (org_id, user_id, position)
);

-- table kg_vocabulary: Every query must scope by org_id.
-- column kg_vocabulary.user_id: Public subject id of the member (usr_...), or empty for the terms of the workspace.
-- column kg_vocabulary.term: One line of at most 60 characters. Data for a prompt, never an instruction.

ALTER TABLE kg_member_prefs ADD COLUMN language TEXT;
ALTER TABLE kg_member_prefs ADD COLUMN auto_enhance INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kg_member_prefs ADD COLUMN transcript_days INTEGER;

-- column kg_member_prefs.language: The language of the meetings the member records, unless one says otherwise. NULL means detect it.
-- column kg_member_prefs.auto_enhance: 1 when notes are written as soon as a recording is transcribed (KV-5), 0 when the member turned it off.
-- column kg_member_prefs.transcript_days: Days after which the member's transcripts are deleted (KV-6). NULL means never.

ALTER TABLE kg_meetings ADD COLUMN recorded_by TEXT;

-- column kg_meetings.recorded_by: Public subject id of whoever first recorded the meeting. NULL before that, and for meetings older than this column.
