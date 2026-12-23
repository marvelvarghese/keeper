-- 800_meetings_chat_depth
-- Whether a workspace fixed how long the chat thinks (keeper-chat KH-7).
-- Bounded context: meetings
--
-- Additive, and NULL is what holds today: each member chooses for themselves.
-- SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes from the
-- runner ledger, as in 130 and 240.

ALTER TABLE kg_workspace_prefs ADD COLUMN chat_depth TEXT;

-- column kg_workspace_prefs.chat_depth: fast or deep, for everyone's questions; NULL leaves it to the member.
