-- 720_meetings_spoken_names
-- Who a call showed as speaking, and when (keeper-transcripts KV-9).
-- Bounded context: meetings
--
-- One row per chunk that came with names, from the member's browser
-- extension. Held only until the transcript is finished: its lines are named
-- then, and the rows go. Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kg_spoken_names (
  meeting_id  TEXT NOT NULL,
  chunk_seq   INTEGER NOT NULL,
  org_id      TEXT NOT NULL,
  spoken      TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (meeting_id, chunk_seq)
);

-- table kg_spoken_names: Every query must scope by org_id. Deleted once used, or two days after it came.
-- column kg_spoken_names.spoken: JSON, a list of name, fromMs and toMs, from the start of the chunk. Display names, never a voice.
