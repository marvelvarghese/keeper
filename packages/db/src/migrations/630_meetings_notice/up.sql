-- 630_meetings_notice
-- The notice a member can paste when they record (keeper-consent KW-1).
-- Bounded context: meetings
--
-- The text comes from the app, in the language of the meeting, until a member
-- or the workspace writes their own.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 240.

ALTER TABLE kg_member_prefs ADD COLUMN notice_offer INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kg_member_prefs ADD COLUMN notice_text TEXT;
ALTER TABLE kg_workspace_prefs ADD COLUMN notice_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kg_workspace_prefs ADD COLUMN notice_text TEXT;

-- column kg_member_prefs.notice_offer: Offer the notice when a recording with others starts. The workspace can require it.
-- column kg_member_prefs.notice_text: The member's own text. NULL uses the app's.
-- column kg_workspace_prefs.notice_required: 1 offers it at every recording, whatever the member chose.
-- column kg_workspace_prefs.notice_text: The workspace's text, before any member's. NULL leaves it to them.
