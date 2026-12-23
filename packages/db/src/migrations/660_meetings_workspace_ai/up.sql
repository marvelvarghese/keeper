-- 660_meetings_workspace_ai
-- What AI may do in a workspace, and who reads its transcripts
-- (keeper-consent KW-4, design section 4).
-- Bounded context: meetings
--
-- Beside the retention (610) and the notice (630) it already chooses. The
-- defaults are what holds today, so nothing changes until someone chooses.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 240.

ALTER TABLE kg_workspace_prefs ADD COLUMN ai_notes INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kg_workspace_prefs ADD COLUMN ai_chat INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kg_workspace_prefs ADD COLUMN snapshots INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kg_workspace_prefs ADD COLUMN transcript_sharing TEXT NOT NULL DEFAULT 'page';

-- column kg_workspace_prefs.ai_notes: 0 stops Enhance, automatic notes and the brief a model writes for a member's day.
-- column kg_workspace_prefs.ai_chat: 0 stops questions a model answers.
-- column kg_workspace_prefs.snapshots: For keeper-capture (KY-1), which must read it before it keeps a picture of a call. Nothing takes one yet.
-- column kg_workspace_prefs.transcript_sharing: page: whoever can open a meeting's page reads its transcript. recorder: only who made or recorded it.
