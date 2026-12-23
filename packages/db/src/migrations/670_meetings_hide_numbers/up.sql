-- 670_meetings_hide_numbers
-- Card, bank and ID numbers taken out of transcripts before they are stored
-- (keeper-consent KW-5, design section 5).
-- Bounded context: meetings
--
-- Off until a member asks for it for the meetings they make or record, or the
-- workspace for everyone. Transcripts already stored are left as they are.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 240.

ALTER TABLE kg_member_prefs ADD COLUMN hide_numbers INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kg_workspace_prefs ADD COLUMN hide_numbers INTEGER NOT NULL DEFAULT 0;

-- column kg_member_prefs.hide_numbers: 1 hides them in the meetings this member made or recorded.
-- column kg_workspace_prefs.hide_numbers: 1 hides them in every meeting, whatever its members chose.
