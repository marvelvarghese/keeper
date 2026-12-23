-- 640_meetings_participant_links
-- Links for the people in a meeting (keeper-consent KW-2, design section 2).
-- Bounded context: meetings
--
-- Whoever has one sees, signed out, who is recording and since when, and can
-- stop it for good. A link works while its meeting is recorded: a meeting is
-- recorded once, so its state says when the link is dead.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kw_session_links (
  token_hash TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  meeting_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  stopped_at TEXT
);

-- table kw_session_links: Every query scopes by org_id, but the one that finds a link by its token.
-- column kw_session_links.token_hash: SHA-256 of the token, in hex. The token itself is kept nowhere.
-- column kw_session_links.created_by: Who records: the public subject id of the member the page names.
-- column kw_session_links.stopped_at: When someone in the meeting stopped the recording with this link. Nothing recorded after it is taken.

CREATE INDEX IF NOT EXISTS kw_session_links_meeting_idx
  ON kw_session_links (org_id, meeting_id);

CREATE INDEX IF NOT EXISTS kw_session_links_stopped_idx
  ON kw_session_links (org_id, meeting_id) WHERE stopped_at IS NOT NULL;
